// Cards, payments, credits. Card numbers only ever go into Stripe's own fields; we keep the Stripe customer id.
import { fail, id, all, first, run, stmt, settings, money, email, credits as balance, topupCredits, NUMBER_CENTS } from './lib.js';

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
  await run(env, 'UPDATE accounts SET default_pm = ? WHERE id = ?', pm, a.id);
  return { ok: true };
}
export async function removeCard(env, a, pm) {
  await ownCard(env, a, pm);
  const left = (await listCards(env, a)).filter((c) => c.id !== pm);
  if (!left.length && (a.payg || a.sub_status === 'active' || a.num_status === 'active' || a.test_status === 'active')) throw fail('Keep at least one card while you have a monthly plan, your own number or automatic top-up.');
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
  if (p.kind === 'onetime' || p.kind === 'topup') {
    q.push(stmt(env, `UPDATE accounts SET purchased_credits = purchased_credits + ? WHERE id = ? AND ${pending}`, p.credits, p.account_id, p.id));
  } else if (p.kind === 'plan_topup') {
    q.push(stmt(env, `UPDATE accounts SET topup_credits = topup_credits + ? WHERE id = ? AND ${pending}`, p.credits, p.account_id, p.id));
  } else if (p.kind === 'number') {
    const a = await first(env, 'SELECT * FROM accounts WHERE id = ?', p.account_id);
    const renewal = !!a.num_status && a.num_until <= now + 36e5 && a.num_until > now - 7 * 864e5;
    q.push(stmt(env, `UPDATE accounts SET num_status = CASE WHEN ? = 1 AND num_status = 'canceling' THEN 'canceling' ELSE 'active' END, num_until = ?, num_fails = 0, num_retry = 0 WHERE id = ? AND ${pending}`,
      renewal ? 1 : 0, addMonth(renewal ? a.num_until : now), p.account_id, p.id));
  } else if (p.kind === 'test_sub') {
    const a = await first(env, 'SELECT * FROM accounts WHERE id = ?', p.account_id);
    const renewal = a.test_plan_id === p.plan_id && a.test_status && a.test_until <= now + 36e5 && a.test_until > now - 7 * 864e5;
    q.push(stmt(env, `UPDATE accounts SET test_plan_id = ?, test_plan_name = ?, test_price = ?, test_status = CASE WHEN ? = 1 AND test_status = 'canceling' THEN 'canceling' ELSE 'active' END, test_until = ?, test_fails = 0, test_retry = 0 WHERE id = ? AND ${pending}`,
      p.plan_id, p.plan_name, p.amount_cents, renewal ? 1 : 0, addMonth(renewal ? a.test_until : now), p.account_id, p.id));
  } else if (p.kind === 'test_students' || p.kind === 'test_tests') {
    q.push(stmt(env, `UPDATE accounts SET ${p.kind} = ${p.kind} + ? WHERE id = ? AND ${pending}`, p.credits, p.account_id, p.id));
  } else if (p.kind === 'subscription') {
    const a = await first(env, 'SELECT * FROM accounts WHERE id = ?', p.account_id);
    const renewal = a.plan_id === p.plan_id && a.sub_status && a.period_end && a.period_end <= now + 36e5 && a.period_end > now - 7 * 864e5;
    q.push(stmt(env, `UPDATE accounts SET monthly_credits = ?, plan_id = ?, plan_name = ?, sub_price = ?, sub_credits = ?, sub_status = CASE WHEN ? = 1 AND sub_status = 'canceling' THEN 'canceling' ELSE 'active' END, period_end = ?, sub_fails = 0, sub_retry = 0 WHERE id = ? AND ${pending}`,
      p.credits, p.plan_id, p.plan_name, p.amount_cents, p.credits, renewal ? 1 : 0, addMonth(renewal ? a.period_end : now), p.account_id, p.id));
  }
  if (p.credits && !p.kind.startsWith('test_')) q.push(stmt(env, `INSERT INTO ledger (account_id, delta, reason, at) SELECT ?, ?, ?, ? WHERE ${pending}`, p.account_id, p.credits, p.description, now, p.id));
  q.push(stmt(env, `UPDATE payments SET status = 'paid', params = NULL WHERE id = ? AND status = 'pending'`, p.id));
  await env.DB.batch(q);
  const a = await first(env, 'SELECT email FROM accounts WHERE id = ?', p.account_id);
  if (a) await email(env, a.email, `Receipt: ${money(p.amount_cents)}`, [p.description, `Charged ${money(p.amount_cents)} to your card on file. Thank you.`,
    ...(p.kind === 'plan_topup' ? ['This was a one-time top-up, not a new subscription. Unused top-up credits roll over only while your monthly plan stays active. If the plan ends, they end with it.'] : [])], { label: 'Open your portal', url: `${env.SITE_URL}/sms/portal/` });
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
  // A monthly plan bought as a top-up: its credits once, on top of the plan they already have.
  if (b.topup) {
    if (p.type !== 'monthly') throw fail('Choose a plan to top up with.');
    if (a.sub_status !== 'active' && a.sub_status !== 'canceling') throw fail('Top-ups are for accounts with an active monthly plan.');
    return charge(env, a, { kind: 'plan_topup', amount: p.price_cents, credits: p.credits, planId: p.id, planName: p.name, pm: b.card, offSession: b.offSession,
      description: `One-time top-up: ${p.name}, ${p.credits.toLocaleString('en-US')} credits` });
  }
  if (p.type.startsWith('test_')) {
    if (p.type === 'test_monthly' && a.test_plan_id === p.id && a.test_status) throw fail('You are already on this testing plan.');
    const kind = p.type === 'test_monthly' ? 'test_sub' : p.type;
    return charge(env, a, { kind, amount: p.price_cents, credits: kind === 'test_sub' ? 0 : p.credits, planId: p.id, planName: p.name, pm: b.card,
      description: kind === 'test_sub' ? `${p.name}, testing for one month` : `${p.name}: testing for ${p.credits.toLocaleString('en-US')} ${kind === 'test_students' ? 'students' : 'tests'}` });
  }
  const monthly = p.type === 'monthly';
  if (monthly && a.plan_id === p.id && (a.sub_status === 'active' || a.sub_status === 'canceling')) throw fail(a.sub_status === 'active' ? 'You are already on this plan.' : 'You are already on this plan. Press Resume to keep it.');
  return charge(env, a, { kind: monthly ? 'subscription' : 'onetime', amount: p.price_cents, credits: p.credits, planId: p.id, planName: p.name, pm: b.card, offSession: b.offSession,
    description: monthly ? `${p.name} monthly plan, ${p.credits.toLocaleString('en-US')} credits` : `${p.name} package, ${p.credits.toLocaleString('en-US')} credits` });
}
export async function confirmPurchase(env, a, payId) {
  if (!await first(env, 'SELECT 1 x FROM payments WHERE id = ? AND account_id = ?', payId || '', a.id)) throw fail('Payment not found.', 404);
  const p = await first(env, 'SELECT status FROM payments WHERE id = ?', payId);
  if (p.status === 'pending') return attempt(env, payId, false);
  return { paid: p.status === 'paid' };
}

// Pay as you go is prepaid: the customer adds money and it becomes credits straight away.
async function addFunds(env, a, s, cents, extra) {
  const credits = Math.floor(cents / Number(s.payg_rate_cents));
  return charge(env, a, { kind: 'topup', amount: cents, credits, description: `Pay as you go: ${credits.toLocaleString('en-US')} credits`, ...extra });
}
const dollars = (s, v) => {
  const cents = Math.round(Number(v)), min = Number(s.topup_min_cents);
  if (!Number.isFinite(cents) || cents < min) throw fail(`The smallest amount is ${money(min)}.`);
  if (cents > 500000) throw fail('The largest amount at once is $5,000.');
  return cents;
};
export async function topup(env, a, b) {
  const s = await settings(env);
  if (s.payg_enabled !== '1') throw fail('Pay as you go is not offered right now.');
  if (!b.accept) throw fail('Please accept that payments are non-refundable.');
  return addFunds(env, a, s, dollars(s, b.amount_cents), { pm: b.card });
}
// Automatic top-up: when a message needs more credits than are left, the card is charged first.
export async function autoTopup(env, a, b) {
  const s = await settings(env);
  if (!b.on) { await run(env, 'UPDATE accounts SET payg = 0 WHERE id = ?', a.id); return { ok: true }; }
  if (s.payg_enabled !== '1') throw fail('Pay as you go is not offered right now.');
  if (!b.accept) throw fail('Please agree to automatic charges.');
  if (!(await listCards(env, a)).length) throw fail('Add a card first.', 402);
  await run(env, 'UPDATE accounts SET payg = 1, reload_cents = ? WHERE id = ?', dollars(s, b.amount_cents), a.id);
  return { ok: true };
}

export const autoOn = (a, s) => !!a.payg && s.payg_enabled === '1';

// Takes credits for a send: monthly first, then top-ups, then purchased. Returns where they came from.
export async function reserve(env, accountId, need, reason, together = false) {
  const s = await settings(env);
  let charged = false;
  for (let tries = 0; tries < 4; tries++) {
    const a = await first(env, 'SELECT * FROM accounts WHERE id = ?', accountId);
    const have = balance(a);
    if (need > have) {
      if (!autoOn(a, s) || charged) throw fail(`Not enough credits: this needs ${need}, you have ${have}.`, 402);
      const cents = Math.max(a.reload_cents, Number(s.topup_min_cents), Math.ceil((need - have) * Number(s.payg_rate_cents)));
      const r = await addFunds(env, a, s, cents, { offSession: true });
      if (!r.paid) throw fail('The card charge is still processing. Try again shortly.', 402);
      charged = true;
      continue;
    }
    const monthly = Math.min(need, a.monthly_credits), topup = Math.min(need - monthly, topupCredits(a)), purchased = need - monthly - topup;
    const up = await run(env, 'UPDATE accounts SET monthly_credits = monthly_credits - ?, topup_credits = topup_credits - ?, purchased_credits = purchased_credits - ? WHERE id = ? AND monthly_credits = ? AND topup_credits = ? AND purchased_credits = ?',
      monthly, topup, purchased, a.id, a.monthly_credits, a.topup_credits, a.purchased_credits);
    if (up.meta.changes) {
      // Many small charges for one thing (a form's texts) share one line a day.
      const same = together && await run(env, 'UPDATE ledger SET delta = delta - ?, at = ? WHERE id = (SELECT MAX(id) FROM ledger WHERE account_id = ? AND reason = ? AND at > ?)', need, Date.now(), a.id, reason, Date.now() - 864e5);
      if (!(same && same.meta.changes)) await run(env, 'INSERT INTO ledger (account_id, delta, reason, at) VALUES (?,?,?,?)', a.id, -need, reason, Date.now());
      return { monthly, topup, purchased, period_end: a.period_end };
    }
  }
  throw fail('Your balance is busy. Please try again.', 409);
}

// Gives credits back for texts that did not go out (the texting conversation too, if nothing at all was sent).
export async function refund(env, b, count, fee = 0) {
  const total = count * b.credits_each + fee;
  if (!total) return;
  const a = await first(env, 'SELECT * FROM accounts WHERE id = ?', b.account_id);
  let purchased = Math.min(total, b.from_purchased);
  const topup = a.sub_status ? Math.min(total - purchased, b.from_topup || 0) : 0;   // top-ups end with the plan
  const monthly = Math.min(total - purchased - topup, b.from_monthly);
  const back = a.period_end === b.period_end ? monthly : 0;   // monthly credits end with their month
  await env.DB.batch([
    stmt(env, 'UPDATE accounts SET monthly_credits = monthly_credits + ?, topup_credits = topup_credits + ?, purchased_credits = purchased_credits + ? WHERE id = ?', back, topup, purchased, a.id),
    stmt(env, 'INSERT INTO ledger (account_id, delta, reason, at) VALUES (?,?,?,?)', a.id, total, `Returned: ${count} text(s) not sent`, Date.now()),
  ]);
}

// The plan is over, so its monthly credits and any top-ups that were rolling over end too.
async function endPlan(env, accountId) {
  await env.DB.batch([
    stmt(env, `INSERT INTO ledger (account_id, delta, reason, at) SELECT id, -topup_credits, 'Top-up credits ended with the monthly plan', ? FROM accounts WHERE id = ? AND topup_credits > 0`, Date.now(), accountId),
    stmt(env, 'UPDATE accounts SET monthly_credits = 0, topup_credits = 0, sub_status = NULL, plan_id = NULL, plan_name = NULL WHERE id = ?', accountId),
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
      await endPlan(env, a.id);
    } else {
      // Last month's unused monthly credits end here, paid or not.
      await run(env, 'UPDATE accounts SET monthly_credits = 0, sub_retry = ? WHERE id = ?', now + 864e5, a.id);
      try {
        await charge(env, a, { kind: 'subscription', amount: a.sub_price, credits: a.sub_credits, planId: a.plan_id, planName: a.plan_name, offSession: true, description: `${a.plan_name} monthly plan, ${a.sub_credits.toLocaleString('en-US')} credits` });
      } catch (e) {
        if (e.status === 402 && e.declined !== false) {
          const fails = a.sub_fails + 1;
          await run(env, 'UPDATE accounts SET sub_fails = ?, sub_status = ? WHERE id = ?', fails, fails >= 4 ? null : 'past_due', a.id);
          if (fails >= 4) await endPlan(env, a.id);
          await email(env, a.email, fails >= 4 ? 'Your monthly plan has ended' : 'We could not charge your card', [e.message, fails >= 4 ? 'You can start a plan again any time.' : 'We will try again tomorrow. Please update your card.'], portal);
        } else console.error('renewal', e.message);
      }
    }
  }
  if (!a && await renewNumber(env, now)) worked = true;
  else if (!a && await renewTesting(env, now)) worked = true;
  await run(env, 'DELETE FROM attempts WHERE at < ?', now - 864e5);
  await run(env, 'DELETE FROM tokens WHERE expires < ?', now);
  return worked;
}

// An own number renews every month, after the owner's first charge (admin.js).
export const numberCharge = (env, a) => charge(env, a, { kind: 'number', amount: NUMBER_CENTS, offSession: true, description: `Your own texting number (${a.own_number.replace(/^(\d{3})(\d{3})/, '$1-$2-')}), one month` });
const RETRY = 3e5;   // a declined charge for a number is tried once more five minutes later
async function renewNumber(env, now) {
  const a = await first(env, `SELECT * FROM accounts a WHERE num_status IS NOT NULL AND num_until <= ? AND num_retry <= ?
    AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.account_id = a.id AND p.kind = 'number' AND p.status = 'pending') LIMIT 1`, now, now);
  if (!a) return false;
  if (a.num_status === 'canceling' || a.status !== 'active' || !a.own_number) { await run(env, 'UPDATE accounts SET num_status = NULL, num_fails = 0, num_retry = 0 WHERE id = ?', a.id); return true; }
  await run(env, 'UPDATE accounts SET num_retry = ? WHERE id = ?', now + RETRY, a.id);
  try { await numberCharge(env, a); }
  catch (e) {
    if (e.status === 402) await numberDeclined(env, a, e.message);
    else console.error('number renewal', e.message);   // not the card: try again shortly
  }
  return true;
}
// First decline: one more try in five minutes. Second: the number stops and they are told.
export async function numberDeclined(env, a, why) {
  if (!a.num_fails) {
    const now = Date.now();
    await run(env, 'UPDATE accounts SET num_fails = 1, num_status = ?, num_until = ?, num_retry = ? WHERE id = ?',
      !a.num_status || a.num_status === 'retry' ? 'retry' : 'past_due', a.num_status ? a.num_until : now, now + RETRY, a.id);
    return false;
  }
  await env.DB.batch([
    stmt(env, 'UPDATE accounts SET num_status = NULL, num_until = NULL, num_fails = 0, num_retry = 0 WHERE id = ?', a.id),
    stmt(env, `UPDATE form_runs SET status = 'stopped' WHERE account_id = ? AND status = 'open'`, a.id),
  ]);
  await email(env, a.email, 'Your own number has stopped', [`We could not charge your card for your number, after two tries. ${why}`,
    'Your own number and your forms are off. Your messages now go from our shared number. To turn it back on, update your card and reply to this email.'], { label: 'Update card', url: `${env.SITE_URL}/sms/portal/#billing` });
  await email(env, env.ADMIN_EMAIL, `Number payment failed: ${a.org}`, [`${a.org}'s own number (${a.own_number}) is off after two declined charges. ${why}`, 'Press Charge $4.99 under Accounts when their card is sorted out.'], null, a.email);
  return true;
}
// A monthly testing plan renews the same way as a number: a declined card gets one more try, then it stops.
async function renewTesting(env, now) {
  const a = await first(env, `SELECT * FROM accounts a WHERE test_status IS NOT NULL AND test_until <= ? AND test_retry <= ?
    AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.account_id = a.id AND p.kind = 'test_sub' AND p.status = 'pending') LIMIT 1`, now, now);
  if (!a) return false;
  const stop = () => run(env, 'UPDATE accounts SET test_status = NULL, test_plan_id = NULL, test_plan_name = NULL, test_fails = 0, test_retry = 0 WHERE id = ?', a.id);
  if (a.test_status === 'canceling' || a.status !== 'active') { await stop(); return true; }
  await run(env, 'UPDATE accounts SET test_retry = ? WHERE id = ?', now + RETRY, a.id);
  try { await charge(env, a, { kind: 'test_sub', amount: a.test_price, planId: a.test_plan_id, planName: a.test_plan_name, offSession: true, description: `${a.test_plan_name}, testing for one month` }); }
  catch (e) {
    if (e.status !== 402) { console.error('testing renewal', e.message); return true; }
    if (!a.test_fails) await run(env, `UPDATE accounts SET test_fails = 1, test_status = 'past_due' WHERE id = ?`, a.id);
    else {
      await stop();
      await email(env, a.email, 'Your testing plan has stopped', [`We could not charge your card, after two tries. ${e.message}`, 'Your tests and results are kept. Update your card and choose a plan to start again.'], { label: 'Update card', url: `${env.SITE_URL}/sms/portal/#billing` });
    }
  }
  return true;
}
// Whether n more students may take this test, using it up unless only asking. A monthly plan covers everything;
// otherwise a test from a per-test pack covers the whole test, and failing that each student uses one from a per-student pack.
export async function takeSeats(env, a, f, n, ask = false) {
  const now = await first(env, 'SELECT a.test_status, a.test_tests, a.test_students, f.paid FROM accounts a, forms f WHERE a.id = ? AND f.id = ?', a.id, f.id);
  if (!now) return false;
  if (['active', 'canceling'].includes(now.test_status) || now.paid || n < 1) return true;
  if (now.test_tests > 0) {
    if (ask) return true;
    const used = await run(env, 'UPDATE accounts SET test_tests = test_tests - 1 WHERE id = ? AND test_tests > 0', a.id);
    if (used.meta.changes) await run(env, 'UPDATE forms SET paid = 1 WHERE id = ?', f.id);
    return !!used.meta.changes;
  }
  if (now.test_students < n) return false;
  if (ask) return true;
  return !!(await run(env, 'UPDATE accounts SET test_students = test_students - ? WHERE id = ? AND test_students >= ?', n, a.id, n)).meta.changes;
}
// When the next retry is due, so the queue can wake for it.
export const nextRetry = async (env) => (await first(env, `SELECT MIN(t) t FROM (
  SELECT num_retry t FROM accounts a WHERE num_status IN ('retry','past_due') AND num_retry > 0 AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.account_id = a.id AND p.kind = 'number' AND p.status = 'pending')
  UNION ALL SELECT test_retry t FROM accounts a WHERE test_status = 'past_due' AND test_retry > 0 AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.account_id = a.id AND p.kind = 'test_sub' AND p.status = 'pending'))`))?.t || 0;
