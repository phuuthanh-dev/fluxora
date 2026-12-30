# Task contract

## Identity
- Task ID: `2026-12-30-connector-verification`
- Base commit: `5073a8d32ac23c368c86dc6b0afb4010a87f426b`
- Working branch: `codex/connector-verification-ux`
- Implementer: Codex
- Reviewer: PR quality gate and owner

## Outcome
Verify the existing Discord, Airtable and Shopify workflows and correct a visually observed narrow-screen connection form overflow.

## Target slice IDs
- `EDITOR-QUALIFICATION-1`
- `APP-EXPANSION-1`

## In scope
- Verify authorized provider operations and existing retry/trigger behavior; preserve test and production data.
- Correct the connection form overflow at narrow widths, without changing credential types or copy.
- Verify in light/dark on desktop/mobile and through focused regression checks.

## Explicitly out of scope
- New apps; Google, Vercel, Supabase; new notification systems; payment changes; independent backups.
- Unapproved provider data access or deletion outside the single authorized Discord test message.

## Acceptance criteria
- [ ] Connection form content fits inside its card on narrow screens.
- [ ] Existing connection creation and selection remain functional.
- [ ] Verification evidence distinguishes real-provider checks from simulated tests.
- [ ] Missing independent accounts or credentials are reported without claiming qualification.

## Required evidence
- `npm run agent:task:check -- .agent/tasks/2026-12-30-connector-verification.md`, focused API and browser tests, visual review, typecheck and CI.
- Compare existing implementation with n8n and provider documentation; avoid redundant features.

## Safety boundaries
- Keep unrelated local changes and all production data; do not expose credentials or secrets.
- Use isolated local test data and the owner's explicitly approved test message only.
