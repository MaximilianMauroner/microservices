import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { ToolsWebConfig } from "../dashboard/src/config.js";

export type StoredObject = Readonly<{ body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>; bytes: number | undefined }>;

export interface FeedCopyBucket {
  get(key: string): Promise<StoredObject | undefined>;
  put(key: string, body: Uint8Array, type: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
  remove(keys: readonly string[]): Promise<void>;
  close(): void;
}

export function createFeedCopyBucket(config: ToolsWebConfig["bucket"]): FeedCopyBucket {
  const { name: Bucket, accessKeyId, secretAccessKey, endpoint, region, forcePathStyle } = config;
  const client = new S3Client({ endpoint, region, forcePathStyle, credentials: { accessKeyId, secretAccessKey } });
  return {
    async get(Key) {
      try {
        const { Body, ContentLength } = await client.send(new GetObjectCommand({ Bucket, Key }));
        return Body && { body: Body.transformToWebStream() as ReadableStream<Uint8Array>, bytes: ContentLength };
      } catch (error) {
        if (error instanceof Error && ["NoSuchKey", "NotFound"].includes(error.name)) return undefined;
        throw error;
      }
    },
    async put(Key, Body, ContentType) { await client.send(new PutObjectCommand({ Bucket, Key, Body, ContentType })); },
    async list(Prefix) {
      const keys: string[] = [];
      let ContinuationToken: string | undefined;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket, Prefix, ContinuationToken }));
        for (const { Key } of page.Contents ?? []) if (Key) keys.push(Key);
        ContinuationToken = page.NextContinuationToken;
      } while (ContinuationToken);
      return keys;
    },
    async remove(keys) {
      // The bucket also holds files of other Tools products.
      if (!keys.every((key) => key.startsWith("arnulf-feed/m/"))) throw new Error("Only feed media may be deleted");
      for (let at = 0; at < keys.length; at += 1000) {
        const { Errors } = await client.send(new DeleteObjectsCommand({ Bucket, Delete: { Quiet: true, Objects: keys.slice(at, at + 1000).map((Key) => ({ Key })) } }));
        if (Errors?.length) throw new Error("Unable to delete old feed media");
      }
    },
    close: () => client.destroy()
  };
}
