import { expect, test } from "@playwright/test";

test("Discord bot selection clears stale resources and displays operation safeguards", async ({ page }) => {
  const server = "123456789012345678", otherServer = "123456789012345679";
  const channel = "223456789012345678", otherChannel = "223456789012345679";
  const graph = { nodes: [
    { id: "manual", type: "trigger.manual", position: { x: 0, y: 0 }, config: {} },
    { id: "list", type: "action.discord.list-messages", position: { x: 300, y: 0 }, config: { credentialId: "bot", guildId: server, channelId: channel, limit: 20, before: "323456789012345678" } },
    { id: "edit", type: "action.discord.edit-message", position: { x: 600, y: 0 }, config: { credentialId: "bot", guildId: server, channelId: channel, messageId: "323456789012345678", content: "Updated" } },
    { id: "delete", type: "action.discord.delete-message", position: { x: 900, y: 0 }, config: { credentialId: "bot", guildId: server, channelId: channel, messageId: "323456789012345678" } },
  ], edges: [] };
  const workflow = { id: "discord-ops", workspaceId: "workspace", name: "Discord operations", description: null, isActive: false, draft: { id: "draft", version: 1, graph }, published: null };
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const send = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (url.pathname.endsWith("/auth/me")) return send({ user: { id: "owner", name: "Owner", email: "owner@example.test" } });
    if (url.pathname.endsWith("/workspaces")) return send({ workspaces: [{ id: "workspace", name: "Workspace", slug: "workspace", role: "OWNER" }] });
    if (url.pathname.endsWith("/credentials")) return send({ credentials: [{ id: "bot", provider: "DISCORD_BOT", label: "Bot" }] });
    if (url.pathname.endsWith("/discord/servers")) return send({ guilds: [{ id: server, name: "First server" }, { id: otherServer, name: "Second server" }], nextCursor: null });
    if (url.pathname.endsWith("/discord/channels")) return send({ channels: url.searchParams.get("server") === server ? [{ id: channel, name: "first-channel" }] : [{ id: otherChannel, name: "second-channel" }], hasMore: false });
    if (url.pathname.endsWith("/workflows/discord-ops")) return send({ workflow });
    return route.continue();
  });
  await page.goto("/editor?workflow=discord-ops");
  await page.getByTestId("rf__node-list").click();
  const serverPicker = page.getByRole("group", { name: "Server" });
  const channelPicker = page.getByRole("group", { name: "Channel" });
  await expect(channelPicker.getByRole("combobox")).toHaveValue(channel);
  await expect(page.getByText("Message content may be unavailable if the bot lacks the required access.")).toBeVisible();
  await expect(page.getByText("Shows issues updated in the last 90 days", { exact: false })).toHaveCount(0);
  await serverPicker.getByRole("combobox").selectOption(otherServer);
  await expect(channelPicker.getByRole("combobox")).toHaveValue("");
  await expect(page.getByLabel("Before (optional)")).toHaveValue("");
  await expect(channelPicker.getByRole("option", { name: "second-channel" })).toHaveAttribute("value", otherChannel);
  await page.getByTestId("rf__node-edit").click();
  await expect(page.getByText("Only messages sent by the bot can be edited.")).toBeVisible();
  await page.getByTestId("rf__node-delete").click();
  await expect(page.getByText("Deleting a message cannot be undone.")).toBeVisible();
});
