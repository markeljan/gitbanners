/**
 * POST /api/billing/portal
 *
 * Opens the Stripe Customer Portal for the signed-in user's subscription
 * (change plan, payment method, invoices, cancel) and answers `{ url }`.
 */
import { requestOrigin } from "@/lib/auth/env";
import { withUser } from "@/lib/auth/session";
import { billingAvailable } from "@/lib/billing/available";
import { createPortalSession } from "@/lib/billing/stripe";
import { getBillingState } from "@/lib/billing/subscription";
import { methodGuards, notFound, unavailable } from "@/lib/http/problem";

const { notAllowed, options } = methodGuards(["POST"]);

export {
  notAllowed as DELETE,
  notAllowed as GET,
  notAllowed as PATCH,
  notAllowed as PUT,
  options as OPTIONS,
};

const INSTANCE = "/api/billing/portal";

export async function POST(request: Request): Promise<Response> {
  if (!billingAvailable()) {
    return unavailable(3600, {
      detail: "Billing is not configured on this deployment.",
      instance: INSTANCE,
    });
  }
  return withUser(request, { policy: "mutations" }, async ({ user }) => {
    const state = await getBillingState(user.id);
    if (!state) {
      return notFound("This account has no Plus subscription.", {
        instance: INSTANCE,
      });
    }
    try {
      const session = await createPortalSession(
        state.customerId,
        `${requestOrigin(request)}/pricing#plus`,
      );
      return Response.json({ url: session.url });
    } catch (error) {
      console.error(
        "[billing] portal failed:",
        error instanceof Error ? error.message : "unknown error",
      );
      return unavailable(30, {
        detail: "The billing portal could not be opened. Try again shortly.",
        instance: INSTANCE,
      });
    }
  });
}
