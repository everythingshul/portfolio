// One conversation per person: everything in and out of the account's own number, broadcasts included.
// The owner's Contact account (house = 2) without its own number has the shared number's conversations.
import { fail, phone10, clean, first, all, run, settings, activeNumber } from './lib.js';

export async function line(env, a) {
  const own = activeNumber(a);
  if (own) return { num: own, shared: false, since: a.num_since || 0 };
  const num = a.house === 2 && (await settings(env)).sms_number;
  return num ? { num, shared: true, since: 0 } : null;
}

// Every message of the line as (phone, dir, body, image, at, status). ?1 number, ?2 account, ?3 since.
const rows = (l) => `SELECT from_phone phone, 'in' dir, body, media_url image, at, '' status FROM inbound
    WHERE (to_phone IN (?1, '1' || ?1, '+1' || ?1)${l.shared ? " OR to_phone = ''" : ''}) AND at >= ?3
  UNION ALL SELECT m.phone, 'out', m.body, m.image_url, COALESCE(m.at, b.send_at, m.claimed, ?4), m.status FROM messages m LEFT JOIN broadcasts b ON b.id = m.broadcast_id
    WHERE ${l.shared ? '(m.sender IS NULL OR m.sender = ?1) AND (m.account_id IS NULL OR m.account_id = ?2)' : 'm.sender = ?1'} AND (m.body IS NOT NULL OR m.image_url IS NOT NULL) AND COALESCE(m.at, b.send_at, m.claimed, ?4) >= ?3
  UNION ALL SELECT json_extract(b.targets, '$.n[0]'), 'out', b.body, b.image_url, b.send_at, CASE WHEN b.status = 'failed' THEN 'failed' ELSE 'queued' END FROM broadcasts b
    WHERE b.account_id = ?2 AND b.chat = 1 AND b.status IN ('scheduled', 'preparing', 'failed') AND NOT EXISTS (SELECT 1 FROM messages x WHERE x.broadcast_id = b.id)`;
const args = (l, a) => [l.num, a.id, l.since, Date.now()];
// Texts that came in after the conversation was last opened.
const unreadSql = `SUM(t.dir = 'in' AND t.at > COALESCE((SELECT s.at FROM chat_seen s WHERE s.account_id = ?2 AND s.phone = t.phone), 0))`;
export async function unread(env, a) {
  const l = await line(env, a);
  return l ? (await first(env, `SELECT COUNT(*) c FROM (SELECT ${unreadSql} n FROM (${rows(l)}) t GROUP BY t.phone) WHERE n > 0`, ...args(l, a))).c : 0;
}
const name = `(SELECT trim(COALESCE(first, '') || ' ' || COALESCE(last, '')) FROM contacts c WHERE c.account_id = ?2 AND c.phone = t.phone) name`;

export async function list(env, a, q) {
  const l = await line(env, a);
  if (!l) return { chats: [] };
  const like = '%' + String(q || '').replace(/[%_]/g, '').slice(0, 60) + '%';
  return { chats: await all(env, `SELECT * FROM (SELECT t.phone, t.dir, t.body, t.image, MAX(t.at) at, ${unreadSql} unread, ${name} FROM (${rows(l)}) t GROUP BY t.phone)
    WHERE phone LIKE ?5 OR COALESCE(name, '') LIKE ?5 ORDER BY at DESC LIMIT 200`, ...args(l, a), like) };
}

export async function thread(env, a, phone) {
  const l = await line(env, a);
  if (!l) throw fail('Chats need your own number.', 403);
  const p = String(phone || '').slice(0, 30);
  const messages = (await all(env, `SELECT * FROM (${rows(l)}) t WHERE t.phone = ?5 ORDER BY at DESC LIMIT 300`, ...args(l, a), p)).reverse();
  // Opening it marks it read, up to the newest text shown.
  const newest = messages.reduce((n, m) => (m.dir === 'in' && m.at > n ? m.at : n), 0);
  if (newest) await run(env, 'INSERT INTO chat_seen (account_id, phone, at) VALUES (?,?,?) ON CONFLICT (account_id, phone) DO UPDATE SET at = excluded.at WHERE excluded.at > chat_seen.at', a.id, p, newest);
  const who = await first(env, "SELECT trim(COALESCE(first, '') || ' ' || COALESCE(last, '')) name FROM contacts WHERE account_id = ? AND phone = ?", a.id, p);
  return { phone: p, name: who?.name || '', messages, stopped: !!await first(env, 'SELECT 1 x FROM optouts WHERE phone = ?', p), reply: !!phone10(p) };
}

// A chat reply is an ordinary one-person message (same credits, refunds and STOP rules), kept out of the Messages list.
export async function send(env, a, b, create) {
  const phone = phone10(b.phone), t = await thread(env, a, phone);
  if (!phone || (!t.messages.length && !await first(env, 'SELECT 1 x FROM contacts WHERE account_id = ? AND phone = ?', a.id, phone))) throw fail('Choose a conversation.');
  if (t.stopped) throw fail('They texted STOP, so you cannot text them.');
  if (!clean(b.body, 1200)) throw fail('Write a message.');
  const made = await create(env, a, { numbers: [phone], body: b.body, consent: true, brand: a.house ? 'none' : activeNumber(a) ? 'noheader' : null });
  await run(env, 'UPDATE broadcasts SET chat = 1 WHERE id = ?', made.id);
  return made;
}
