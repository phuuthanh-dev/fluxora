# Payment operations and historical rollout notes

## Current production snapshot — 2026-11-17

PayOS and PayPal are enabled. One owner-authorized PayPal Starter renewal was matched to a completed provider capture and a 30-day entitlement extension. This is a point-in-time qualification, not proof of every payment or refund scenario. The dated rollout notes below describe earlier states and do not override this snapshot.

### Manual PayPal reconciliation

The owner selected manual review for an abandoned or uncertain checkout; there is no self-service PayPal cancellation button. Match the workspace's existing order to the PayPal order using the stored provider identifier, amount and currency in a restricted operator session. Never copy credentials, checkout URLs or webhook payloads into support tickets or logs.

- `PAYER_ACTION_REQUIRED` or `CREATED` without a capture is not proof that the provider checkout has been cancelled or can no longer be approved. Keep the local order pending and do not open another checkout merely because the buyer returned to Fluxora.
- `APPROVED` is not a completed payment. The existing webhook can automatically initiate capture after approval; the owner's Check status action can do the same, so use that action only when the buyer intends to complete the payment. A completed, matching capture is required before applying a plan.
- If the provider reports a completed capture but Fluxora has not settled it, compare the exact order, amount, currency and refund state, then use the existing verified reconciliation path. Repeated delivery must not extend a plan twice.
- A refund, uncertain provider response, or possible duplicate requires Support/engineering review. A PayPal 404, browser return or elapsed time alone does not establish that a checkout was unpaid or can no longer be approved. Do not issue a replacement until the original and potential late events are resolved.

For a reviewed, unusable PayPal checkout, compare the exact stored order with the correct merchant account, prior provider state, transaction activity and webhook events. Confirm that no payment was captured and that the old checkout cannot still be used; otherwise retain the pending order for further review. After that review, an operator with API-host access can call the internal `BillingService.closeReviewedPayPalOrder` method with the local order ID, the exact PayPal order ID and the configured platform administrator's user ID. There is no customer-facing cancellation endpoint. The operation checks the still-pending order and absence of a recorded capture/refund, locks the workspace, closes only the matching local order and records an audit entry atomically. It does not cancel an order at PayPal or prove the result of the operator's review. Late approval or capture notifications for a closed order are rejected for support review rather than granting access automatically; inspect provider activity if one occurs.

A verified payOS payment arriving after its local order was marked cancelled or expired also requires operator review and does not automatically grant another term. Compare the exact provider order, amount, payment and any replacement order before resolving it. Closing an unpaid payOS order and settling a payment both take the workspace lock so concurrent processing cannot silently overwrite a completed settlement. This does not automatically refund a late payment.

PayPal's [void-authorization operation](https://developer.paypal.com/checkout/void-authorized-payment/) applies to an uncaptured authorization and is not a generic cancellation endpoint for a checkout awaiting payer action. Check the provider's [order status](https://developer.paypal.com/sdk/orders/v2/definitions/order/) before choosing an action.

## Historical payOS preparation

A dedicated Fluxora payOS channel has been created. The existing Pet Love channel is independent. Checkout remains disabled by default (`PAYOS_CHECKOUT_ENABLED=false`): proposed plan quotas are not enforced and this integration has not been qualified with a real payment. Do not advertise or enable paid plans until the items below are complete.

The API prepares a fixed-price order on the server for the authenticated workspace owner, reserves an order before contacting payOS, and uses the official SDK without create retries. An uncertain create remains in REVIEW and requires reconciliation rather than issuing a second link. A signed webhook is checked against the stored order and payOS's authoritative payment status before recording a payment. Workspace locking and an order state check prevent duplicate delivery from adding paid time twice. The initial implementation granted 30 days with manual renewal and blocked tier changes; the upgrade policy below replaces that restriction. Refunds, disputes, incomplete payments, abandoned links and ambiguous create failures require operator reconciliation; there is no automatic refund or recurring charge. Do not infer payment from the browser return URL. Never log provider credentials, full webhook data or checkout URLs.

Configuration is server-side: `PAYOS_CLIENT_ID`, `PAYOS_API_KEY`, and `PAYOS_CHECKSUM_KEY` from the **Fluxora** channel and `WEB_ORIGIN`. The endpoint is `/api/v1/billing/payos/webhook`. Leave secrets out of git, chat, screenshots and logs. Do not configure the provider webhook or turn on checkout on production until the endpoint is deployed and verified.

Before accepting payments:

- Specify and implement the promised plan entitlements and limits, billing/expiry/renewal, customer-facing terms, refund and support procedures. Current metering is incomplete for existing periods and cannot be used for charging.
- Review provider signature verification, concurrent checkout, duplicate/partial payments, cancelled/expired links, delayed webhooks, reconciliation and durable recovery. Qualify real payOS behavior, including the webhook registration challenge, using an explicitly authorized real payment; payOS has no separate sandbox.
- Configure the new channel credentials and webhook securely, apply the migration, and check logs and ownership isolation. Verify independent users, accessibility, mobile and both themes.
- Only then expose paid purchase and enable the flag; a flag alone is not evidence of production readiness.

References: [payOS payment links](https://payos.vn/docs/api/), [webhook signature](https://payos.vn/docs/tich-hop-webhook/kiem-tra-du-lieu-voi-signature/), [test environment](https://payos.vn/docs/moi-truong-test/).

Local validation on 2026-11-12: `npm run verify` passed using a disposable PostgreSQL database and separate web/API ports, including 255 Playwright cases. Desktop pricing, privacy, terms and support were inspected visually. The Fluxora channel exists and credentials were entered into local `.env`; production credentials and webhook are not configured by this change. This does not qualify real payment behavior or prove mobile visual quality.

## Paid-plan implementation in progress

The owner selected manual refund review through Support and blocking new live runs once the UTC-month allowance is exhausted. When `PLAN_LIMITS_ENABLED=true`, the execution start path locks its workspace, counts durable first-start records for that UTC month and records an explicit `PLAN_RUN_LIMIT` failure before any node runs. Approval continuations do not consume another run. Concurrency slots are reserved under the same workspace lock; capacity-delayed Redis jobs retry only before they begin execution. Workflow activation checks the active-workflow limit under that lock. Existing active workflows are not automatically disabled after downgrade. Where metering began partway through a pre-existing workspace's month, the limit is deferred until a complete UTC month can be measured; the UI discloses this. Plan limits require Redis mode and remain disabled by default.

A signed webhook for an unknown or mismatched order is acknowledged without granting access and generates a sanitized warning; this also supports payOS registration sample messages. An owner can check an order against the authenticated payOS API or cancel a confirmed unpaid pending link. A partial or uncertain payment remains a support-review case. The return URL is only a prompt to reconcile, never proof of payment. Payment order reconciliation, delayed jobs, entitlement races and the actual payOS registration/payment flow still require end-to-end qualification before checkout is enabled.

## Production qualification — 2026-11-13

The Fluxora channel webhook and production checkout are enabled. An owner-authorized real Starter payment was recorded as paid by payOS and activated 30 days of Starter access through the webhook. A second unpaid checkout was created and cancelled through the product UI; payOS and Fluxora both reported it cancelled, and the original paid entitlement was unchanged. The owner and another user were checked for workspace billing isolation. API readiness and the Redis worker were healthy after enabling checkout and plan limits.

Renewal is manual and extends the same active paid tier by 30 days. An owner may upgrade active Starter to Pro at the full Pro price after explicitly reviewing that the existing Starter term ends without credit or refund. Confirmed settlement starts a new 30-day Pro term and resets the live-run allowance without deleting usage records; the next scheduled reset is still the start of the next UTC calendar month. A lower paid tier can be purchased after the current paid term ends. Refund requests are reviewed through Support. Workflow and concurrency limits are enabled; for existing workspaces with a partial first metering month, monthly run enforcement begins when a complete UTC period can be measured, including one starting with a verified upgrade. No separate workspace-count benefit is currently offered. A successful payment test does not establish capacity for a particular number of customers or cover every provider failure scenario.

## PayPal Checkout (implementation; live qualification pending)

PayPal Checkout uses USD amounts stored per order in cents, independent of the existing VND providers. It is disabled by default and requires live merchant credentials, a registered webhook ID, owner-approved prices and an explicit opt-in. Sandbox uses separate credentials and an isolated local test database. Existing plan activation, full-price upgrade and quota reset rules apply only after verification of the order, reference, amount, currency and completed capture; repeated confirmations must not extend the term twice.

The webhook endpoint `/api/v1/billing/paypal/webhook` verifies notifications with PayPal before querying the order; an uncorrelated refund is retried rather than silently accepted. A verified refund is marked for Support review and does not automatically revoke access. Operator action remains necessary for uncertain creates, refunds, disputes and delivery failures. Sandbox proof does not establish live merchant eligibility, applicable fees or a successful production payment. Do not activate PayPal until merchant approval, USD prices, terms, support and end-to-end live qualification are reviewed.

References: [PayPal Checkout](https://developer.paypal.com/studio/checkout/standard/integrate), [webhook verification](https://developer.paypal.com/api/rest/webhooks/rest/), [refunds](https://developer.paypal.com/checkout/refund-payment).

Owner requested USD conversion on 2026-11-17: use Starter USD 3.88 and Pro USD 7.79 for 30 days, rounded to cents from 99,000 VND and 199,000 VND using the Vietcombank USD transfer buying reference of 25,540 VND/USD published 2026-11-16. Prices are fixed at checkout, not live FX; provider fees and actual conversion can differ. Revisit prices before activation. [Vietcombank exchange rates](https://www.vietcombank.com.vn/en/personal/cong-cu-tien-ich/ty-gia).
