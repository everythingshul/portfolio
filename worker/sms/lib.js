export const fail = (message, status = 400) => Object.assign(new Error(message), { status });
export const id = () => { const b = crypto.getRandomValues(new Uint8Array(18)); return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_'); };
export const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
export const oneLine = (v, max) => clean(v, max).replace(/[\r\n]+/g, ' ');
export const esc = (x) => String(x ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (c) => '$' + (c / 100).toFixed(2);
export const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
export const safeEqual = (a, b) => { if (!a || !b || a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; };

export const all = async (env, sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results || [];
export const first = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).first();
export const run = (env, sql, ...a) => env.DB.prepare(sql).bind(...a).run();
export const stmt = (env, sql, ...a) => env.DB.prepare(sql).bind(...a);

// Credits that can be spent now. Top-ups wait while the monthly plan's payment is failing.
export const topupCredits = (a) => (a.sub_status === 'past_due' ? 0 : a.topup_credits);
export const credits = (a) => a.monthly_credits + topupCredits(a) + a.purchased_credits;

// The account's own number while it is paid for (or a failed renewal is still being retried), else ''.
export const activeNumber = (a) => (a.own_number && ['active', 'canceling', 'past_due'].includes(a.num_status) ? a.own_number : '');
export const NUMBER_CENTS = 499;   // a month, for an own number

// US and Canada numbers only (keeps premium international numbers from being billed to us). Returns 10 digits or ''.
export const phone10 = (v) => {
  let d = String(v ?? '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? d : '';
};

export const DEFAULTS = {
  payg_enabled: '0', payg_rate_cents: '3',   // pay as you go is prepaid: price of one credit, in cents
  topup_min_cents: '1000',                   // smallest amount that can be added at once
  mms_credits: '5', free_credits: '0', stripe_pk: '',
  gsm_chars: '153', uni_chars: '67',           // characters per credit, as our provider counts them: basic English / Hebrew, emoji and the rest
  sms_number: '',                            // the one number everything is sent from (10 digits)
};
export async function settings(env) {
  const out = { ...DEFAULTS };
  for (const r of await all(env, 'SELECT k, v FROM settings')) out[r.k] = r.v;
  return out;
}

// Counted the way our provider counts: 153 characters per credit in the basic alphabet, 67 once there is Hebrew, emoji or
// anything else outside it. sms/portal/portal.js has the same rule for the live count: change both together.
const GSM = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM2 = '^{}\\[~]|€';
export function measure(s, text) {
  let n = 0, unicode = false;
  for (const c of text) {
    if (GSM.includes(c)) n += 1; else if (GSM2.includes(c)) n += 2;
    else { unicode = true; break; }
  }
  const length = unicode ? text.length : n, per = Number(unicode ? s.uni_chars : s.gsm_chars);
  return { unicode, length, per, parts: Math.max(1, Math.ceil(length / per)) };
}
// Every text starts with the organization's name: one number is shared, so people must see who it is from.
export const fullText = (org, body) => (body ? `${org}: ${body}` : org);
// What a broadcast actually says. The owner's account chooses the branding per message (brand: both, header, none);
// everyone else always gets their organization's name.
export const branded = (a, b) => {
  if (b.brand === 'noheader') return b.body;   // an account with its own number may leave its name off
  if (!b.brand) return fullText(a.org, b.body);
  const text = b.brand === 'none' ? b.body : fullText(a.org, b.body);
  return b.brand === 'both' ? text + SIGNATURE : text;
};
// A picture costs the text itself plus a fixed extra.
export const creditsFor = (s, text, image) => measure(s, text).parts + (image ? Number(s.mms_credits) : 0);

// Accounts on one-time packages (bought one, no monthly plan) send without our link.
export const noLink = async (env, aid) => !!aid && !!(await first(env, `SELECT 1 x FROM accounts a WHERE a.id = ? AND a.sub_status IS NULL
  AND EXISTS (SELECT 1 FROM payments p WHERE p.account_id = a.id AND p.kind = 'onetime' AND p.status = 'paid')`, aid));
// Our link, added under a message only when it does not add a credit, however long the message is.
export const SIGNATURE = '\n\n-\nSent with everythingshul.com/sms';
export const signed = (s, text, image) => (!/everythingshul\.com/i.test(text) && creditsFor(s, text + SIGNATURE, image) === creditsFor(s, text, image) ? text + SIGNATURE : text);

export async function limit(env, key, max, windowMs) {
  const since = Date.now() - windowMs;
  const r = await first(env, 'SELECT COUNT(*) c FROM attempts WHERE k = ? AND at > ?', key, since);
  if (r.c >= max) throw fail('Too many tries. Please wait a while and try again.', 429);
  await run(env, 'INSERT INTO attempts (k, at) VALUES (?, ?)', key, Date.now());
}

export async function email(env, to, subject, lines, button, replyTo) {
  if (!env.MAIN && !env.BREVO_API_KEY) return false;
  const html = `<div style="background:#0a0f1a;padding:32px 16px;font-family:'Segoe UI',Tahoma,sans-serif"><div style="max-width:520px;margin:0 auto;background:#0d1526;border-radius:12px;padding:32px;color:#e8eef7">
<img src="${env.SITE_URL}/assets/logo-light.png" alt="Everything Shul" style="height:44px;margin-bottom:20px"><h1 style="font-family:Georgia,serif;font-size:22px;margin:0 0 14px">${esc(subject)}</h1>
${lines.map((l) => `<p style="line-height:1.6;margin:0 0 12px">${esc(l)}</p>`).join('')}
${button ? `<p style="margin:22px 0 0"><a href="${esc(button.url)}" style="background:#25a9ea;color:#06101c;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600">${esc(button.label)}</a></p>` : ''}</div></div>`;
  try {
    if (env.MAIN) return await env.MAIN.email(to, subject, html, replyTo);
    const res = await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sender: { name: env.SENDER_NAME, email: env.SENDER_EMAIL }, replyTo: { email: replyTo || env.ADMIN_EMAIL }, to: [{ email: to }], subject, htmlContent: html }) });
    return res.ok;
  } catch { return false; }
}
