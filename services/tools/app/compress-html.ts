import { Readable, pipeline } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { setImmediate } from "node:timers/promises";
import { constants, createBrotliCompress, createGzip } from "node:zlib";

/**
 * Products whose pages hold no capability link, OAuth state or other token. Compressed size can leak a
 * secret that shares a page with text an attacker chose (BREACH), so other pages stay uncompressed.
 */
const COMPRESSED_PRODUCTS = /^\/(?:bodyshop|kitchen|money)(?:\/|$)/;

/**
 * Compresses a signed-in product page at the origin: `no-transform` stops the edge from doing it.
 * A URL with a query stays uncompressed because the page can repeat it.
 */
export function compressHtml(request: Request, response: Response): Response {
  const url = new URL(request.url);
  if (
    (request.method !== "GET" && request.method !== "HEAD") ||
    response.status !== 200 ||
    url.search ||
    !COMPRESSED_PRODUCTS.test(url.pathname) ||
    !response.headers.get("Content-Type")?.startsWith("text/html") ||
    response.headers.has("Content-Encoding")
  ) return response;

  const headers = new Headers(response.headers);
  headers.append("Vary", "Accept-Encoding");
  const encoding = preferredEncoding(request.headers.get("Accept-Encoding"));
  let body = response.body;
  if (encoding) {
    headers.set("Content-Encoding", encoding);
    headers.delete("Content-Length");
    const etag = headers.get("ETag");
    if (etag && !etag.startsWith("W/")) headers.set("ETag", `W/${etag}`);
    if (body && request.method === "GET") body = compress(body, encoding);
  }
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

/** Brotli or gzip by the client's q-values, or undefined when it prefers or only allows plain HTML. */
export function preferredEncoding(header: string | null): "br" | "gzip" | undefined {
  const weights = new Map((header ?? "").toLowerCase().split(",").map((item) => {
    const [name = "", ...parameters] = item.split(";").map((part) => part.trim());
    const q = parameters.find((parameter) => parameter.startsWith("q="));
    return [name, q ? Number(q.slice(2)) || 0 : 1] as const;
  }));
  const weight = (name: string) => weights.get(name) ?? weights.get("*") ?? 0;
  const best = weight("br") >= weight("gzip") ? "br" : "gzip";
  return weight(best) > 0 && weight(best) >= (weights.get("identity") ?? 0) ? best : undefined;
}

function compress(body: ReadableStream<Uint8Array>, encoding: "br" | "gzip") {
  // Flushing every write keeps streamed rendering visible as early as without compression.
  const compressor = encoding === "br"
    ? createBrotliCompress({ flush: constants.BROTLI_OPERATION_FLUSH, params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
    : createGzip({ flush: constants.Z_SYNC_FLUSH });
  // Closing either end releases the other. The error itself reaches the reader through the compressor.
  pipeline(Readable.fromWeb(body as NodeReadableStream, { highWaterMark: 64 * 1024 }), joinWaitingChunks, compressor, () => {});
  return Readable.toWeb(compressor) as ReadableStream<Uint8Array<ArrayBuffer>>;
}

/** React writes about 2 KB at a time, and compressing each write alone costs two to three times the CPU. */
async function* joinWaitingChunks(source: Readable) {
  for await (const chunk of source) {
    // Before Node 26 one read returned everything buffered. Now it returns one chunk, so the rest is read here.
    const waiting: Buffer[] = [chunk];
    for (let next = source.read(); next !== null; next = source.read()) waiting.push(next);
    yield Buffer.concat(waiting);
    // Waiting a turn lets chunks that are already rendered join up.
    await setImmediate();
  }
}
