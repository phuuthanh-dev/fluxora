# Task contract

## Identity

- Task ID: `2026-12-26-remove-retired-checkout`
- Base commit: `fed7cd56351562ddee78bf45ff07c45b01c2e109`
- Working branch: `codex/remove-retired-checkout`
- Implementer: Codex
- Reviewer: PR quality gate and owner

## Outcome

Remove the retired card checkout and retain payOS and PayPal as the supported payment methods.

## Target slice IDs

- `PLAN-USAGE-1`

## In scope

- Remove the retired provider's active checkout, webhook, reconciliation, UI option, configuration and obsolete provider-specific tests and notes.
- Preserve historical records and immutable applied migrations. Reject retired payment orders safely instead of routing them to an active provider.
- Verify payOS and PayPal regressions, migration compatibility and affected UI behavior.

## Explicitly out of scope

- Removing customer payment records, refunding transactions, provider account changes and unrelated integrations.

## Acceptance criteria

- Only payOS and PayPal checkout are accepted; retired order states are safe and never mistaken for an active provider.
- Existing checkout, entitlement settlement, refunds and support review behavior are retained for both supported providers.
- Applied migration history and historical financial records remain intact; payment tests and typecheck pass.

## Required evidence

- Focused billing unit and isolated database tests, UI regression, migration validation, codegraph check and final diff audit.

## Safety boundaries

- Preserve unrelated local edits, secrets, real customer data and previously applied migrations.
- No real payment or external provider configuration change during testing.
