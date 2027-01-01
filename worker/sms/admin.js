// Owner-only (Bearer ADMIN_TOKEN): pricing, packages, accounts, and the only view of incoming texts.
import { fail, id, clean, oneLine, phone10, all, first, run, stmt, settings, DEFAULTS, sha } from './lib.js';
import { numberCharge, numberDeclined } from './billing.js';
import { TERMS_VERSION } from './portal.js';

const int = (v, min, max, label) => { const n = Math.round(Number(v)); if (!Number.isFinite(n) || n < min || n > max) throw fail(`Check the ${label}.`); return n; };

const FOREVER = Date.UTC(2126, 0, 1);
// The owner's own texting account: an ordinary account (contacts, history, credit ledger) that is never charged.
// Its credits are filled up here, and only the admin password can make or open it this way.
// There are two: 1 is the main one, 2 is "Contact", whose chats are the texts to and from the shared number.
async function house(env, kind) {
  let a = await first(env, 'SELECT * FROM accounts WHERE house = ?', kind) || (kind === 1 ? await first(env, 'SELECT * FROM accounts WHERE email = ?', env.ADMIN_EMAIL) : null);
  if (!a) {
    const aid = id(), salt = id();
    // Mail for the Contact account still reaches the owner; the random part means nobody can sign up with it first.
    const mail = kind === 1 ? env.ADMIN_EMAIL : env.ADMIN_EMAIL.replace('@', `+contact-${id().slice(0, 12)}@`);
    await run(env, 'INSERT INTO accounts (id, email, salt, hash, name, org, created) VALUES (?,?,?,?,?,?,?)', aid, mail, salt, await sha(salt + id() + id()), kind === 1 ? 'Everything Shul' : 'Contact', 'Everything Shul', Date.now());
    a = await first(env, 'SELECT * FROM accounts WHERE id = ?', aid);
  }
  await run(env, `UPDATE accounts SET house = ?, verified = 1, status = 'active', terms_version = ?, terms_at = ?, test_students = 1000000 WHERE id = ?`, kind, TERMS_VERSION, Date.now(), a.id);
  const add = 1000000 - a.purchased_credits;
  if (a.purchased_credits < 100000) await env.DB.batch([stmt(env, 'UPDATE accounts SET purchased_credits = purchased_credits + ? WHERE id = ?', add, a.id),
    stmt(env, 'INSERT INTO ledger (account_id, delta, reason, at) VALUES (?,?,?,?)', a.id, add, 'Admin account: no charge', Date.now())]);
  const token = id() + id();
  await run(env, `INSERT INTO tokens (hash, account_id, kind, expires) VALUES (?,?,'session',?)`, await sha(token), a.id, Date.now() + 30 * 864e5);
  return { token };
}

export async function adminRoutes(env, method, path, url, b) {
  if (path === '/admin/overview') {
    let upstream = null;
    if (env.SMS_API_KEY) try { const r = await fetch(`${env.SMS_API_BASE}/v1/messages/credits`, { headers: { Authorization: `Bearer ${env.SMS_API_KEY}` } }); if (r.ok) upstream = await r.json(); } catch { /* shown as unknown */ }
    const hook = (await settings(env)).hook_last;
    return { upstream, hook: hook ? JSON.parse(hook) : null, totals: await first(env, `SELECT (SELECT COUNT(*) FROM accounts) accounts, (SELECT COUNT(*) FROM messages WHERE status = 'sent') sent, (SELECT COUNT(*) FROM messages WHERE status = 'queued') queued,
      (SELECT COALESCE(SUM(amount_cents),0) FROM payments WHERE status = 'paid') revenue`),
      ready: { number: !!(await settings(env)).sms_number, sending: !!env.SMS_API_KEY, webhook: !!env.SMS_WEBHOOK_SECRET, ...(env.MAIN ? await env.MAIN.ready() : { cards: !!env.STRIPE_SECRET_KEY, email: !!env.BREVO_API_KEY }) } };
  }
  if (path === '/admin/house' && method === 'POST') return house(env, b.contact ? 2 : 1);
  if (path === '/admin/settings' && method === 'GET') return { settings: await settings(env) };
  if (path === '/admin/settings') {
    const out = {};
    for (const k of Object.keys(DEFAULTS)) {
      if (b[k] == null) continue;
      if (k === 'sms_number') { const v = phone10(b[k]); if (b[k] && !v) throw fail('Enter a US or Canada number.'); out[k] = v; }
      else if (k === 'stripe_pk') { const v = oneLine(b[k], 200); if (v && !/^pk_(live|test)_[A-Za-z0-9]+$/.test(v)) throw fail('The publishable key starts with pk_.'); out[k] = v; }
      else out[k] = String(int(b[k], k === 'gsm_chars' || k === 'uni_chars' ? 1 : k === 'mms_credits' ? 0 : k === 'payg_rate_cents' ? 1 : k === 'topup_min_cents' ? 50 : 0, 1e7, k.replace(/_/g, ' ')));
    }
    if (Object.keys(out).length) await env.DB.batch(Object.entries(out).map(([k, v]) => stmt(env, 'INSERT INTO settings (k, v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v)));
    return { ok: true };
  }
  if (path === '/admin/plans' && method === 'GET') return { plans: await all(env, 'SELECT * FROM plans ORDER BY sort, price_cents') };
  if (path === '/admin/plans') {
    const type = ['monthly', 'onetime', 'test_monthly', 'test_students', 'test_tests'].includes(b.type) ? b.type : 'onetime';
    const p = [type, oneLine(b.name, 40), int(b.price_cents, 50, 1e8, 'price'), type === 'test_monthly' ? 0 : int(b.credits, 1, 1e8, type === 'test_students' ? 'number of students' : type === 'test_tests' ? 'number of tests' : 'credits'), oneLine(b.blurb, 120), b.active ? 1 : 0, int(b.sort || 0, 0, 1000, 'order')];
    if (!p[1]) throw fail('Name the package.');
    // Price changes apply to new sign-ups; people already subscribed keep their price.
    if (b.id) await run(env, 'UPDATE plans SET type=?, name=?, price_cents=?, credits=?, blurb=?, active=?, sort=? WHERE id=?', ...p, b.id);
    else await run(env, 'INSERT INTO plans (type, name, price_cents, credits, blurb, active, sort, id) VALUES (?,?,?,?,?,?,?,?)', ...p, id());
    return { ok: true };
  }
  if (path === '/admin/accounts') return { accounts: await all(env, `SELECT a.id, a.email, a.name, a.org, a.phone, a.status, a.verified, a.monthly_credits, a.topup_credits, a.purchased_credits, a.payg, a.plan_name, a.sub_status, a.created, a.own_number, a.num_status, a.num_until, a.num_agreed, a.house,
    (SELECT COALESCE(SUM(sent),0) FROM broadcasts b WHERE b.account_id = a.id) sent, (SELECT group_concat(COALESCE(keyword, name), ', ') FROM groups g WHERE g.account_id = a.id) groups FROM accounts a ORDER BY created DESC LIMIT 500`) };
  if (path === '/admin/account') {
    const a = await first(env, 'SELECT * FROM accounts WHERE id = ?', b.id || '');
    if (!a) throw fail('Not found', 404);
    // Their own number. It starts working with the first charge, made here by the owner; after that it renews by itself.
    if (b.own_number != null) {
      const v = phone10(b.own_number);
      if (b.own_number && !v) throw fail('Enter a US or Canada number.');
      if (v && v === (await settings(env)).sms_number) throw fail('That is the shared number.');
      if (v && await first(env, 'SELECT 1 x FROM accounts WHERE own_number = ? AND id != ?', v, a.id)) throw fail('Another account has that number.', 409);
      // The owner's own account needs no card: its number works straight away.
      // Chats show only what came after the number became theirs.
      if (v && v !== a.own_number) await run(env, 'UPDATE accounts SET num_since = ? WHERE id = ?', Date.now(), a.id);
      if (v && a.house) await run(env, `UPDATE accounts SET own_number = ?, num_status = 'active', num_until = ? WHERE id = ?`, v, FOREVER, a.id);
      else if (v) await run(env, 'UPDATE accounts SET own_number = ? WHERE id = ?', v, a.id);
      else await env.DB.batch([stmt(env, 'UPDATE accounts SET own_number = NULL, num_status = NULL, num_until = NULL, num_fails = 0, num_retry = 0 WHERE id = ?', a.id),
        stmt(env, `UPDATE form_runs SET status = 'stopped' WHERE account_id = ? AND status = 'open'`, a.id)]);
    }
    if (b.number_charge) {
      if (!a.own_number) throw fail('Add their number first.');
      if (!a.num_agreed) throw fail('They have not agreed to the charge yet. Ask them to press Request on their Account page.');
      if ((a.num_status === 'active' || a.num_status === 'canceling') && a.num_until > Date.now()) throw fail('Already paid for this month.');
      if (a.num_status === 'retry' || a.num_status === 'past_due') throw fail('A retry is already on its way.');
      try {
        const r = await numberCharge(env, a);
        if (!r.paid) return { ok: true, note: 'The charge is still processing.' };
      } catch (e) {
        if (e.status !== 402) throw e;
        await numberDeclined(env, a, e.message);
        return { ok: true, note: `Declined: ${e.message} It is tried once more in 5 minutes. If that fails, the number stays off and they get an email.` };
      }
    }
    if (b.status) await run(env, 'UPDATE accounts SET status = ? WHERE id = ?', b.status === 'suspended' ? 'suspended' : 'active', a.id);
    if (b.status === 'suspended') await env.DB.batch([
      stmt(env, `UPDATE broadcasts SET status = 'canceled' WHERE account_id = ? AND status = 'scheduled'`, a.id),
      stmt(env, `UPDATE messages SET status = 'failed', error = 'Account suspended' WHERE account_id = ? AND status = 'queued'`, a.id),
    ]);
    if (b.verify) await run(env, 'UPDATE accounts SET verified = 1 WHERE id = ?', a.id);
    if (b.add_credits) {
      const n = int(b.add_credits, -1e7, 1e7, 'credits');
      await env.DB.batch([stmt(env, 'UPDATE accounts SET purchased_credits = MAX(0, purchased_credits + ?) WHERE id = ?', n, a.id), stmt(env, 'INSERT INTO ledger (account_id, delta, reason, at) VALUES (?,?,?,?)', a.id, n, clean(b.note, 100) || 'Adjustment by Everything Shul', Date.now())]);
    }
    return { ok: true };
  }
  if (path === '/admin/inbound') return { inbound: await all(env, `SELECT i.from_phone, i.body, i.media_url, i.action, i.at,
    (SELECT group_concat(DISTINCT a.org) FROM contacts c JOIN accounts a ON a.id = c.account_id WHERE c.phone = i.from_phone) orgs FROM inbound i ORDER BY i.id DESC LIMIT 200 OFFSET ?`, (Math.max(0, Number(url.searchParams.get('page')) || 0)) * 200) };
  if (path === '/admin/broadcasts') return { broadcasts: await all(env, 'SELECT a.org, b.body, b.image_url, b.send_at, b.status, b.recipients, b.sent, b.failed, b.error FROM broadcasts b JOIN accounts a ON a.id = b.account_id ORDER BY b.send_at DESC LIMIT 200') };
  if (path === '/admin/payments') return { payments: await all(env, 'SELECT a.org, p.description, p.amount_cents, p.status, p.error, p.created FROM payments p JOIN accounts a ON a.id = p.account_id ORDER BY p.created DESC LIMIT 200') };
  throw fail('Not found', 404);
}
