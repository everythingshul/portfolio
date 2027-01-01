// Everything Shul texting (everythingshul.com/sms). Customer portal API, admin API, SimpleSender webhook, and the send queue.
//   POST /auth/*        sign up, sign in, password reset
//   GET  /public        packages and prices for the /sms page
//   POST /hook/sms      incoming texts from SimpleSender (HMAC signed)
//   *    /admin/*       Bearer ADMIN_TOKEN
//   *    everything else: signed-in customer (portal.js)
import { fail, all, settings, safeEqual, limit } from './lib.js';
import { authRoutes, session, portalRoutes, TERMS_VERSION } from './portal.js';
import { adminRoutes } from './admin.js';
import { tick, webhook } from './send.js';
import { billingJobs, nextRetry } from './billing.js';

export class Sender {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
  // Wake up now (or keep an earlier alarm).
  async fetch() {
    const cur = await this.ctx.storage.getAlarm();
    if (cur == null || cur > Date.now() + 1000) await this.ctx.storage.setAlarm(Date.now() + 200);
    return new Response('ok');
  }
  async alarm() {
    let next = Date.now() + 60000;
    try {
      // Billing runs on its own turn so texts and card calls never share one run's call limit.
      const due = Math.min((await this.ctx.storage.get('billingDue')) || 0, (await nextRetry(this.env)) || Infinity);
      if (due <= Date.now()) {
        await this.ctx.storage.put('billingDue', Date.now() + 36e5);
        if (await billingJobs(this.env)) await this.ctx.storage.put('billingDue', Date.now() + 15000);
        next = Date.now() + 1000;
      } else next = Math.min(await tick(this.env), due);
    } catch (e) { console.error('queue', e.stack || e.message); }
    await this.ctx.storage.setAlarm(next);
  }
}
const poke = (env) => env.SENDER.get(env.SENDER.idFromName('queue')).fetch('https://queue/poke');

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url), path = url.pathname.replace(/\/+$/, '') || '/';
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim());
    const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : 'null',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', Vary: 'Origin' };
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    try {
      if (path === '/hook/sms' && request.method === 'POST') { const r = await webhook(env, request); ctx.waitUntil(poke(env)); return json(r); }
      if (origin && !allowed.includes(origin)) return json({ error: 'Not allowed' }, 403);
      const ip = request.headers.get('CF-Connecting-IP') || 'local';
      const isForm = (request.headers.get('Content-Type') || '').startsWith('multipart/');
      let body = {};
      if (request.method === 'POST' && !isForm) {
        const raw = await request.text();
        if (raw.length > 700_000) throw fail('Too much at once. Upload in smaller files.', 413);
        try { body = raw ? JSON.parse(raw) : {}; } catch { throw fail('Bad request'); }
      }
      if (path === '/public') {
        const s = await settings(env);
        ctx.waitUntil(poke(env));
        return json({ plans: await all(env, 'SELECT id, type, name, price_cents, credits, blurb FROM plans WHERE active = 1 ORDER BY sort, price_cents'),
          payg: s.payg_enabled === '1' ? { rate: Number(s.payg_rate_cents), min: Number(s.topup_min_cents) } : null, mms: Number(s.mms_credits), gsm: Number(s.gsm_chars), uni: Number(s.uni_chars), free: Number(s.free_credits), number: s.sms_number, terms: TERMS_VERSION });
      }
      if (path.startsWith('/auth/') && request.method === 'POST') return json(await authRoutes(env, path, body, ip));
      if (path.startsWith('/admin/')) {
        const t = (request.headers.get('Authorization') || '').replace('Bearer ', '');
        if (!(env.MAIN ? await env.MAIN.checkAdmin(t) : safeEqual(t, env.ADMIN_TOKEN))) { await limit(env, 'admin:' + ip, 10, 9e5); throw fail('Wrong password.', 401); }
        const done = await adminRoutes(env, request.method, path, url, body);
        if (path === '/admin/account') ctx.waitUntil(poke(env));   // a card retry may now be waiting
        return json(done);
      }
      const a = await session(env, request);
      // Everything here that changes something is a POST.
      if (request.method !== 'POST' && !['/me', '/groups', '/contacts', '/broadcasts', '/billing', '/forms', '/forms/results', '/export', '/saved', '/chats', '/chats/thread'].includes(path)) throw fail('Not found', 404);
      const out = await portalRoutes(env, request, a, path, url, body);
      if (path === '/broadcasts/create' || path === '/forms/send' || path === '/forms/mark' || path === '/forms/save' || path === '/buy' || path === '/topup' || path === '/chats/send') ctx.waitUntil(poke(env));
      return json(out);
    } catch (e) {
      if (!e.status) console.error(e.stack || e.message);
      return json({ error: e.status ? e.message : 'Something went wrong. Please try again.' }, e.status || 500);
    }
  },
};
