# Task contract

## Identity
- Task ID: `2026-12-26-discord-bot`
- Base commit: `bc8b0ee02c0724a1d35fbf1471cae0a8114d2f13`
- Working branch: `codex/discord-bot-messages`
- Implementer: Codex
- Reviewer: PR quality gate and owner

## Outcome
Extend Discord with workspace-owned bot credentials and bounded channel message operations, preserving existing webhook workflows.

## Target slice IDs
- `APP-EXPANSION-1`

## In scope
- Reuse the existing Discord app, encrypted credentials and workflow executor architecture.
- Bounded message retrieval and selected message-management actions following official Discord and n8n documentation.
- Relevant credential and editor UX with owner-approved user-visible text.
- Focused tests, visual inspection and final verification.

## Explicitly out of scope
- Discord Gateway listeners, moderation and role management, unrelated apps and payment changes.
- Unapproved text, access to non-test channels and real provider writes without explicit authorization.

## Acceptance criteria
- [ ] Bot tokens stay workspace-owned, encrypted, server-side and redacted; existing webhooks remain compatible.
- [ ] Inputs, pagination, permissions, output bounds and write failure behavior are validated.
- [ ] Bot message operations match their documented scope and mocked tests cover safety boundaries.
- [ ] UI is inspected directly on desktop/mobile in light/dark and product copy is approved.
- [ ] Real provider validation, if available, is limited to the explicitly approved test resources.

## Required evidence
- Official Discord and n8n documentation; targeted unit and integration coverage; typecheck, relevant browser checks and final quality gate.
- `npm run agent:task:check -- .agent/tasks/2026-12-26-discord-bot.md` and codegraph generation if imports change.

## Safety boundaries
- Preserve unrelated user changes, credentials, workflows, production payments and user data.
- Do not request or reveal secrets in chat. Real external writes require explicit authorization.
- Avoid retrying ambiguous writes and keep active webhook behavior unchanged.
