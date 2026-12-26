import assert from "node:assert/strict";
import test from "node:test";
import { discordBotRequest, validDiscordBotToken } from "./discord-bot-api";

const token = "synthetic-discord-bot-token";
const failure = (error: unknown, code: string, retryable: boolean) => {
  assert.ok(error && typeof error === "object");
  assert.equal((error as { code: string }).code, code);
  assert.equal((error as { retryable: boolean }).retryable, retryable);
  assert.ok(!String((error as Error).message).includes(token));
  return true;
};

test("Discord bot requests use the fixed official origin and authorization header", async () => {
  const value = await discordBotRequest(token, "/channels/123/messages?limit=2", {}, async (url, init) => {
    assert.equal(url, "https://discord.com/api/v10/channels/123/messages?limit=2");
    assert.equal((init.headers as Record<string, string>).Authorization, `Bot ${token}`);
    return Response.json([{ id: "123" }]);
  });
  assert.deepEqual(value, [{ id: "123" }]);
  for (const path of ["//evil.example/x", "/../../evil", "/x\\evil", "/x\nHeader: y", "/x#fragment"]) {
    await assert.rejects(discordBotRequest(token, path, {}, async () => { throw new Error("must not send"); }));
  }
  assert.equal(validDiscordBotToken("short"), false);
  assert.equal(validDiscordBotToken(`${token}\nInjected`), false);
});

test("Discord bot writes never retry ambiguous network failures, 429s or malformed receipts", async () => {
  for (const transport of [
    async () => { throw new Error(token); },
    async () => new Response("", { status: 429 }),
    async () => new Response("invalid", { status: 200 }),
    async () => Response.json({ id: token }),
  ]) await assert.rejects(discordBotRequest(token, "/channels/123/messages", { method: "POST", body: { content: "sample" } }, transport), (error) => failure(error, "DELIVERY_UNCERTAIN", false));
});

test("Discord bot requires a 204 acknowledgement for empty writes and sanitizes reads", async () => {
  assert.equal(await discordBotRequest(token, "/channels/123/messages/456", { method: "DELETE", expectEmpty: true }, async () => new Response(null, { status: 204 })), undefined);
  await assert.rejects(discordBotRequest(token, "/channels/123/messages/456", { method: "DELETE", expectEmpty: true }, async () => Response.json({})), (error) => failure(error, "DELIVERY_UNCERTAIN", false));
  await assert.rejects(discordBotRequest(token, "/channels/123/messages/456", {}, async () => Response.json({ content: token })), (error) => failure(error, "INVALID_RESPONSE", false));
});
