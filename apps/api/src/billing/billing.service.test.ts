import assert from "node:assert/strict";
import test from "node:test";
import { BillingService } from "./billing.service";
import { BillingController } from "./billing.controller";
import { PATH_METADATA } from "@nestjs/common/constants";
import { PayOS } from "@payos/node";

test("only supported payment webhook endpoints are registered", () => {
  const controller = BillingController.prototype as unknown as Record<string, unknown>;
  const paths = Object.getOwnPropertyNames(controller)
    .map((name) => controller[name])
    .filter((handler): handler is Function => typeof handler === "function")
    .map((handler) => Reflect.getMetadata(PATH_METADATA, handler) as unknown)
    .filter((path): path is string => typeof path === "string" && /^billing\/[^/]+\/webhook$/.test(path));
  assert.deepEqual(paths.sort(), ["billing/payos/webhook", "billing/paypal/webhook"]);
});

test("orders from retired providers cannot be resumed or sent to another payment provider", async () => {
  let state = "PENDING";
  const order = () => ({ id: "order", workspaceId: "w", plan: "STARTER", amount: 99000, status: state, provider: "RETIRED_PROVIDER", paidAt: null, checkoutUrl: "https://example.invalid/checkout/old" });
  const service = new BillingService({ paymentOrder: { findFirst: async () => order() } } as never, { requireOwner: async () => undefined } as never);
  assert.equal((await service.latest("w", "u"))?.canResume, false);
  await assert.rejects(service.reconcile("w", "u", "order"), /contact support/);
  state = "PAID";
  assert.equal((await service.reconcile("w", "u", "order")).status, "PAID");
});

test("a pending retired order cannot create a checkout with a supported provider", async () => {
  const previousEnabled = process.env.PAYOS_CHECKOUT_ENABLED;
  const previousOrigin = process.env.WEB_ORIGIN;
  process.env.PAYOS_CHECKOUT_ENABLED = "true";
  process.env.WEB_ORIGIN = "https://example.test";
  let created = 0;
  class TestBilling extends BillingService {
    protected override client() { return { paymentRequests: { create: async () => { created++; throw new Error("unexpected provider call"); } } } as unknown as PayOS; }
  }
  const tx = {
    $queryRaw: async () => [],
    workspace: { findUniqueOrThrow: async () => ({ paidPlan: null, paidUntil: null }) },
    paymentOrder: { findFirst: async () => ({ provider: "RETIRED_PROVIDER", status: "PENDING", plan: "STARTER", checkoutUrl: "https://example.invalid/old" }) },
  };
  try {
    const service = new TestBilling({ $transaction: async (fn: (tx: unknown) => unknown) => fn(tx) } as never, { requireOwner: async () => undefined } as never);
    await assert.rejects(service.createCheckout("w", "u", "STARTER", undefined, undefined, "bank"), /Resolve the existing payment/);
    assert.equal(created, 0);
  } finally {
    if (previousEnabled === undefined) delete process.env.PAYOS_CHECKOUT_ENABLED; else process.env.PAYOS_CHECKOUT_ENABLED = previousEnabled;
    if (previousOrigin === undefined) delete process.env.WEB_ORIGIN; else process.env.WEB_ORIGIN = previousOrigin;
  }
});

test("a closed PayPal checkout cannot be captured or grant access from a late event", async () => {
  const settings: Record<string, string> = { NODE_ENV: "test", WEB_ORIGIN: "http://localhost:3400", DATABASE_URL: "postgresql://localhost/fluxora_paypal_test", PLAN_LIMITS_ENABLED: "true", PAYPAL_SANDBOX_ENABLED: "true", PAYPAL_SANDBOX_CLIENT_ID: "test", PAYPAL_SANDBOX_CLIENT_SECRET: "test", PAYPAL_SANDBOX_STARTER_CENTS: "100", PAYPAL_SANDBOX_PRO_CENTS: "200", PAYPAL_SANDBOX_WEBHOOK_ID: "test" };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]])); Object.assign(process.env, settings);
  const previousFetch = globalThis.fetch;
  let status = "EXPIRED", remoteStatus = "COMPLETED", orderLookups = 0, captures = 0, workspaceUpdates = 0;
  const order = { id: "order", workspaceId: "w", provider: "PAYPAL_SANDBOX", paymentLinkId: "ORDER123456789", amount: 100, plan: "STARTER" };
  const tx = { $queryRaw: async () => [], paymentOrder: { findUniqueOrThrow: async () => ({ ...order, status: "EXPIRED" }) }, workspace: { update: async () => { workspaceUpdates++; } } };
  const service = new BillingService({ paymentOrder: { findFirst: async () => ({ ...order, status }), updateMany: async () => ({ count: 0 }) }, $transaction: async (fn: (value: typeof tx) => unknown) => fn(tx) } as never, {} as never);
  globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.endsWith("/token")) return Response.json({ token_type: "Bearer", access_token: "test" });
    if (path.endsWith("/verify-webhook-signature")) return Response.json({ verification_status: "SUCCESS" });
    if (path.endsWith("/capture")) { captures++; throw new Error("closed checkout must not be captured"); }
    orderLookups++;
    return Response.json({ id: order.paymentLinkId, intent: "CAPTURE", status: remoteStatus, purchase_units: [{ custom_id: order.id, amount: { currency_code: "USD", value: "1.00" }, payments: { captures: [{ id: "CAPTURE123456789", status: "COMPLETED", amount: { currency_code: "USD", value: "1.00" } }] } }] });
  };
  const headers = { authAlgo: "algo", certUrl: "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-TEST", transmissionId: "id", transmissionSig: "sig", transmissionTime: "time" };
  const payload = Buffer.from(JSON.stringify({ event_type: "CHECKOUT.ORDER.APPROVED", resource: { id: order.paymentLinkId } }));
  try {
    await assert.rejects(service.handlePayPalWebhook(payload, headers), /support review/);
    assert.equal(orderLookups, 0); assert.equal(captures, 0);
    status = "PENDING"; // A concurrent closure wins after the initial lookup.
    await assert.rejects(service.handlePayPalWebhook(payload, headers), /support review/);
    assert.equal(orderLookups, 1); assert.equal(captures, 0); assert.equal(workspaceUpdates, 0);
    remoteStatus = "APPROVED"; // The atomic capture claim loses to a concurrent close.
    await assert.rejects(service.handlePayPalWebhook(payload, headers), /support review/);
    assert.equal(orderLookups, 2); assert.equal(captures, 0);
  } finally {
    globalThis.fetch = previousFetch;
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test("checkout remains unavailable by default and checks workspace ownership first", async () => {
  const prior = process.env.PAYOS_CHECKOUT_ENABLED;
  delete process.env.PAYOS_CHECKOUT_ENABLED;
  let checked = false;
  const workspaces = { requireOwner: async () => { checked = true; } };
  try {
    const service = new BillingService({} as never, workspaces as never);
    await assert.rejects(service.createCheckout("w", "u", "PRO"), /Paid plans are not available/);
    assert.equal(checked, true);
    await assert.rejects(service.createCheckout("w", "u", "FREE"), /valid plan/);
    await assert.rejects(service.createCheckout("w", "u", "STARTER", undefined, undefined, "card"), /valid payment method/);
  } finally { if (prior === undefined) delete process.env.PAYOS_CHECKOUT_ENABLED; else process.env.PAYOS_CHECKOUT_ENABLED = prior; }
});

test("webhook verifies signature and provider order before granting paid access exactly once", async () => {
  let status = "PENDING";
  let grants = 0;
  let verified = true;
  let remoteAmount = 99000;
  let remotePaid = 99000;
  const data = { orderCode: 1, amount: 99000, currency: "VND", code: "00", paymentLinkId: "link" };
  const order = () => ({ id: "order", workspaceId: "workspace", amount: 99000, plan: "STARTER", provider: "PAYOS", paymentLinkId: "link", status });
  const tx = {
    $queryRaw: async () => [],
    paymentOrder: { findUniqueOrThrow: async () => order(), update: async ({ data: update }: { data: { status: string } }) => { status = update.status; } },
    workspace: { findUniqueOrThrow: async () => ({ paidPlan: null, paidUntil: null }), update: async () => { grants++; } },
  };
  const prisma = { paymentOrder: { findUnique: async () => order() }, $transaction: async (fn: (value: typeof tx) => Promise<void>) => fn(tx) };
  class TestBilling extends BillingService {
    protected override client() { return { webhooks: { verify: async () => { if (!verified) throw new Error("bad signature"); return data; } }, paymentRequests: { get: async () => ({ id: "link", orderCode: 1, amount: remoteAmount, amountPaid: remotePaid, amountRemaining: 99000 - remotePaid, status: "PAID" }) } } as unknown as PayOS; }
  }
  const service = new TestBilling(prisma as never, {} as never);
  verified = false;
  await assert.rejects(service.handleWebhook({}), /Invalid payment notification/);
  verified = true; remoteAmount = 1;
  await assert.rejects(service.handleWebhook({}), /not fully confirmed/);
  assert.equal(grants, 0);
  remoteAmount = 99000; remotePaid = 50000;
  await assert.rejects(service.handleWebhook({}), /not fully confirmed/);
  assert.equal(grants, 0);
  remotePaid = 99000;
  await service.handleWebhook({});
  await service.handleWebhook({});
  assert.equal(status, "PAID");
  assert.equal(grants, 1);
  for (const closed of ["CANCELLED", "EXPIRED"]) {
    status = closed;
    await assert.rejects(service.handleWebhook({}), /support review/);
    assert.equal(status, closed);
    assert.equal(grants, 1);
  }
});

test("latest order indicates whether checkout can be resumed without returning its URL", async () => {
  const order = { id: "order", plan: "STARTER", amount: 99000, status: "PENDING", provider: "PAYOS", createdAt: new Date(), checkoutUrl: "https://pay.payos.vn/example" };
  const service = new BillingService({ paymentOrder: { findFirst: async () => order } } as never, { requireOwner: async () => undefined } as never);
  const result = await service.latest("workspace", "owner");
  assert.equal(result?.canResume, true);
  assert.equal("checkoutUrl" in (result ?? {}), false);
});

test("official SDK rejects a forged notification without making a provider request", async () => {
  const old = [process.env.PAYOS_CLIENT_ID, process.env.PAYOS_API_KEY, process.env.PAYOS_CHECKSUM_KEY];
  process.env.PAYOS_CLIENT_ID = "test-client"; process.env.PAYOS_API_KEY = "test-key"; process.env.PAYOS_CHECKSUM_KEY = "test-checksum";
  try {
    const service = new BillingService({} as never, {} as never);
    await assert.rejects(service.handleWebhook({ code: "00", success: true, signature: "forged", data: { orderCode: 1, amount: 99000, currency: "VND", code: "00", paymentLinkId: "link", description: "test", accountNumber: "", reference: "test", transactionDateTime: "2026-11-12 12:00:00", desc: "test" } }), /Invalid payment notification/);
  } finally {
    for (const [index, key] of ["PAYOS_CLIENT_ID", "PAYOS_API_KEY", "PAYOS_CHECKSUM_KEY"].entries()) {
      if (old[index] === undefined) delete process.env[key]; else process.env[key] = old[index];
    }
  }
});

test("a verified payOS registration sample for an unknown order grants no access", async () => {
  let lookedUp = false;
  class TestBilling extends BillingService {
    protected override client() { return { webhooks: { verify: async () => ({ orderCode: 123, amount: 3000, currency: "VND", code: "00", paymentLinkId: "sample" }) }, paymentRequests: { get: async () => { lookedUp = true; throw new Error("must not call"); } } } as unknown as PayOS; }
  }
  const prisma = { paymentOrder: { findUnique: async () => null } };
  const service = new TestBilling(prisma as never, {} as never);
  assert.deepEqual(await service.handleWebhook({}), { received: true });
  assert.equal(lookedUp, false);
});

test("a payOS notification never settles an order from a different provider", async () => {
  let fetched = false;
  class TestBilling extends BillingService {
    protected override client() { return { webhooks: { verify: async () => ({ orderCode: 123, amount: 99000, currency: "VND", code: "00", paymentLinkId: "sample" }) }, paymentRequests: { get: async () => { fetched = true; throw new Error("must not call"); } } } as unknown as PayOS; }
  }
  const service = new TestBilling({ paymentOrder: { findUnique: async () => ({ provider: "RETIRED_PROVIDER" }) } } as never, {} as never);
  assert.deepEqual(await service.handleWebhook({}), { received: true });
  assert.equal(fetched, false);
});

test("reconciliation only clears a cancelled unpaid order for its owner", async () => {
  let update: unknown;
  let ownerChecked = false;
  class TestBilling extends BillingService {
    protected override client() { return { paymentRequests: { get: async () => ({ id: "link", orderCode: 12, amount: 99000, amountPaid: 0, amountRemaining: 99000, status: "CANCELLED" }) } } as unknown as PayOS; }
  }
  const order = { id: "order", workspaceId: "w", orderCode: 12n, amount: 99000, paymentLinkId: "link", status: "PENDING", plan: "STARTER", paidAt: null, provider: "PAYOS" };
  const transaction = { $queryRaw: async () => [], paymentOrder: { updateMany: async (query: unknown) => { update = query; return { count: 1 }; } } };
  const prisma = { paymentOrder: { findFirst: async () => order }, $transaction: async (fn: (value: typeof transaction) => unknown) => fn(transaction) };
  const service = new TestBilling(prisma as never, { requireOwner: async () => { ownerChecked = true; } } as never);
  await service.reconcile("w", "owner", "order");
  assert.equal(ownerChecked, true);
  assert.deepEqual(update, { where: { id: "order", status: { in: ["PENDING", "REVIEW"] } }, data: { status: "CANCELLED", checkoutUrl: null } });
});

test("a confirmed full-price upgrade starts a new term once and rejects stale or unreviewed upgrades", async () => {
  const previousEnabled = process.env.PAYOS_CHECKOUT_ENABLED;
  const previousOrigin = process.env.WEB_ORIGIN;
  process.env.PAYOS_CHECKOUT_ENABLED = "true";
  process.env.WEB_ORIGIN = "http://localhost:3000";
  const originalUntil = new Date(Date.now() + 15 * 86400000);
  let workspace = { paidPlan: "STARTER", paidUntil: originalUntil };
  let order: { id: string; workspaceId: string; orderCode: bigint; amount: number; plan: string; status: string; paymentLinkId: string | null; checkoutUrl: string | null; upgradeFromPaidUntil: Date | null; paidAt?: Date } | null = null;
  let updates = 0;
  const tx = {
    $queryRaw: async () => [],
    workspace: {
      findUniqueOrThrow: async () => workspace,
      update: async ({ data }: { data: typeof workspace }) => { workspace = data; updates++; },
    },
    paymentOrder: {
      findFirst: async () => order && ["CREATING", "PENDING", "REVIEW"].includes(order.status) ? order : null,
      create: async ({ data }: { data: { workspaceId: string; plan: string; amount: number; upgradeFromPaidUntil: Date | null } }) => {
        order = { ...data, id: "order", orderCode: 1n, status: "CREATING", paymentLinkId: null, checkoutUrl: null }; return order;
      },
      findUniqueOrThrow: async () => order!,
      update: async ({ data }: { data: Partial<NonNullable<typeof order>> }) => { Object.assign(order!, data); },
      updateMany: async ({ data }: { data: Partial<NonNullable<typeof order>> }) => { Object.assign(order!, data); return { count: 1 }; },
    },
  };
  const prisma = { paymentOrder: { ...tx.paymentOrder, findUnique: async () => order }, $transaction: async (fn: (value: typeof tx) => Promise<unknown>) => fn(tx) };
  class TestBilling extends BillingService {
    protected override client() { return {
      webhooks: { verify: async () => ({ orderCode: 1, amount: 199000, currency: "VND", code: "00", paymentLinkId: "link" }) },
      paymentRequests: {
        create: async () => ({ orderCode: 1, amount: 199000, currency: "VND", paymentLinkId: "link", checkoutUrl: "https://pay.payos.vn/test" }),
        get: async () => ({ id: "link", orderCode: 1, amount: 199000, amountPaid: 199000, amountRemaining: 0, status: "PAID" }),
      },
    } as unknown as PayOS; }
  }
  const service = new TestBilling(prisma as never, { requireOwner: async () => undefined } as never);
  try {
    await assert.rejects(service.createCheckout("w", "owner", "PRO"), /Review the upgrade terms/);
    await assert.rejects(service.createCheckout("w", "owner", "PRO", originalUntil.toISOString()), /Review the upgrade terms/);
    await service.createCheckout("w", "owner", "PRO", originalUntil.toISOString(), true);
    const before = Date.now();
    await service.handleWebhook({});
    await service.handleWebhook({});
    assert.equal(workspace.paidPlan, "PRO");
    assert.ok(workspace.paidUntil.getTime() >= before + 30 * 86400000 && workspace.paidUntil.getTime() <= Date.now() + 30 * 86400000);
    assert.equal(updates, 1);
    assert.equal(order!.status, "PAID");

    workspace = { paidPlan: "STARTER", paidUntil: originalUntil };
    order = null; updates = 0;
    await service.createCheckout("w", "owner", "PRO", originalUntil.toISOString(), true);
    workspace.paidUntil = new Date(originalUntil.getTime() + 30 * 86400000);
    await assert.rejects(service.createCheckout("w", "owner", "PRO"), /paid plan changed/);
    await service.handleWebhook({});
    assert.equal(order!.status, "REVIEW");
    assert.equal(workspace.paidPlan, "STARTER");
    assert.equal(updates, 0);
  } finally {
    if (previousEnabled === undefined) delete process.env.PAYOS_CHECKOUT_ENABLED; else process.env.PAYOS_CHECKOUT_ENABLED = previousEnabled;
    if (previousOrigin === undefined) delete process.env.WEB_ORIGIN; else process.env.WEB_ORIGIN = previousOrigin;
  }
});

test("same-plan renewal extends the paid term without resetting the usage allowance", async () => {
  const paidUntil = new Date(Date.now() + 15 * 86400000);
  const order = { id: "order", workspaceId: "workspace", amount: 99000, plan: "STARTER", provider: "PAYOS", paymentLinkId: "link", status: "PENDING", upgradeFromPaidUntil: null };
  let grant: { paidPlan?: string; paidUntil?: Date; usageResetAt?: Date } = {};
  const tx = {
    $queryRaw: async () => [],
    paymentOrder: { findUniqueOrThrow: async () => order, update: async () => undefined },
    workspace: { findUniqueOrThrow: async () => ({ paidPlan: "STARTER", paidUntil }), update: async ({ data }: { data: typeof grant }) => { grant = data; } },
  };
  class TestBilling extends BillingService {
    protected override client() { return { webhooks: { verify: async () => ({ orderCode: 1, amount: 99000, currency: "VND", code: "00", paymentLinkId: "link" }) }, paymentRequests: { get: async () => ({ id: "link", orderCode: 1, amount: 99000, amountPaid: 99000, amountRemaining: 0, status: "PAID" }) } } as unknown as PayOS; }
  }
  const service = new TestBilling({ paymentOrder: { findUnique: async () => order }, $transaction: async (fn: (value: typeof tx) => Promise<void>) => fn(tx) } as never, {} as never);
  await service.handleWebhook({});
  assert.equal(grant.paidPlan, "STARTER");
  assert.equal(grant.paidUntil?.getTime(), paidUntil.getTime() + 30 * 86400000);
  assert.equal("usageResetAt" in grant, false);
});
