# Group texting (everythingshul.com/sms)

Pages: `/sms/` (public), `/sms/portal/` (customers), `/sms/admin/` (owner). This Worker is the backend (D1 + one Durable Object, free plan).

## Setup
1. `tools/deploy-sms.sh`, then commit `wrangler.toml` and `sms/config.js`.
2. Cloudflare -> Workers & Pages -> everythingshul-sms -> Settings -> Variables and Secrets, add as **Secret**: `SMS_API_KEY` (the SimpleSender key) and `SMS_WEBHOOK_SECRET` (any long random text). Stripe, Brevo and the admin password come from the main site's Worker (`worker/chat/shared.js`), which must be deployed first.
3. SimpleSender -> Developer -> Webhook settings: URL `<worker>/hook/sms`, the same signing secret, enabled.
4. /sms/admin/ -> Pricing: type the sending number (nothing is sent without it), add packages and prices. The Stripe publishable key is the one in the main admin (Billing -> Settings).

## Behaviour
- One number for everyone; every text starts with the organization name. A shortcode belongs to one group system-wide.
- STOP ends everything; STOP <shortcode> leaves one group; START, HELP. Incoming texts are visible only in the admin.
- 1 credit = 1 text part per person (160 basic / 70 with Hebrew or emoji); pictures cost a set number of credits.
- Monthly credits expire each period; package credits do not. Order spent: monthly, then prepaid and package credits.
- Pay as you go is prepaid ($10 minimum, a setting). Optional automatic top-up charges the card when a message needs more credits than are left.
- Sending by text (`bytext.js`): up to 3 trusted numbers per account text a message, pick a group if there is more than one, and reply SEND (or NO; CANCEL also works while a message is waiting). Charged only when sent, including the texts back and forth.
- "Sent" means SimpleSender accepted it (their API reports no delivery receipts).
- Top-ups (`topup_credits`): a subscriber buys any monthly plan's credits once; they roll over only while the plan lasts. By text (`topup.js`): a trusted number sends TOPUP, picks one, and confirms with `PAY <amount> <last 4>`; accounts can turn this off.
- Times are in the account's time zone (Eastern unless changed). The date picker (`sms/portal/calendar.js`) shows Jewish dates from the Hebcal.com API (CC BY 4.0, credited in the pop-up and terms).
- Own number ($4.99/month): the customer requests it and agrees to the charge; the owner buys it in SimpleSender, adds it under Accounts in the admin and presses Charge $4.99 (first charge only; `billingJobs` renews it). Their messages then go from it (`messages.sender`), and texts to it count only for their account.
- A declined number charge is retried once after 5 minutes, then the number stops and the customer and owner are emailed.
- Forms (`forms.js`, question types and checks in `questions.js`): only with an own number. Up to 10 questions, started by keyword or sent from the portal (a broadcast with `form_id`). Every text both ways uses credits. Answers are the one kind of incoming text a customer sees.
- Tests (`forms.kind = 'test'`, same tables and builder as forms): BACK, a review of all answers, edit by number, SUBMIT. Paid through test plans in the admin's Packages (`test_monthly`, `test_students`, `test_tests`; `takeSeats` in billing.js). Marking texts the student only when ticked. A test's questions are locked once it has been sent or started. Sending a test texts an invitation; the student replies START TEST. `opens`/`closes` bound answering; `nudge_mins`/`nudge_msg` send one reminder. Until a test plan is active the portal shows Coming soon.
- Signature (`signed()` in `lib.js`): `Sent with everythingshul.com/sms` goes under each person's first message from an account and under every reply from the shared number, only when it adds no credit, and never for an account that bought a one-time package and has no monthly plan (`noLink()`). The portal preview does not show it; the terms do.
- Planned API (owner's rule): pay-as-you-go accounts get the link only on messages not sent through the API, so API sends for them must go without it.
- The owner's own account (`house`) must choose the branding of every broadcast (header and footer, header, none; `branded()`), so it does not send by text. Accounts with their own number may leave their name off a broadcast (`noheader`).
- US and Canada numbers only.

## Free plan limits
100,000 requests a day; D1 allows 100,000 row writes a day, roughly 20,000 texts a day. The queue sends 20 per run, about once a second.

## Test
`node tools/test-sms.mjs`

**Chats (owner's rule):** an account with its own number sees every text to and from that number, one conversation per person, broadcasts included. The owner's second no-charge account, "Contact" (`house = 2`), has the shared number's conversations. Other accounts still never see incoming texts (except form answers).
