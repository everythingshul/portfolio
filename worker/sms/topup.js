// Topping up by text, on the card already saved. A trusted number texts TOPUP, picks one, and confirms by typing back
// the amount and the card's last four digits. Accounts with a monthly plan add a plan's credits once (they roll over while
// the plan is active); others buy a one-time package.
import { all, first, run, limit, money, credits } from './lib.js';
import * as bill from './billing.js';

const KEEP = 6e5;   // a top-up waits ten minutes
const drop = (env, phone) => run(env, 'DELETE FROM sms_topups WHERE phone = ?', phone);
const n = (x) => x.toLocaleString('en-US');

// Returns what was done, or null when the text is not about topping up. `a` is the account row.
export async function topupByText(env, a, s, { from, body, media, words, draft }) {
  if (media || await first(env, 'SELECT 1 x FROM optouts WHERE phone = ?', from)) return null;
  const text = String(body || '').trim();
  const asking = /^top\s*-?\s*up[.!]?$/i.test(text), paying = /^pay\s+\$?\s*\d/i.test(text) && words.length <= 4;
  const p = await first(env, 'SELECT * FROM sms_topups WHERE phone = ? AND account_id = ? AND at > ?', from, a.id, Date.now() - KEEP);
  const word = words.length === 1 ? words[0] : '';
  const say = async (msg, what) => { await run(env, 'INSERT INTO messages (phone, body) VALUES (?, ?)', from, msg); return what; };
  if (p && (word === 'NO' || word === 'CANCEL')) { await drop(env, from); return say('Top-up canceled. Nothing was charged.', 'top-up canceled'); }
  if (['STOP', 'STOPALL', 'UNSUBSCRIBE', 'END', 'QUIT'].includes(word)) { await drop(env, from); return null; }
  const picking = p && !p.plan_id && /^\d{1,2}$/.test(text);
  if (!asking && !paying && !picking) return null;
  if (a.status !== 'active') return say('This account is suspended.', 'refused');
  if (!a.verified) return say('Confirm your email in the Everything Shul portal first.', 'refused');
  if (!a.sms_topup) return say('Top-ups by text are turned off for this account.', 'refused');

  if (asking) {
    await limit(env, 'topupask:' + from, 10, 36e5);
    if (a.sub_status === 'past_due') return say('Your monthly plan payment failed. Update your card online first.', 'refused');
    const subscribed = !!a.sub_status;
    // On a plan, top-ups open once the monthly credits are used up, or are too few for the message that is waiting.
    if (subscribed && a.monthly_credits > 0 && !draft) return say(`You still have ${n(credits(a))} credits. You can top up once your monthly credits are used up.`, 'top-up not needed');
    const card = await defaultCard(env, a);
    if (!card) return say('There is no card on file, so we cannot top up by text.', 'refused');
    const plans = await all(env, 'SELECT id, name, price_cents, credits FROM plans WHERE active = 1 AND type = ? ORDER BY sort, price_cents LIMIT 9', subscribed ? 'monthly' : 'onetime');
    if (!plans.length) return say('No top-ups are offered right now.', 'refused');
    await run(env, 'INSERT OR REPLACE INTO sms_topups (phone, account_id, choices, at) VALUES (?,?,?,?)', from, a.id, JSON.stringify(plans.map((x) => x.id)), Date.now());
    return say(`Top up which? Reply with a number:\n${plans.map((x, i) => `${i + 1}) ${n(x.credits)} credits, ${money(x.price_cents)}`).join('\n')}\nOr NO.`, 'top-up choices');
  }

  if (!p) return say('No top-up is waiting. Text TOPUP to start one.', 'nothing waiting');

  if (picking) {
    const plan = await first(env, 'SELECT * FROM plans WHERE id = ? AND active = 1', JSON.parse(p.choices)[Number(text) - 1] || '');
    if (!plan) return say('Reply with one of the numbers, or NO.', 'asked again');
    const card = await defaultCard(env, a);
    if (!card) { await drop(env, from); return say('There is no card on file, so we cannot top up by text.', 'refused'); }
    await run(env, 'UPDATE sms_topups SET plan_id = ?, price_cents = ?, card_id = ?, last4 = ?, tries = 0, at = ? WHERE phone = ?', plan.id, plan.price_cents, card.id, card.last4, Date.now(), from);
    const after = plan.type === 'monthly' ? ' Not a new subscription. Unused credits roll over only while your monthly plan is active.' : '';
    return say(`Charge ${money(plan.price_cents)} to ${card.brand} ending ${card.last4} for ${n(plan.credits)} credits, one time?${after} Non-refundable. To confirm, reply: PAY ${(plan.price_cents / 100).toFixed(2)} ${card.last4}\nOr NO.`, 'top-up asked to confirm');
  }

  if (!p.plan_id) return say('Reply with one of the numbers first, or NO.', 'asked again');
  const m = text.match(/^pay\s+\$?\s*(\d+(?:\.\d{1,2})?)\s+(\d{4})[.!]?$/i);
  if (!m || Math.round(Number(m[1]) * 100) !== p.price_cents || m[2] !== p.last4) {
    if (p.tries >= 2) { await drop(env, from); return say('That did not match. The top-up is canceled and nothing was charged.', 'top-up canceled'); }
    await run(env, 'UPDATE sms_topups SET tries = tries + 1 WHERE phone = ?', from);
    return say(`That does not match. Reply exactly: PAY ${(p.price_cents / 100).toFixed(2)} ${p.last4}\nOr NO.`, 'top-up mismatch');
  }
  // Taken off the list first, so a second PAY cannot charge twice.
  if (!(await run(env, 'DELETE FROM sms_topups WHERE phone = ? AND at = ?', from, p.at)).meta.changes) return 'repeat';
  const plan = await first(env, 'SELECT * FROM plans WHERE id = ? AND active = 1', p.plan_id);
  if (!plan || plan.price_cents !== p.price_cents) return say('That price has changed. Text TOPUP to see the current ones. Nothing was charged.', 'refused');
  try {
    await limit(env, 'topuppay:' + a.id, 3, 864e5);
    const r = await bill.buy(env, a, { plan_id: plan.id, topup: plan.type === 'monthly', accept: true, card: p.card_id, offSession: true });
    if (!r.paid) return say('The payment is still processing. We will email a receipt when it goes through.', 'top-up processing');
  } catch (e) {
    return say(`Not topped up. ${e.status ? e.message : 'Something went wrong. Please try again later.'}`, 'top-up failed');
  }
  const now = await first(env, 'SELECT * FROM accounts WHERE id = ?', a.id);
  return say(`Charged ${money(p.price_cents)} to your card ending ${p.last4}. ${n(plan.credits)} credits added; you now have ${n(credits(now))}.${draft ? ' Reply SEND to send your message.' : ''}`, 'topped up');
}

async function defaultCard(env, a) {
  return (await bill.listCards(env, a)).find((c) => c.default);
}
