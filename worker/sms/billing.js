// Cards, payments, credits. Card numbers only ever go into Stripe's own fields; we keep the Stripe customer id.
import { fail, id, all, first, run, stmt, settings, money, email } from './lib.js';

// In production the main site's Worker makes the call with its Stripe key (env.MAIN); tests call Stripe directly.
export async function stripe(env, path, params, idem) {
  const form = new URLSearchParams();
  const add = (v, key) => { if (v == null) return; if (typeof v === 'object') for (const [k, x] of Object.entries(v)) add(x, `${key}[${k}]`); else form.append(key, String(v)); };
  if (params) for (const [k, v] of Object.entries(params)) add(v, k);
  let status, data;
  if (env.MAIN) ({ status, data } = await env.MAIN.stripe(path, params ? form.toString() : null, idem || null));
  else {
    if (!env.STRIPE_SECRET_KEY) throw fail('Card payments are not set up yet.', 503);
    const res = await fetch('https://api.stripe.com/v1' + path, {
      method: params ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, ...(params ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(idem ? { 'Idempotency-Key': idem } : {}) },
      body: params ? form.toString() : undefined,
    });
    status = res.status; data = await res.json().catch(() => ({}));
  }
  if (status === 503) throw fail(data.error?.message || 'Card payments are unavailable.', 503);
  if (status >= 300) throw Object.assign(fail(data.error?.message || `Stripe error ${status}`, 402), { declined: status < 500 && status !== 429, pi: data.error?.payment_intent });
  return data;
}

// The publishable key: the one saved in the main admin under Billing -> Settings.
const publishableKey = async (env, s) => (env.MAIN ? env.MAIN.stripePk() : s.stripe_pk);

async function customerId(env, a) {
  if (a.stripe_customer) return a.stripe_customer;
  const c = await stripe(env, '/customers', { name: a.org, email: a.email, metadata: { sms_account: a.id } }, 'cus-' + a.id);
  await run(env, 'UPDATE accounts SET stripe_customer = ? WHERE id = ?', c.id, a.id);
  a.stripe_customer = c.id;
  return c.id;
}
export async function listCards(env, a) {
  if (!a.stripe_customer) return [];
  const r = await stripe(env, `/customers/${a.stripe_customer}/payment_methods?type=card&limit=20`);
  const cards = (r.data || []).map((p) => ({ id: p.id, brand: p.card.brand, last4: p.card.last4, exp: `${p.card.exp_month}/${String(p.card.exp_year).slice(-2)}`, default: p.id === a.default_pm }));
  if (cards.length && !cards.some((c) => c.default)) { cards[0].default = true; a.default_pm = cards[0].id; await run(env, 'UPDATE accounts SET default_pm = ? WHERE id = ?', cards[0].id, a.id); }
  return cards;
}
export async function setupIntent(env, a) {
  const pk = await publishableKey(env, await settings(env));
  if (!pk) throw fail('Card payments are not set up yet.', 503);
  const si = await stripe(env, '/setup_intents', { customer: await customerId(env, a), payment_method_types: ['card'], usage: 'off_session' });
  return { client_secret: si.client_secret, pk };
}
async function ownCard(env, a, pm) {
  const card = (await listCards(env, a)).find((c) => c.id === pm);
  if (!card) throw fail('That card is not on your account.', 403);
  return card;
}
export async function setDefaultCard(env, a, pm) {
  await ownCard(env, a, pm);
  await run(env, 'UPDATE accounts SET default_pm = ?, payg_retry = 0 WHERE id = ?', pm, a.id);
  return { ok: true };
}
export async function removeCard(env, a, pm) {
  await ownCard(env, a, pm);
  const left = (await listCards(env, a)).filter((c) => c.id !== pm);
  if (!left.length && (a.payg || a.owed_cents > 0 || a.sub_status === 'active')) throw fail('Keep at least one card while you have a monthly plan, pay-as-you-go or a balance due.');
  await stripe(env, `/payment_methods/${pm}/detach`, {});
  if (a.default_pm === pm) await run(env, 'UPDATE accounts SET default_pm = ? WHERE id = ?', left[0]?.id || null, a.id);
  return { ok: true };
}

export const addMonth = (ms) => {
  const d = new Date(ms), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d.getTime();
};

// Gives what was paid for, exactly once: every statement only acts while the payment is still pending, and the batch is one transaction.
export async function fulfill(env, payId) {
  const p = await first(env, 'SELECT * FROM payments WHERE id = ?', payId);
  if (!p || p.status !== 'pending') return;
  const now = Date.now();
  const pending = `EXISTS (SELECT 1 FROM payments WHERE id = ? AND status = 'pending')`;
  const q = [];
  if (p.kind === 'onetime') {
    q.push(stmt(env, `UPDATE accounts SET purchased_credits = purchased_credits + ? WHERE id = ? AND ${pending}`, p.credits, p.account_id, p.id));
  } else if (p.kind === 'subscription') {
    const a = await first(env, 'SELECT * FROM accounts WHERE id = ?', p.account_id);
    const renewal = a.plan_id === p.plan_id && a.sub_status && a.period_end && a.period_end <= now + 36e5 && a.period_end > now - 7 * 864e5;
    q.push(stmt(env, `UPDATE accounts SET monthly_credits = ?, plan_id = ?, plan_name = ?, sub_price = ?, sub_credits = ?, sub_status = CASE WHEN ? = 1 AND sub_status = 'canceling' THEN 'canceling' ELSE 'active' END, period_end = ?, sub_fails = 0, sub_retry = 0 WHERE id = ? AND ${pending}`,
      p.credits, p.plan_id, p.plan_name, p.amount_cents, p.credits, renewal ? 1 : 0, addMonth(renewal ? a.period_end : now), p.account_id, p.id));
  } else if (p.kind === 'payg') {
    q.push(stmt(env, `UPDATE accounts SET owed_cents = MAX(0, owed_cents - ?), owed_since = CASE WHEN owed_cents <= ? THEN NULL ELSE ? END, payg_retry = 0 WHERE id = ? AND ${pending}`, p.amount_cents, p.amount_cents, now, p.account_id, p.id));
  }
  if (p.credits) q.push(stmt(env, `INSERT INTO ledger (account_id, delta, reason, at) SELECT ?, ?, ?, ? WHERE ${pending}`, p.account_id, p.credits, p.description, now, p.id));
  q.push(stmt(env, `UPDATE payments SET status = 'paid', params = NULL WHERE id = ? AND status = 'pending'`, p.id));
  await env.DB.batch(q);
  const a = await first(env, 'SELECT email FROM accounts WHERE id = ?', p.account_id);
  if (a) await email(env, a.email, `Receipt: ${money(p.amount_cents)}`, [p.description, `Charged ${money(p.amount_cents)} to your card on file. Thank you.`], { label: 'Open your portal', url: `${env.SITE_URL}/sms/portal/` });
}
const failPayment = (env, payId, why) => run(env, `UPDATE payments SET status = 'failed', error = ?, params = NULL WHERE id = ? AND status = 'pending'`, why, payId);

// Sends (or safely re-sends) the charge for a pending payment. The same idempotency key can never charge twice.
async function attempt(env, payId, offSession) {
  const p = await first(env, 'SELECT * FROM payments WHERE id = ?', payId);
  let pi;
  try {
    pi = p.stripe_pi ? await stripe(env, '/payment_intents/' + p.stripe_pi) : await stripe(env, '/payment_intents', JSON.parse(p.params), 'pay-' + p.id);
  } catch (e) {
    if (e.declined) await failPayment(env, p.id, e.message);
    throw e;
  }
  await run(env, 'UPDATE payments SET stripe_pi = ? WHERE id = ?', pi.id, p.id);
  if (pi.status === 'succeeded') { await fulfill(env, p.id); return { paid: true }; }
  if (pi.status === 'requires_action' && !offSession) return { paid: false, client_secret: pi.client_secret, payment_id: p.id };
  if (pi.status === 'processing') return { paid: false, processing: true };
  try { await stripe(env, `/payment_intents/${pi.id}/cancel`, {}); } catch { /* already closed */ }
  await failPayment(env, p.id, 'The card needs your approval or was declined.');
  throw fail('The card needs approval or was declined. Try another card.', 402);
}

export async function charge(env, a, o) {
  if (await first(env, `SELECT 1 x FROM payments WHERE account_id = ? AND kind = ? AND status = 'pending' AND created > ?`, a.id, o.kind, Date.now() - 36e5))
    throw fail('A payment is already being processed. Please try again in a few minutes.', 409);
  const cards = await listCards(env, a);
  const card = o.pm ? cards.find((c) => c.id === o.pm) : cards.find((c) => c.default);
  if (!card) throw fail('Add a card first.', 402);
  const payId = id();
  const params = { amount: o.amount, currency: 'usd', customer: a.stripe_customer, payment_method: card.id, payment_method_types: ['card'], confirm: true, off_session: o.offSession ? true : undefined, description: o.description, metadata: { sms_payment: payId } };
  await run(env, 'INSERT INTO payments (id, account_id, kind, amount_cents, credits, plan_id, plan_name, description, params, created) VALUES (?,?,?,?,?,?,?,?,?,?)',
    payId, a.id, o.kind, o.amount, o.credits || 0, o.planId || null, o.planName || null, o.description, JSON.stringify(params), Date.now());
  return attempt(env, payId, o.offSession);
}

export async function buy(env, a, b) {
  if (!b.accept) throw fail('Please accept that payments are non-refundable.');
  const p = await first(env, 'SELECT * FROM plans WHERE id = ? AND active = 1', b.plan_id || '');
  if (!p) throw fail('That package is no longer offered.');
  const monthly = p.type === 'monthly';
  if (monthly && a.plan_id === p.id && (a.sub_status === 'active' || a.sub_status === 'canceling')) throw fail(a.sub_status === 'active' ? 'You are already on this plan.' : 'You are already on this plan. Press Resume to keep it.');
  return charge(env, a, { kind: monthly ? 'subscription' : 'onetime', amount: p.price_cents, credits: p.credits, planId: p.id, planName: p.name, pm: b.card,
    description: monthly ? `${p.name} monthly plan, ${p.credits.toLocaleString('en-US')} credits` : `${p.name} package, ${p.credits.toLocaleString('en-US')} credits` });
}
export async function confirmPurchase(env, a, payId) {
  if (!await first(env, 'SELECT 1 x FROM payments WHERE id = ? AND account_id = ?', payId || '', a.id)) throw fail('Payment not found.', 404);
  const p = await first(env, 'SELECT status FROM payments WHERE id = ?', payId);
  if (p.status === 'pending') return attempt(env, payId, false);
  return { paid: p.status === 'paid' };
}

export async function chargeOwed(env, a) {
  if (a.owed_cents < 50) return;   // Stripe's smallest charge
  await charge(env, a, { kind: 'payg', amount: a.owed_cents, offSession: true, description: 'Pay-as-you-go text messages' });
}

// Takes credits for a send: monthly first, then purchased, then pay-as-you-go. Returns where they came from.
export async function reserve(env, accountId, need, reason) {
  const s = await settings(env);
  for (let tries = 0; tries < 4; tries++) {
    const a = await first(env, 'SELECT * FROM accounts WHERE id = ?', accountId);
    const monthly = Math.min(need, a.monthly_credits), purchased = Math.min(need - monthly, a.purchased_credits), payg = need - monthly - purchased;
    const cents = payg * Number(s.payg_rate_cents);
    if (payg > 0) {
      if (!a.payg || s.payg_enabled !== '1') throw fail(`Not enough credits: this needs ${need}, you have ${a.monthly_credits + a.purchased_credits}.`, 402);
      // Never let more than the threshold sit unpaid: charge first, and send only if the card works.
      const total = a.owed_cents + cents;
      if (total > Number(s.payg_threshold_cents)) {
        await charge(env, a, { kind: 'payg', amount: Math.max(50, total), offSession: true, description: 'Pay-as-you-go text messages' }).then(async (r) => { if (!r.paid) throw fail('The card charge is still processing. Try again shortly.', 402); });
        // Paid in advance for this send.
        const up = await run(env, 'UPDATE accounts SET monthly_credits = monthly_credits - ?, purchased_credits = purchased_credits - ? WHERE id = ? AND monthly_credits >= ? AND purchased_credits >= ?', monthly, purchased, a.id, monthly, purchased);
        if (!up.meta.changes) throw fail('Your balance changed. Please try again.', 409);
        await run(env, 'INSERT INTO ledger (account_id, delta, reason, at) VALUES (?,?,?,?)', a.id, -need, reason, Date.now());
        return { monthly, purchased, payg, cents, period_end: a.period_end };
      }
      if (!(await listCards(env, a)).length) throw fail('Add a card to use pay-as-you-go.', 402);
    }
    const up = await run(env, `UPDATE accounts SET monthly_credits = monthly_credits - ?, purchased_credits = purchased_credits - ?, owed_cents = owed_cents + ?, owed_since = CASE WHEN ? > 0 THEN COALESCE(owed_since, ?) ELSE owed_since END
      WHERE id = ? AND monthly_credits = ? AND purchased_credits = ? AND owed_cents = ?`, monthly, purchased, cents, cents, Date.now(), a.id, a.monthly_credits, a.purchased_credits, a.owed_cents);
    if (up.meta.changes) {
      await run(env, 'INSERT INTO ledger (account_id, delta, reason, at) VALUES (?,?,?,?)', a.id, -need, reason, Date.now());
      return { monthly, purchased, payg, cents, period_end: a.period_end };
    }
  }
  throw fail('Your balance is busy. Please try again.', 409);
}

// Gives credits back for texts that did not go out.
export async function refund(env, b, count) {
  let left = count * b.credits_each;
  if (!left) return;
  const a = await first(env, 'SELECT * FROM accounts WHERE id = ?', b.account_id);
  const s = await settings(env);
  const rate = b.from_payg ? b.payg_cents / b.from_payg : Number(s.payg_rate_cents);
  const payg = Math.min(left, b.from_payg); left -= payg;
  const cents = Math.round(payg * rate), offOwed = Math.min(cents, a.owed_cents);
  const asCredits = rate ? Math.floor((cents - offOwed) / rate) : 0;   // already charged: returned as credits
  let purchased = Math.min(left, b.from_purchased); left -= purchased;
  const monthly = a.period_end === b.period_end ? Math.min(left, b.from_monthly) : 0;
  purchased += asCredits;
  await env.DB.batch([
    stmt(env, 'UPDATE accounts SET monthly_credits = monthly_credits + ?, purchased_credits = purchased_credits + ?, owed_cents = owed_cents - ? WHERE id = ?', monthly, purchased, offOwed, a.id),
    stmt(env, 'INSERT INTO ledger (account_id, delta, reason, at) VALUES (?,?,?,?)', a.id, count * b.credits_each, `Returned: ${count} text(s) not sent`, Date.now()),
  ]);
}

// Renewals, unfinished payments and pay-as-you-go collection. One of each per run (the free plan limits calls per run);
// returns true when there was work, so the queue comes back for more.
export async function billingJobs(env) {
  const now = Date.now(), s = await settings(env), portal = { label: 'Update card', url: `${env.SITE_URL}/sms/portal/#billing` };
  let worked = false;
  const p = await first(env, `SELECT id FROM payments WHERE status = 'pending' AND created < ? AND created > ? ORDER BY created LIMIT 1`, now - 6e5, now - 23 * 36e5);
  if (p) { try { await attempt(env, p.id, true); } catch (e) { console.error('reconcile', e.message); } }

  const a = await first(env, `SELECT * FROM accounts a WHERE sub_status IS NOT NULL AND period_end <= ? AND sub_retry <= ?
    AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.account_id = a.id AND p.kind = 'subscription' AND p.status = 'pending') LIMIT 1`, now, now);
  if (a) {
    worked = true;
    if (a.sub_status === 'canceling' || a.status !== 'active') {
      await run(env, 'UPDATE accounts SET monthly_credits = 0, sub_status = NULL, plan_id = NULL, plan_name = NULL WHERE id = ?', a.id);
    } else {
      // Last month's unused monthly credits end here, paid or not.
      await run(env, 'UPDATE accounts SET monthly_credits = 0, sub_retry = ? WHERE id = ?', now + 864e5, a.id);
      try {
        await charge(env, a, { kind: 'subscription', amount: a.sub_price, credits: a.sub_credits, planId: a.plan_id, planName: a.plan_name, offSession: true, description: `${a.plan_name} monthly plan, ${a.sub_credits.toLocaleString('en-US')} credits` });
      } catch (e) {
        if (e.status === 402 && e.declined !== false) {
          const fails = a.sub_fails + 1;
          await run(env, 'UPDATE accounts SET sub_fails = ?, sub_status = ? WHERE id = ?', fails, fails >= 4 ? null : 'past_due', a.id);
          await email(env, a.email, fails >= 4 ? 'Your monthly plan has ended' : 'We could not charge your card', [e.message, fails >= 4 ? 'You can start a plan again any time.' : 'We will try again tomorrow. Please update your card.'], portal);
        } else console.error('renewal', e.message);
      }
    }
  }
  const o = await first(env, 'SELECT * FROM accounts WHERE owed_cents >= 50 AND payg_retry <= ? AND (owed_cents >= ? OR owed_since <= ?) LIMIT 1', now, Number(s.payg_threshold_cents), now - Number(s.payg_max_days) * 864e5);
  if (o) {
    worked = true;
    await run(env, 'UPDATE accounts SET payg_retry = ? WHERE id = ?', now + 864e5, o.id);
    try { await chargeOwed(env, o); } catch (e) { await email(env, o.email, 'We could not charge your card', [e.message, `Balance due: ${money(o.owed_cents)}. Please update your card to keep sending.`], portal); }
  }
  await run(env, 'DELETE FROM attempts WHERE at < ?', now - 864e5);
  await run(env, 'DELETE FROM tokens WHERE expires < ?', now);
  return worked;
}
