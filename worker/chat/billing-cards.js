// Charging a card yourself, and cards kept on file. Card numbers are typed into Stripe's own fields (an iframe Stripe controls),
// so they never reach this Worker or the database. What we keep is only the Stripe customer id on the customer row;
// the list of saved cards is always read live from Stripe.
import { stripe, recordIntent } from './billing-pay.js';
import { fail, getInvoice, getSettings, logAct, money } from './billing.js';

const db = (env) => env.BILL;
const ID = /^[A-Za-z0-9_]+$/;

async function customerRow(env, id) {
  const c = await db(env).prepare('SELECT * FROM customers WHERE id = ?').bind(id || '').first();
  if (!c) throw fail('Customer not found.', 404);
  return c;
}

// The Stripe customer a card is saved under; made the first time it is needed.
async function stripeCustomer(env, c) {
  if (c.stripe_customer_id) return c.stripe_customer_id;
  const sc = await stripe(env, '/customers', { name: c.org || c.name, email: c.email || undefined, phone: c.phone || undefined, description: c.org && c.name ? c.name : undefined, metadata: { crm_id: c.id } });
  await db(env).prepare('UPDATE customers SET stripe_customer_id = ? WHERE id = ?').bind(sc.id, c.id).run();
  return sc.id;
}

const shape = (p) => ({ id: p.id, brand: (p.card && p.card.brand) || 'card', last4: p.card && p.card.last4, exp_month: p.card && p.card.exp_month, exp_year: p.card && p.card.exp_year, funding: p.card && p.card.funding, name: p.billing_details && p.billing_details.name || '' });

export async function listCards(env, customerId) {
  const c = await customerRow(env, customerId);
  if (!c.stripe_customer_id || !env.STRIPE_SECRET_KEY) return [];
  const r = await stripe(env, `/customers/${c.stripe_customer_id}/payment_methods?type=card&limit=20`);
  return (r.data || []).map(shape);
}

async function ownedCard(env, c, pmId) {
  if (!ID.test(pmId || '')) throw fail('Choose a card.');
  const pm = await stripe(env, '/payment_methods/' + pmId);
  if (!c.stripe_customer_id || pm.customer !== c.stripe_customer_id) throw fail('That card is not saved for this customer.', 403);
  return pm;
}

// What can be charged now: any invoice (draft or sent) that still has a balance. Refuses void invoices and quotes.
async function chargeable(env, b) {
  const row = await db(env).prepare('SELECT id FROM invoices WHERE id = ?').bind(b.invoice_id || '').first();
  if (!row) throw fail('Invoice not found.', 404);
  const d = await getInvoice(env, row.id);
  const i = d.invoice;
  if (i.kind !== 'invoice') throw fail('Only invoices can be paid.');
  if (i.status === 'void') throw fail('This invoice is void. Reopen it first.');
  if (i.balance < 50) throw fail('There is no balance left to charge.');
  const amount = b.amount_cents == null || b.amount_cents === '' ? i.balance : Math.round(Number(b.amount_cents));
  if (!Number.isFinite(amount) || amount < 50) throw fail('Enter an amount of at least $0.50.');
  if (amount > i.balance) throw fail(`The balance is ${money(i.balance, i.currency)}. You can not charge more than that.`);
  return { d, amount };
}

const meta = (i, b) => ({ invoice_id: i.id, invoice_number: i.number, source: 'admin', ...(b.send_receipt === false ? { no_receipt: '1' } : {}) });

// Charges a card that is already saved for this customer. The customer is not present, so the bank may refuse if it wants them to approve it.
export async function chargeSaved(env, b) {
  const { d, amount } = await chargeable(env, b);
  const i = d.invoice;
  const c = await customerRow(env, d.customer.id);
  const pm = await ownedCard(env, c, b.payment_method_id);
  const pi = await stripe(env, '/payment_intents', { amount, currency: i.currency, customer: c.stripe_customer_id, payment_method: pm.id, payment_method_types: ['card'], confirm: true, off_session: true, description: `Invoice ${i.public_number || i.number}`, metadata: meta(i, b) });
  if (pi.status !== 'succeeded') {
    try { await stripe(env, `/payment_intents/${pi.id}/cancel`, {}); } catch { /* already closed */ }
    throw fail('The bank wants the card holder to approve this payment. Send them the payment link instead.');
  }
  await recordIntent(env, pi);
  const after = await getInvoice(env, i.id);
  return { status: pi.status, id: pi.id, state: after.invoice.state, balance: after.invoice.balance, card: shape(pm) };
}

// Starts a payment for a card you are about to type. The page confirms it with Stripe, then asks us to check it (card/confirm).
export async function newCardIntent(env, b) {
  const { d, amount } = await chargeable(env, b);
  const i = d.invoice;
  const s = await getSettings(env);
  if (!s.stripe_pk) throw fail('Card payment is not set up yet (Billing -> Settings).', 503);
  const params = { amount, currency: i.currency, payment_method_types: ['card'], description: `Invoice ${i.public_number || i.number}`, metadata: meta(i, b) };
  if (b.save) { params.customer = await stripeCustomer(env, await customerRow(env, d.customer.id)); params.setup_future_usage = 'off_session'; }
  const pi = await stripe(env, '/payment_intents', params);
  return { client_secret: pi.client_secret, id: pi.id, amount, pk: s.stripe_pk };
}

export async function confirmCharge(env, b) {
  if (!ID.test(b.pi_id || '') || !/^pi_/.test(b.pi_id)) throw fail('Invalid payment.');
  const pi = await stripe(env, '/payment_intents/' + b.pi_id);
  if (!pi.metadata || pi.metadata.invoice_id !== b.invoice_id) throw fail('That payment belongs to a different invoice.', 400);
  let saved = false;
  if (pi.status === 'succeeded') {
    await recordIntent(env, pi);
    if (pi.setup_future_usage && pi.customer) {
      const inv = await db(env).prepare('SELECT customer_id FROM invoices WHERE id = ?').bind(b.invoice_id).first();
      if (inv) { saved = true; await logAct(env, { customer_id: inv.customer_id, invoice_id: b.invoice_id, type: 'payment', text: 'A card was saved on file for future charges' }).run(); }
    }
  }
  const d = await getInvoice(env, b.invoice_id);
  return { status: pi.status, state: d.invoice.state, balance: d.invoice.balance, saved };
}

// Saves a card without charging it.
export async function setupIntent(env, b) {
  const s = await getSettings(env);
  if (!s.stripe_pk) throw fail('Card payment is not set up yet (Billing -> Settings).', 503);
  const c = await customerRow(env, b.customer_id);
  const si = await stripe(env, '/setup_intents', { customer: await stripeCustomer(env, c), payment_method_types: ['card'], usage: 'off_session', metadata: { crm_id: c.id } });
  return { client_secret: si.client_secret, pk: s.stripe_pk };
}

export async function removeCard(env, b) {
  const c = await customerRow(env, b.customer_id);
  const pm = await ownedCard(env, c, b.payment_method_id);
  await stripe(env, `/payment_methods/${pm.id}/detach`, {});
  const k = shape(pm);
  await logAct(env, { customer_id: c.id, type: 'note', text: `Saved card removed (${k.brand} ending ${k.last4})` }).run();
  return { ok: true };
}
