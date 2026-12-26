import { discordBotRequest, isDiscordSnowflake, validDiscordBotToken } from "./discord-bot-api";
import { NodeFailure } from "./node-failure";

type Transport = (url: string, init: RequestInit) => Promise<Response>;
const invalid = () => new NodeFailure("INVALID_CONFIGURATION", "Enter a valid value.", false);
const invalidResponse = () => new NodeFailure("INVALID_PROVIDER_RESPONSE", "An unexpected error occurred.", false);
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function normalize(value: unknown) {
  const item = record(value);
  if (!item || !isDiscordSnowflake(item.id) || typeof item.name !== "string" || !item.name.trim() || item.name.length > 100) throw invalidResponse();
  return { id: item.id, name: item.name };
}

export async function listDiscordGuilds(token: unknown, after?: string, transport?: Transport) {
  if (!validDiscordBotToken(token) || (after && !isDiscordSnowflake(after))) throw invalid();
  const query = new URLSearchParams({ limit: "100", ...(after ? { after } : {}) });
  const result = await discordBotRequest(token, `/users/@me/guilds?${query}`, {}, transport);
  if (!Array.isArray(result) || result.length > 100) throw invalidResponse();
  const guilds = result.map(normalize);
  return { guilds, nextCursor: guilds.length === 100 ? guilds.at(-1)?.id ?? null : null };
}

export async function listDiscordChannels(token: unknown, guildId: string, query = "", transport?: Transport) {
  if (!validDiscordBotToken(token) || !isDiscordSnowflake(guildId) || typeof query !== "string" || query.length > 100) throw invalid();
  const result = await discordBotRequest(token, `/guilds/${guildId}/channels`, {}, transport);
  if (!Array.isArray(result) || result.length > 500) throw invalidResponse();
  const needle = query.trim().toLowerCase();
  const channels = result.filter((value) => record(value)?.type === 0 || record(value)?.type === 5).map(normalize).filter((item) => item.name.toLowerCase().includes(needle));
  return { channels: channels.slice(0, 100), hasMore: channels.length > 100 };
}
