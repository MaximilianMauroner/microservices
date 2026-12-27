import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectPostgres, waitUntilReady } from "../../../platform/database/runtime-postgres.js";

const servers: net.Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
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

// Nothing listens on port 1, and binding to port 0 never hands it out. (Port 0 itself fails differently on macOS.)
const refusedPort = 1;

describe("waitUntilReady", () => {
  it("waits through a refused port and a starting-up reply until Postgres accepts startup", async () => {
    const replies = [errorResponse("57P03"), authenticationRequest];
    const server = net.createServer(socket => {
      socket.once("data", () => socket.end(replies.shift()!));
    });
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo;
    const connect = net.connect;
    const attempts = vi.spyOn(net, "connect").mockImplementationOnce(() => connect({ host: "127.0.0.1", port: refusedPort }));

    await waitUntilReady({ host: "127.0.0.1", port, user: "tools", database: "railway" }, 10_000);

    expect(attempts).toHaveBeenCalledTimes(3);
    expect(replies).toHaveLength(0);
  });

  it("fails once the wake window passes without Postgres", async () => {
    await expect(waitUntilReady({ host: "127.0.0.1", port: refusedPort, user: "tools", database: "railway" }, 600))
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
    const sql = connectPostgres(`postgres://tools:secret@127.0.0.1:${refusedPort}/railway`, { max: 1, connect_timeout: 1 });
    try {
      await expect(sql`select 1`).rejects.toMatchObject({ code: "ECONNREFUSED" });
      await expect(sql`select 1`).rejects.toMatchObject({ code: "ECONNREFUSED" });
    } finally {
      await sql.end({ timeout: 0 });
    }
  });
});
