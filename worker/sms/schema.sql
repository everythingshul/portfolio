CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL,
  name TEXT NOT NULL, org TEXT NOT NULL, phone TEXT, status TEXT NOT NULL DEFAULT 'active', verified INTEGER NOT NULL DEFAULT 0,
  stripe_customer TEXT, default_pm TEXT,
  monthly_credits INTEGER NOT NULL DEFAULT 0, purchased_credits INTEGER NOT NULL DEFAULT 0,
  payg INTEGER NOT NULL DEFAULT 0, reload_cents INTEGER NOT NULL DEFAULT 1000, owed_cents INTEGER NOT NULL DEFAULT 0, owed_since INTEGER, payg_retry INTEGER NOT NULL DEFAULT 0,
  plan_id TEXT, plan_name TEXT, sub_price INTEGER, sub_credits INTEGER, sub_status TEXT, period_end INTEGER, sub_fails INTEGER NOT NULL DEFAULT 0, sub_retry INTEGER NOT NULL DEFAULT 0,
  terms_version TEXT, terms_at INTEGER, terms_ip TEXT, created INTEGER NOT NULL,
  tz TEXT, topup_credits INTEGER NOT NULL DEFAULT 0, sms_topup INTEGER NOT NULL DEFAULT 1,
  own_number TEXT, num_status TEXT, num_until INTEGER, num_fails INTEGER NOT NULL DEFAULT 0, num_retry INTEGER NOT NULL DEFAULT 0, num_agreed INTEGER,
  test_status TEXT, test_until INTEGER, test_plan_id TEXT, test_plan_name TEXT, test_price INTEGER, test_fails INTEGER NOT NULL DEFAULT 0, test_retry INTEGER NOT NULL DEFAULT 0, test_students INTEGER NOT NULL DEFAULT 0, test_tests INTEGER NOT NULL DEFAULT 0, house INTEGER NOT NULL DEFAULT 0, num_since INTEGER);
CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS attempts (k TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS attempts_k ON attempts (k, at);
CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, price_cents INTEGER NOT NULL, credits INTEGER NOT NULL, blurb TEXT, active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, kind TEXT NOT NULL, amount_cents INTEGER NOT NULL, credits INTEGER NOT NULL DEFAULT 0, plan_id TEXT, plan_name TEXT,
  description TEXT, status TEXT NOT NULL DEFAULT 'pending', stripe_pi TEXT, params TEXT, error TEXT, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS payments_a ON payments (account_id, created);
CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ledger_a ON ledger (account_id, at);
CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT NOT NULL, keyword TEXT UNIQUE, welcome TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS contacts (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, phone TEXT NOT NULL, first TEXT, last TEXT, source TEXT, created INTEGER NOT NULL, UNIQUE (account_id, phone));
CREATE TABLE IF NOT EXISTS members (group_id TEXT NOT NULL, contact_id TEXT NOT NULL, PRIMARY KEY (group_id, contact_id));
CREATE INDEX IF NOT EXISTS members_c ON members (contact_id);
CREATE TABLE IF NOT EXISTS optouts (phone TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS group_blocks (group_id TEXT NOT NULL, phone TEXT NOT NULL, PRIMARY KEY (group_id, phone));
CREATE TABLE IF NOT EXISTS broadcasts (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, body TEXT NOT NULL, image_url TEXT, targets TEXT NOT NULL, send_at INTEGER NOT NULL,
  status TEXT NOT NULL, recipients INTEGER NOT NULL DEFAULT 0, credits_each INTEGER NOT NULL DEFAULT 0, from_monthly INTEGER NOT NULL DEFAULT 0, from_purchased INTEGER NOT NULL DEFAULT 0,
  from_payg INTEGER NOT NULL DEFAULT 0, payg_cents INTEGER NOT NULL DEFAULT 0, period_end INTEGER, sent INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, error TEXT, created INTEGER NOT NULL,
  fee INTEGER NOT NULL DEFAULT 0, reply_to TEXT, repeat_rule TEXT, from_topup INTEGER NOT NULL DEFAULT 0, form_id TEXT, brand TEXT, chat INTEGER);
CREATE INDEX IF NOT EXISTS broadcasts_a ON broadcasts (account_id, created);
CREATE INDEX IF NOT EXISTS broadcasts_s ON broadcasts (status, send_at);
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, broadcast_id TEXT, account_id TEXT, phone TEXT NOT NULL, body TEXT, image_url TEXT, status TEXT NOT NULL DEFAULT 'queued', claimed INTEGER, tries INTEGER NOT NULL DEFAULT 0, error TEXT, sender TEXT, at INTEGER);
CREATE INDEX IF NOT EXISTS messages_s ON messages (status, id);
CREATE INDEX IF NOT EXISTS messages_b ON messages (broadcast_id, status);
CREATE TABLE IF NOT EXISTS inbound (id INTEGER PRIMARY KEY AUTOINCREMENT, sid TEXT UNIQUE, from_phone TEXT, to_phone TEXT, body TEXT, media_url TEXT, action TEXT, at INTEGER NOT NULL);
-- Phones allowed to send by texting our number (up to 3 per account, each on one account only), and the message each is confirming.
CREATE TABLE IF NOT EXISTS trusted (phone TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS drafts (phone TEXT PRIMARY KEY, account_id TEXT NOT NULL, body TEXT NOT NULL, image_url TEXT, group_id TEXT, choices TEXT, fee INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
-- A top-up being asked for by text: which one was picked and on which card, until they confirm with the amount and last four digits.
CREATE TABLE IF NOT EXISTS sms_topups (phone TEXT PRIMARY KEY, account_id TEXT NOT NULL, choices TEXT, plan_id TEXT, price_cents INTEGER, card_id TEXT, last4 TEXT, tries INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
-- Forms by text (accounts with their own number), and each person's way through one.
CREATE TABLE IF NOT EXISTS forms (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, name TEXT NOT NULL, keyword TEXT, intro TEXT, done_msg TEXT, questions TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'form', mark_msg TEXT, paid INTEGER NOT NULL DEFAULT 0, opens INTEGER, closes INTEGER, nudge_mins INTEGER, nudge_msg TEXT, notify INTEGER NOT NULL DEFAULT 0, lang TEXT);
CREATE TABLE IF NOT EXISTS form_runs (id TEXT PRIMARY KEY, form_id TEXT NOT NULL, account_id TEXT NOT NULL, phone TEXT NOT NULL, step INTEGER NOT NULL DEFAULT 0, answers TEXT NOT NULL, status TEXT NOT NULL, started INTEGER NOT NULL, at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, name TEXT, edit INTEGER NOT NULL DEFAULT 0, mark TEXT, mark_note TEXT, marked INTEGER, mark_sent INTEGER, nudged INTEGER);
CREATE INDEX IF NOT EXISTS form_runs_p ON form_runs (account_id, phone, status);
CREATE INDEX IF NOT EXISTS form_runs_f ON form_runs (form_id, started);
CREATE INDEX IF NOT EXISTS messages_who ON messages (account_id, phone);
-- Messages saved as drafts in the portal.
CREATE TABLE IF NOT EXISTS saved (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, body TEXT NOT NULL, image_url TEXT, targets TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS inbound_to ON inbound (to_phone, at);
CREATE INDEX IF NOT EXISTS messages_from ON messages (sender, phone);
-- When each chat conversation was last opened.
CREATE TABLE IF NOT EXISTS chat_seen (account_id TEXT NOT NULL, phone TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (account_id, phone));
CREATE TABLE IF NOT EXISTS meter (at INTEGER NOT NULL, sizes TEXT, before REAL, after REAL, said TEXT);
CREATE INDEX IF NOT EXISTS contacts_phone ON contacts (phone);
