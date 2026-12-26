import type { WorkflowNodeType } from "./index";
import type { NodeConfigurationField } from "./node-configuration-fields";

function discordBotFields(operation: "get-message" | "list-messages" | "send-message" | "edit-message" | "delete-message" | "add-reaction"): NodeConfigurationField[] {
  const fields: NodeConfigurationField[] = [
    { kind: "credential", key: "credentialId", label: "Discord bot", providers: ["DISCORD_BOT"] },
    { kind: "resource", key: "guildId", label: "Server", resource: "discord-server", credentialKey: "credentialId", placeholder: "Search servers" },
    { kind: "resource", key: "channelId", label: "Channel", resource: "discord-channel", credentialKey: "credentialId", dependencyKey: "guildId", placeholder: "Search channels" },
  ];
  if (!["list-messages", "send-message"].includes(operation)) fields.push({ kind: "text", key: "messageId", label: "Message" });
  if (["send-message", "edit-message"].includes(operation)) fields.push({ kind: "textarea", key: "content", label: "Content" });
  if (operation === "add-reaction") fields.push({ kind: "text", key: "emoji", label: "Emoji" });
  if (operation === "list-messages") fields.push({ kind: "number", key: "limit", label: "Limit", fallbackValue: 20 }, { kind: "text", key: "before", label: "Before (optional)" });
  return fields;
}

/** Inspector descriptors only; backend validation remains authoritative. */
export const communicationNodeFields = {
  "trigger.slack.event": (): NodeConfigurationField[] => [
    { kind: "credential", key: "credentialId", label: "Slack connection", providers: ["SLACK_OAUTH"] },
    { kind: "select", key: "event", label: "Event", options: [{ value: "app_mention", label: "Bot / app mentioned" }, { value: "message", label: "New channel message" }] },
    { kind: "resource", key: "channel", label: "Channel", resource: "slack-channel", credentialKey: "credentialId", placeholder: "Search joined channels" },
  ],
  "action.slack.message": (): NodeConfigurationField[] => [
    { kind: "credential", key: "credentialId", label: "Slack connection", providers: ["SLACK_OAUTH"] },
    { kind: "resource", key: "channel", label: "Channel", resource: "slack-channel", credentialKey: "credentialId", placeholder: "Search joined channels" },
    { kind: "textarea", key: "message", label: "Message" },
    { kind: "text", key: "threadTs", label: "Reply to message timestamp (optional)" },
  ],
  "action.slack.update-message": (): NodeConfigurationField[] => [
    { kind: "credential", key: "credentialId", label: "Slack connection", providers: ["SLACK_OAUTH"] },
    { kind: "resource", key: "channel", label: "Channel", resource: "slack-channel", credentialKey: "credentialId", placeholder: "Search joined channels" },
    { kind: "text", key: "messageId", label: "Message timestamp" },
    { kind: "textarea", key: "message", label: "Updated message" },
  ],
  "trigger.telegram.update": (): NodeConfigurationField[] => [
      { kind: "select", key: "event", label: "Event", options: [{ value: "message", label: "Message" }, { value: "channel_post", label: "Channel post" }, { value: "callback_query", label: "Button callback" }, { value: "all", label: "All supported updates" }] },
      { kind: "select", key: "chatMode", label: "Allowed chats", options: [{ value: "allowlist", label: "Only listed chat IDs" }, { value: "all", label: "All chats that reach this bot" }] },
      { kind: "text", key: "allowedChatIds", label: "Allowed chat IDs (comma-separated)", visibleWhen: { key: "chatMode", equals: "allowlist" } },
    ],
  "action.google-chat.webhook": (): NodeConfigurationField[] => [
      { kind: "credential", key: "credentialId", label: "Google Chat credential", providers: ["GOOGLE_CHAT_WEBHOOK"] },
      { kind: "textarea", key: "message", label: "Message template" },
    ],
  "action.slack.webhook": (): NodeConfigurationField[] => [
      { kind: "credential", key: "credentialId", label: "Slack connection", providers: ["SLACK_WEBHOOK"] },
      { kind: "textarea", key: "message", label: "Message" },
    ],
  "action.discord.webhook": (): NodeConfigurationField[] => [
      { kind: "credential", key: "credentialId", label: "Discord credential", providers: ["DISCORD_WEBHOOK"] },
      { kind: "textarea", key: "content", label: "Message content" },
      { kind: "text", key: "username", label: "Username (optional)" },
      { kind: "text", key: "avatarUrl", label: "Avatar URL (optional)" },
      { kind: "textarea", key: "embeds", label: "Embeds JSON (optional)" },
      { kind: "textarea", key: "allowedMentions", label: "Allowed mentions JSON (optional)" },
    ],
  "action.discord.get-message": () => discordBotFields("get-message"),
  "action.discord.list-messages": () => discordBotFields("list-messages"),
  "action.discord.send-message": () => discordBotFields("send-message"),
  "action.discord.edit-message": () => discordBotFields("edit-message"),
  "action.discord.delete-message": () => discordBotFields("delete-message"),
  "action.discord.add-reaction": () => discordBotFields("add-reaction"),
  "action.email": (): NodeConfigurationField[] => [
      { kind: "credential", key: "credentialId", label: "SMTP credential", providers: ["SMTP"] },
      { kind: "text", key: "to", label: "To (comma-separated)" },
      { kind: "text", key: "cc", label: "Cc (optional, comma-separated)" },
      { kind: "text", key: "bcc", label: "Bcc (optional, comma-separated)" },
      { kind: "text", key: "subject", label: "Subject" },
      { kind: "select", key: "bodyFormat", label: "Body format", options: [
        { value: "text", label: "Plain text" },
        { value: "html", label: "HTML" },
      ] },
      { kind: "textarea", key: "body", label: "Message" },
      { kind: "text", key: "replyTo", label: "Reply-to (optional)" },
    ],
  "action.google-chat.oauth": (): NodeConfigurationField[] => [
      { kind: "credential", key: "credentialId", label: "Google Chat credential", providers: ["GOOGLE_CHAT_OAUTH"] },
      { kind: "resource", key: "space", label: "Space", resource: "google-chat-space", credentialKey: "credentialId", placeholder: "Search spaces" },
      { kind: "textarea", key: "message", label: "Message template" },
    ],
  "action.google-chat.reply": (): NodeConfigurationField[] => [
      { kind: "credential", key: "credentialId", label: "Google Chat credential", providers: ["GOOGLE_CHAT_OAUTH"] },
      { kind: "resource", key: "space", label: "Space", resource: "google-chat-space", credentialKey: "credentialId", placeholder: "Search spaces" },
      { kind: "text", key: "threadName", label: "Thread resource name" },
      { kind: "textarea", key: "message", label: "Message template" },
    ],
  "action.google-chat.edit-message": (): NodeConfigurationField[] => [
      { kind: "credential", key: "credentialId", label: "Google Chat credential", providers: ["GOOGLE_CHAT_OAUTH"] },
      { kind: "resource", key: "space", label: "Space", resource: "google-chat-space", credentialKey: "credentialId", placeholder: "Search spaces" },
      { kind: "text", key: "messageName", label: "Message resource name or expression" },
      { kind: "textarea", key: "message", label: "New message text" },
    ],
} satisfies Partial<Record<WorkflowNodeType, () => NodeConfigurationField[]>>;
