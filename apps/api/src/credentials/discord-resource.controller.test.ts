import assert from "node:assert/strict";
import test from "node:test";
import { DiscordResourceController } from "./discord-resource.controller";

test("Discord discovery requires workspace ownership and an owned Discord bot connection", async () => {
  const calls: string[] = [];
  const credentials = { requireOwner: async (workspaceId: string, userId: string) => { calls.push(`owner:${workspaceId}:${userId}`); }, readForExecution: async (_id: string, workspaceId: string, provider: string) => { calls.push(`credential:${workspaceId}:${provider}`); return { botToken: "synthetic" }; } };
  const controller = new DiscordResourceController(credentials as never);
  (controller as unknown as { listGuilds: unknown }).listGuilds = async () => ({ guilds: [{ id: "123", name: "Example" }], nextCursor: null });
  const result = await controller.servers("ws", "cred", { currentUser: { id: "owner" } } as never);
  assert.deepEqual(calls, ["owner:ws:owner", "credential:ws:DISCORD_BOT"]);
  assert.deepEqual(result, { guilds: [{ id: "123", name: "Example" }], nextCursor: null });
});

test("Discord discovery stops before reading a credential when workspace ownership fails", async () => {
  let reads = 0;
  const credentials = { requireOwner: async () => { throw new Error("not owner"); }, readForExecution: async () => { reads++; return {}; } };
  const controller = new DiscordResourceController(credentials as never);
  await assert.rejects(controller.channels("ws", "cred", { currentUser: { id: "other" } } as never, "123"), /not owner/);
  assert.equal(reads, 0);
});
