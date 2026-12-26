import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { connectPostgres, waitUntilReady } from "../../../platform/database/runtime-postgres.js";

const servers: net.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
});

function errorResponse(code: string) {
  const body = Buffer.from(`SFATAL\0C${code}\0Mthe database system is starting up\0\0`);
  const header = Buffer.alloc(5);
  header.write("E", 0);
  header.writeInt32BE(4 + body.length, 1);
  return Buffer.concat([header, body]);
}

const authenticationRequest = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 3]);

async function freePort() {
  const server = net.createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise(resolve => server.close(resolve));
  return port;
}

describe("waitUntilReady", () => {
  it("waits through a refused port and a starting-up reply until Postgres accepts startup", async () => {
    const port = await freePort();
    const replies = [errorResponse("57P03"), authenticationRequest];
    const startups: number[] = [];
    setTimeout(() => {
      const server = net.createServer(socket => {
        socket.once("data", () => {
          startups.push(Date.now());
          const reply = replies.shift();
          if (reply) socket.end(reply);
        });
      });
      servers.push(server);
      server.listen(port, "127.0.0.1");
    }, 400);

    await waitUntilReady({ host: "127.0.0.1", port, user: "tools", database: "railway" }, 10_000);

    expect(startups).toHaveLength(2);
  });

  it("fails once the wake window passes without Postgres", async () => {
    const port = await freePort();
    await expect(waitUntilReady({ host: "127.0.0.1", port, user: "tools", database: "railway" }, 600))
      .rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("bounds the wait when Postgres accepts but never answers startup", async () => {
    const server = net.createServer(socket => socket.resume());
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo;

    await expect(waitUntilReady({ host: "127.0.0.1", port, user: "tools", database: "railway" }, 400))
      .rejects.toMatchObject({ code: "ETIMEDOUT" });
  });

  it("keeps the pool usable after Postgres stays down for the whole window", async () => {
    const port = await freePort();
    const sql = connectPostgres(`postgres://tools:secret@127.0.0.1:${port}/railway`, { max: 1, connect_timeout: 1 });
    try {
      await expect(sql`select 1`).rejects.toMatchObject({ code: "ECONNREFUSED" });
      await expect(sql`select 1`).rejects.toMatchObject({ code: "ECONNREFUSED" });
    } finally {
      await sql.end({ timeout: 0 });
    }
  });
});

/** Speaks enough of the Postgres protocol for plain text statements, and records which session received each one. */
async function scriptedPostgres(onStatement: (statement: string, socket: net.Socket) => boolean) {
  const received: string[] = [];
  let sessions = 0;
  const server = net.createServer(socket => {
    // Readiness probes connect too, so a session counts from its first statement.
    let session = 0;
    let pending = Buffer.alloc(0);
    let started = false;
    let status = "I";
    const message = (type: string, body: Buffer) => {
      const header = Buffer.alloc(5);
      header.write(type, 0);
      header.writeInt32BE(4 + body.length, 1);
      return Buffer.concat([header, body]);
    };
    const ready = () => message("Z", Buffer.from(status));
    socket.on("error", () => {});
    socket.on("data", chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= (started ? 5 : 4)) {
        const length = started ? 1 + pending.readInt32BE(1) : pending.readInt32BE(0);
        if (pending.length < length) return;
        const packet = pending.subarray(0, length);
        pending = pending.subarray(length);
        if (!started) {
          started = true;
          socket.write(Buffer.concat([message("R", Buffer.alloc(4)), ready()]));
          continue;
        }
        if (packet[0] !== 0x51) continue;
        const statement = packet.subarray(5, -1).toString().trim();
        session ||= ++sessions;
        received.push(`${session}: ${statement}`);
        if (!onStatement(statement, socket)) return;
        if (statement === "begin") status = "T";
        if (statement === "commit" || statement === "rollback") status = "I";
        socket.write(Buffer.concat([message("C", Buffer.from(`${statement.split(" ")[0]!.toUpperCase()}\0`)), ready()]));
      }
    });
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return { received, url: `postgres://tools:secret@127.0.0.1:${port}/railway` };
}

const within = <T>(work: Promise<T>) => Promise.race([
  work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the pool never answered")), 5_000))
]);

describe("a connection that drops during a transaction", () => {
  it.each([
    ["closes", (socket: net.Socket) => { socket.end(); }],
    ["resets", (socket: net.Socket) => { socket.resetAndDestroy(); }]
  ])("fails that transaction and serves the next query when the connection %s", async (_, drop) => {
    const { url } = await scriptedPostgres((statement, socket) => {
      if (statement !== "update dropped") return true;
      drop(socket);
      return false;
    });
    const sql = connectPostgres(url, { max: 1, connect_timeout: 2, fetch_types: false });
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await expect(within(sql.begin(tx => tx.unsafe("update dropped")))).rejects.toMatchObject({
          code: expect.stringMatching(/^(CONNECTION_CLOSED|ECONNRESET)$/)
        });
        await within(sql.unsafe("select next"));
      }
    } finally {
      await sql.end({ timeout: 0 });
    }
  });

  it("never sends the rest of that transaction to the connection that replaces it", async () => {
    const connections: net.Socket[] = [];
    const { received, url } = await scriptedPostgres((_, socket) => {
      if (!connections.includes(socket)) connections.push(socket);
      return true;
    });
    const sql = connectPostgres(url, { max: 1, connect_timeout: 2, fetch_types: false });
    try {
      await expect(within(sql.begin(async tx => {
        await tx.unsafe("insert first");
        const waiting = sql.unsafe("select other");
        connections[0]!.end();
        await within(waiting);
        await tx.unsafe("insert second");
      }))).rejects.toMatchObject({ code: "CONNECTION_CLOSED" });
      await within(sql.unsafe("select next"));
      // The new session must hold only the work that belongs to it.
      expect(received).toEqual(["1: begin", "1: insert first", "2: select other", "2: select next"]);
    } finally {
      await sql.end({ timeout: 0 });
    }
  });
});
