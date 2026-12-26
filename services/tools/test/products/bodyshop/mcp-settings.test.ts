import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { expect, it } from "vitest";
import type { Setting } from "../../../products/bodyshop/domain.js";
import { registerBodyshopTools } from "../../../products/bodyshop/mcp-tools.js";
import type { BodyshopChange, BodyshopScope, BodyshopStore } from "../../../products/bodyshop/repository.js";

it("keeps the previous birthday and target when a combined settings update fails", async () => {
  let rows: Setting[] = [];
  const scope = {
    list: async () => [...rows],
    save: async (changes: BodyshopChange[]) => {
      for (const change of changes) {
        if (change.kind === "setting" && "record" in change) {
          rows = [...rows.filter((row) => row.id !== change.record.id), change.record];
        }
      }
    },
    async exclusive<T>(work: (locked: BodyshopScope) => Promise<T>) {
      const before = rows;
      try {
        return await work(scope);
      } catch (error) {
        rows = before;
        throw error;
      }
    },
  } as unknown as BodyshopScope;
  const store = { owner: () => scope } as unknown as BodyshopStore;
  const server = new McpServer({ name: "settings-test", version: "1.0.0" });
  registerBodyshopTools(server, store, { role: "member", subject: "member", email: "member@example.test", products: ["bodyshop"] });
  const client = new Client({ name: "settings-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const update = (birthday: string | null, calorieTarget: number) =>
    client.callTool({ name: "bodyshop_settings_update", arguments: { birthday, values: { calorieTarget } } });
  try {
    expect((await update("2000-01-01", 2100)).isError).toBeFalsy();
    expect(await update(null, 0)).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("more than 0") }] });
    const read = await client.callTool({ name: "bodyshop_settings", arguments: {} });
    expect(JSON.parse((read.content as { text: string }[])[0]!.text)).toMatchObject({ birthday: "2000-01-01", calorieTarget: 2100 });
  } finally {
    await client.close();
    await server.close();
  }
});
