# GitBanners Plus (Stripe)

Plus is the paid plan: $5 a month or $48 a year (`src/lib/billing/config.ts`).
It includes everything in Pro without the star, 200 saved banners instead of 50,
and a 60-second edge refresh for saved banners instead of 300 seconds
(`PLUS` in `src/lib/pro/entitlements.ts`, `CACHE.bannerPlus`).

## How it works

- `POST /api/billing/checkout` creates a Stripe Checkout Session (subscription
  mode) for the signed-in user. Products and prices are created on first use
  and found again by lookup key (`gitbanners_plus_monthly_usd_500`,
  `gitbanners_plus_yearly_usd_4800`), so nothing has to be set up in Stripe.
- `GET /api/billing/return` is the success URL. It reads the session back from
  Stripe, checks it belongs to the signed-in user, and stores the
  subscription, so Plus starts at once.
- `POST /api/billing/webhook` verifies `Stripe-Signature` and applies
  `checkout.session.completed` and `customer.subscription.created/updated/deleted`.
- `POST /api/billing/portal` opens the Stripe Customer Portal (a portal
  configuration is created through the API if the account has none).
- State lives in the account store: `billing:{userId}` and
  `stripe:customer:{customerId}`. Without webhooks, a stored state is
  re-confirmed with Stripe every 6 hours. Deleting an account cancels its
  subscription first.

## Guard

Without `STRIPE_SECRET_KEY` (or with a live key and no `STRIPE_LIVE_MODE=1`)
the Plus card says "Coming soon", the billing routes answer 503 and nothing
calls Stripe. Production stays in this state until keys are added.

## Setup (test mode)

1. Accept the Stripe Marketplace terms for the W3GPT team:
   https://vercel.com/w3gpt/~/integrations/accept-terms/stripe?source=cli
2. Provision a sandbox and connect it to Preview and Development:
   `vercel integration add stripe --no-claim -e preview -e development`
3. In the Stripe sandbox dashboard, Developers > Webhooks > Add endpoint:
   `https://<preview or production domain>/api/billing/webhook`, events
   `checkout.session.completed`, `customer.subscription.created`,
   `customer.subscription.updated`, `customer.subscription.deleted`. Copy its
   signing secret into `STRIPE_WEBHOOK_SECRET` (Sensitive).
4. Test with card `4242 4242 4242 4242`, any future date, any CVC.

Sign-in (`GITHUB_CLIENT_ID`/`SECRET`) is configured for Production only, so the
full flow can be tried locally (`vercel env pull`, `bun dev`) or in Production
with test keys.

## Going live

1. Claim the sandbox / activate the Stripe account (business details, bank
   account) in the Stripe dashboard.
2. Set the live `STRIPE_SECRET_KEY` (Production, Sensitive) and
   `STRIPE_LIVE_MODE=1`, add a live webhook endpoint for
   `https://gitbanners.com/api/billing/webhook` with the four events above and
   set its `STRIPE_WEBHOOK_SECRET`.
3. In Stripe, Settings > Customer portal: review the portal (it is created
   with cancel-at-period-end, payment method and invoice history enabled).
4. Redeploy. The pricing page then offers checkout.
