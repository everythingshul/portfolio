// What a signed-in customer can do. Incoming texts are never returned from here.
import { fail, id, sha, clean, oneLine, phone10, all, first, run, stmt, settings, limit, email, safeEqual, branded, measure, creditsFor, credits, activeNumber, NUMBER_CENTS } from './lib.js';
import * as chats from './chats.js';
import * as forms from './forms.js';
import * as bill from './billing.js';
import { audienceSql, RESERVED } from './send.js';
import { cleanRule, nextTime } from './repeat.js';

export const TERMS_VERSION = '2026-12-28.3';
const ZONE = 'America/New_York';   // Eastern, unless the account chooses another
const zoneOk = (tz) => { try { return !!new Intl.DateTimeFormat('en-US', { timeZone: tz }) && /^[A-Za-z_]+(\/[A-Za-z_+\-0-9]+)+$/.test(tz); } catch { return false; } };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function token(env, accountId, kind, days) {
  const t = id() + id();
  await run(env, 'INSERT INTO tokens (hash, account_id, kind, expires) VALUES (?,?,?,?)', await sha(t), accountId, kind, Date.now() + days * 864e5);
  return t;
}
const readToken = async (env, t, kind) => first(env, 'SELECT account_id FROM tokens WHERE hash = ? AND kind = ? AND expires > ?', await sha(String(t || '')), kind, Date.now());
// The browser stretches the password (slow PBKDF2) before sending it, so the free plan's CPU limit is never hit; we only store a salted hash of that.
const pwOk = (v) => /^[0-9a-f]{64}$/.test(v || '');
const sendVerify = async (env, a) => email(env, a.email, 'Confirm your email', ['Click to confirm your email and start sending.'], { label: 'Confirm email', url: `${env.SITE_URL}/sms/portal/#verify=${await token(env, a.id, 'verify', 3)}` });

export async function authRoutes(env, path, b, ip) {
  const mail = oneLine(b.email, 200).toLowerCase();
  if (path === '/auth/signup') {
    await limit(env, 'signup:' + ip, 5, 36e5);
    const name = oneLine(b.name, 80), org = oneLine(b.org, 40), phone = phone10(b.phone);
    if (!name || !org) throw fail('Enter your name and your organization or business name.');
    if (!EMAIL_RE.test(mail)) throw fail('Enter a valid email address.');
    if (!phone) throw fail('Enter a valid US or Canada phone number.');
    if (!pwOk(b.password)) throw fail('Choose a password of at least 8 characters.');
    if (!b.accept) throw fail('Please accept the terms and privacy policy.');
    if (await first(env, 'SELECT 1 x FROM accounts WHERE email = ?', mail)) throw fail('There is already an account with that email. Sign in instead.', 409);
    const s = await settings(env), aid = id(), salt = id(), free = Number(s.free_credits) || 0;
    await run(env, 'INSERT INTO accounts (id, email, salt, hash, name, org, phone, purchased_credits, terms_version, terms_at, terms_ip, created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      aid, mail, salt, await sha(salt + b.password), name, org, phone, free, TERMS_VERSION, Date.now(), ip, Date.now());
    await sendVerify(env, { id: aid, email: mail });
    await email(env, env.ADMIN_EMAIL, 'New texting account', [`${org} (${name}), ${mail}, ${phone}`]);
    return { token: await token(env, aid, 'session', 30) };
  }
  if (path === '/auth/login') {
    await limit(env, 'login:' + ip, 20, 9e5); await limit(env, 'login:' + mail, 10, 9e5);
    const a = await first(env, 'SELECT * FROM accounts WHERE email = ?', mail);
    if (!a || !pwOk(b.password) || !safeEqual(a.hash, await sha(a.salt + b.password))) throw fail('Wrong email or password.', 401);
    return { token: await token(env, a.id, 'session', 30) };
  }
  if (path === '/auth/forgot') {
    await limit(env, 'forgot:' + ip, 5, 36e5);
    const a = await first(env, 'SELECT id, email FROM accounts WHERE email = ?', mail);
    if (a) await email(env, a.email, 'Reset your password', ['This link works for one day. Ignore this email if you did not ask.'], { label: 'Choose a new password', url: `${env.SITE_URL}/sms/portal/#reset=${await token(env, a.id, 'reset', 1)}&email=${encodeURIComponent(a.email)}` });
    return { ok: true };
  }
  if (path === '/auth/reset') {
    const t = await readToken(env, b.token, 'reset');
    if (!t || !pwOk(b.password)) throw fail('That link has expired. Ask for a new one.');
    const salt = id();
    await env.DB.batch([
      stmt(env, 'UPDATE accounts SET salt = ?, hash = ?, verified = 1 WHERE id = ?', salt, await sha(salt + b.password), t.account_id),
      stmt(env, `DELETE FROM tokens WHERE account_id = ? AND kind IN ('session','reset')`, t.account_id),
    ]);
    return { token: await token(env, t.account_id, 'session', 30) };
  }
  if (path === '/auth/verify') {
    const t = await readToken(env, b.token, 'verify');
    if (!t) throw fail('That link has expired.');
    await run(env, 'UPDATE accounts SET verified = 1 WHERE id = ?', t.account_id);
    return { ok: true };
  }
  throw fail('Not found', 404);
}

export async function session(env, request) {
  const t = await readToken(env, (request.headers.get('Authorization') || '').replace('Bearer ', ''), 'session');
  const a = t && await first(env, 'SELECT * FROM accounts WHERE id = ?', t.account_id);
  if (!a) throw fail('Please sign in.', 401);
  return a;
}

const ownGroup = async (env, a, gid) => (await first(env, 'SELECT * FROM groups WHERE id = ? AND account_id = ?', gid || '', a.id)) || Promise.reject(fail('Group not found.', 404));
const ids = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 2000) : []);

async function saveGroup(env, a, b) {
  const name = oneLine(b.name, 60), welcome = oneLine(b.welcome, 120);
  const keyword = oneLine(b.keyword, 30).toUpperCase() || null;
  if (!name) throw fail('Name the group.');
  if (keyword && !/^[A-Z0-9]{3,20}$/.test(keyword)) throw fail('A shortcode is 3 to 20 letters or numbers, no spaces.');
  if (keyword && RESERVED.includes(keyword)) throw fail('That word is reserved. Choose another shortcode.');
  if (b.id) await ownGroup(env, a, b.id);
  const gid = b.id || id();
  if (keyword && await first(env, 'SELECT 1 x FROM forms WHERE account_id = ? AND keyword = ?', a.id, keyword)) throw fail('One of your forms uses that word. Choose another.', 409);
  try {
    if (b.id) await run(env, 'UPDATE groups SET name = ?, keyword = ?, welcome = ? WHERE id = ?', name, keyword, welcome, b.id);
    else await run(env, 'INSERT INTO groups (id, account_id, name, keyword, welcome, created) VALUES (?,?,?,?,?,?)', gid, a.id, name, keyword, welcome, Date.now());
  } catch (e) {
    if (/UNIQUE/i.test(e.message)) throw fail('That shortcode is taken. Choose another.', 409);
    throw e;
  }
  return { ok: true, id: gid };
}

async function addContacts(env, a, b) {
  if (!b.consent) throw fail('Please confirm these people agreed to get your texts.');
  if (b.group_id) await ownGroup(env, a, b.group_id);
  const rows = new Map();
  let skipped = 0;
  for (const r of (Array.isArray(b.contacts) ? b.contacts : []).slice(0, 5000)) {
    const phone = phone10(r.phone);
    if (phone) rows.set(phone, { i: id(), p: phone, f: oneLine(r.first, 60), l: oneLine(r.last, 60) }); else skipped++;
  }
  if (!rows.size) throw fail('No valid US or Canada phone numbers found.');
  const json = JSON.stringify([...rows.values()]);
  const q = [stmt(env, `INSERT INTO contacts (id, account_id, phone, first, last, source, created)
    SELECT json_extract(value,'$.i'), ?1, json_extract(value,'$.p'), json_extract(value,'$.f'), json_extract(value,'$.l'), 'upload', ?2 FROM json_each(?3) WHERE true
    ON CONFLICT (account_id, phone) DO UPDATE SET first = COALESCE(NULLIF(excluded.first,''), first), last = COALESCE(NULLIF(excluded.last,''), last)`, a.id, Date.now(), json)];
  if (b.group_id) q.push(stmt(env, `INSERT OR IGNORE INTO members (group_id, contact_id) SELECT ?1, id FROM contacts WHERE account_id = ?2 AND phone IN (SELECT json_extract(value,'$.p') FROM json_each(?3))`, b.group_id, a.id, json));
  await env.DB.batch(q);
  return { added: rows.size, skipped };
}

const BRANDS = ['both', 'header', 'none'];
async function composeInfo(env, a, b) {
  const s = await settings(env);
  const body = clean(b.body, 1200);
  const numbers = [...new Set((Array.isArray(b.numbers) ? b.numbers : []).slice(0, 1000).map(phone10).filter(Boolean))];
  const targets = JSON.stringify({ g: ids(b.groups), n: numbers });
  const n = (await first(env, `SELECT COUNT(*) c FROM (${audienceSql})`, a.id, targets)).c;
  const stopped = numbers.length ? (await first(env, 'SELECT COUNT(*) c FROM optouts WHERE phone IN (SELECT value FROM json_each(?))', JSON.stringify(numbers))).c : 0;
  const brand = a.house ? (BRANDS.includes(b.brand) ? b.brand : '') : b.brand === 'noheader' && activeNumber(a) ? 'noheader' : null;
  const text = branded(a, { body, brand }), each = creditsFor(s, text, b.image_url), m = measure(s, text);
  return { s, brand, body, targets, numbers, recipients: n, stopped, each, total: n * each, parts: m.parts, length: m.length };
}

async function createBroadcast(env, a, b) {
  if (!a.verified) throw fail('Confirm your email first (check your inbox).', 403);
  if (a.status !== 'active') throw fail('Your account is suspended. Contact us.', 403);
  const c = await composeInfo(env, a, b);
  if (!c.recipients) throw fail('Choose a group with people in it, or add a number.');
  if (c.numbers.length && !b.consent) throw fail('Please confirm the people you typed in agreed to get your texts.');
  const image = b.image_url && /^https:\/\/[^\s"'<>]+$/.test(b.image_url) ? b.image_url : null;
  if (!c.body && !image) throw fail('Write a message or add a picture.');
  if (a.house && !c.brand) throw fail('Choose the branding for this message.');
  // When: now, one time, several chosen dates, or a repeating rule.
  const rule = b.repeat ? cleanRule({ ...b.repeat, tz: a.tz || ZONE }) : null;
  let times = [];
  if (rule) {
    const t = nextTime(rule, Date.now());
    if (!t) throw fail('That end date leaves nothing to send.');
    times = [t];
  } else {
    const chosen = Array.isArray(b.send_ats) && b.send_ats.length ? b.send_ats : b.send_at ? [b.send_at] : [];
    if (chosen.length > 60) throw fail('Choose up to 60 dates at a time.');
    times = [...new Set(chosen.map(Number))].sort((x, y) => x - y);
    if (times.some((t) => !Number.isFinite(t) || t > Date.now() + 366 * 864e5)) throw fail('Choose times within the next year.');
    if (times.some((t) => t < Date.now() - 6e4)) throw fail(times.length > 1 ? 'One of those times has passed.' : 'That time has passed.');
    if (!times.length) times = [Date.now()];
  }
  if ((await first(env, `SELECT COUNT(*) c FROM broadcasts WHERE account_id = ? AND status = 'scheduled'`, a.id)).c + times.length > 200) throw fail('You have too many messages waiting. Cancel some first.');
  const have = credits(a);
  if (c.total > have && !bill.autoOn(a, c.s)) throw fail(`Not enough credits: this needs ${c.total}, you have ${have}.`, 402);
  const made = times.map((t) => ({ id: id(), t }));
  await env.DB.batch(made.map((m) => stmt(env, `INSERT INTO broadcasts (id, account_id, body, image_url, targets, send_at, status, recipients, credits_each, created, repeat_rule, brand) VALUES (?,?,?,?,?,?,'scheduled',?,?,?,?,?)`,
    m.id, a.id, c.body, image, c.targets, m.t, c.recipients, c.each, Date.now(), rule && JSON.stringify(rule), c.brand)));
  return { id: made[0].id, send_at: made[0].t, count: made.length };
}

// Sending a form is a message of its first question; History, credits and refunds work as for any message.
async function sendForm(env, a, b) {
  const f = await forms.formForSend(env, a, b.form_id), test = f.kind === 'test';
  // A test goes out as an invitation (at its opening time, if that is still ahead); a form starts with its first question.
  const { id: bid } = await createBroadcast(env, a, { groups: b.groups, numbers: b.numbers, consent: b.consent, brand: b.brand,
    body: test ? forms.invite(a, f) : forms.question(f, 0), ...(test && f.opens > Date.now() ? { send_at: f.opens } : {}) });
  await run(env, 'UPDATE broadcasts SET form_id = ? WHERE id = ?', f.id, bid);
  return { id: bid };
}

async function uploadImage(env, a, request) {
  if (!env.SMS_API_KEY) throw fail('Pictures are not available yet.', 503);
  await limit(env, 'img:' + a.id, 30, 36e5);
  const file = (await request.formData()).get('file');
  if (!file || typeof file === 'string' || !/^image\/(jpeg|png|gif)$/.test(file.type) || file.size > 1_500_000) throw fail('Choose a JPG, PNG or GIF picture under 1.5 MB.');
  const form = new FormData();
  form.append('file', file, file.name || 'picture.jpg');
  const res = await fetch(`${env.SMS_API_BASE}/v1/messages/upload-image`, { method: 'POST', headers: { Authorization: `Bearer ${env.SMS_API_KEY}` }, body: form });
  const d = await res.json().catch(() => ({}));
  if (!res.ok || !d.url) throw fail('The picture could not be uploaded. Try again.', 502);
  return { url: d.url };
}

export async function portalRoutes(env, request, a, path, url, b) {
  const get = request.method === 'GET';
  if (get && path === '/me') {
    const s = await settings(env);
    const counts = await first(env, `SELECT (SELECT COUNT(*) FROM contacts WHERE account_id = ?1) contacts, (SELECT COUNT(*) FROM groups WHERE account_id = ?1) groups,
      (SELECT COALESCE(SUM(sent),0) FROM broadcasts WHERE account_id = ?1) sent, (SELECT COUNT(*) FROM broadcasts WHERE account_id = ?1 AND status = 'scheduled') scheduled,
      (SELECT COALESCE(-SUM(delta),0) FROM ledger WHERE account_id = ?1 AND at > ?2 AND (reason LIKE 'Sent%' OR reason LIKE 'Returned%')) used30`, a.id, Date.now() - 30 * 864e5);
    return { account: { email: a.email, name: a.name, org: a.org, verified: !!a.verified, status: a.status, house: !!a.house, chat: !!await chats.line(env, a), unread: await chats.unread(env, a), monthly: a.monthly_credits, purchased: a.purchased_credits, topup: a.topup_credits, tz: a.tz || ZONE, sms_topup: !!a.sms_topup,
      own_number: activeNumber(a), num_status: a.num_status, num_until: a.num_until, num_agreed: !!a.num_agreed, payg: !!a.payg, reload: a.reload_cents,
      plan_id: a.plan_id, plan: a.plan_name, price: a.sub_price, sub_status: a.sub_status, period_end: a.period_end }, counts,
      number: activeNumber(a) || s.sms_number, number_cents: NUMBER_CENTS,
      ai: !!(env.AI || (env.MAIN && (await env.MAIN.ready()).ai)), testing: { on: await forms.onSale(env, a), status: a.test_status, until: a.test_until, plan: a.test_plan_name, plan_id: a.test_plan_id, price: a.test_price, students: a.test_students, tests: a.test_tests }, trusted: await all(env, 'SELECT phone, name FROM trusted WHERE account_id = ? ORDER BY created', a.id),
      pricing: { payg_enabled: s.payg_enabled === '1', rate: Number(s.payg_rate_cents), min: Number(s.topup_min_cents), mms: Number(s.mms_credits), gsm: Number(s.gsm_chars), uni: Number(s.uni_chars) } };
  }
  if (path === '/resend') { await limit(env, 'verify:' + a.id, 3, 36e5); await sendVerify(env, a); return { ok: true }; }
  if (path === '/profile') { const name = oneLine(b.name, 80), org = oneLine(b.org, 40); if (!name || !org) throw fail('Name and organization are required.'); await run(env, 'UPDATE accounts SET name = ?, org = ? WHERE id = ?', name, org, a.id); return { ok: true }; }

  if (get && path === '/groups') return { groups: await all(env, 'SELECT g.id, g.name, g.keyword, g.welcome, (SELECT COUNT(*) FROM members m WHERE m.group_id = g.id) members FROM groups g WHERE account_id = ? ORDER BY name', a.id) };
  if (path === '/groups/save') return saveGroup(env, a, b);
  if (path === '/groups/delete') { await ownGroup(env, a, b.id); await env.DB.batch([stmt(env, 'DELETE FROM members WHERE group_id = ?', b.id), stmt(env, 'DELETE FROM group_blocks WHERE group_id = ?', b.id), stmt(env, 'DELETE FROM groups WHERE id = ?', b.id)]); return { ok: true }; }

  if (get && path === '/contacts') {
    const q = '%' + oneLine(url.searchParams.get('q'), 60).replace(/[%_]/g, '') + '%', group = url.searchParams.get('group') || '';
    const page = Math.max(0, Number(url.searchParams.get('page')) || 0);
    const where = `FROM contacts c WHERE c.account_id = ?1 AND (c.phone LIKE ?2 OR COALESCE(c.first,'') || ' ' || COALESCE(c.last,'') LIKE ?2) AND (?3 = '' OR EXISTS (SELECT 1 FROM members m WHERE m.contact_id = c.id AND m.group_id = ?3))`;
    const total = (await first(env, `SELECT COUNT(*) c ${where}`, a.id, q, group)).c;
    const rows = await all(env, `SELECT c.id, c.first, c.last, c.phone, EXISTS (SELECT 1 FROM optouts o WHERE o.phone = c.phone) stopped,
      (SELECT group_concat(g.name, ', ') FROM members m JOIN groups g ON g.id = m.group_id WHERE m.contact_id = c.id) groups ${where} ORDER BY c.last, c.first, c.phone LIMIT 50 OFFSET ?4`, a.id, q, group, page * 50);
    return { contacts: rows, total, page };
  }
  if (get && path === '/export') {
    const kind = url.searchParams.get('kind'), group = url.searchParams.get('group') || '';
    if (kind === 'contacts') return { rows: await all(env, `SELECT c.first, c.last, c.phone, EXISTS (SELECT 1 FROM optouts o WHERE o.phone = c.phone) stopped,
      (SELECT group_concat(g.name, ', ') FROM members m JOIN groups g ON g.id = m.group_id WHERE m.contact_id = c.id) groups FROM contacts c
      WHERE c.account_id = ?1 AND (?2 = '' OR EXISTS (SELECT 1 FROM members m WHERE m.contact_id = c.id AND m.group_id = ?2)) ORDER BY c.last, c.first, c.phone`, a.id, group) };
    if (kind === 'groups') return { rows: await all(env, `SELECT g.name grp, g.keyword, c.first, c.last, c.phone, EXISTS (SELECT 1 FROM optouts o WHERE o.phone = c.phone) stopped
      FROM groups g LEFT JOIN members m ON m.group_id = g.id LEFT JOIN contacts c ON c.id = m.contact_id WHERE g.account_id = ?1 AND (?2 = '' OR g.id = ?2) ORDER BY g.name, c.last, c.first, c.phone`, a.id, group) };
    if (kind === 'messages') return { rows: await all(env, `SELECT send_at, status, body, image_url, targets, recipients, sent, failed, credits_each, fee FROM broadcasts WHERE account_id = ? ORDER BY send_at DESC LIMIT 5000`, a.id) };
    throw fail('Not found', 404);
  }
  if (path === '/contacts/add') return addContacts(env, a, b);
  if (path === '/contacts/group') {
    await ownGroup(env, a, b.group_id);
    const list = JSON.stringify(ids(b.ids));
    if (b.remove) await run(env, 'DELETE FROM members WHERE group_id = ? AND contact_id IN (SELECT value FROM json_each(?))', b.group_id, list);
    else await run(env, 'INSERT OR IGNORE INTO members (group_id, contact_id) SELECT ?, id FROM contacts WHERE account_id = ? AND id IN (SELECT value FROM json_each(?))', b.group_id, a.id, list);
    return { ok: true };
  }
  if (path === '/contacts/delete') {
    const list = JSON.stringify(ids(b.ids));
    await env.DB.batch([
      stmt(env, 'DELETE FROM members WHERE contact_id IN (SELECT id FROM contacts WHERE account_id = ? AND id IN (SELECT value FROM json_each(?)))', a.id, list),
      stmt(env, 'DELETE FROM contacts WHERE account_id = ? AND id IN (SELECT value FROM json_each(?))', a.id, list),
    ]);
    return { ok: true };
  }

  if (path === '/compose') { const c = await composeInfo(env, a, b); return { recipients: c.recipients, stopped: c.stopped, each: c.each, total: c.total, parts: c.parts, length: c.length }; }
  if (path === '/upload') return uploadImage(env, a, request);
  // Messages written but not sent yet, kept by the account.
  if (get && path === '/saved') return { saved: await all(env, 'SELECT id, body, image_url, targets, at FROM saved WHERE account_id = ? ORDER BY at DESC LIMIT 100', a.id) };
  if (path === '/saved/save') {
    const body = clean(b.body, 1200), image = b.image_url && /^https:\/\/[^\s"'<>]+$/.test(b.image_url) ? b.image_url : null;
    if (!body && !image) throw fail('Write a message or add a picture first.');
    const targets = JSON.stringify({ g: ids(b.groups), n: [...new Set((Array.isArray(b.numbers) ? b.numbers : []).slice(0, 1000).map(phone10).filter(Boolean))] });
    const had = b.id && await first(env, 'SELECT 1 x FROM saved WHERE id = ? AND account_id = ?', b.id, a.id);
    if (!had && (await first(env, 'SELECT COUNT(*) c FROM saved WHERE account_id = ?', a.id)).c >= 100) throw fail('You have 100 drafts. Delete some first.');
    const did = had ? b.id : id();
    await run(env, 'INSERT OR REPLACE INTO saved (id, account_id, body, image_url, targets, at) VALUES (?,?,?,?,?,?)', did, a.id, body, image, targets, Date.now());
    return { id: did };
  }
  if (path === '/saved/delete') { await run(env, 'DELETE FROM saved WHERE id = ? AND account_id = ?', b.id || '', a.id); return { ok: true }; }
  if (get && path === '/chats') return chats.list(env, a, url.searchParams.get('q'));
  if (get && path === '/chats/thread') return chats.thread(env, a, url.searchParams.get('phone'));
  if (path === '/chats/send') return chats.send(env, a, b, createBroadcast);
  if (path === '/broadcasts/create') return createBroadcast(env, a, b);
  if (path === '/broadcasts/cancel') { const r = await run(env, `UPDATE broadcasts SET status = 'canceled' WHERE id = ? AND account_id = ? AND status = 'scheduled'`, b.id || '', a.id); if (!r.meta.changes) throw fail('It has already started.'); return { ok: true }; }
  if (get && path === '/broadcasts') return { broadcasts: await all(env, `SELECT id, body, image_url, targets, send_at, status, recipients, credits_each, fee, reply_to, error, repeat_rule, form_id,
    CASE WHEN status = 'sending' THEN (SELECT COUNT(*) FROM messages m WHERE m.broadcast_id = b.id AND m.status = 'sent') ELSE sent END sent, failed FROM broadcasts b WHERE account_id = ? AND chat IS NULL ORDER BY send_at DESC LIMIT 100`, a.id) };

  if (get && path === '/billing') return {
    cards: await bill.listCards(env, a),
    plans: await all(env, 'SELECT id, type, name, price_cents, credits, blurb FROM plans WHERE active = 1 ORDER BY sort, price_cents'),
    payments: await all(env, 'SELECT description, amount_cents, status, created FROM payments WHERE account_id = ? ORDER BY created DESC LIMIT 50', a.id),
    ledger: await all(env, 'SELECT delta, reason, at FROM ledger WHERE account_id = ? ORDER BY id DESC LIMIT 50', a.id),
  };
  if (path === '/cards/setup') return bill.setupIntent(env, a);
  if (path === '/cards/default') return bill.setDefaultCard(env, a, b.id);
  if (path === '/cards/remove') return bill.removeCard(env, a, b.id);
  if (path === '/buy') { if (!a.verified) throw fail('Confirm your email first.', 403); return bill.buy(env, a, b); }
  if (path === '/buy/confirm') return bill.confirmPurchase(env, a, b.payment_id);
  if (path === '/plan/cancel') { await run(env, `UPDATE accounts SET sub_status = 'canceling' WHERE id = ? AND sub_status IS NOT NULL`, a.id); return { ok: true }; }
  if (path === '/plan/resume') { await run(env, `UPDATE accounts SET sub_status = 'active' WHERE id = ? AND sub_status = 'canceling'`, a.id); return { ok: true }; }
  if (path === '/topup') return bill.topup(env, a, b);
  if (path === '/payg') return bill.autoTopup(env, a, b);
  if (path === '/timezone') {
    if (!zoneOk(String(b.tz))) throw fail('Choose a time zone from the list.');
    await run(env, 'UPDATE accounts SET tz = ? WHERE id = ?', String(b.tz), a.id); return { ok: true };
  }
  if (path === '/sms-topup') { await run(env, 'UPDATE accounts SET sms_topup = ? WHERE id = ?', b.on ? 1 : 0, a.id); return { ok: true }; }
  if (path === '/feature') {
    const idea = clean(b.idea, 2000);
    if (idea.length < 5) throw fail('Tell us a bit about what you would like.');
    await limit(env, 'feature:' + a.id, 5, 864e5);
    const ok = await email(env, env.ADMIN_EMAIL, `Feature idea: ${a.org}`, [...idea.split('\n').filter(Boolean), `From: ${a.name}, ${a.org}`, `Email: ${a.email}`, `Phone: ${a.phone || 'none'}`, 'Reply to this email to answer them.'], null, a.email);
    if (!ok) throw fail('We could not send it. Please email us instead.', 502);
    return { ok: true };
  }
  if (get && path === '/forms') return forms.listForms(env, a, url.searchParams.get('kind') === 'test' ? 'test' : 'form');
  if (path === '/forms/mark') return forms.markRun(env, a, b);
  if (path === '/forms/run-delete') return forms.deleteRun(env, a, b);
  if (path === '/testing/cancel') { await run(env, `UPDATE accounts SET test_status = 'canceling' WHERE id = ? AND test_status IS NOT NULL`, a.id); return { ok: true }; }
  if (path === '/testing/resume') { await run(env, `UPDATE accounts SET test_status = 'active' WHERE id = ? AND test_status = 'canceling'`, a.id); return { ok: true }; }
  if (get && path === '/forms/results') return forms.results(env, a, url.searchParams.get('id'));
  if (path === '/forms/draft') return forms.draftForm(env, a, b);
  if (path === '/forms/save') return forms.saveForm(env, a, b, RESERVED);
  if (path === '/forms/delete') return forms.deleteForm(env, a, b);
  if (path === '/forms/send') return sendForm(env, a, b);
  if (path === '/number/cancel') { await run(env, `UPDATE accounts SET num_status = 'canceling' WHERE id = ? AND num_status IS NOT NULL`, a.id); return { ok: true }; }
  if (path === '/number/resume') { await run(env, `UPDATE accounts SET num_status = 'active' WHERE id = ? AND num_status = 'canceling'`, a.id); return { ok: true }; }
  if (path === '/number/request') {
    if (!b.agree) throw fail('Please agree to the monthly charge.');
    await limit(env, 'number:' + a.id, 3, 864e5);
    const ok = await email(env, env.ADMIN_EMAIL, `Own number request: ${a.org}`, [`${a.org} asks for their own number ($4.99 a month) and agreed to the monthly charge. Nothing has been charged yet. Add the number under Accounts in the texting admin, then press Charge $4.99.`,
      `Name: ${a.name}`, `Organization: ${a.org}`, `Email: ${a.email}${a.verified ? '' : ' (not confirmed yet)'}`, `Phone: ${a.phone || 'none'}`, `Monthly plan: ${a.plan_name || 'none'}`, 'Reply to this email to answer them.'], null, a.email);
    if (!ok) throw fail('We could not send your request. Please email us instead.', 502);
    await run(env, 'UPDATE accounts SET num_agreed = ? WHERE id = ?', Date.now(), a.id);
    return { ok: true };
  }
  if (path === '/trusted/add') {
    await limit(env, 'trusted:' + a.id, 20, 36e5);
    const phone = phone10(b.phone);
    if (!phone) throw fail('Enter a valid US or Canada number.');
    if ((await first(env, 'SELECT COUNT(*) c FROM trusted WHERE account_id = ?', a.id)).c >= 3) throw fail('You can have up to 3 trusted numbers.');
    const r = await run(env, 'INSERT OR IGNORE INTO trusted (phone, account_id, name, created) VALUES (?,?,?,?)', phone, a.id, oneLine(b.name, 40), Date.now());
    if (!r.meta.changes) throw fail('That number is already a trusted number.');
    return { ok: true };
  }
  if (path === '/trusted/remove') {
    await env.DB.batch([stmt(env, 'DELETE FROM drafts WHERE phone = ? AND account_id = ?', phone10(b.phone), a.id), stmt(env, 'DELETE FROM trusted WHERE phone = ? AND account_id = ?', phone10(b.phone), a.id)]);
    return { ok: true };
  }
  if (path === '/logout') { await run(env, 'DELETE FROM tokens WHERE hash = ?', await sha((request.headers.get('Authorization') || '').replace('Bearer ', ''))); return { ok: true }; }
  throw fail('Not found', 404);
}
