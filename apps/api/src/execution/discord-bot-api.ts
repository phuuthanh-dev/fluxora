import { NodeFailure } from "./node-failure";
import { fetchSafeOutboundWrite, wasOutboundRedirected } from "./outbound-url-policy";
import { assertNoCredentialInProviderValue } from "./provider-credential-safety";
import { readProviderJson, requireProviderSuccess, uncertainDelivery } from "./provider-request-policy";

type Transport = (url: string, init: RequestInit) => Promise<Response>;

/** Tokens are opaque; only reject values unsafe or impossible in an HTTP header. */
export function validDiscordBotToken(value: unknown): value is string {
  return typeof value === "string" && value.length >= 20 && value.length <= 512 && /^[\x21-\x7e]+$/.test(value);
}

export function isDiscordSnowflake(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n;
}

/** Fixed-origin requests only. A failed or malformed write is never silently retried. */
export async function discordBotRequest(
  token: string,
  path: string,
  options: { method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE"; body?: unknown; expectEmpty?: boolean } = {},
  transport: Transport = fetchSafeOutboundWrite,
): Promise<unknown> {
  if (!validDiscordBotToken(token)) throw new NodeFailure("CREDENTIAL_INVALID", "Enter a valid value.", false);
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || /[\r\n#]/.test(path)) throw new NodeFailure("INVALID_CONFIGURATION", "Enter a valid value.", false);
  const url = new URL(`/api/v10${path}`, "https://discord.com");
  if (url.origin !== "https://discord.com" || !url.pathname.startsWith("/api/v10/")) throw new NodeFailure("INVALID_CONFIGURATION", "Enter a valid value.", false);
  const method = options.method ?? "GET";
  const write = method !== "GET";
  let response: Response;
  try {
    response = await transport(url.toString(), {
      method,
      headers: { Authorization: `Bot ${token}`, ...(options.body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    if (write) throw uncertainDelivery("Discord");
    throw new NodeFailure("NETWORK_ERROR", "An unexpected error occurred.", true);
  }
  if (wasOutboundRedirected(response)) {
    await response.body?.cancel().catch(() => undefined);
    if (write) throw uncertainDelivery("Discord");
    throw new NodeFailure("INVALID_PROVIDER_RESPONSE", "An unexpected error occurred.", false);
  }
  if (write && response.status === 429) {
    await response.body?.cancel().catch(() => undefined);
    throw uncertainDelivery("Discord", response.status);
  }
  await requireProviderSuccess(response, "Discord", write);
  if (options.expectEmpty) {
    if (response.status !== 204) { await response.body?.cancel().catch(() => undefined); throw uncertainDelivery("Discord"); }
    return undefined;
  }
  const value = await readProviderJson(response, "Discord", write, 200_000);
  try { assertNoCredentialInProviderValue(value, token); } catch (error) { if (write) throw uncertainDelivery("Discord"); throw error; }
  return value;
}
