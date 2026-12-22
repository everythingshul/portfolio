// Runs the texting Worker in plain Node for tests: D1 on node:sqlite, and stand-ins for SimpleSender, Stripe and Brevo.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker, { Sender } from '../worker/sms/index.js';

export function make() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../worker/sms/schema.sql', import.meta.url), 'utf8'));
  const prep = (sql, args = []) => {
    const go = () => {
      const s = db.prepare(sql);
      // D1 numbers parameters (?1, ?2) or takes them in order (?).
      const named = [...sql.matchAll(/\?(\d+)/g)];
      const a = named.length ? [Object.fromEntries(args.map((v, i) => ['?' + (i + 1), v]).filter(([k]) => named.some((m) => '?' + m[1] === k)))] : args;
      if (/^\s*(SELECT|WITH)|RETURNING/i.test(sql)) return { results: s.all(...a), meta: { changes: 0 } };
      return { results: [], meta: { changes: Number(s.run(...a).changes) } };
    };
    return { bind: (...a) => prep(sql, a), all: async () => go(), first: async () => go().results[0] || null, run: async () => go(), go };
  };
  const world = { texts: [], charges: [], emails: [], cards: [], decline: false, smsFail: new Set() };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
  globalThis.fetch = async (url, o = {}) => {
    url = String(url);
    if (url.includes('brevo')) { world.emails.push(JSON.parse(o.body)); return reply({}); }
    if (url.endsWith('/v1/messages/send')) { const b = JSON.parse(o.body); if (world.smsFail.has(b.to)) return reply({ error: 'bad number' }, 400); world.texts.push(b); return reply({ id: 'm', status: 'queued' }); }
    if (url.endsWith('/v1/messages/credits')) return reply({ creditsRemaining: 5000 });
    if (url.includes('api.stripe.com')) {
      const path = url.split('/v1')[1], f = Object.fromEntries(new URLSearchParams(o.body || ''));
      if (path === '/customers') return reply({ id: 'cus_1' });
      if (path.includes('/payment_methods?')) return reply({ data: world.cards });
      if (path.endsWith('/detach')) { world.cards = []; return reply({}); }
      if (path === '/setup_intents') return reply({ client_secret: 'seti_secret' });
      if (path === '/payment_intents') {
        if (world.decline) return reply({ error: { message: 'Your card was declined.' } }, 402);
        world.charges.push({ amount: Number(f.amount), key: o.headers['Idempotency-Key'] });
        return reply({ id: 'pi_' + world.charges.length, status: 'succeeded' });
      }
    }
    throw new Error('unexpected fetch ' + url);
  };
  const store = new Map(); let alarm = null, sender;
  const env = {
    DB: { prepare: (s) => prep(s), batch: async (list) => { db.exec('BEGIN'); try { const r = list.map((s) => s.go()); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } } },
    SENDER: { idFromName: () => 'q', get: () => ({ fetch: () => sender.fetch() }) },
    ALLOWED_ORIGINS: 'http://localhost:8788', SITE_URL: 'http://localhost:8788', SMS_API_BASE: 'https://sms.test', ADMIN_EMAIL: 'owner@example.com',
    SMS_API_KEY: 'k', SMS_WEBHOOK_SECRET: 'hook', ADMIN_TOKEN: 'admin-pass', BREVO_API_KEY: 'b', STRIPE_SECRET_KEY: 'sk_test', SENDER_EMAIL: 's@example.com', SENDER_NAME: 'Everything Shul',
  };
  sender = new Sender({ storage: { get: async (k) => store.get(k), put: async (k, v) => store.set(k, v), getAlarm: async () => alarm, setAlarm: async (t) => { alarm = t; } } }, env);
  const waits = [];
  const fetchWorker = (req) => worker.fetch(req, env, { waitUntil: (p) => waits.push(p) });
  // Run the queue until nothing is due in the next few seconds.
  const drain = async () => { await Promise.all(waits.splice(0)); for (let i = 0; i < 40; i++) { await sender.alarm(); if (alarm > Date.now() + 5000) break; } };
  return { env, world, db, fetchWorker, drain, sender, store };
}
