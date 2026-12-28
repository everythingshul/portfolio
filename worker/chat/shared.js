// What the texting Worker (worker/sms) borrows from this one, so there is one Stripe key, one Brevo key and one admin password.
// Only reachable through a private service binding in our own Cloudflare account, never from the internet.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { brevo } from './mail.js';
import { getSettings } from './billing.js';
import { aiReady, formDraft } from './ai.js';

const PATHS = /^\/(customers|setup_intents|payment_intents|payment_methods)(\/|\?|$)/;

export class Shared extends WorkerEntrypoint {
  async stripe(path, form, idem) {
    if (!this.env.STRIPE_SECRET_KEY) return { status: 503, data: { error: { message: 'Card payments are not set up yet.' } } };
    if (!PATHS.test(path) || path.includes('..')) return { status: 400, data: { error: { message: 'Not allowed.' } } };
    const res = await fetch('https://api.stripe.com/v1' + path, {
      method: form == null ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${this.env.STRIPE_SECRET_KEY}`, ...(form == null ? {} : { 'Content-Type': 'application/x-www-form-urlencoded' }), ...(idem ? { 'Idempotency-Key': idem } : {}) },
      body: form == null ? undefined : form,
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  }
  async stripePk() { return (await getSettings(this.env)).stripe_pk || ''; }
  async email(to, subject, htmlContent, replyTo) {
    if (!this.env.BREVO_API_KEY) return false;
    try { await brevo(this.env, { to: [{ email: to }], replyTo: { email: replyTo || this.env.ADMIN_EMAIL }, subject, htmlContent }); return true; } catch (e) { console.error('texting email', e.message); return false; }
  }
  async checkAdmin(token) {
    const a = String(token || ''), b = this.env.ADMIN_TOKEN || '';
    if (!b || a.length !== b.length) return false;
    let r = 0;
    for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return r === 0;
  }
  async formDraft(description) { return formDraft(this.env, description); }
  async ready() { return { cards: !!this.env.STRIPE_SECRET_KEY, email: !!this.env.BREVO_API_KEY, ai: aiReady(this.env) }; }
}
