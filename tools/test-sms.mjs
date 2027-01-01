// node tools/test-sms.mjs
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { make } from './sms-fake.mjs';

const t = make();
const { world, db } = t;
const pw = createHash('sha256').update('x').digest('hex');
async function api(path, body, token, status = 200, headers = {}) {
  const res = await t.fetchWorker(new Request('http://w' + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }));
  const d = await res.json();
  assert.equal(res.status, status, `${path}: ${res.status} ${JSON.stringify(d)}`);
  return d;
}
let sid = 0;
const incoming = async (from, text) => { const raw = JSON.stringify({ messageSid: 's' + ++sid, from, to: '+18005550199', body: text }); await api('/hook/sms', raw, '', 200, { 'X-SimpleSender-Signature': createHmac('sha256', 'hook').update(raw).digest('hex') }); await t.drain(); };
const one = (sql) => db.prepare(sql).get();

// sign up, verify
const signup = (email, org) => api('/auth/signup', { name: 'A', org, email, phone: '8455550100', password: pw, accept: true });
const { token } = await signup('a@example.com', 'Shul A');
const other = (await signup('b@example.com', 'Shul B')).token;
await api('/auth/verify', { token: decodeURIComponent(world.emails[0].htmlContent.match(/#verify=([^"]+)/)[1]) });
await api('/auth/login', { email: 'a@example.com', password: pw });
await api('/auth/login', { email: 'a@example.com', password: pw.replace(/.$/, '0') }, '', 401);

// admin pricing
const A = 'admin-pass';
await api('/admin/settings', { sms_number: '(800) 555-0199', payg_enabled: 1, stripe_pk: 'pk_test_abc', payg_rate_cents: 3, topup_min_cents: 1000 }, A);
await api('/admin/plans', { type: 'onetime', name: 'Starter', price_cents: 1000, credits: 100, active: true }, A);
await api('/admin/plans', { type: 'monthly', name: 'Basic', price_cents: 2000, credits: 500, active: true }, A);
await api('/admin/overview', null, 'nope', 401);
const { plans } = await api('/public');
const [monthly, onetime] = ['monthly', 'onetime'].map((x) => plans.find((p) => p.type === x));

// shortcode unique system-wide
await api('/groups/save', { name: 'News', keyword: 'shula' }, token);
await api('/groups/save', { name: 'Copy', keyword: 'SHULA' }, other, 409);
await api('/groups/save', { name: 'Bad', keyword: 'STOP' }, other, 400);
const gid = (await api('/groups', null, token)).groups[0].id;
await api('/groups/save', { id: gid, name: 'Stolen' }, other, 404);

// contacts, join by text
await api('/contacts/add', { consent: true, group_id: gid, contacts: [{ phone: '(845) 555-0101', first: 'Moshe' }, { phone: '845-555-0102' }, { phone: '845-555-0102' }, { phone: '12' }] }, token);
await incoming('+18455550103', 'ShulA');
assert.equal((await api('/groups', null, token)).groups[0].members, 3);
assert.match(world.texts.at(-1).message, /Shul A: You joined News/);
await api('/hook/sms', '{}', '', 401, { 'X-SimpleSender-Signature': 'bad' });

// no credits, then buy a package
await api('/broadcasts/create', { groups: [gid], body: 'Hi' }, token, 402);
await api('/buy', { plan_id: onetime.id, accept: true }, token, 402);   // no card
await api('/cards/setup', {}, token);
world.cards = [{ id: 'pm_1', card: { brand: 'visa', last4: '4242', exp_month: 1, exp_year: 2030 } }];
assert.equal((await api('/buy', { plan_id: onetime.id, accept: true }, token)).paid, true);
assert.equal((await api('/me', null, token)).account.purchased, 100);

// send, one failure is returned
world.texts.length = 0; world.smsFail.add('8455550102');
await api('/broadcasts/create', { groups: [gid], body: 'Mincha 6:15' }, token);
await t.drain();
assert.equal(world.texts.length, 2);
assert.equal(world.texts[0].message, 'Shul A: Mincha 6:15');   // bought a one-time package: no link
assert.equal((await api('/me', null, token)).account.purchased, 98);
assert.equal((await api('/broadcasts', null, token)).broadcasts[0].sent, 2);
world.smsFail.clear();

// STOP one group, STOP all
await incoming('+18455550101', 'stop shula');
await incoming('+18455550102', 'STOP');
assert.equal((await api('/compose', { groups: [gid], body: 'x' }, token)).recipients, 1);
assert.equal((await api('/admin/inbound', null, A)).inbound.length, 3);
assert.ok(!JSON.stringify(await api('/contacts', null, token)).includes('stop shula'), 'incoming text must not reach customers');

// scheduled, canceled; scheduled, sent when due
world.texts.length = 0;
const later = await api('/broadcasts/create', { groups: [gid], body: 'Later', send_at: Date.now() + 36e5 }, token);
await t.drain(); assert.equal(world.texts.length, 0);
await api('/broadcasts/cancel', { id: later.id }, other, 400);
await api('/broadcasts/cancel', { id: later.id }, token);
const due = await api('/broadcasts/create', { groups: [gid], body: 'Due', send_at: Date.now() + 36e5 }, token);
db.prepare('UPDATE broadcasts SET send_at = ? WHERE id = ?').run(Date.now() - 1, due.id);
await t.drain(); assert.equal(world.texts.length, 1);

// subscription: buy, spend monthly first, renew, decline, cancel
await api('/buy', { plan_id: monthly.id, accept: true }, token);
let me = (await api('/me', null, token)).account;
assert.equal(me.monthly, 500); assert.equal(me.sub_status, 'active');
await api('/cards/remove', { id: 'pm_1' }, token, 400);   // needed for the plan
const renewPlan = async () => { db.prepare('UPDATE accounts SET period_end = ?, sub_retry = 0 WHERE email = ?').run(Date.now() - 1000, 'a@example.com'); t.store.set('billingDue', 0); await t.drain(); return (await api('/me', null, token)).account; };
db.prepare('UPDATE accounts SET monthly_credits = 7 WHERE email = ?').run('a@example.com');
me = await renewPlan(); assert.equal(me.monthly, 500); assert.ok(me.period_end > Date.now() + 25 * 864e5);
world.decline = true; me = await renewPlan(); assert.equal(me.monthly, 0); assert.equal(me.sub_status, 'past_due'); world.decline = false;
me = await renewPlan(); assert.equal(me.sub_status, 'active'); assert.equal(me.monthly, 500);
await api('/plan/cancel', {}, token);
const before = world.charges.length;
me = await renewPlan(); assert.equal(me.sub_status, null); assert.equal(me.monthly, 0); assert.equal(world.charges.length, before);

// pay as you go is prepaid: $10 at least, and automatic top-up charges before sending
const creditsNow = async () => { const x = (await api('/me', null, token)).account; return x.monthly + x.purchased; };
db.prepare('UPDATE accounts SET purchased_credits = 0 WHERE email = ?').run('a@example.com');
await api('/topup', { amount_cents: 999, accept: true }, token, 400);
await api('/topup', { amount_cents: 1000 }, token, 400);
await api('/topup', { amount_cents: 1000, accept: true }, token);
assert.equal(await creditsNow(), 333); assert.equal(world.charges.at(-1).amount, 1000);
db.prepare('UPDATE accounts SET purchased_credits = 0 WHERE email = ?').run('a@example.com');
world.texts.length = 0;
await api('/broadcasts/create', { groups: [gid], body: 'no money' }, token, 402);
await api('/payg', { on: true, amount_cents: 500, accept: true }, token, 400);
await api('/payg', { on: true, amount_cents: 1500, accept: true }, token);
world.decline = true;
await api('/broadcasts/create', { groups: [gid], body: 'declined' }, token); await t.drain();
assert.equal(world.texts.length, 0); assert.equal(one("SELECT status FROM broadcasts ORDER BY created DESC LIMIT 1").status, 'failed');
world.decline = false;
await api('/broadcasts/create', { groups: [gid], body: 'paid' }, token); await t.drain();
assert.equal(world.texts.length, 1); assert.equal(world.charges.at(-1).amount, 1500);
assert.equal(await creditsNow(), 499);
await api('/payg', { on: false }, token);

// counting as the provider does: 67 a credit with Hebrew, 153 without, pictures cost the text plus 5
const count = async (body, extra = {}) => (await api('/compose', { numbers: ['8455550201'], body, ...extra }, token)).each;
const prefix = 'Shul A: '.length;
assert.equal(await count('a'.repeat(153 - prefix)), 1);
assert.equal(await count('a'.repeat(154 - prefix)), 2);
assert.equal(await count('א'.repeat(67 - prefix)), 1);
assert.equal(await count('א'.repeat(68 - prefix)), 2);
assert.equal(await count('א'.repeat(135 - prefix)), 3);
assert.equal(await count('hi', { image_url: 'https://x.test/a.jpg' }), 6);

// single numbers, with a group, duplicates once, opted-out skipped, consent required
const mix = { groups: [gid], numbers: ['(845) 555-0201', '845-555-0201', '8455550103', '8455550102', 'junk'], body: 'mix' };
const est = await api('/compose', mix, token);
assert.equal(est.recipients, 2); assert.equal(est.stopped, 1);
await api('/admin/account', { id: (await api('/admin/accounts', null, A)).accounts.find((a) => a.email === 'a@example.com').id, add_credits: 20 }, A);
await api('/broadcasts/create', mix, token, 400);
world.texts.length = 0;
await api('/broadcasts/create', { ...mix, consent: true }, token); await t.drain();
assert.deepEqual(world.texts.map((x) => x.to).sort(), ['8455550103', '8455550201']);
world.texts.length = 0;
await api('/broadcasts/create', { numbers: ['8455550202'], body: 'just one', consent: true }, token); await t.drain();
assert.equal(world.texts.length, 1);
assert.ok((await api('/me', null, token)).counts.used30 > 0);

// suspension, admin credits
const acct = (await api('/admin/accounts', null, A)).accounts.find((a) => a.email === 'a@example.com');
await api('/admin/account', { id: acct.id, add_credits: 10 }, A);
await api('/admin/account', { id: acct.id, status: 'suspended' }, A);
await api('/broadcasts/create', { groups: [gid], body: 'no' }, token, 403);
// sending by text from a trusted number
const boss = '8455550900';
await api('/trusted/add', { phone: '(845) 555-0900', name: 'Gabbai' }, token);
await api('/trusted/add', { phone: boss }, token, 400);
const aid = one("SELECT id FROM accounts WHERE email = 'a@example.com'").id;
db.prepare("UPDATE accounts SET status = 'active', verified = 1, monthly_credits = 0, purchased_credits = 100 WHERE id = ?").run(aid);
const say = async (text) => { world.texts.length = 0; await incoming(boss, text); return world.texts.filter((x) => x.to === boss).map((x) => x.message); };
let got = await say('Mincha at 6:15 today');
const groupCount = (await api('/groups', null, token)).groups.filter((g) => g.members).length;
if (groupCount > 1) got = await say('1'); 
assert.match(got[0], /It will use (\d+) credits\. Reply SEND, or NO to cancel\./);
const quoted = Number(got[0].match(/use (\d+) credits/)[1]);
assert.equal(await creditsNow(), 100);                       // nothing charged before SEND
assert.match((await say('no'))[0], /Canceled/); assert.equal(await creditsNow(), 100);
assert.match((await say('send'))[0], /Nothing is waiting/);
got = await say('Cancel the shiur tonight please');           // a sentence, not the STOP word
if (groupCount > 1) got = await say('1');
const q2 = Number(got[0].match(/use (\d+) credits/)[1]);
got = await say('SNED'); const q3 = Number(got[0].match(/\((\d+) credits\)/)[1]); assert.ok(q3 > q2);
got = await say('Send');
const conf = world.texts.map((x) => x.message).find((m) => /Sending to .* now/.test(m));
assert.equal(Number(conf.match(/(\d+) credits used/)[1]), q3);
assert.equal(100 - await creditsNow(), q3);
assert.ok(world.texts.some((x) => x.message === 'Shul A: Cancel the shiur tonight please'));
assert.match((await say('send'))[0], /Nothing is waiting/);
db.prepare('UPDATE accounts SET purchased_credits = 0 WHERE id = ?').run(aid);
got = await say('Another one'); if (groupCount > 1) got = await say('1');
assert.match((await say('SEND'))[0], /Not enough credits/);
for (const p of ['8455550901', '8455550902']) await api('/trusted/add', { phone: p }, token);
await api('/trusted/add', { phone: '8455550903' }, token, 400);
await api('/trusted/remove', { phone: boss }, token);
assert.equal((await api('/me', null, token)).trusted.length, 2);
// anyone at all can text in: strangers, short codes and numbers abroad are all kept, and only US/Canada get replies
const kept = () => one('SELECT COUNT(*) c FROM inbound').c;
const had = kept(); world.texts.length = 0;
await incoming('2125550444', 'who is this'); await incoming('72345', 'your code'); await incoming('+972501234567', 'STOP');
assert.equal(kept(), had + 3); assert.equal(world.texts.length, 0);

// asking for an own number emails the owner, with the customer as reply-to
await api('/number/request', { agree: true }, token);
const ask = world.emails.at(-1);
assert.match(ask.subject, /Own number request/); assert.equal(ask.replyTo.email, 'a@example.com');

console.log('quoted', quoted, groupCount, 'groups');

// several dates at once, and repeating messages
db.prepare("UPDATE accounts SET purchased_credits = 100 WHERE id = ?").run(aid);
db.prepare("DELETE FROM broadcasts").run();
const one1 = { numbers: ['8455550202'], body: 'again', consent: true };
const pending = () => db.prepare("SELECT * FROM broadcasts WHERE status = 'scheduled' ORDER BY send_at").all();
assert.equal((await api('/broadcasts/create', { ...one1, send_ats: [Date.now() + 2e6, Date.now() + 1e6] }, token)).count, 2);
await api('/broadcasts/create', { ...one1, send_ats: [Date.now() + 1e6, Date.now() - 1e6] }, token, 400);
db.prepare("DELETE FROM broadcasts").run();
await api('/broadcasts/create', { ...one1, repeat: { freq: 'weekly', time: '08:00', days: [], tz: 'America/New_York' } }, token, 400);
await api('/broadcasts/create', { ...one1, repeat: { freq: 'daily', time: '08:00', days: [0, 1, 2, 3, 4, 5, 6], tz: 'America/New_York' } }, token);
const [first1] = pending();
db.prepare('UPDATE broadcasts SET send_at = ? WHERE id = ?').run(Date.now() - 1000, first1.id);
world.texts.length = 0; await t.drain();
assert.equal(world.texts.length, 1);
assert.equal(pending().length, 1); assert.ok(pending()[0].send_at > Date.now());
await api('/broadcasts/cancel', { id: pending()[0].id }, token);
assert.equal(pending().length, 0);

const { nextTime } = await import('../worker/sms/repeat.js');
const at = (rule, from) => new Date(nextTime({ tz: 'America/New_York', until: 0, ...rule }, Date.parse(from))).toISOString();
assert.equal(at({ freq: 'daily', time: '08:00', days: [0, 1, 2, 3, 4, 5, 6] }, '2027-03-13T14:00:00Z'), '2027-03-14T12:00:00.000Z');   // clocks go forward
assert.equal(at({ freq: 'daily', time: '08:00', days: [0, 1, 2, 3, 4, 5] }, '2027-01-01T14:00:00Z'), '2027-01-03T13:00:00.000Z');   // skips Saturday
assert.equal(at({ freq: 'weekly', time: '20:30', days: [2] }, '2027-01-01T00:00:00Z'), '2027-01-06T01:30:00.000Z');
assert.equal(at({ freq: 'monthly', time: '09:00', days: [31] }, '2027-02-01T12:00:00Z'), '2027-02-28T14:00:00.000Z');
assert.equal(nextTime({ freq: 'daily', time: '08:00', days: [1], tz: 'America/New_York', until: 1 }, Date.now()), 0);


// time zone: Eastern by default, or the one chosen
assert.equal((await api('/me', null, token)).account.tz, 'America/New_York');
await api('/timezone', { tz: 'Mars/Base' }, token, 400);
await api('/timezone', { tz: 'Asia/Jerusalem' }, token);
await api('/broadcasts/create', { ...one1, repeat: { freq: 'daily', time: '08:00', days: [1], tz: 'America/New_York' } }, token);
assert.equal(JSON.parse(pending()[0].repeat_rule).tz, 'Asia/Jerusalem');
db.prepare('DELETE FROM broadcasts').run();

// feature ideas reach the owner, who can reply
await api('/feature', { idea: '' }, token, 400);
await api('/feature', { idea: 'Voice calls please' }, token);
assert.match(world.emails.at(-1).subject, /Feature idea/); assert.equal(world.emails.at(-1).replyTo.email, 'a@example.com');

// top-ups: a plan's credits once, rolling over only while the plan lasts
const row = () => db.prepare('SELECT * FROM accounts WHERE id = ?').get(aid);
await api('/buy', { plan_id: monthly.id, topup: true, accept: true }, token, 400);   // no plan yet
await api('/buy', { plan_id: monthly.id, accept: true }, token);
await api('/buy', { plan_id: monthly.id, topup: true, accept: true }, token);
assert.equal(row().topup_credits, 500); assert.equal(row().monthly_credits, 500); assert.equal(row().sub_status, 'active');
await renewPlan(); assert.equal(row().topup_credits, 500, 'rolls over with an active plan'); assert.equal(row().monthly_credits, 500);

// topping up by text
await api('/trusted/add', { phone: boss }, token);
db.prepare('DELETE FROM drafts').run(); db.prepare('DELETE FROM inbound').run();
assert.match((await say('topup'))[0], /You still have/);
db.prepare('UPDATE accounts SET monthly_credits = 0, topup_credits = 0, purchased_credits = 0 WHERE id = ?').run(aid);
got = await say('TOPUP'); assert.match(got[0], /1\) 500 credits, \$20\.00/);
got = await say('1'); assert.match(got[0], /Charge \$20\.00 to visa ending 4242 for 500 credits/i); assert.match(got[0], /PAY 20\.00 4242/);
const charges = world.charges.length;
assert.match((await say('PAY 20.00 1111'))[0], /does not match/);
assert.match((await say('PAY 10.00 4242'))[0], /does not match/);
assert.equal(world.charges.length, charges);
got = await say('pay $20 4242'); assert.match(got[0], /Charged \$20\.00 to your card ending 4242\. 500 credits added/);
assert.equal(world.charges.length, charges + 1); assert.equal(row().topup_credits, 500);
assert.match((await say('PAY 20.00 4242'))[0], /No top-up is waiting/);
assert.equal(world.charges.length, charges + 1);
db.prepare('UPDATE accounts SET topup_credits = 0 WHERE id = ?').run(aid);
await say('TOPUP'); await say('1');
for (let i = 0; i < 3; i++) got = await say('PAY 1.00 0000');
assert.match(got[0], /canceled and nothing was charged/);
await api('/sms-topup', { on: false }, token);
assert.match((await say('TOPUP'))[0], /turned off/);

// ending the plan ends the top-ups
db.prepare('UPDATE accounts SET topup_credits = 300 WHERE id = ?').run(aid);
await api('/plan/cancel', {}, token); await renewPlan();
assert.equal(row().topup_credits, 0); assert.equal(row().sub_status, null);


// own number: asked for, added by the owner, first charge by the owner's click, then renews
db.prepare("DELETE FROM drafts").run(); db.prepare("DELETE FROM inbound").run(); db.prepare("DELETE FROM broadcasts").run();
db.prepare('UPDATE accounts SET purchased_credits = 200, monthly_credits = 0 WHERE id = ?').run(aid);
const admin = (body, status = 200) => api('/admin/account', { id: aid, ...body }, A, status);
db.prepare('UPDATE accounts SET num_agreed = NULL').run(); db.prepare("DELETE FROM attempts").run();
await api('/forms/save', { name: 'Kiddush', keyword: 'kiddush', questions: ['Your name?', 'Which Shabbos?'], done_msg: 'Got it.' }, token);
const fid = (await api('/forms', null, token)).forms[0].id;
await api('/groups/save', { name: 'Clash', keyword: 'KIDDUSH' }, token, 409);
await api('/forms/send', { form_id: fid, numbers: ['8455550301'], consent: true }, token, 402);   // no own number
await admin({ own_number: '(845) 555-0777' });
await admin({ number_charge: true }, 400);   // not agreed
await api('/number/request', {}, token, 400);
await api('/number/request', { agree: true }, token);
let n0 = world.charges.length;
await admin({ number_charge: true });
assert.equal(world.charges.length, n0 + 1); assert.equal(world.charges.at(-1).amount, 499);
assert.equal((await api('/me', null, token)).account.own_number, '8455550777');
await admin({ number_charge: true }, 400);

const toOwn = async (from, text) => { world.texts.length = 0; const raw = JSON.stringify({ messageSid: 's' + ++sid, from, to: '+18455550777', body: text }); await api('/hook/sms', raw, '', 200, { 'X-SimpleSender-Signature': createHmac('sha256', 'hook').update(raw).digest('hex') }); await t.drain(); return world.texts.filter((x) => x.to === from.slice(-10)); };
const have = async () => creditsNow();
let c0 = await have();
got = await toOwn('8455550301', 'Kiddush');
assert.match(got[0].message, /^Shul A: 1\/2\) Your name\?\nReply EXIT/); assert.equal(got[0].dedicatedNumber, '18455550777');
assert.equal(await have(), c0 - 2);
got = await toOwn('8455550301', 'Yes'); assert.match(got[0].message, /2\/2\) Which Shabbos/);
db.prepare('UPDATE forms SET notify = 1 WHERE id = ?').run(fid);
got = await toOwn('8455550301', 'Parshas Bo'); assert.match(got[0].message, /Got it\./);
{ const mine = (await api('/chats/thread?phone=8455550301', null, token)).messages;
  assert.ok(mine.some((m) => m.dir === 'in' && m.body === 'Parshas Bo') && mine.some((m) => m.dir === 'out' && /Got it\./.test(m.body)), 'chat on own number: ' + JSON.stringify(mine)); }
assert.equal(world.emails.at(-1).subject, 'New answers: Kiddush'); assert.match(world.emails.at(-1).htmlContent, /Which Shabbos\?: Parshas Bo/);
db.prepare('UPDATE forms SET notify = 0 WHERE id = ?').run(fid);
assert.equal(await have(), c0 - 6);
let res = await api('/forms/results?id=' + fid, null, token);
assert.deepEqual(res.runs[0].answers, ['Yes', 'Parshas Bo']); assert.equal(res.runs[0].status, 'done');
await api('/forms/results?id=' + fid, null, other, 404);
// keyword does nothing on the shared number
world.texts.length = 0; await incoming('8455550302', 'kiddush'); assert.equal(world.texts.length, 0);
// sent by the account; a trusted number can answer one too
world.texts.length = 0;
await api('/forms/send', { form_id: fid, numbers: ['8455550303', boss], consent: true }, token); await t.drain();
assert.equal(world.texts.length, 2); assert.ok(world.texts.every((x) => x.dedicatedNumber === '18455550777'));
got = await toOwn(boss, 'Dovid'); assert.match(got[0].message, /2\/2\)/);
got = await toOwn('8455550303', 'EXIT'); assert.match(got[0].message, /closed/);
got = await toOwn('8455550303', 'hello'); assert.equal(got.length, 0);
// STOP ends a form and opts out
await toOwn(boss, 'STOP');
assert.equal(one("SELECT COUNT(*) c FROM form_runs WHERE status = 'open'").c, 0);
// out of credits: the form stops and nothing more goes out
db.prepare('UPDATE accounts SET purchased_credits = 0, payg = 0, topup_credits = 0 WHERE id = ?').run(aid);
got = await toOwn('8455550304', 'kiddush'); assert.equal(got.length, 0);
// other messages also leave from the own number
db.prepare('UPDATE accounts SET purchased_credits = 50 WHERE id = ?').run(aid);
world.texts.length = 0; await api('/broadcasts/create', one1, token); await t.drain();
assert.equal(world.texts[0].dedicatedNumber, '18455550777');
// renewal, then cancel
const numberDue = async () => { db.prepare('UPDATE accounts SET num_until = ?, num_retry = 0 WHERE id = ?').run(Date.now() - 1000, aid); db.prepare('UPDATE payments SET created = created - 4e6').run(); t.store.set('billingDue', 0); await t.drain(); return db.prepare('SELECT * FROM accounts WHERE id = ?').get(aid); };
n0 = world.charges.length; let r0 = await numberDue();
assert.equal(world.charges.length, n0 + 1); assert.equal(r0.num_status, 'active'); assert.ok(r0.num_until > Date.now() + 25 * 864e5);
await api('/number/cancel', {}, token); r0 = await numberDue(); assert.equal(r0.num_status, null); assert.equal(world.charges.length, n0 + 1);
assert.equal((await api('/me', null, token)).account.own_number, '');


// question types and their checks
const { cleanQuestions, checkAnswer, askText } = await import('../worker/sms/questions.js');
const one_ = (q, v, m) => { const r = checkAnswer(cleanQuestions([q])[0], v, m); return r.error ? null : r.value; };
const is = (type, good, bad, extra = {}) => { for (const [v, out] of good) assert.equal(one_({ q: 'q', type, ...extra }, v), out, `${type} ${v}`); for (const v of bad) assert.equal(one_({ q: 'q', type, ...extra }, v), null, `${type} should refuse ${v}`); };
is('name', [['Moshe Klein', 'Moshe Klein'], ['משה קליין', 'משה קליין']], ['Moshe', '12 34']);
is('email', [['a@b.co', 'a@b.co']], ['a@b', 'hello']);
is('phone', [['(845) 555-0100', '8455550100']], ['555', 'call me']);
is('digits', [['1234', '1234']], ['12a', '1.5', '12'], { min: 3 });
is('number', [['$1,200', '1200']], ['abc', '2.5', '5000'], { whole: true, max: 2000 });
is('yesno', [['yes', 'Yes'], ['לא', 'No']], ['maybe']);
is('choice', [['2', 'B'], ['a', 'A']], ['3', 'z'], { options: ['A', 'B'] });
is('scale', [['5', '5']], ['6', '0']);
is('date', [['4/15/2027', '4/15/2027']], ['2/30/2027', 'tomorrow']);
is('time', [['8:30pm', '8:30 PM'], ['20:15', '20:15']], ['25:00', '8']);
is('url', [['example.com/a', 'example.com/a']], ['not a link']);
is('short', [['one two', 'one two']], ['one'], { words: 2 });
assert.match(askText({}, cleanQuestions([{ q: 'Pick', type: 'choice', options: ['A', 'B'] }]), 0), /1\) A\n2\) B\nReply with the number\. Reply EXIT/);

// a wrong answer is asked again
db.prepare('UPDATE accounts SET own_number = ?, num_status = ?, num_until = ?, num_agreed = 1, purchased_credits = 200, stripe_customer = ? WHERE id = ?').run('8455550777', 'active', Date.now() + 9e8, 'cus_1', aid);
db.prepare('DELETE FROM inbound').run(); db.prepare('DELETE FROM attempts').run(); db.prepare('DELETE FROM optouts').run();
const nid = (await api('/forms/save', { name: 'Notify', keyword: 'notify', notify: true, questions: ['Where to?'] }, token)).id;
assert.equal((await api('/forms', null, token)).forms.find((f) => f.id === nid).notify, 1);
const { askText: ask_, checkAnswer: check_ } = await import('../worker/sms/questions.js');
assert.match(ask_({ lang: 'he' }, [{ q: 'שם?', type: 'yesno' }], 0), /השיבו כן או לא\. ליציאה השיבו EXIT\./);
assert.equal(check_({ type: 'yesno' }, 'ניין', { lang: 'yi' }).value, 'No');
assert.equal(check_({ type: 'number' }, 'x', { lang: 'yi' }).error, 'ביטע שיקט א נומער.');
await api('/forms/draft', { description: 'bus changes' }, token, 503);
t.env.AI = { formDraft: async () => ({ form: { lang: 'yi', name: 'באס', keyword: 'bus change', intro: '', done_msg: 'א דאנק', questions: [{ q: 'נאמען?', type: 'name', options: [] }, { q: 'ווי?', type: 'choice', options: ['only'] }] } }) };
const drafted = (await api('/forms/draft', { description: 'באס ענדערונגען' }, token)).draft;
assert.equal(drafted.keyword, 'BUSCHANGE'); assert.equal(drafted.questions[1].type, 'short'); delete t.env.AI;
const hid = (await api('/forms/save', { name: 'עברית', questions: ['מה שמך?'] }, token)).id;
assert.equal((await api('/forms', null, token)).forms.find((f) => f.id === hid).lang, 'he');
const hs = (await api('/admin/house', {}, A)).token;
let mine = await api('/me', null, hs);
assert.equal(mine.account.purchased, 1000000); assert.equal(mine.account.verified, true);
world.texts.length = 0; const charged = world.charges.length;
await api('/broadcasts/create', { ...one1, brand: 'header' }, hs); await t.drain();
assert.equal(world.texts.length, 1); assert.equal(world.charges.length, charged);
assert.ok((await api('/me', null, hs)).account.purchased < 1000000);
await api('/admin/house', {}, 'wrong', 401);
assert.match((await api('/broadcasts/create', one1, hs, 400)).error, /branding/);
{ const { branded } = await import('../worker/sms/lib.js'); assert.equal(branded({ org: 'Shul A' }, { body: 'Hi', brand: 'noheader' }), 'Hi'); }
for (const own of [null, '8455550199']) {
  const was = db.prepare('SELECT own_number, num_status FROM accounts WHERE id = ?').get(aid);
  db.prepare('UPDATE accounts SET own_number = ?, num_status = ? WHERE id = ?').run(own, own && 'active', aid);
  world.texts.length = 0; await api('/broadcasts/create', { ...one1, brand: 'noheader' }, token); await t.drain();
  assert.equal(/^[^:]+: /.test(world.texts[0].message), !own, 'name left off only with an own number');
  db.prepare('UPDATE accounts SET own_number = ?, num_status = ? WHERE id = ?').run(was.own_number, was.num_status, aid);
}
for (const [brand, image, want] of [['both', '', 'Everything Shul: Hi\n\n-\nSent with everythingshul.com/sms'], ['header', '', 'Everything Shul: Hi'], ['none', '', 'Hi'], ['none', 'https://x.test/a.png', ' '], ['header', 'https://x.test/a.png', 'Everything Shul']]) {
  world.texts.length = 0; await api('/broadcasts/create', { ...one1, body: image ? '' : 'Hi', image_url: image, brand }, hs); await t.drain();
  assert.equal(world.texts[0].message, want, brand);
}
for (const kind of ['contacts', 'groups', 'messages']) assert.ok((await api('/export?kind=' + kind, null, token)).rows.length, kind);
assert.equal((await api('/export?kind=contacts', null, hs)).rows.length, 0, 'only your own');
const savedId = (await api('/saved/save', { body: 'Later', groups: [], numbers: ['8455550111'] }, token)).id;
assert.equal((await api('/saved', null, token)).saved[0].body, 'Later');
assert.equal((await api('/saved', null, hs)).saved.length, 0);
await api('/saved/delete', { id: savedId }, hs); assert.equal((await api('/saved', null, token)).saved.length, 1, 'only your own');
await api('/saved/delete', { id: savedId }, token);
const desk = (await api('/admin/house', { contact: true }, A)).token;
const dm = (await api('/me', null, desk)).account;
assert.ok(dm.house && dm.chat, 'contact account chats on the shared number');
assert.notEqual(dm.email, (await api('/me', null, (await api('/admin/house', {}, A)).token)).account.email, 'two separate accounts');
assert.equal((await api('/me', null, hs)).account.chat, false, 'no own number, no chats');
await api('/chats/thread?phone=8455550111', null, hs, 403);
const talks = (await api('/chats', null, desk)).chats;
assert.ok(talks.length, 'texts to the shared number are conversations');
const threads = await Promise.all(talks.filter((c) => /^[2-9]\d{9}$/.test(c.phone)).map((c) => api('/chats/thread?phone=' + c.phone, null, desk)));
await incoming('+19175550111', 'What time is it?');
const unseen = async () => (await api('/chats', null, desk)).chats.find((c) => c.phone === '9175550111').unread;
assert.equal(await unseen(), 1); const unreadBefore = (await api('/me', null, desk)).account.unread;
const told = await api('/chats/thread?phone=9175550111', null, desk);
assert.equal(await unseen(), 0); assert.equal((await api('/me', null, desk)).account.unread, unreadBefore - 1);
assert.equal(told.messages[0].body, 'What time is it?');
world.texts.length = 0;
await api('/chats/send', { phone: '9175550111', body: 'Six o clock' }, desk); await t.drain();
assert.ok(world.texts.some((x) => x.to.endsWith('9175550111') && x.message.startsWith('Six o clock')), JSON.stringify(world.texts));
const after = (await api('/chats/thread?phone=9175550111', null, desk)).messages;
assert.deepEqual(after.map((m) => m.dir), ['in', 'out']);
assert.ok(after[1].body.startsWith('Six o clock'));
assert.ok(!(await api('/broadcasts', null, desk)).broadcasts.length, 'chat replies stay out of Messages');
await api('/chats/send', { phone: '9175550000', body: 'Hi' }, desk, 400);
await api('/forms/save', { name: 'Typed', keyword: 'typed', questions: [{ q: 'Email?', type: 'email' }, { q: 'Extra?', type: 'short' }] }, token);
got = await toOwn('8455550400', 'typed'); assert.match(got[0].message, /Email\?/);
got = await toOwn('8455550400', 'nope'); assert.match(got[0].message, /not an email/);
got = await toOwn('8455550400', 'a@b.com'); assert.match(got[0].message, /Extra\?/);
got = await toOwn('8455550400', 'skip this'); assert.match(got[0].message, /Thank you/);

// a declined number charge: once more five minutes later, then the number stops with one email
const acctRow = () => db.prepare('SELECT * FROM accounts WHERE id = ?').get(aid);
const later5 = async () => { db.prepare('UPDATE accounts SET num_retry = ? WHERE id = ? AND num_retry > 0').run(Date.now() - 1, aid); db.prepare('UPDATE payments SET created = created - 4e6').run(); await t.drain(); };
world.decline = true;
let row1 = await numberDue();
assert.equal(row1.num_status, 'past_due'); assert.ok(row1.num_retry > Date.now() + 2e5 && row1.num_retry < Date.now() + 31e4);
const mails = () => world.emails.filter((e) => /number has stopped/.test(e.subject)).length, m0 = mails();
assert.equal(m0, 0);
await later5(); assert.equal(acctRow().num_status, null); assert.equal(mails(), m0 + 1);
// the first charge, clicked by the owner, works the same way
let out = await admin({ number_charge: true }); assert.match(out.note, /Declined/); assert.equal(acctRow().num_status, 'retry');
await admin({ number_charge: true }, 400);
await later5(); assert.equal(acctRow().num_status, null); assert.equal(mails(), m0 + 2);
await admin({ number_charge: true }); world.decline = false; await later5(); assert.equal(acctRow().num_status, 'active');


// our link: on the first message to each person and on shared-number replies, only when it adds no credit
const { signed, SIGNATURE, creditsFor } = await import('../worker/sms/lib.js');
const S_ = { gsm_chars: 153, uni_chars: 67, mms_credits: 5 };
assert.equal(signed(S_, 'Hi'), 'Hi' + SIGNATURE);
assert.equal(signed(S_, 'x'.repeat(153 - SIGNATURE.length)).length, 153);
assert.equal(signed(S_, 'x'.repeat(154 - SIGNATURE.length)).length, 154 - SIGNATURE.length);
assert.equal(signed(S_, 'ש'.repeat(60)), 'ש'.repeat(60));
assert.equal(signed(S_, 'Hi', 'pic'), 'Hi' + SIGNATURE);
assert.equal(signed(S_, 'x'.repeat(200)), 'x'.repeat(200) + SIGNATURE);
assert.equal(signed(S_, 'x'.repeat(300)), 'x'.repeat(300));
assert.equal(signed(S_, 'see everythingshul.com'), 'see everythingshul.com');
db.prepare('DELETE FROM messages').run(); db.prepare('UPDATE accounts SET sub_status = NULL, own_number = NULL, num_status = NULL, purchased_credits = 100 WHERE id = ?').run(aid);
db.prepare("INSERT INTO payments (id, account_id, kind, amount_cents, status, created) VALUES ('once', ?, 'onetime', 100, 'paid', 1)").run(aid);
world.texts.length = 0; await api('/broadcasts/create', one1, token); await t.drain(); assert.ok(!world.texts[0].message.includes('everythingshul'), 'one-time package: no link');
db.prepare("DELETE FROM payments WHERE kind = 'onetime'").run();
db.prepare('DELETE FROM inbound').run(); db.prepare('DELETE FROM attempts').run(); db.prepare('DELETE FROM messages').run(); db.prepare('DELETE FROM broadcasts').run();
db.prepare('UPDATE accounts SET own_number = NULL, num_status = NULL, purchased_credits = 100, payg = 0 WHERE id = ?').run(aid);
for (const want of [true, false]) { world.texts.length = 0; await api('/broadcasts/create', one1, token); await t.drain(); assert.equal(world.texts[0].message.endsWith(SIGNATURE), want, 'first=' + want); }
world.texts.length = 0; await incoming('8455550611', 'HELP'); assert.equal(world.texts.length, 1);
assert.equal(world.texts[0].message.endsWith(SIGNATURE), creditsFor(S_, world.texts[0].message.replace(SIGNATURE, '')) === creditsFor(S_, world.texts[0].message.replace(SIGNATURE, '') + SIGNATURE));
world.texts.length = 0; await incoming('8455550612', 'START'); assert.ok(world.texts[0].message.endsWith(SIGNATURE));


// testing: paid plans, BACK, check-and-change before SUBMIT, marking
db.prepare('DELETE FROM inbound').run(); db.prepare('DELETE FROM attempts').run(); db.prepare('DELETE FROM optouts').run(); db.prepare('DELETE FROM form_runs').run(); db.prepare('DELETE FROM payments').run(); db.prepare('DELETE FROM messages').run(); db.prepare('DELETE FROM broadcasts').run();
db.prepare("UPDATE accounts SET own_number = '8455550777', num_status = 'active', num_until = ?, purchased_credits = 500, default_pm = NULL WHERE id = ?").run(Date.now() + 9e8, aid);
world.decline = false;
for (const [type, name, price_cents, credits] of [['test_students', 'One student', 50, 1], ['test_tests', 'One test', 500, 1], ['test_monthly', 'School', 2000, '']]) await api('/admin/plans', { type, name, price_cents, credits, active: true }, A);
const plan = (type) => one(`SELECT id FROM plans WHERE type = '${type}'`).id;
await api('/forms/save', { kind: 'test', name: 'Chumash', keyword: 'chumash', questions: [{ q: 'Who?', type: 'short' }, { q: 'How many?', type: 'digits' }] }, token);
const tid = (await api('/forms?kind=test', null, token)).forms[0].id;
assert.ok(!(await api('/forms', null, token)).forms.some((x) => x.id === tid));
got = await toOwn('8455550500', 'chumash'); assert.match(got[0].message, /not available/);
await api('/buy', { plan_id: plan('test_students'), accept: true }, token);
assert.equal(one('SELECT test_students n FROM accounts WHERE id = ?', aid)?.n ?? db.prepare('SELECT test_students n FROM accounts WHERE id = ?').get(aid).n, 1);
got = await toOwn('8455550500', 'chumash'); assert.match(got[0].message, /1\/2\) Who\?[\s\S]*BACK/);
got = await toOwn('8455550500', 'Moshe'); assert.match(got[0].message, /How many\?/);
got = await toOwn('8455550500', 'go back'); assert.match(got[0].message, /1\/2\) Who\?/);
await toOwn('8455550500', 'Aharon'); got = await toOwn('8455550500', '7'); assert.match(got[0].message, /full name/);
got = await toOwn('8455550500', 'Dov Klein'); assert.match(got[0].message, /Check your answers:\n0\) Name: Dov Klein\n1\) Who\?\n   Aharon\n2\) How many\?\n   7/);
got = await toOwn('8455550500', '2'); assert.match(got[0].message, /How many/);
got = await toOwn('8455550500', '12'); assert.match(got[0].message, /   12/);
got = await toOwn('8455550500', 'submit'); assert.match(got[0].message, /successfully submitted/);
db.prepare('DELETE FROM inbound').run(); got = await toOwn('8455550500', 'chumash'); assert.match(got[0].message, /already sent/);
let tr = await api('/forms/results?id=' + tid, null, token);
assert.deepEqual([tr.runs[0].answers, tr.runs[0].name, tr.runs[0].status], [['Aharon', '12'], 'Dov Klein', 'done']);
await api('/forms/save', { id: tid, name: 'Chumash', keyword: 'chumash', questions: [{ q: 'Changed', type: 'short' }] }, token, 409);
await api('/forms/mark', { run_id: tr.runs[0].id, type: 'points', got: 3, of: 2 }, token, 400);
await api('/forms/mark', { run_id: tr.runs[0].id, type: 'points', got: 1, of: 2, note: 'Nice work' }, other, 404);
world.texts.length = 0;
await api('/forms/mark', { run_id: tr.runs[0].id, type: 'points', got: 1, of: 2, note: 'Nice work', send: true }, token); await t.drain();
assert.match(world.texts[0].message, /Your mark on Chumash: 1 out of 2\. Nice work/); assert.equal(world.texts[0].dedicatedNumber, '18455550777');
world.texts.length = 0; await api('/forms/mark', { run_id: tr.runs[0].id, type: 'percent', percent: 90 }, token); await t.drain();
assert.equal(world.texts.length, 0); assert.equal((await api('/forms/results?id=' + tid, null, token)).runs[0].mark, '90%');
// no students left: sending is refused without charge; a per-test pack covers everyone
const balance = () => db.prepare('SELECT purchased_credits n FROM accounts WHERE id = ?').get(aid).n;
let c1 = balance(); world.texts.length = 0;
await api('/forms/send', { form_id: tid, numbers: ['8455550501', '8455550502'], consent: true }, token); await t.drain();
assert.equal(world.texts.length, 0); assert.equal(balance(), c1);
await api('/buy', { plan_id: plan('test_tests'), accept: true }, token);
await api('/forms/send', { form_id: tid, numbers: ['8455550500', '8455550501', '8455550502'], consent: true }, token); await t.drain();
assert.deepEqual(world.texts.map((x) => x.to).sort(), ['8455550501', '8455550502']);
assert.equal(db.prepare('SELECT test_tests n FROM accounts WHERE id = ?').get(aid).n, 0);
// monthly testing renews; a declined card gets one more try
db.prepare('DELETE FROM payments').run(); await api('/buy', { plan_id: plan('test_monthly'), accept: true }, token);
const acc = () => db.prepare('SELECT * FROM accounts WHERE id = ?').get(aid);
assert.equal(acc().test_status, 'active');
world.decline = true; db.prepare('UPDATE accounts SET test_until = ?, num_until = ? WHERE id = ?').run(Date.now() - 1000, Date.now() + 9e8, aid); db.prepare('UPDATE payments SET created = created - 4e6').run(); t.store.set('billingDue', 0); await t.drain();
assert.equal(acc().test_status, 'past_due');
db.prepare('UPDATE accounts SET test_retry = ? WHERE id = ?').run(Date.now() - 1, aid); db.prepare('UPDATE payments SET created = created - 4e6').run(); await t.drain();
assert.equal(acc().test_status, null); world.decline = false;


// invitations wait for START TEST; opening and closing times; one nudge
const reset = () => { for (const q of ['inbound', 'attempts', 'optouts', 'form_runs', 'forms', 'messages', 'broadcasts', 'payments']) db.prepare('DELETE FROM ' + q).run(); world.texts.length = 0; };
reset(); db.prepare("UPDATE accounts SET test_students = 20, test_status = NULL, purchased_credits = 500, num_status = 'active', num_until = ? WHERE id = ?").run(Date.now() + 9e8, aid);
const hour = 36e5, mk = async (extra) => (await api('/forms/save', { kind: 'test', name: 'Gemara', keyword: 'gemara', intro: 'Good luck.', questions: ['Who?'], ...extra }, token)).id;
await api('/forms/save', { kind: 'test', name: 'x', questions: ['q'], nudge_mins: 60 }, token, 400);
const g1 = await mk({ closes: Date.now() + 5 * hour, nudge_mins: 60, nudge_msg: 'Do not forget your test.' });
const send = async (form_id, to) => { world.texts.length = 0; await api('/forms/send', { form_id, numbers: [to], consent: true }, token); await t.drain(); return world.texts.filter((x) => x.to === to); };
got = await send(g1, '8455550600'); assert.match(got[0].message, /You have a test: Gemara\. Reply START TEST to begin\. Open until/);
got = await toOwn('8455550600', 'hello'); assert.equal(got.length, 0);
// nudge after an hour, once
db.prepare('UPDATE form_runs SET started = started - ?').run(2 * hour); world.texts.length = 0; t.store.set('billingDue', Date.now() + hour); await t.drain();
assert.equal(world.texts.length, 1); assert.match(world.texts[0].message, /Do not forget your test\. Reply START TEST/); assert.equal(world.texts[0].dedicatedNumber, '18455550777');
world.texts.length = 0; await t.drain(); assert.equal(world.texts.length, 0);
got = await toOwn('8455550600', 'start test'); assert.match(got[0].message, /Good luck\. 1\/1\) Who\?/);
// closed: no more answers, and START TEST says so
db.prepare('UPDATE forms SET closes = ?').run(Date.now() - 1);
got = await toOwn('8455550600', 'Rashi'); assert.match(got[0].message, /closed/);
got = await toOwn('8455550600', 'Rashi'); assert.equal(got.length, 0);
got = await toOwn('8455550600', 'start test'); assert.match(got[0].message, /closed/);
assert.equal((await api('/forms/results?id=' + g1, null, token)).runs[0].status, 'stopped');
await api('/forms/send', { form_id: g1, numbers: ['8455550601'], consent: true }, token, 400);
// not open yet: the invitation is held until it opens
reset();
const g2 = await mk({ opens: Date.now() + 3 * hour });
got = await send(g2, '8455550602'); assert.equal(got.length, 0);
got = await toOwn('8455550603', 'gemara'); assert.match(got[0].message, /This test opens/);
db.prepare('UPDATE broadcasts SET send_at = ?').run(Date.now() - 1); db.prepare('UPDATE forms SET opens = ?').run(Date.now() - 1); world.texts.length = 0; await t.drain();
assert.match(world.texts[0].message, /START TEST/);
got = await toOwn('8455550602', 'START TEST'); assert.match(got[0].message, /Who\?/);
// START TEST takes the newest open one
db.prepare('DELETE FROM inbound').run();
const g3 = (await api('/forms/save', { kind: 'test', name: 'Newer', questions: ['Newer question?'] }, token)).id;
await send(g3, '8455550602'); got = await toOwn('8455550602', 'start test'); assert.match(got[0].message, /Newer question/);
// no prices: testing is hidden
db.prepare('UPDATE plans SET active = 0').run(); db.prepare('UPDATE accounts SET test_students = 0, test_tests = 0 WHERE id = ?').run(aid);
assert.equal((await api('/me', null, token)).testing?.on ?? (await api('/me', null, token)).account.testing.on, false);
await api('/forms?kind=test', null, token, 403); await api('/forms/save', { kind: 'test', name: 'n', questions: ['q'] }, token, 403);

console.log('All texting tests passed.');
