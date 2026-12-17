import { afterEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { setStore } from "@/lib/store";
import { MemoryStore } from "@/lib/store/memory";
import { POST as checkout } from "../checkout/route";
import { POST } from "./route";

const SECRET = "whsec_route_test";

function request(body: string, signature?: string): Request {
  return new Request("https://gitbanners.test/api/billing/webhook", {
    method: "POST",
    body,
    headers: signature ? { "stripe-signature": signature } : {},
  });
}

function sign(body: string): string {
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", SECRET).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

afterEach(() => {
  delete process.env.STRIPE_WEBHOOK_SECRET;
  delete process.env.STRIPE_SECRET_KEY;
  setStore(undefined);
});

describe("POST /api/billing/webhook", () => {
  test("503 when no webhook secret is configured", async () => {
    expect((await POST(request("{}"))).status).toBe(503);
  });

  test("400 for a missing or wrong signature, and nothing is stored", async () => {
    process.env.STRIPE_WEBHOOK_SECRET = SECRET;
    const store = new MemoryStore();
    setStore(store);
    const body = JSON.stringify({
      id: "evt_1",
      type: "customer.subscription.created",
      created: 1,
      data: {
        object: {
          id: "sub_1",
          customer: "cus_1",
          status: "active",
          metadata: { userId: "1" },
        },
      },
    });
    expect((await POST(request(body))).status).toBe(400);
    expect((await POST(request(body, "t=1,v1=00"))).status).toBe(400);
    expect(await store.get("billing:1")).toBeNull();

    const ok = await POST(request(body, sign(body)));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ received: true, handled: true });
    expect(await store.get("billing:1")).not.toBeNull();
  });
});

describe("POST /api/billing/checkout", () => {
  test("503 'not on sale' without Stripe keys, before any session check", async () => {
    const response = await checkout(
      new Request("https://gitbanners.test/api/billing/checkout", {
        method: "POST",
        body: JSON.stringify({ interval: "month" }),
      }),
    );
    expect(response.status).toBe(503);
  });
});
