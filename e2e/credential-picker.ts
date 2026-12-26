import { expect, type Page } from "@playwright/test";

export async function selectProvider(page: Page, label: string) {
  const picker = page.locator(".credential-provider-picker");
  const details = picker.locator("details");
  await expect(details).toBeVisible();
  if ((await details.getAttribute("open")) === null) await details.locator("summary").click();
  const grouped: Record<string, { app: string; method: string }> = {
    "Discord webhook": { app: "Discord", method: "DISCORD_WEBHOOK" },
    "Discord bot": { app: "Discord", method: "DISCORD_BOT" },
    "Google Chat webhook": { app: "Google Chat", method: "GOOGLE_CHAT_WEBHOOK" },
    "Google Chat OAuth": { app: "Google Chat", method: "GOOGLE_CHAT_OAUTH" },
    "Slack webhook": { app: "Slack", method: "SLACK_WEBHOOK" },
    "Slack workspace": { app: "Slack", method: "SLACK_OAUTH" },
  };
  const match = grouped[label];
  await picker.getByRole("button", { name: match?.app ?? label, exact: true }).click();
  if (match) await page.getByLabel(`${match.app} connection type`).selectOption(match.method);
}
