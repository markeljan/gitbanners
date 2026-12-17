import { afterEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { getEntitlements, PLUS, PRO } from "@/lib/pro";
import { keys } from "@/lib/store";
import { MemoryStore } from "@/lib/store/memory";
import {
  isActiveStatus,
  PLUS_PRICES,
  plusPriceText,
  stripeKey,
  yearlySavingMonths,
} from "./config";
import { checkoutParams, formBody, type StripeSubscription } from "./stripe";
import {
  BILLING_RECHECK_MS,
  getBillingState,
  hasPlus,
  saveBillingState,
  stateFromSubscription,
  userForCustomer,
} from "./subscription";
import {
  handleStripeEvent,
  parseEvent,
  type StripeEvent,
  verifyStripeSignature,
} from "./webhook";

const SECRET = "whsec_test_secret";

function sign(payload: string, t: number, secret = SECRET): string {
  const v1 = createHmac("sha256", secret)
    .update(`${t}.${payload}`)
    .digest("hex");
  return `t=${t},v1=${v1}`;
}

function subscription(
  overrides: Partial<StripeSubscription> = {},
): StripeSubscription {
  return {
    id: "sub_1",
    customer: "cus_1",
    status: "active",
    cancel_at_period_end: false,
    metadata: { userId: "4242" },
    items: {
      data: [
        {
          current_period_end: 1_900_000_000,
          price: { recurring: { interval: "month" } },
        },
      ],
    },
    ...overrides,
  };
}

function event(
  type: string,
  object: unknown,
  created = 1_800_000_000,
): StripeEvent {
  return { id: `evt_${type}_${created}`, type, created, data: { object } };
}

afterEach(() => {
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_LIVE_MODE;
});

describe("configuration guard", () => {
  test("no key, or an unknown key, means no billing", () => {
    expect(stripeKey({})).toBeNull();
    expect(stripeKey({ STRIPE_SECRET_KEY: "  " })).toBeNull();
    expect(stripeKey({ STRIPE_SECRET_KEY: "pk_test_123" })).toBeNull();
  });

  test("test keys work, live keys only with STRIPE_LIVE_MODE=1", () => {
    expect(stripeKey({ STRIPE_SECRET_KEY: "sk_test_abc" })).toEqual({
      key: "sk_test_abc",
      mode: "test",
    });
    expect(stripeKey({ STRIPE_SECRET_KEY: "rk_test_abc" })?.mode).toBe("test");
    expect(stripeKey({ STRIPE_SECRET_KEY: "sk_live_abc" })).toBeNull();
    expect(
      stripeKey({ STRIPE_SECRET_KEY: "sk_live_abc", STRIPE_LIVE_MODE: "true" }),
    ).toBeNull();
    expect(
      stripeKey({ STRIPE_SECRET_KEY: "sk_live_abc", STRIPE_LIVE_MODE: "1" })
        ?.mode,
    ).toBe("live");
  });

  test("prices: $5 a month, $48 a year, two months free", () => {
    expect(PLUS_PRICES.month.amount).toBe(500);
    expect(PLUS_PRICES.year.amount).toBe(4800);
    expect(plusPriceText()).toBe("$5 a month or $48 a year");
    expect(yearlySavingMonths()).toBe(2);
  });

  test("active states", () => {
    for (const status of ["active", "trialing", "past_due"]) {
      expect(isActiveStatus(status)).toBe(true);
    }
    for (const status of [
      "canceled",
      "unpaid",
      "incomplete",
      "incomplete_expired",
      "paused",
      null,
    ]) {
      expect(isActiveStatus(status)).toBe(false);
    }
  });
});

describe("checkout", () => {
  test("a subscription checkout tied to the user", () => {
    const params = checkoutParams(
      {
        userId: "4242",
        login: "alice",
        interval: "year",
        customerId: null,
        successUrl:
          "https://x.test/api/billing/return?session_id={CHECKOUT_SESSION_ID}",
        cancelUrl: "https://x.test/pricing",
      },
      "price_123",
    );
    expect(params).toMatchObject({
      mode: "subscription",
      "line_items[0][price]": "price_123",
      "line_items[0][quantity]": 1,
      client_reference_id: "4242",
      "subscription_data[metadata][userId]": "4242",
    });
    const body = new URLSearchParams(formBody(params));
    // A null customer is left out, so Stripe creates one.
    expect(body.has("customer")).toBe(false);
    expect(body.get("success_url")).toContain("{CHECKOUT_SESSION_ID}");
  });
});

describe("webhook signature", () => {
  const payload = JSON.stringify({ id: "evt_1" });
  const now = 1_800_000_000;

  test("accepts a valid signature", () => {
    expect(
      verifyStripeSignature(payload, sign(payload, now), SECRET, now),
    ).toBe(true);
    // Several v1 values (secret rotation): one valid is enough.
    const header = `t=${now},v1=${"0".repeat(64)},${sign(payload, now).split(",")[1]}`;
    expect(verifyStripeSignature(payload, header, SECRET, now)).toBe(true);
  });

  test("rejects a wrong secret, a changed body, a missing header, an old timestamp", () => {
    expect(
      verifyStripeSignature(
        payload,
        sign(payload, now, "whsec_other"),
        SECRET,
        now,
      ),
    ).toBe(false);
    expect(
      verifyStripeSignature(`${payload} `, sign(payload, now), SECRET, now),
    ).toBe(false);
    expect(verifyStripeSignature(payload, null, SECRET, now)).toBe(false);
    expect(verifyStripeSignature(payload, "garbage", SECRET, now)).toBe(false);
    expect(
      verifyStripeSignature(payload, sign(payload, now - 301), SECRET, now),
    ).toBe(false);
  });

  test("parseEvent accepts events and refuses anything else", () => {
    expect(parseEvent("not json")).toBeNull();
    expect(parseEvent(JSON.stringify({ id: "x" }))).toBeNull();
    expect(
      parseEvent(JSON.stringify(event("customer.subscription.updated", {})))
        ?.type,
    ).toBe("customer.subscription.updated");
  });
});

describe("webhook events", () => {
  test("checkout completion stores the subscription and links the customer", async () => {
    const store = new MemoryStore();
    const outcome = await handleStripeEvent(
      event("checkout.session.completed", {
        id: "cs_1",
        mode: "subscription",
        client_reference_id: "4242",
        customer: "cus_1",
        subscription: "sub_1",
        url: null,
      }),
      { store, retrieve: async () => subscription() },
    );
    expect(outcome).toEqual({ handled: true, userId: "4242" });
    const state = await getBillingState("4242", store);
    expect(state).toMatchObject({
      customerId: "cus_1",
      subscriptionId: "sub_1",
      status: "active",
      interval: "month",
      periodEnd: 1_900_000_000,
    });
    expect(await userForCustomer("cus_1", store)).toBe("4242");
  });

  test("cancellation ends Plus; a late older update does not bring it back", async () => {
    const store = new MemoryStore();
    await handleStripeEvent(
      event("customer.subscription.created", subscription(), 100),
      { store },
    );
    expect(await hasPlus("4242", { store, now: () => 100_000 })).toBe(true);

    await handleStripeEvent(
      event(
        "customer.subscription.deleted",
        subscription({ status: "canceled" }),
        300,
      ),
      { store },
    );
    await handleStripeEvent(
      event("customer.subscription.updated", subscription(), 200),
      { store },
    );
    expect((await getBillingState("4242", store))?.status).toBe("canceled");
    expect(await hasPlus("4242", { store, now: () => 300_000 })).toBe(false);
  });

  test("a subscription without metadata is matched by its customer", async () => {
    const store = new MemoryStore();
    await saveBillingState(
      "7",
      stateFromSubscription(
        subscription({ customer: "cus_7", metadata: {} }),
        1,
      ),
      store,
    );
    const outcome = await handleStripeEvent(
      event(
        "customer.subscription.updated",
        subscription({ customer: "cus_7", metadata: {}, status: "past_due" }),
      ),
      { store },
    );
    expect(outcome).toEqual({ handled: true, userId: "7" });
    expect(
      await hasPlus("7", { store, now: () => 1_800_000_000_000 + 1 }),
    ).toBe(true);
  });

  test("unknown customers and other events are ignored", async () => {
    const store = new MemoryStore();
    expect(
      (
        await handleStripeEvent(
          event(
            "customer.subscription.updated",
            subscription({ metadata: {}, customer: "cus_x" }),
          ),
          { store },
        )
      ).handled,
    ).toBe(false);
    expect(
      (await handleStripeEvent(event("invoice.paid", {}), { store })).handled,
    ).toBe(false);
  });
});

describe("Plus re-check and entitlements", () => {
  test("a stale state is confirmed with Stripe; an outage keeps the last state", async () => {
    process.env.STRIPE_SECRET_KEY = "sk_test_x";
    const store = new MemoryStore();
    await saveBillingState(
      "4242",
      stateFromSubscription(subscription(), 0),
      store,
    );
    let asked = 0;
    const later = () => BILLING_RECHECK_MS + 10;
    expect(
      await hasPlus("4242", {
        store,
        now: later,
        retrieve: async () => {
          asked += 1;
          throw new Error("down");
        },
      }),
    ).toBe(true);
    expect(asked).toBe(1);
    // The failed check counts as a check: no new request right away.
    expect(
      await hasPlus("4242", {
        store,
        now: later,
        retrieve: async () => {
          asked += 1;
          return subscription({ status: "canceled" });
        },
      }),
    ).toBe(true);
    expect(asked).toBe(1);
    const muchLater = () => 2 * BILLING_RECHECK_MS + 20;
    expect(
      await hasPlus("4242", {
        store,
        now: muchLater,
        retrieve: async () => subscription({ status: "canceled" }),
      }),
    ).toBe(false);
  });

  test("Plus wins over Pro and Free; without a subscription nothing changes", async () => {
    const store = new MemoryStore();
    await store.set(keys.pro("1"), {
      pro: true,
      at: Date.now(),
      source: "allowlist",
    });
    expect(await getEntitlements("1", { store })).toBe(PRO);
    await saveBillingState(
      "1",
      stateFromSubscription(subscription(), Date.now()),
      store,
    );
    expect(await getEntitlements("1", { store })).toBe(PLUS);
  });
});
