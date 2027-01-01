// The send queue (run by the Durable Object in index.js) and the incoming-text webhook.
import { id, all, first, run, stmt, settings, phone10, branded, creditsFor, clean, oneLine, fail, email, safeEqual, hex, activeNumber, signed, noLink } from './lib.js';
import { handleForm, openRun, nudge, nextNudge } from './forms.js';
import { reserve, takeSeats, refund } from './billing.js';
import { handleSender, sentText } from './bytext.js';
import { nextTime } from './repeat.js';

const PER_RUN = 20;   // free plan: at most 50 outside calls per run

// Who a broadcast goes to: members of its groups plus any single numbers, without anyone who opted out. Numbers appear once.
// ?2 is {"g": [group ids], "n": [10-digit numbers]}.
export const audienceSql = `SELECT c.phone AS phone FROM members m JOIN contacts c ON c.id = m.contact_id JOIN groups g ON g.id = m.group_id
  WHERE g.account_id = ?1 AND c.account_id = ?1 AND g.id IN (SELECT value FROM json_each(?2, '$.g'))
  AND c.phone NOT IN (SELECT phone FROM optouts) AND NOT EXISTS (SELECT 1 FROM group_blocks b WHERE b.group_id = g.id AND b.phone = c.phone)
  UNION SELECT value AS phone FROM json_each(?2, '$.n') WHERE value NOT IN (SELECT phone FROM optouts)
  EXCEPT SELECT value AS phone FROM json_each(?2, '$.x')`;   // x: left out (students who already have a test)

async function start(env, b) {
  b.send_at_due = b.send_at;
  if (b.reply_to) b.group_name = (await first(env, 'SELECT name FROM groups WHERE id = ?', JSON.parse(b.targets).g[0]))?.name || 'your group';
  const claim = await run(env, `UPDATE broadcasts SET status = 'preparing', send_at = ? WHERE id = ? AND status = 'scheduled'`, Date.now(), b.id);
  if (!claim.meta.changes) return;
  const a = await first(env, 'SELECT * FROM accounts WHERE id = ?', b.account_id);
  // Line up the next one first, so a problem with this one (say, no credits) doesn't end the series.
  if (b.repeat_rule && a.status === 'active') {
    const next = nextTime(JSON.parse(b.repeat_rule), Math.max(b.send_at_due, Date.now()));
    if (next) await run(env, `INSERT INTO broadcasts (id, account_id, body, image_url, targets, send_at, status, recipients, credits_each, created, repeat_rule, brand) VALUES (?,?,?,?,?,?,'scheduled',?,?,?,?,?)`,
      id(), b.account_id, b.body, b.image_url, b.targets, next, b.recipients, b.credits_each, Date.now(), b.repeat_rule, b.brand);
  }
  try {
    if (a.status !== 'active') throw fail('This account is suspended.');
    const s = await settings(env);
    if (!s.sms_number || !env.SMS_API_KEY) throw fail('Sending is not switched on yet. You were not charged.');
    const form = b.form_id ? await first(env, 'SELECT * FROM forms WHERE id = ? AND account_id = ?', b.form_id, a.id) : null;
    if (b.form_id && !form) throw fail('That form was deleted. You were not charged.');
    if (form?.kind === 'test') {
      if (form.closes && form.closes <= Date.now()) throw fail('The test had already closed. You were not charged.');
      // A test is taken once, so students who already have it are left out.
      b.targets = JSON.stringify({ ...JSON.parse(b.targets), x: (await all(env, 'SELECT phone FROM form_runs WHERE form_id = ?', form.id)).map((r) => r.phone) });
    }
    const n = (await first(env, `SELECT COUNT(*) c FROM (${audienceSql})`, a.id, b.targets)).c;
    if (!n) throw fail('Nobody to send to.');
    const sender = activeNumber(a) || null;
    if (b.form_id && !sender) throw fail('Forms need your own number. You were not charged.');
    if (b.brand === 'noheader' && !sender) b.brand = null;   // the shared number always says who it is
    const text = branded(a, b), each = creditsFor(s, text, b.image_url);
    if (form?.kind === 'test' && !await takeSeats(env, a, form, n, true)) throw fail(`Your testing plan does not cover ${n} ${n === 1 ? 'student' : 'students'}. You were not charged.`, 402);
    const from = await reserve(env, a.id, n * each + b.fee, `Sent to ${n} ${n === 1 ? 'person' : 'people'}, ${each} each${b.fee ? `, plus ${b.fee} for texting it in` : ''}: “${b.body.length > 40 ? b.body.slice(0, 40) + '…' : b.body}”`);
    if (form?.kind === 'test') await takeSeats(env, a, form, n);
    await env.DB.batch([
      stmt(env, `UPDATE broadcasts SET status = 'sending', recipients = ?, credits_each = ?, from_monthly = ?, from_topup = ?, from_purchased = ?, period_end = ? WHERE id = ?`, n, each, from.monthly, from.topup, from.purchased, from.period_end, b.id),
      ...(b.reply_to ? [stmt(env, 'INSERT INTO messages (phone, body, sender) VALUES (?, ?, ?)', b.reply_to, sentText(b.group_name, n * each + b.fee), sender)] : []),
      // A form being sent: everyone on it is now at its first question.
      ...(b.form_id ? [
        // A test waits for START TEST; a form takes over from any form in progress.
        ...(form.kind === 'test' ? [] : [stmt(env, `UPDATE form_runs SET status = 'stopped' WHERE account_id = ?1 AND status = 'open' AND phone IN (SELECT phone FROM (${audienceSql}))`, a.id, b.targets)]),
        stmt(env, `INSERT INTO form_runs (id, form_id, account_id, phone, step, answers, status, started, at) SELECT lower(hex(randomblob(12))), ?3, ?1, phone, 0, '[]', ?6, ?4, ?4 FROM (${audienceSql}) LIMIT ?5`, a.id, b.targets, b.form_id, Date.now(), n, form.kind === 'test' ? 'invited' : 'open'),
      ] : []),
      stmt(env, `INSERT INTO messages (broadcast_id, account_id, phone, body, image_url, sender) SELECT ?3, ?1, t.phone,
        CASE WHEN EXISTS (SELECT 1 FROM messages m WHERE m.account_id = ?1 AND m.phone = t.phone AND m.status != 'failed') THEN ?4 ELSE ?8 END, ?5, ?7 FROM (${audienceSql}) t LIMIT ?6`,
        a.id, b.targets, b.id, text, b.image_url, n, sender, (b.brand && b.brand !== 'noheader') || (await noLink(env, a.id)) ? text : signed(s, text, b.image_url)),
    ]);
  } catch (e) {
    await run(env, `UPDATE broadcasts SET status = 'failed', error = ? WHERE id = ?`, e.message, b.id);
    if (b.reply_to) await run(env, 'INSERT INTO messages (phone, body) VALUES (?, ?)', b.reply_to, `Not sent. ${e.message}`);
    await email(env, a.email, 'Your text message was not sent', [e.message], { label: 'Open your portal', url: `${env.SITE_URL}/sms/portal/` });
  }
}

// Measuring what the provider really charges (on only while settings.meter is 1): its balance around each batch.
async function balance(env) {
  try {
    const r = await fetch(`${env.SMS_API_BASE}/v1/messages/credits`, { headers: { Authorization: `Bearer ${env.SMS_API_KEY}` } });
    const d = await r.json();
    return d.balanceRemaining ?? d.creditsRemaining ?? null;   // pay as you go reports dollars
  } catch { return null; }
}

export async function deliver(env, m, number) {
  // Without our own number the provider would pick one on the account, so nothing goes out until it is set.
  if (!env.SMS_API_KEY || !number) return { ok: false, retry: false, error: 'The sending service is not set up yet.' };
  try {
    const res = await fetch(`${env.SMS_API_BASE}/v1/messages/send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.SMS_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: m.phone, message: m.body || ' ', ...(m.image_url ? { imageUrl: m.image_url } : {}), dedicatedNumber: '1' + (m.sender || number) }),
    });
    const d = await res.json().catch(() => ({}));
    if (res.status === 429) return { ok: false, retry: true, error: 'Rate limited' };
    const { to, message, body, from, ...said } = d;   // what it answered, without numbers or text
    if (!res.ok || d.status === 'failed' || d.success === false || d.error) return { ok: false, retry: false, error: String(d.error || d.message || `Error ${res.status}`).slice(0, 200) };
    return { ok: true, said: JSON.stringify(said).replace(/\d{10,}/g, '#').slice(0, 300) };
  } catch (e) {
    // We can't know whether it left, so it is not sent again (no double texts).
    return { ok: false, retry: false, error: 'No answer from the sending service' };
  }
}

// One turn of the queue. Returns when it should run again (ms timestamp).
export async function tick(env) {
  const now = Date.now();
  for (const b of await all(env, `SELECT * FROM broadcasts WHERE status = 'scheduled' AND send_at <= ? ORDER BY send_at LIMIT 1`, now)) await start(env, b);
  await run(env, `UPDATE broadcasts SET status = 'failed', error = 'Interrupted. Contact us.' WHERE status = 'preparing' AND send_at < ?`, now - 6e5);
  await run(env, `UPDATE messages SET status = 'failed', error = 'Interrupted' WHERE status = 'sending' AND claimed < ?`, now - 6e5);
  await nudge(env);
  const batch = await all(env, `UPDATE messages SET status = 'sending', claimed = ?, tries = tries + 1 WHERE id IN (SELECT id FROM messages WHERE status = 'queued' ORDER BY (broadcast_id IS NOT NULL), id LIMIT ?) RETURNING id, broadcast_id, phone, body, image_url, tries, sender, account_id`, now, PER_RUN);
  const s = batch.length ? await settings(env) : {}, number = s.sms_number;
  // Every reply from the shared number carries the link too, where there is room.
  for (const m of batch) if (!m.broadcast_id && !m.sender && !(await noLink(env, m.account_id))) m.body = signed(s, m.body, m.image_url);
  const meter = batch.length && s.meter === '1', before = meter ? await balance(env) : null;
  // Which of these are the first from that number to that person (the provider adds an opt-out line to those).
  const firsts = meter ? await Promise.all(batch.map(async (m) => !await first(env, "SELECT 1 x FROM messages WHERE phone = ? AND COALESCE(sender, '') = ? AND status = 'sent' AND id < ?", m.phone, m.sender || '', m.id))) : [];
  const out = [];
  for (let i = 0; i < batch.length; i += 5) out.push(...await Promise.all(batch.slice(i, i + 5).map(async (m) => ({ m, r: await deliver(env, m, number) }))));
  if (meter) {
    await new Promise((r) => setTimeout(r, 4000));   // let the provider take it off
    await run(env, 'INSERT INTO meter (at, sizes, before, after, said) VALUES (?,?,?,?,?)', Date.now(),
      JSON.stringify(batch.map((m, i) => ({ first: firsts[i], length: (m.body || '').length, plain: /^[\x20-\x7e\n]*$/.test(m.body || ''), picture: !!m.image_url }))), before, await balance(env), out[0].r.said || out[0].r.error);
  }
  const sent = out.filter((x) => x.r.ok).map((x) => x.m.id);
  const again = out.filter((x) => !x.r.ok && x.r.retry && x.m.tries < 6).map((x) => x.m.id);
  const bad = out.filter((x) => !x.r.ok && !again.includes(x.m.id));
  if (sent.length) await run(env, `UPDATE messages SET status = 'sent', at = ? WHERE id IN (SELECT value FROM json_each(?))`, Date.now(), JSON.stringify(sent));
  if (again.length) await run(env, `UPDATE messages SET status = 'queued' WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(again));
  if (bad.length) await run(env, `UPDATE messages SET status = 'failed', error = ? WHERE id IN (SELECT value FROM json_each(?))`, bad[0].r.error, JSON.stringify(bad.map((x) => x.m.id)));
  // Finish broadcasts with nothing left, and give back credits for failures.
  for (const b of await all(env, `SELECT * FROM broadcasts b WHERE status = 'sending' AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.broadcast_id = b.id AND m.status IN ('queued','sending')) LIMIT 3`)) {
    const c = await first(env, `SELECT SUM(status = 'sent') sent, SUM(status = 'failed') failed, MAX(error) error FROM messages WHERE broadcast_id = ?`, b.id);
    const done = await run(env, `UPDATE broadcasts SET status = ?, sent = ?, failed = ?, error = ? WHERE id = ? AND status = 'sending'`, c.sent ? 'sent' : 'failed', c.sent || 0, c.failed || 0, c.error, b.id);
    if (done.meta.changes && c.failed) await refund(env, b, c.failed, c.sent ? 0 : b.fee);
  }
  if (again.length) return Date.now() + 30000;
  if (await first(env, `SELECT 1 x FROM messages WHERE status = 'queued' LIMIT 1`)) return Date.now() + 1000;
  if (await first(env, `SELECT 1 x FROM broadcasts WHERE status = 'sending' LIMIT 1`)) return Date.now() + 60000;
  const next = await first(env, `SELECT MIN(send_at) t FROM broadcasts WHERE status = 'scheduled'`);
  return Math.min(next?.t || Infinity, Math.max(await nextNudge(env) || Infinity, Date.now() + 1000), Date.now() + 36e5);
}

/* ---------------- incoming texts ---------------- */
const STOP = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'];
export const RESERVED = [...STOP, 'START', 'UNSTOP', 'YES', 'NO', 'HELP', 'INFO', 'JOIN', 'TOPUP', 'PAY', 'SEND', 'EXIT', 'BACK', 'SUBMIT', 'CONFIRM'];

const reply = (env, phone, text) => run(env, 'INSERT INTO messages (phone, body) VALUES (?, ?)', phone, text);

async function join(env, g, phone) {
  await env.DB.batch([
    stmt(env, 'DELETE FROM optouts WHERE phone = ?', phone),
    stmt(env, 'DELETE FROM group_blocks WHERE group_id = ? AND phone = ?', g.id, phone),
    stmt(env, `INSERT OR IGNORE INTO contacts (id, account_id, phone, source, created) VALUES (?,?,?,'keyword',?)`, id(), g.account_id, phone, Date.now()),
    stmt(env, 'INSERT OR IGNORE INTO members (group_id, contact_id) SELECT ?, id FROM contacts WHERE account_id = ? AND phone = ?', g.id, g.account_id, phone),
  ]);
  await reply(env, phone, `${g.org}: You joined ${g.name}.${g.welcome ? ' ' + g.welcome : ''} Msg & data rates may apply. Reply STOP to end all, or STOP ${g.keyword} to leave this list. HELP for help.`);
}

// `owner` is the account whose own number was texted; null on the shared number.
export async function handleText(env, from, body, media = '', voice = false, owner = null) {
  const words = body.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  const [w, w2] = words;
  // On an account's own number, only its groups, forms and trusted numbers count.
  const group = async (kw) => { const g = await first(env, 'SELECT g.*, a.org FROM groups g JOIN accounts a ON a.id = g.account_id WHERE g.keyword = ? AND a.status = ?', kw || '', 'active'); return owner && g?.account_id !== owner.id ? null : g; };
  if (owner) {
    const handled = await handleForm(env, owner, { from, body, media, words });
    if (handled !== null) return handled;
  }
  // A trusted number is writing messages to send, so only a short command counts as one ("Cancel tonight's class" does not).
  const sender = await first(env, 'SELECT a.* FROM trusted t JOIN accounts a ON a.id = t.account_id WHERE t.phone = ?', from);
  if (sender && (!owner || sender.id === owner.id)) {
    const handled = await handleSender(env, sender, { from, body, media, voice, words });
    if (handled !== null) return handled;
  }
  if (STOP.includes(w)) {
    const g = w2 && await group(w2);
    if (g) {
      await env.DB.batch([
        stmt(env, 'INSERT OR IGNORE INTO group_blocks (group_id, phone) VALUES (?,?)', g.id, from),
        stmt(env, 'DELETE FROM members WHERE group_id = ? AND contact_id IN (SELECT id FROM contacts WHERE phone = ?)', g.id, from),
      ]);
      await reply(env, from, `${g.org}: You left ${g.name}.`);
      return `left ${g.keyword}`;
    }
    await run(env, 'INSERT OR IGNORE INTO optouts (phone, at) VALUES (?,?)', from, Date.now());
    await reply(env, from, 'Everything Shul: You are unsubscribed and will get no more texts. Reply START to resubscribe.');
    return 'opted out';
  }
  if ((w === 'START' || w === 'UNSTOP') && words.length === 1) {
    await run(env, 'DELETE FROM optouts WHERE phone = ?', from);
    await reply(env, from, 'Everything Shul: You are resubscribed. Reply STOP to unsubscribe.');
    return 'opted in';
  }
  if (w === 'HELP' || w === 'INFO') {
    await reply(env, from, `Everything Shul group texts. Help: ${env.ADMIN_EMAIL}. Msg & data rates may apply. Reply STOP to unsubscribe.`);
    return 'help';
  }
  const g = await group(w === 'JOIN' ? w2 : words.length === 1 ? w : '');
  if (g) { await join(env, g, from); return `joined ${g.keyword}`; }
  return '';
}

// SimpleSender POSTs {messageSid, from, to, body, numMedia, mediaUrl, ...} and signs the raw body with HMAC-SHA256.
// Remembers what happened to the latest delivery (never its contents), so a setup problem can be seen.
const hookNote = (env, what) => run(env, 'INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)', 'hook_last', JSON.stringify({ at: Date.now(), what }));

export async function webhook(env, request) {
  const raw = await request.text();
  if (!env.SMS_WEBHOOK_SECRET) throw fail('Webhook is not set up.', 503);
  const got = (request.headers.get('X-SimpleSender-Signature') || '').replace(/^sha256=/i, '').trim();
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.SMS_WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw));
  if (!safeEqual(got.toLowerCase(), hex(mac)) && !safeEqual(got, btoa(String.fromCharCode(...new Uint8Array(mac))))) { await hookNote(env, got ? 'Refused: the signing secret does not match' : 'Refused: it came without a signature'); throw fail('Bad signature', 401); }
  // The fields may come as JSON or as a form, in any letter case, and possibly wrapped in "data".
  let sentIn;
  try { sentIn = JSON.parse(raw); } catch { sentIn = Object.fromEntries(new URLSearchParams(raw)); }
  const inner = sentIn?.data || sentIn?.Data || sentIn?.payload || sentIn || {};
  const low = Object.fromEntries(Object.entries(inner).map(([k, v]) => [k.toLowerCase(), v]));
  const m = { from: low.from || low.fromnumber || low.sender, to: low.to || low.tonumber, body: low.body ?? low.message ?? low.text, messageSid: low.messagesid || low.sid || low.id, mediaUrl: low.mediaurl, isVoiceNote: low.isvoicenote };
  // Field names only, with digits hidden: enough to see a format problem, without keeping anyone's message.
  const shape = `fields: ${Object.keys(inner).join(', ').slice(0, 200) || 'none'}; from looks like "${String(m.from ?? '').replace(/\d/g, '#').slice(0, 30)}"`;
  // Every text is kept, whoever sends it. Replies and commands are only for US and Canada numbers; others (short codes, abroad) are just recorded.
  const us = phone10(m.from), from = us || oneLine(m.from, 30), body = clean(m.body, 1600);
  const ours = (await settings(env)).sms_number;
  // Only texts to our number, or to a customer's own number, count (the provider account may have others).
  const to = phone10(m.to);
  const owner = to && to !== ours ? await first(env, `SELECT * FROM accounts WHERE own_number = ? AND num_status IN ('active','canceling','past_due') AND status = 'active'`, to) : null;
  if (!from || from === ours || (ours && to && to !== ours && !owner)) { await hookNote(env, !from ? `Ignored: it had no sender (${shape})` : 'Ignored: it was not sent to your texting number'); return { ok: true }; }
  await hookNote(env, 'Received');
  const sid = oneLine(m.messageSid, 100) || id();
  const ins = await run(env, 'INSERT OR IGNORE INTO inbound (sid, from_phone, to_phone, body, media_url, at) VALUES (?,?,?,?,?,?)', sid, from, to || oneLine(m.to, 20), body, oneLine(Array.isArray(m.mediaUrl) ? m.mediaUrl.join(' ') : m.mediaUrl, 1000), Date.now());
  if (!ins.meta.changes) return { ok: true, repeat: true };
  // Never let one phone run up automatic replies.
  const recent = (await first(env, 'SELECT COUNT(*) c FROM inbound WHERE from_phone = ? AND at > ?', from, Date.now() - 36e5)).c;
  const most = (await first(env, 'SELECT 1 x FROM trusted WHERE phone = ?', from)) || (owner && await openRun(env, owner.id, from)) ? 120 : 10;
  const media = (Array.isArray(m.mediaUrl) ? m.mediaUrl : [m.mediaUrl]).find((u) => /^https:\/\//.test(u || '')) || '';
  const before = (await first(env, 'SELECT COALESCE(MAX(id), 0) n FROM messages')).n;
  const action = !us || recent > most && !STOP.includes(body.trim().toUpperCase()) ? '' : await handleText(env, from, body, oneLine(media, 1000), !!m.isVoiceNote, owner);
  // Replies go out from the number that was texted.
  if (owner) await run(env, 'UPDATE messages SET sender = ? WHERE id > ? AND phone = ? AND broadcast_id IS NULL AND sender IS NULL', owner.own_number, before, from);
  if (owner && /^(joined|started form)/.test(action) && !(await noLink(env, owner.id))) {
    const s = await settings(env);
    for (const r of await all(env, 'SELECT id, body FROM messages WHERE id > ? AND phone = ? AND broadcast_id IS NULL', before, from)) await run(env, 'UPDATE messages SET body = ? WHERE id = ?', signed(s, r.body), r.id);
  }
  if (action) await run(env, 'UPDATE inbound SET action = ? WHERE sid = ?', action, sid);
  return { ok: true };
}
