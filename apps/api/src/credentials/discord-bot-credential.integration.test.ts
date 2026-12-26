import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { CredentialProvider, PrismaClient } from "@prisma/client";
import { WorkspaceService } from "../workspaces/workspace.service";
import { CredentialService } from "./credential.service";
import { CredentialVaultService } from "./credential-vault.service";

test("Discord bot credential stays encrypted and isolated to its workspace", { skip: process.env.FLUXORA_CREDENTIAL_INTEGRATION !== "1" }, async () => {
  const database = new URL(process.env.DATABASE_URL ?? "");
  if (!["localhost", "127.0.0.1"].includes(database.hostname) || !/^\/fluxora_[a-z0-9_]*test[a-z0-9_]*$/.test(database.pathname)) throw new Error("Credential integration requires a disposable local test database.");
  const prisma = new PrismaClient();
  const suffix = randomUUID(), ownerId = `discord-owner-${suffix}`, otherId = `discord-other-${suffix}`, workspaceId = `discord-ws-${suffix}`, otherWorkspaceId = `discord-other-ws-${suffix}`;
  const syntheticToken = `synthetic-discord-token-${suffix}`;
  const credentials = new CredentialService(prisma as never, new WorkspaceService(prisma as never), new CredentialVaultService());
  try {
    await prisma.user.createMany({ data: [{ id: ownerId, email: `owner-${suffix}@example.test` }, { id: otherId, email: `other-${suffix}@example.test` }] });
    await prisma.workspace.create({ data: { id: workspaceId, name: "Synthetic", slug: `discord-${suffix}`, ownerId, members: { create: { userId: ownerId, role: "OWNER" } } } });
    await prisma.workspace.create({ data: { id: otherWorkspaceId, name: "Synthetic other", slug: `discord-other-${suffix}`, ownerId: otherId, members: { create: { userId: otherId, role: "OWNER" } } } });
    const summary = await credentials.create(workspaceId, ownerId, { provider: "DISCORD_BOT", label: "Synthetic", data: { botToken: syntheticToken } });
    const stored = await prisma.credential.findUniqueOrThrow({ where: { id: summary.id } });
    assert.ok(!stored.encryptedData.includes(syntheticToken));
    assert.ok(!JSON.stringify(summary).includes(syntheticToken));
    assert.deepEqual(await credentials.readForExecution(summary.id, workspaceId, CredentialProvider.DISCORD_BOT), { botToken: syntheticToken });
    await assert.rejects(credentials.readForExecution(summary.id, otherWorkspaceId, CredentialProvider.DISCORD_BOT));
    await assert.rejects(credentials.list(workspaceId, otherId));
    const audit = await prisma.auditLog.findMany({ where: { workspaceId } });
    assert.ok(!JSON.stringify(audit).includes(syntheticToken));
  } finally {
    await prisma.auditLog.deleteMany({ where: { workspaceId: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.credential.deleteMany({ where: { workspaceId: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.workspace.deleteMany({ where: { id: { in: [workspaceId, otherWorkspaceId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
    await prisma.$disconnect();
  }
});
