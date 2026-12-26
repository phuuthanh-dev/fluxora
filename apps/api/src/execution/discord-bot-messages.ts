import { CredentialProvider } from "@prisma/client";
import { nodeConfigIssues } from "@workflow/contracts";
import type { CredentialService } from "../credentials/credential.service";
import { discordBotRequest, isDiscordSnowflake as snowflake, validDiscordBotToken } from "./discord-bot-api";
import { NodeFailure } from "./node-failure";
import { uncertainDelivery } from "./provider-request-policy";

export type DiscordMessageOperation = "get-message" | "list-messages" | "send-message" | "edit-message" | "delete-message" | "add-reaction";
type Transport = (url: string, init: RequestInit) => Promise<Response>;
const invalid = () => new NodeFailure("INVALID_CONFIGURATION", "Enter a valid value.", false);
const invalidResponse = () => new NodeFailure("INVALID_PROVIDER_RESPONSE", "An unexpected error occurred.", false);
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function normalizeMessage(value: unknown, channelId: string, expectedId?: string) {
  const item = record(value), author = record(item?.author);
  if (!item || !snowflake(item.id) || item.channel_id !== channelId || (expectedId && item.id !== expectedId)
    || typeof item.content !== "string" || item.content.length > 4000
    || !author || !snowflake(author.id) || typeof author.username !== "string" || author.username.length > 128
    || typeof item.timestamp !== "string" || item.timestamp.length > 64) throw invalidResponse();
  return { id: item.id, channelId, content: item.content, author: { id: author.id, username: author.username }, timestamp: item.timestamp };
}

/** Performs one bounded message operation against the selected workspace-owned bot. */
export async function executeDiscordBotMessageOperation(
  operation: DiscordMessageOperation,
  config: Record<string, unknown>,
  mode: "mock" | "live",
  workspaceId: string,
  credentials: CredentialService,
  transport?: Transport,
) {
  const issue = nodeConfigIssues(`action.discord.${operation}`, config, "resolved")[0];
  if (issue) throw new NodeFailure("INVALID_CONFIGURATION", issue.message, false);
  const channelId = config.channelId;
  if (!snowflake(channelId)) throw invalid();
  const needsMessageId = operation !== "list-messages" && operation !== "send-message";
  const messageId = config.messageId;
  if (needsMessageId && !snowflake(messageId)) throw invalid();
  const content = config.content;
  if ((operation === "send-message" || operation === "edit-message") && (typeof content !== "string" || !content.trim() || content.length > 2000)) throw invalid();
  const limit = config.limit === undefined ? 20 : config.limit;
  const before = config.before;
  if (operation === "list-messages" && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50 || (before !== undefined && before !== "" && !snowflake(before)))) throw invalid();
  let emoji = "";
  if (operation === "add-reaction") {
    if (typeof config.emoji !== "string" || !config.emoji.trim() || config.emoji.length > 128 || /[\u0000-\u001f\u007f./\\%]/.test(config.emoji)) throw invalid();
    try { emoji = encodeURIComponent(config.emoji.trim()); } catch { throw invalid(); }
  }
  const sample = { id: needsMessageId ? String(messageId) : "123456789012345678", channelId, content: typeof content === "string" ? content : "Sample message", author: { id: "123456789012345679", username: "sample" }, timestamp: "2026-01-01T00:00:00.000Z" };
  const success = (output: Record<string, unknown>) => ({ status: "succeeded" as const, route: "success" as const, output: { operation, ...output } });
  if (mode === "mock") {
    if (operation === "list-messages") return success({ messages: [sample], nextCursor: null });
    if (operation === "delete-message" || operation === "add-reaction") return success({ channelId, messageId, completed: true });
    return success({ message: sample });
  }
  const credentialId = typeof config.credentialId === "string" ? config.credentialId : "";
  if (!credentialId) throw new NodeFailure("CREDENTIAL_REQUIRED", "Enter a valid value.", false);
  const credential = await credentials.readForExecution(credentialId, workspaceId, CredentialProvider.DISCORD_BOT);
  const token = credential.botToken;
  if (!validDiscordBotToken(token)) throw new NodeFailure("CREDENTIAL_INVALID", "Enter a valid value.", false);
  const base = `/channels/${channelId}/messages`;
  if (operation === "list-messages") {
    const query = new URLSearchParams({ limit: String(limit), ...(before ? { before: String(before) } : {}) });
    const raw = await discordBotRequest(token, `${base}?${query}`, {}, transport);
    if (!Array.isArray(raw) || raw.length > Number(limit)) throw invalidResponse();
    const messages = raw.map((item) => normalizeMessage(item, channelId));
    return success({ messages, nextCursor: messages.length === limit ? messages.at(-1)?.id ?? null : null });
  }
  if (operation === "get-message") return success({ message: normalizeMessage(await discordBotRequest(token, `${base}/${messageId}`, {}, transport), channelId, String(messageId)) });
  if (operation === "delete-message" || operation === "add-reaction") {
    const path = operation === "delete-message" ? `${base}/${messageId}` : `${base}/${messageId}/reactions/${emoji}/@me`;
    await discordBotRequest(token, path, { method: operation === "delete-message" ? "DELETE" : "PUT", expectEmpty: true }, transport);
    return success({ channelId, messageId, completed: true });
  }
  const path = operation === "send-message" ? base : `${base}/${messageId}`;
  const raw = await discordBotRequest(token, path, { method: operation === "send-message" ? "POST" : "PATCH", body: { content, allowed_mentions: { parse: [] } } }, transport);
  try { return success({ message: normalizeMessage(raw, channelId, operation === "edit-message" ? String(messageId) : undefined) }); }
  catch { throw uncertainDelivery("Discord"); }
}
