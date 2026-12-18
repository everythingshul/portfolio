// App downloads. The download button on the site points at GET /dl/<app>: every click is counted, the owner gets an email with the
// details, then the visitor gets the file. No IP address is stored or emailed; only country, city, device, browser and where the click came from.
//
// Where the file comes from, in this order:
//   1. a file uploaded in the admin page (Apps tab), kept in KV in 20 MB pieces
//   2. AIRCHAT_APK_URL on the Worker (for example a GitHub release link)
//   3. assets/downloads/AirChat.apk on the site
import { parseUA, BOTS } from './stats.js';
import { brevo } from './mail.js';
import { shell, esc, C } from './emails.js';

export const APPS = {
  airchat: { name: 'AirChat', file: 'assets/downloads/AirChat.apk', envKey: 'AIRCHAT_APK_URL', fileName: 'AirChat' },
};

const CHUNK = 20 * 1024 * 1024;          // KV holds values up to 25 MB
const MAX_APP = 95 * 1024 * 1024;        // a request to a Worker can be 100 MB
const APK_TYPE = 'application/vnd.android.package-archive';
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const metaKey = (id) => `app:${id}:meta`;
const partKey = (id, up, i) => `app:${id}:${up}:${i}`;

const NY = (ms) => new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
const s = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

async function available(target) {
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
    const r = await fetch(target, { method: 'HEAD', redirect: 'follow', signal: ctl.signal }); clearTimeout(t);
    return r.ok;
  } catch { return false; }
}

/* ------------------------------------------------------------------ the uploaded file */
export const appMeta = (env, id) => env.CHAT.get(metaKey(id), 'json');

async function dropParts(env, id, meta) {
  if (!meta) return;
  for (let i = 0; i < meta.chunks; i++) await env.CHAT.delete(partKey(id, meta.up, i)).catch(() => {});
}

/** The file arrives as the request body (not a form), so a big file is never held in memory all at once. */
export async function appUpload(request, url, env) {
  const id = url.searchParams.get('app') || ''; const app = APPS[id];
  if (!app) throw bad('Unknown app.', 404);
  const declared = Number(request.headers.get('Content-Length') || 0);
  if (declared > MAX_APP) throw bad(`That file is too big. The limit is ${Math.floor(MAX_APP / 1048576)} MB.`, 413);
  if (!request.body) throw bad('No file received.');
  let name = ''; try { name = decodeURIComponent(request.headers.get('X-File-Name') || ''); } catch { /* ignore */ }
  const version = s(url.searchParams.get('version'), 20).replace(/[^\w.\-+ ]/g, '');
  const old = await appMeta(env, id);
  const up = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
  const reader = request.body.getReader();
  let buf = new Uint8Array(CHUNK), len = 0, parts = 0, total = 0, first = true;
  const flush = async () => { if (!len) return; await env.CHAT.put(partKey(id, up, parts), buf.slice(0, len)); parts++; len = 0; };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (first) { first = false; if (value.length < 4 || value[0] !== 0x50 || value[1] !== 0x4b || value[2] !== 3 || value[3] !== 4) throw bad('That does not look like an Android app file (.apk).'); }
      total += value.length;
      if (total > MAX_APP) throw bad(`That file is too big. The limit is ${Math.floor(MAX_APP / 1048576)} MB.`, 413);
      let off = 0;
      while (off < value.length) {
        const n = Math.min(CHUNK - len, value.length - off);
        buf.set(value.subarray(off, off + n), len); len += n; off += n;
        if (len === CHUNK) await flush();
      }
    }
    await flush();
    if (total < 1024) throw bad('No file received.');
  } catch (e) { await dropParts(env, id, { up, chunks: parts + 1 }); throw e; }
  const meta = { up, chunks: parts, size: total, version, name: s(name, 120).replace(/["\\/]/g, '') || `${app.fileName}.apk`, uploaded: Date.now() };
  await env.CHAT.put(metaKey(id), JSON.stringify(meta));
  await dropParts(env, id, old);   // the old file goes only once the new one is saved
  return meta;
}

export async function appRemove(env, id) {
  if (!APPS[id]) throw bad('Unknown app.', 404);
  const meta = await appMeta(env, id);
  await env.CHAT.delete(metaKey(id));
  await dropParts(env, id, meta);
}

/** Streams the uploaded file piece by piece. */
export function serveApp(env, ctx, id, meta) {
  const ts = typeof FixedLengthStream !== 'undefined' ? new FixedLengthStream(meta.size) : new TransformStream();
  const w = ts.writable.getWriter();
  const pump = (async () => {
    try {
      for (let i = 0; i < meta.chunks; i++) {
        const b = await env.CHAT.get(partKey(id, meta.up, i), 'arrayBuffer');
        if (!b) throw new Error('missing piece');
        await w.write(new Uint8Array(b));
      }
      await w.close();
    } catch (e) { await w.abort(e).catch(() => {}); }
  })();
  if (ctx && ctx.waitUntil) ctx.waitUntil(pump);
  const base = `${APPS[id].fileName}${meta.version ? '-' + meta.version : ''}.apk`.replace(/[^\w.\-]/g, '_');
  return new Response(ts.readable, { status: 200, headers: { 'Content-Type': APK_TYPE, 'Content-Length': String(meta.size), 'Content-Disposition': `attachment; filename="${base}"`, 'Cache-Control': 'no-store' } });
}

export async function appsList(env) {
  const out = [];
  for (const [id, app] of Object.entries(APPS)) {
    const meta = await appMeta(env, id);
    let downloads = 0;
    if (env.STATS) { try { downloads = (await env.STATS.prepare('SELECT COUNT(*) n FROM downloads WHERE app = ? AND bot = 0').bind(id).first()).n; } catch { /* table not there yet */ } }
    out.push({ id, name: app.name, file: meta ? { size: meta.size, version: meta.version, name: meta.name, uploaded: meta.uploaded } : null, fallback: env[app.envKey] ? 'link' : 'site', downloads });
  }
  return out;
}

/* ------------------------------------------------------------------ the button */
function notice(app, d, total, served, siteUrl) {
  const row = (k, v) => (v ? `<tr><td style="padding:5px 14px 5px 0;color:${C.muted};white-space:nowrap;vertical-align:top;">${esc(k)}</td><td style="padding:5px 0;color:${C.dark};">${esc(v)}</td></tr>` : '');
  const content = `<h1 style="margin:0 0 14px;font-family:Georgia,'Times New Roman',serif;font-weight:normal;font-size:24px;color:${C.dark};">${esc(app.name)} was downloaded</h1>
<p style="margin:0 0 16px;">Someone just pressed the download button for <strong>${esc(app.name)}${d.version ? ' ' + esc(d.version) : ''}</strong>. That is <strong>download number ${total}</strong> so far.</p>
${served ? '' : `<p style="margin:0 0 16px;padding:10px 12px;background:#fff4e5;border:1px solid #f0c98a;border-radius:6px;">The app file could not be found, so this visitor did not get it. Upload it in the admin page (Apps tab) and they can try again.</p>`}
<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:14px;margin:0 0 18px;">
${row('When', d.when)}${row('Where', [d.city, d.region, d.country].filter(Boolean).join(', '))}${row('Device', [d.device, d.os].filter(Boolean).join(', '))}${row('Browser', d.browser)}
${row('Language', d.lang)}${row('Came from', d.ref)}${row('Button was on', d.page)}</table>
<p style="margin:0 0 22px;font-size:13px;color:${C.muted};">No IP address is kept or sent. The totals are in the admin page under Analytics, then Conversions.</p>`;
  return shell({ siteUrl, preheader: `${app.name} download number ${total}`, title: `${app.name} download`, content });
}

export async function downloadClick(request, url, env, ctx) {
  const id = url.pathname.split('/')[2] || '';
  const app = APPS[id];
  if (!app) return new Response('Not found', { status: 404 });
  const ua = request.headers.get('User-Agent') || '';
  const bot = !ua || BOTS.test(ua) ? 1 : 0;
  const cf = request.cf || {};
  const { browser, os, device } = parseUA(ua, 0, 0);
  const ref = s(request.headers.get('Referer'), 200);
  let refShow = 'direct link'; try { if (ref) { const u = new URL(ref); refShow = u.host + u.pathname; } } catch { refShow = ref; }
  const page = s(url.searchParams.get('from'), 100) || (() => { try { return ref ? new URL(ref).pathname : ''; } catch { return ''; } })();
  const lang = s((request.headers.get('Accept-Language') || '').split(',')[0], 12);
  const now = Date.now();
  const meta = await appMeta(env, id).catch(() => null);
  const target = env[app.envKey] || `${env.SITE_URL}/${app.file}`;
  const served = meta ? true : bot ? true : await available(target);

  const record = async () => {
    let total = 0;
    if (env.STATS) {
      try {
        await env.STATS.prepare('INSERT INTO downloads (ts, app, country, region, city, device, os, browser, lang, ref, page, bot, served) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
          .bind(now, id, s(cf.country, 3), s(cf.region, 60), s(cf.city, 60), device, os, browser, lang, ref, page, bot, served ? 1 : 0).run();
        total = (await env.STATS.prepare('SELECT COUNT(*) n FROM downloads WHERE app = ? AND bot = 0').bind(id).first()).n;
      } catch (e) { console.error('download log', e && e.message); }
    }
    if (bot || !env.ADMIN_EMAIL || !env.BREVO_API_KEY) return;
    // keep a flood of clicks from flooding the inbox: every click is counted, but at most 30 emails an hour per visitor address
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown'; const key = `rl:dl:${ip}:${Math.floor(now / 3600000)}`;
    const n = parseInt((await env.CHAT.get(key)) || '0', 10); if (n >= 30) return;
    await env.CHAT.put(key, String(n + 1), { expirationTtl: 7200 });
    try {
      await brevo(env, { to: [{ email: env.ADMIN_EMAIL }], subject: `${app.name} download${total ? ' #' + total : ''}${served ? '' : ' (file missing)'}`,
        htmlContent: notice(app, { when: NY(now), city: s(cf.city, 60), region: s(cf.region, 60), country: s(cf.country, 3), device, os, browser, lang, ref: refShow, page, version: meta && meta.version }, total || '?', served, env.SITE_URL) });
    } catch (e) { console.error('download email', e && e.message); }
  };
  if (ctx && ctx.waitUntil) ctx.waitUntil(record()); else await record();

  if (meta) return serveApp(env, ctx, id, meta);
  if (served) return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'no-store' } });
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(app.name)}</title><body style="font:17px/1.5 system-ui,sans-serif;background:#0a0f1a;color:#f4f7fc;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center"><div><h1 style="font-weight:600">${esc(app.name)} is not ready to download yet</h1><p>We have been told you tried, and we will be in touch. You can also write to <a style="color:#25a9ea" href="mailto:everythingshul@gmail.com">everythingshul@gmail.com</a>.</p><p><a style="color:#25a9ea" href="${esc(env.SITE_URL)}/#${esc(id)}">Back to the site</a></p></div></body>`,
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

/** Totals for the admin page. Clicks from robots are kept in the table but not counted here. */
export async function downloadStats(db, from, to) {
  const q = (sql, ...a) => db.prepare(sql).bind(...a).all().then((r) => r.results || []);
  const [rng, all, byApp, recent] = await Promise.all([
    q('SELECT COUNT(*) n, SUM(served = 0) missing FROM downloads WHERE bot = 0 AND ts >= ? AND ts < ?', from, to),
    q('SELECT COUNT(*) n FROM downloads WHERE bot = 0'),
    q('SELECT app, COUNT(*) n, MAX(ts) last FROM downloads WHERE bot = 0 AND ts >= ? AND ts < ? GROUP BY app ORDER BY n DESC', from, to),
    q('SELECT ts, app, country, region, city, device, os, browser, ref, page, served FROM downloads WHERE bot = 0 AND ts >= ? AND ts < ? ORDER BY ts DESC LIMIT 25', from, to),
  ]);
  return { range: rng[0] ? rng[0].n : 0, missing: rng[0] ? rng[0].missing || 0 : 0, total: all[0] ? all[0].n : 0, byApp, recent, names: Object.fromEntries(Object.entries(APPS).map(([k, v]) => [k, v.name])) };
}
