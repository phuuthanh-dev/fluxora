import assert from "node:assert/strict";
import test from "node:test";
import { CredentialProvider } from "@prisma/client";
import { executeDiscordBotMessageOperation, type DiscordMessageOperation } from "./discord-bot-messages";
import { getConnectorExecutor } from "./connector-executors";
import { liveCredentialRequirements } from "./live-readiness";

const token = "synthetic-discord-bot-token";
const channelId = "123456789012345678", messageId = "987654321098765432";
const message = { id: messageId, channel_id: channelId, content: "example", author: { id: "123456789012345679", username: "fixture" }, timestamp: "2026-01-01T00:00:00.000Z" };
const base = { credentialId: "connection", channelId, messageId, content: "hello", emoji: "wave:123456789012345671", limit: 1 };
const credentials = { readForExecution: async (id: string, workspace: string, provider: CredentialProvider) => {
  assert.deepEqual([id, workspace, provider], ["connection", "workspace", CredentialProvider.DISCORD_BOT]);
  return { botToken: token };
} } as never;
const failure = (error: unknown, code: string, retryable: boolean) => {
  assert.equal((error as { code: string }).code, code);
  assert.equal((error as { retryable: boolean }).retryable, retryable);
  assert.ok(!String((error as Error).message).includes(token));
  return true;
};

test("Discord bot message reads are bounded, workspace-scoped and return sanitized output", async () => {
  const list = await executeDiscordBotMessageOperation("list-messages", base, "live", "workspace", credentials, async (url, init) => {
    assert.equal(url, `https://discord.com/api/v10/channels/${channelId}/messages?limit=1`);
    assert.equal(init.method, "GET");
    return Response.json([message]);
  });
  assert.deepEqual(list.output, { operation: "list-messages", messages: [{ id: messageId, channelId, content: "example", author: { id: "123456789012345679", username: "fixture" }, timestamp: message.timestamp }], nextCursor: messageId });
  const result = await executeDiscordBotMessageOperation("get-message", base, "live", "workspace", credentials, async () => Response.json(message));
  assert.equal((result.output as { operation: string; message: { id: string } }).message.id, messageId);
  assert.ok(!JSON.stringify(result).includes(token));
  await assert.rejects(executeDiscordBotMessageOperation("get-message", base, "live", "workspace", credentials, async () => Response.json({ ...message, channel_id: "999" })), (error) => failure(error, "INVALID_PROVIDER_RESPONSE", false));
});

test("Discord bot sends and edits with mentions disabled; wrong receipts are uncertain", async () => {
  for (const op of ["send-message", "edit-message"] as const) {
    const result = await executeDiscordBotMessageOperation(op, base, "live", "workspace", credentials, async (url, init) => {
      assert.equal(init.method, op === "send-message" ? "POST" : "PATCH");
      assert.equal(url, `https://discord.com/api/v10/channels/${channelId}/messages${op === "edit-message" ? `/${messageId}` : ""}`);
      assert.deepEqual(JSON.parse(String(init.body)), { content: "hello", allowed_mentions: { parse: [] } });
      return Response.json(message);
    });
    assert.equal((result.output as { operation: string; message: { id: string } }).message.id, messageId);
    await assert.rejects(executeDiscordBotMessageOperation(op, base, "live", "workspace", credentials, async () => Response.json({ ...message, channel_id: "999" })), (error) => failure(error, "DELIVERY_UNCERTAIN", false));
  }
});

test("Discord bot delete and emoji reaction use exact resource IDs and require 204", async () => {
  for (const op of ["delete-message", "add-reaction"] as const) {
    await executeDiscordBotMessageOperation(op, base, "live", "workspace", credentials, async (url, init) => {
      assert.equal(init.method, op === "delete-message" ? "DELETE" : "PUT");
      assert.equal(url, `https://discord.com/api/v10/channels/${channelId}/messages/${messageId}${op === "add-reaction" ? `/reactions/${encodeURIComponent(base.emoji)}/@me` : ""}`);
      return new Response(null, { status: 204 });
    });
  }
});

test("Discord bot validates input before accessing credentials or outbound requests", async () => {
  const unsafe: Array<[DiscordMessageOperation, Record<string, unknown>]> = [
    ["get-message", { ...base, channelId: "../../test" }],
    ["get-message", { ...base, messageId: "invalid" }],
    ["list-messages", { ...base, limit: 51 }],
    ["list-messages", { ...base, before: "../test" }],
    ["send-message", { ...base, content: " " }],
    ["edit-message", { ...base, content: "a".repeat(2001) }],
    ["add-reaction", { ...base, emoji: "\ud800" }],
    ["add-reaction", { ...base, emoji: ".." }],
  ];
  for (const [op, config] of unsafe) await assert.rejects(executeDiscordBotMessageOperation(op, config, "live", "workspace", {} as never), (error) => failure(error, "INVALID_CONFIGURATION", false));
  const result = await executeDiscordBotMessageOperation("get-message", base, "mock", "workspace", {} as never);
  assert.equal(result.status, "succeeded");
});

test("Discord bot operations are registered and require the separate bot connection", async () => {
  const operations: DiscordMessageOperation[] = ["get-message", "list-messages", "send-message", "edit-message", "delete-message", "add-reaction"];
  for (const op of operations) {
    const type = `action.discord.${op}`;
    const executor = getConnectorExecutor(type);
    assert.ok(executor, type);
    const result = await executor({ config: base, mode: "mock", workspaceId: "workspace", credentials: {} as never } as never);
    assert.equal(result.status, "succeeded");
    const requirements = liveCredentialRequirements({ nodes: [{ id: op, type, position: { x: 0, y: 0 }, config: base }], edges: [] } as never);
    assert.deepEqual(requirements, [{ nodeId: op, provider: CredentialProvider.DISCORD_BOT, credentialId: "connection" }]);
  }
  const existing = liveCredentialRequirements({ nodes: [{ id: "webhook", type: "action.discord.webhook", position: { x: 0, y: 0 }, config: { credentialId: "webhook" } }], edges: [] });
  assert.deepEqual(existing, [{ nodeId: "webhook", provider: CredentialProvider.DISCORD_WEBHOOK, credentialId: "webhook" }]);
});
