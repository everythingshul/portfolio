// Sending by text: a trusted number texts our number, picks a group if there is more than one, is told the cost and replies SEND.
// Nothing is charged unless it is sent. Then the whole conversation is charged too: their texts, our replies and the confirmation.
import { id, all, first, run, settings, limit, fullText, creditsFor, credits } from './lib.js';
import { autoOn } from './billing.js';
import { topupByText } from './topup.js';

const KEEP = 36e5;   // a message waits an hour for its SEND
const short = (v) => (v.length > 30 ? v.slice(0, 30) + '…' : v);
export const sentText = (group, total) => `Sending to ${group} now. ${total} credits used.`;

const reply = (env, phone, text) => run(env, 'INSERT INTO messages (phone, body) VALUES (?, ?)', phone, text);
const groupsOf = (env, accountId) => all(env, `SELECT g.id, g.name, (SELECT COUNT(*) FROM members m JOIN contacts c ON c.id = m.contact_id
  WHERE m.group_id = g.id AND c.phone NOT IN (SELECT phone FROM optouts) AND NOT EXISTS (SELECT 1 FROM group_blocks b WHERE b.group_id = g.id AND b.phone = c.phone)) n
  FROM groups g WHERE g.account_id = ? ORDER BY g.name`, accountId);

const save = (env, d) => run(env, 'INSERT OR REPLACE INTO drafts (phone, account_id, body, image_url, group_id, choices, fee, at) VALUES (?,?,?,?,?,?,?,?)',
  d.phone, d.account_id, d.body, d.image_url || null, d.group_id || null, d.choices || null, d.fee, Date.now());
const drop = (env, phone) => run(env, 'DELETE FROM drafts WHERE phone = ?', phone);

// The cost question. The total it names includes itself, their SEND and the confirmation that follows.
async function quote(env, a, s, d, g, ask = (total) => `Send “${short(d.body || 'your picture')}” to ${g.name} (${g.n} ${g.n === 1 ? 'person' : 'people'})? It will use ${total} credits. Reply SEND, or NO to cancel.`) {
  const each = creditsFor(s, fullText(a.org, d.body), d.image_url);
  const cost = (t) => creditsFor(s, t);
  let total = 0, text = '';
  for (let i = 0; i < 3; i++) {
    text = ask(total);
    const next = g.n * each + d.fee + cost(text) + cost('SEND') + cost(sentText(g.name, total || g.n * each));
    if (next === total) break;
    total = next;
  }
  text = ask(total);
  await save(env, { ...d, group_id: g.id, choices: null, fee: d.fee + cost(text) });
  await reply(env, d.phone, text);
  return 'asked to confirm';
}

// Returns what was done, or null to let the ordinary commands (STOP, HELP, joining) handle the text.
export async function handleSender(env, a, { from, body, media, voice, words }) {
  const s = await settings(env);
  const word = words.length === 1 && !media ? words[0] : '';
  let d = await first(env, 'SELECT * FROM drafts WHERE phone = ? AND account_id = ? AND at > ?', from, a.id, Date.now() - KEEP);
  const topped = await topupByText(env, a, s, { from, body, media, words, draft: d });
  if (topped !== null) return topped;
  if (d && (word === 'NO' || word === 'CANCEL')) { await drop(env, from); await reply(env, from, 'Canceled. Nothing was sent or charged.'); return 'canceled'; }
  if (await first(env, 'SELECT 1 x FROM optouts WHERE phone = ?', from)) return null;
  if (!media && words.length <= 2 && ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'].includes(words[0])) { await drop(env, from); return null; }
  if (['START', 'UNSTOP', 'HELP', 'INFO'].includes(word)) return null;
  if (words[0] === 'JOIN' && words.length === 2) return null;
  if (word && await first(env, 'SELECT 1 x FROM groups WHERE keyword = ?', word)) return null;
  const say = async (text, what) => { await reply(env, from, text); return what; };
  if (a.status !== 'active') return say('This account is suspended, so nothing can be sent.', 'refused');
  if (!a.verified) return say('Confirm your email in the Everything Shul portal before sending.', 'refused');

  if (d && word === 'SEND' && d.group_id) {
    const g = (await groupsOf(env, a.id)).find((x) => x.id === d.group_id);
    if (!g || !g.n) { await drop(env, from); return say('That group has nobody to send to. Nothing was charged.', 'refused'); }
    const send = g.n * creditsFor(s, fullText(a.org, d.body), d.image_url);
    const fee = d.fee + creditsFor(s, 'SEND') + creditsFor(s, sentText(g.name, send)), total = send + fee, have = credits(a);
    if (total > have && !autoOn(a, s)) return say(`Not enough credits: this needs ${total}, you have ${have}. Reply TOPUP to add credits${a.sms_topup ? '' : ' online'}, then reply SEND.`, 'not enough credits');
    // Taken off the list first, so a second SEND cannot send it twice.
    const taken = await run(env, 'DELETE FROM drafts WHERE phone = ? AND at = ?', from, d.at);
    if (!taken.meta.changes) return 'repeat';
    await run(env, `INSERT INTO broadcasts (id, account_id, body, image_url, targets, send_at, status, recipients, created, fee, reply_to) VALUES (?,?,?,?,?,?,'scheduled',?,?,?,?)`,
      id(), a.id, d.body, d.image_url, JSON.stringify({ g: [g.id], n: [] }), Date.now(), g.n, Date.now(), fee, from);
    return 'sent by text';
  }
  if (word === 'SEND' || word === 'NO' || word === 'YES') {
    if (!d) return say('Nothing is waiting to be sent. Text the message you want to send.', 'nothing waiting');
  }
  if (a.house) return say('Send from the portal, where you choose the branding for each message.', 'refused');
  if (voice) return say('Only text and pictures can be sent this way.', 'refused');
  if (!body && !media) return '';

  const mine = creditsFor(s, body, media);
  if (d && !d.group_id && /^\d{1,2}$/.test(body.trim())) {
    const pick = JSON.parse(d.choices || '[]')[Number(body.trim()) - 1];
    const g = (await groupsOf(env, a.id)).find((x) => x.id === pick && x.n);
    if (g) return quote(env, a, s, { ...d, fee: d.fee + mine }, g);
  }
  // A stray short word while something is waiting is a typo, not a new message.
  if (d && word && word.length <= 6) {
    if (d.group_id) {
      const g = (await groupsOf(env, a.id)).find((x) => x.id === d.group_id && x.n);
      if (g) return quote(env, a, s, { ...d, fee: d.fee + mine }, g, (total) => `Reply SEND to send to ${g.name} (${total} credits), or NO to cancel.`);
    } else {
      const text = 'Reply with the number of the group, or NO to cancel.';
      await save(env, { ...d, fee: d.fee + mine + creditsFor(s, text) });
      return say(text, 'asked again');
    }
  }

  // A new message.
  await limit(env, 'bytext:' + from, 20, 36e5);
  const groups = (await groupsOf(env, a.id)).filter((g) => g.n).slice(0, 20);
  if (!groups.length) return say('You have no group with people in it yet. Add people online, then text your message again.', 'refused');
  d = { phone: from, account_id: a.id, body: body.slice(0, 1200), image_url: media || null, fee: mine };
  if (groups.length === 1) return quote(env, a, s, d, groups[0]);
  const text = `Which group? Reply with a number:\n${groups.map((g, i) => `${i + 1}) ${g.name} (${g.n})`).join('\n')}\nOr NO to cancel.`;
  await save(env, { ...d, choices: JSON.stringify(groups.map((g) => g.id)), fee: d.fee + creditsFor(s, text) });
  return say(text, 'asked which group');
}
