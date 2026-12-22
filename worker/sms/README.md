# Group texting (everythingshul.com/sms)

Pages: `/sms/` (public), `/sms/portal/` (customers), `/sms/admin/` (owner). This Worker is the backend (D1 + one Durable Object, free plan).

## Setup
1. `tools/deploy-sms.sh`, then commit `wrangler.toml` and `sms/config.js`.
2. Cloudflare -> Workers & Pages -> everythingshul-sms -> Settings -> Variables and Secrets, add as **Secret**:
   - `SMS_API_KEY` the new SimpleSender key (Developer -> Docs & Keys)
   - `SMS_WEBHOOK_SECRET` any long random text
   - `ADMIN_TOKEN` a long password for /sms/admin/
   - `STRIPE_SECRET_KEY`, `BREVO_API_KEY`
3. SimpleSender -> Developer -> Webhook settings: URL `<worker>/hook/sms`, the same signing secret, enabled.
4. /sms/admin/ -> Pricing: type the sending number (nothing is sent without it), add packages and prices, paste the Stripe publishable key.

## Behaviour
- One number for everyone; every text starts with the organization name. A shortcode belongs to one group system-wide.
- STOP ends everything; STOP <shortcode> leaves one group; START, HELP. Incoming texts are visible only in the admin.
- 1 credit = 1 text part per person (160 basic / 70 with Hebrew or emoji); pictures cost a set number of credits.
- Monthly credits expire each period; package credits do not. Order spent: monthly, package, pay as you go.
- "Sent" means SimpleSender accepted it (their API reports no delivery receipts).
- US and Canada numbers only.

## Free plan limits
100,000 requests a day; D1 allows 100,000 row writes a day, roughly 20,000 texts a day. The queue sends 20 per run, about once a second.

## Test
`node tools/test-sms.mjs`
