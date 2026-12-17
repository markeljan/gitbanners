/**
 * POST /api/billing/checkout  {"interval": "month" | "year"}
 *
 * Starts a Stripe Checkout for GitBanners Plus and answers `{ url }`, the
 * hosted payment page the browser goes to. Signed-in users only. 503 when
 * billing is not configured on this deployment.
 */
import { z } from "zod";
import { requestOrigin } from "@/lib/auth/env";
import { withUser } from "@/lib/auth/session";
import { billingAvailable } from "@/lib/billing/available";
import { isActiveStatus } from "@/lib/billing/config";
import { createCheckoutSession } from "@/lib/billing/stripe";
import { getBillingState } from "@/lib/billing/subscription";
import { methodGuards, problem, unavailable } from "@/lib/http/problem";

const { notAllowed, options } = methodGuards(["POST"]);

export {
  notAllowed as DELETE,
  notAllowed as GET,
  notAllowed as PATCH,
  notAllowed as PUT,
  options as OPTIONS,
};

const bodySchema = z.object({ interval: z.enum(["month", "year"]) });

const INSTANCE = "/api/billing/checkout";

export async function POST(request: Request): Promise<Response> {
  if (!billingAvailable()) {
    return unavailable(3600, {
      detail: "Plus is not on sale on this deployment yet.",
      instance: INSTANCE,
    });
  }
  return withUser(
    request,
    { policy: "mutations", body: bodySchema },
    async ({ user, body }) => {
      const current = await getBillingState(user.id);
      if (current && isActiveStatus(current.status)) {
        return problem(409, {
          code: "already_subscribed",
          title: "Already on Plus",
          detail: "This account already has a Plus subscription.",
          resolution: "Use Manage subscription to change or cancel it.",
          instance: INSTANCE,
        });
      }
      const origin = requestOrigin(request);
      try {
        const session = await createCheckoutSession({
          userId: user.id,
          login: user.login,
          interval: body.interval,
          customerId: current?.customerId ?? null,
          successUrl: `${origin}/api/billing/return?session_id={CHECKOUT_SESSION_ID}`,
          cancelUrl: `${origin}/pricing?checkout=cancelled#plus`,
        });
        if (!session.url) throw new Error("Stripe returned no checkout URL");
        return Response.json({ url: session.url });
      } catch (error) {
        console.error(
          "[billing] checkout failed:",
          error instanceof Error ? error.message : "unknown error",
        );
        return unavailable(30, {
          detail: "The payment page could not be opened. Try again shortly.",
          instance: INSTANCE,
        });
      }
    },
  );
}
