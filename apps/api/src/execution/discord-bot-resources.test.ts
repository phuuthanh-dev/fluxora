import assert from "node:assert/strict";
import test from "node:test";
import { listDiscordChannels, listDiscordGuilds } from "./discord-bot-resources";

const token = "synthetic-discord-bot-token", guild = "123456789012345678";

test("Discord server and channel discovery is bounded and returns only usable channel types", async () => {
  const servers = await listDiscordGuilds(token, undefined, async (url) => {
    assert.equal(url, "https://discord.com/api/v10/users/@me/guilds?limit=100");
    return Response.json([{ id: guild, name: "Sample server" }]);
  });
  assert.deepEqual(servers, { guilds: [{ id: guild, name: "Sample server" }], nextCursor: null });
  const channels = await listDiscordChannels(token, guild, "gen", async (url) => {
    assert.equal(url, `https://discord.com/api/v10/guilds/${guild}/channels`);
    return Response.json([{ id: "123", name: "general", type: 0 }, { id: "124", name: "general voice", type: 2 }, { id: "125", name: "news", type: 5 }]);
  });
  assert.deepEqual(channels, { channels: [{ id: "123", name: "general" }], hasMore: false });
});

test("Discord resource discovery rejects invalid IDs and credential echoes", async () => {
  let calls = 0;
  await assert.rejects(listDiscordChannels(token, "../other", "", async () => { calls++; return Response.json([]); }));
  assert.equal(calls, 0);
  await assert.rejects(listDiscordGuilds(token, undefined, async () => Response.json([{ id: guild, name: token }])));
  await assert.rejects(listDiscordChannels(token, guild, "", async () => Response.json([{ id: "broken", name: "name", type: 0 }])));
});

test("Discord server discovery preserves its bounded continuation cursor", async () => {
  const records = Array.from({ length: 100 }, (_, index) => ({ id: String(100 + index), name: `server ${index}` }));
  const result = await listDiscordGuilds(token, "99", async (url) => {
    assert.equal(url, "https://discord.com/api/v10/users/@me/guilds?limit=100&after=99");
    return Response.json(records);
  });
  assert.equal(result.guilds.length, 100);
  assert.equal(result.nextCursor, "199");
});
