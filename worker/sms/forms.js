// Forms by text, for accounts with their own number: a list of questions, asked one at a time. A person starts one by
// texting its keyword to that number, or the account sends it to people. Every text, both ways, uses the account's credits.
import { fail, id, clean, oneLine, all, first, run, stmt, settings, fullText, creditsFor, email, activeNumber, limit } from './lib.js';
import { reserve, takeSeats } from './billing.js';
import { parseQuestions, cleanQuestions, askText, checkAnswer, words as words_, LANGS } from './questions.js';

const OPEN = 864e5, TEST_OPEN = 7 * 864e5;   // a form waits a day for the next answer, a test a week
const waits = (kind) => (kind === 'test' ? TEST_OPEN : OPEN);
const STOP = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'];

export const question = (f, i) => askText(f, parseQuestions(f.questions), i);
export const openRun = (env, accountId, phone) => first(env, `SELECT r.*, f.kind FROM form_runs r JOIN forms f ON f.id = r.form_id
  WHERE r.account_id = ? AND r.phone = ? AND r.status = 'open' AND (r.at > (CASE f.kind WHEN 'test' THEN ? ELSE ? END) OR f.closes IS NOT NULL) ORDER BY r.at DESC LIMIT 1`, accountId, phone, Date.now() - TEST_OPEN, Date.now() - OPEN);

const when = (a, t) => new Intl.DateTimeFormat('en-US', { timeZone: a.tz || 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(t).replace(/\s/g, ' ');
// Why a test cannot be answered right now, or ''.
const shut = (a, f) => (f.closes && Date.now() >= f.closes ? 'This test has closed.' : f.opens && Date.now() < f.opens ? `This test opens ${when(a, f.opens)}.` : '');
// The text that tells a student a test is waiting. It does not start until they reply.
export const invite = (a, f) => `You have a test: ${f.name}. Reply START TEST to begin.${f.closes ? ` Open until ${when(a, f.closes)}.` : ''}`;
// Tests are shown only once the owner has priced them (or someone already holds some).
export const onSale = async (env, a) => !!(a.test_status || a.test_students > 0 || a.test_tests > 0 || await first(env, `SELECT 1 x FROM plans WHERE active = 1 AND type LIKE 'test%' LIMIT 1`));
const needSale = async (env, a) => { if (!await onSale(env, a)) throw fail('Testing is coming soon.', 403); };

// START TEST: the newest test sent to this number that can still be answered.
async function startTest(env, a, s, from, body) {
  const runs = await all(env, `SELECT r.*, f.id fid FROM form_runs r JOIN forms f ON f.id = r.form_id WHERE r.account_id = ? AND r.phone = ? AND f.kind = 'test' AND f.active = 1 ORDER BY r.started DESC, r.rowid DESC LIMIT 20`, a.id, from);
  if (!runs.length) return null;
  const tests = new Map();
  for (const r of runs) if (!tests.has(r.fid)) tests.set(r.fid, await first(env, 'SELECT * FROM forms WHERE id = ?', r.fid));
  const waiting = runs.filter((r) => r.status !== 'done');
  const r = waiting.find((x) => !shut(a, tests.get(x.fid))) || waiting[0];
  const f = r && tests.get(r.fid), why = r ? shut(a, f) : 'You have no test waiting.';
  const texts = why ? [fullText(a.org, why)] : current(a, f, parseQuestions(f.questions), r);
  if (!await pay(env, a, f || tests.get(runs[0].fid), creditsFor(s, body) + cost(s, texts))) return 'test: not enough credits';
  await env.DB.batch([
    ...(why ? [] : [
      stmt(env, 'DELETE FROM optouts WHERE phone = ?', from),
      stmt(env, `UPDATE form_runs SET status = 'stopped' WHERE account_id = ? AND phone = ? AND status = 'open'`, a.id, from),
      stmt(env, `UPDATE form_runs SET status = 'open', at = ?, tries = 0 WHERE id = ?`, Date.now(), r.id),
    ]),
    ...texts.map((t) => stmt(env, 'INSERT INTO messages (phone, body) VALUES (?, ?)', from, t)),
  ]);
  return why ? 'test: not open' : `started test ${f.name}`;
}

/* ---------- nudges: one reminder to a student who has not sent in a test ---------- */
const DUE = `FROM form_runs r JOIN forms f ON f.id = r.form_id JOIN accounts a ON a.id = r.account_id
  WHERE f.kind = 'test' AND f.active = 1 AND f.nudge_mins > 0 AND r.status != 'done' AND r.nudged IS NULL AND (f.closes IS NULL OR f.closes > ?1)
  AND a.status = 'active' AND a.own_number IS NOT NULL AND a.num_status IN ('active','canceling','past_due') AND r.phone NOT IN (SELECT phone FROM optouts)`;
const AT = 'MAX(r.started, COALESCE(f.opens, 0)) + f.nudge_mins * 60000';
export async function nudge(env) {
  const now = Date.now();
  const due = await all(env, `SELECT r.id rid, r.phone, r.account_id, f.id fid, f.name, f.nudge_msg ${DUE} AND ${AT} <= ?1 LIMIT 5`, now);
  if (!due.length) return;
  const s = await settings(env);
  for (const d of due) {
    if (!(await run(env, 'UPDATE form_runs SET nudged = ? WHERE id = ? AND nudged IS NULL', now, d.rid)).meta.changes) continue;
    const a = await first(env, 'SELECT * FROM accounts WHERE id = ?', d.account_id);
    const text = fullText(a.org, /start test/i.test(d.nudge_msg) ? d.nudge_msg : `${d.nudge_msg} Reply START TEST to take it.`);
    if (await pay(env, a, d, creditsFor(s, text))) await run(env, 'INSERT INTO messages (account_id, phone, body, sender) VALUES (?,?,?,?)', a.id, d.phone, text, a.own_number);
  }
}
export const nextNudge = async (env) => (await first(env, `SELECT MIN(${AT}) t ${DUE}`, Date.now()))?.t || 0;

async function pay(env, a, f, need) {
  try { await reserve(env, a.id, need, `Form “${f.name}”: texts`, true); return true; }
  catch (e) {
    try { await limit(env, 'formbroke:' + a.id, 1, 864e5); await email(env, a.email, 'A form stopped: not enough credits', [`Someone was filling out “${f.name}”, and there were not enough credits to answer. ${e.message}`], { label: 'Add credits', url: `${env.SITE_URL}/sms/portal/#billing` }); } catch { /* told already today */ }
    return false;
  }
}

// A text to an account's own number. Returns what was done, or null when it has nothing to do with a form.
export async function handleForm(env, a, { from, body, media, words }) {
  const word = words.length === 1 ? words[0] : '';
  if (STOP.includes(words[0]) && words.length <= 2) {
    await run(env, `UPDATE form_runs SET status = 'stopped' WHERE account_id = ? AND phone = ? AND status = 'open'`, a.id, from);
    return null;   // the usual STOP handling carries on
  }
  const s = await settings(env);
  const say = (text) => run(env, 'INSERT INTO messages (phone, body) VALUES (?, ?)', from, text);
  if (words.join(' ') === 'START TEST') {
    const done = await startTest(env, a, s, from, body);
    if (done) return done;
  }
  const started = word && await first(env, 'SELECT * FROM forms WHERE account_id = ? AND keyword = ? AND active = 1', a.id, word);
  if (started) {
    const test = started.kind === 'test';
    await limit(env, 'form:' + from, 6, 36e5);
    // A test is taken once; someone who left part way carries on where they were.
    const had = test && await first(env, 'SELECT * FROM form_runs WHERE form_id = ? AND phone = ? ORDER BY started DESC LIMIT 1', started.id, from);
    if (had && had.status === 'done') {
      const text = fullText(a.org, 'You already sent in this test.');
      if (await pay(env, a, started, creditsFor(s, body) + creditsFor(s, text))) await say(text);
      return 'test already taken';
    }
    if (test && shut(a, started)) {
      const text = fullText(a.org, shut(a, started));
      if (await pay(env, a, started, creditsFor(s, body) + creditsFor(s, text))) await say(text);
      return 'test: not open';
    }
    const list = parseQuestions(started.questions);
    const texts = had ? current(a, started, list, had) : [fullText(a.org, question(started, 0))];
    if (test && !had && !await takeSeats(env, a, started, 1, true)) {
      const text = fullText(a.org, 'This test is not available right now.');
      if (await pay(env, a, started, creditsFor(s, body) + creditsFor(s, text))) await say(text);
      try { await limit(env, 'testbroke:' + a.id, 1, 864e5); await email(env, a.email, 'A student could not start your test', [`Someone tried to start “${started.name}”, and you have no testing plan, students or tests left.`], { label: 'Get testing', url: `${env.SITE_URL}/sms/portal/#billing` }); } catch { /* told already today */ }
      return 'test: nothing left to use';
    }
    if (!await pay(env, a, started, creditsFor(s, body) + cost(s, texts))) return 'form: not enough credits';
    if (test && !had) await takeSeats(env, a, started, 1);
    await env.DB.batch([
      stmt(env, 'DELETE FROM optouts WHERE phone = ?', from),
      stmt(env, `UPDATE form_runs SET status = 'stopped' WHERE account_id = ? AND phone = ? AND status = 'open'`, a.id, from),
      had ? stmt(env, `UPDATE form_runs SET status = 'open', at = ?, tries = 0 WHERE id = ?`, Date.now(), had.id)
        : stmt(env, `INSERT INTO form_runs (id, form_id, account_id, phone, step, answers, status, started, at) VALUES (?,?,?,?,0,'[]','open',?,?)`, id(), started.id, a.id, from, Date.now(), Date.now()),
      ...texts.map((t) => stmt(env, 'INSERT INTO messages (phone, body) VALUES (?, ?)', from, t)),
    ]);
    return `started form ${started.name}`;
  }
  const r = await openRun(env, a.id, from);
  if (!r || word === 'HELP' || word === 'INFO') return null;
  const f = await first(env, 'SELECT * FROM forms WHERE id = ? AND active = 1', r.form_id);
  if (!f) return null;
  if (f.kind === 'test') return testReply(env, a, f, r, s, { from, body, media, words });
  const answers = JSON.parse(r.answers), list = parseQuestions(f.questions), q = list[r.step];
  let status = 'open', step = r.step, tries = r.tries, text, took = false;
  if (word === 'EXIT') { status = 'stopped'; text = words_(f).closed; }
  else {
    const got = checkAnswer(q, body, f);
    if (!got.error) { answers.push(got.value); took = true; }
    else if (++tries >= 5) { status = 'stopped'; text = words_(f).again; }
    else text = `${got.error} (${words_(f).exitShort})`;
  }
  if (took) {
    step++; tries = 0;
    if (step >= list.length) status = 'done';
    text = status === 'done' ? f.done_msg || words_(f).done : askText(f, list, step);
  }
  text = fullText(a.org, text);
  if (!await pay(env, a, f, creditsFor(s, body || ' ', media) + creditsFor(s, text))) status = 'stopped', text = '';
  await run(env, 'UPDATE form_runs SET step = ?, tries = ?, answers = ?, status = ?, at = ? WHERE id = ?', step, tries, JSON.stringify(answers), status, Date.now(), r.id);
  if (text) await say(text);
  if (status === 'done' && f.notify) await tellOwner(env, a, f, list, answers, from);
  return status === 'done' ? `finished form ${f.name}` : `form ${f.name}`;
}

// The account's email, each time someone finishes a form that asks for it.
async function tellOwner(env, a, f, list, answers, from) {
  const c = await first(env, `SELECT TRIM(COALESCE(first,'') || ' ' || COALESCE(last,'')) name FROM contacts WHERE account_id = ? AND phone = ?`, a.id, from);
  await email(env, a.email, `New answers: ${f.name}`, [`From ${c?.name ? `${c.name}, ` : ''}${from}`, ...list.map((q, i) => `${q.q}: ${answers[i] ?? ''}`)],
    { label: 'See all answers', url: `${env.SITE_URL}/sms/portal/#forms?id=${f.id}` });
}

/* ---------- tests: BACK, checking all answers, then SUBMIT ---------- */
const cost = (s, texts) => texts.reduce((n, t) => n + creditsFor(s, t), 0);
const WHO = 'What is your full name?';

// Every answer, for checking before sending. Long tests go as several texts.
function review(a, list, answers, name) {
  const lines = ['Check your answers:', ...(name ? [`0) Name: ${name}`] : []), ...list.map((q, i) => `${i + 1}) ${q.q}\n   ${answers[i] ?? ''}`),
    'Reply a number to change that answer, or SUBMIT to send your test.'];
  const out = [];
  for (const line of lines) {
    if (!out.length || out[out.length - 1].length + line.length > 1400) out.push(line);
    else out[out.length - 1] += '\n' + line;
  }
  return out.map((t, i) => (i ? t : fullText(a.org, t)));
}
// What someone part way through should see now.
function current(a, f, list, r) {
  if (r.edit === 2) return [fullText(a.org, WHO)];
  if (r.step >= list.length && r.edit !== 1) return review(a, list, JSON.parse(r.answers), r.name);
  return [fullText(a.org, askText(f, list, Math.min(r.step, list.length - 1)))];
}

async function testReply(env, a, f, r, s, { from, body, media, words }) {
  const list = parseQuestions(f.questions), answers = JSON.parse(r.answers), n = list.length;
  const said = words.join(' ');
  if (shut(a, f)) {
    const text = fullText(a.org, shut(a, f));
    await run(env, `UPDATE form_runs SET status = 'stopped' WHERE id = ?`, r.id);
    if (await pay(env, a, f, creditsFor(s, body || ' ', media) + creditsFor(s, text))) await run(env, 'INSERT INTO messages (phone, body) VALUES (?, ?)', from, text);
    return 'test: closed';
  }
  let { step, edit, name } = r, status = 'open', texts;
  const reviewing = () => review(a, list, answers, name);
  const ask = (i) => [fullText(a.org, askText({}, list, i).replace(/ ?Reply EXIT to leave\.$/, ''))];
  if (said === 'EXIT') { status = 'stopped'; texts = [fullText(a.org, f.keyword ? `You left the test. Text ${f.keyword} to carry on.` : 'You left the test.')]; }
  else if (said === 'BACK' || said === 'GO BACK') {
    if (edit) { edit = 0; step = n; texts = reviewing(); }                   // back to the list of answers
    else if (step >= n) { edit = 1; step = n - 1; texts = ask(step); }
    else if (step > 0) { step--; answers.length = step; texts = ask(step); }
    else texts = [fullText(a.org, 'This is the first question.'), ...ask(0)];
  } else if (edit === 2) {
    const got = checkAnswer({ type: 'name' }, body);
    if (got.error) texts = [fullText(a.org, got.error)];
    else { name = got.value; edit = 0; texts = reviewing(); }
  } else if (step >= n && !edit) {
    const num = /^\d+$/.test(body.trim()) ? Number(body.trim()) : null;
    if (['SUBMIT', 'CONFIRM', 'CONFIRM SUBMIT'].includes(said)) { status = 'done'; texts = [fullText(a.org, `Your test was successfully submitted.${f.done_msg ? ' ' + f.done_msg : ''}`)]; }
    else if (num === 0 && name) { edit = 2; texts = [fullText(a.org, WHO)]; }
    else if (num >= 1 && num <= n) { edit = 1; step = num - 1; texts = ask(step); }
    else texts = [fullText(a.org, `Reply a number from 1 to ${n} to change that answer, or SUBMIT to send your test.`)];
  } else {
    const got = checkAnswer(list[step], body);
    if (got.error) texts = [fullText(a.org, `${got.error} (BACK or EXIT)`)];
    else {
      answers[step] = got.value;
      step = edit ? n : step + 1; edit = 0;
      if (step < n) texts = ask(step);
      else if (!name && !await first(env, `SELECT 1 x FROM contacts WHERE account_id = ? AND phone = ? AND TRIM(COALESCE(first,'') || COALESCE(last,'')) != ''`, a.id, from)) { edit = 2; texts = [fullText(a.org, WHO)]; }
      else texts = reviewing();
    }
  }
  // Out of credits: nothing is lost, and the keyword brings them back to the same place.
  if (!await pay(env, a, f, creditsFor(s, body || ' ', media) + cost(s, texts))) { await run(env, `UPDATE form_runs SET status = 'stopped' WHERE id = ?`, r.id); return `test ${f.name}: not enough credits`; }
  await env.DB.batch([
    stmt(env, 'UPDATE form_runs SET step = ?, edit = ?, name = ?, answers = ?, status = ?, at = ? WHERE id = ?', step, edit, name || null, JSON.stringify(answers), status, Date.now(), r.id),
    ...texts.map((t) => stmt(env, 'INSERT INTO messages (phone, body) VALUES (?, ?)', from, t)),
  ]);
  return status === 'done' ? `submitted test ${f.name}` : `test ${f.name}`;
}

/* ---------- the portal ---------- */
const own = async (env, a, fid) => (await first(env, 'SELECT * FROM forms WHERE id = ? AND account_id = ?', fid || '', a.id)) || Promise.reject(fail('Form not found.', 404));

// A first draft written by Claude from a description. Nothing is saved until the customer saves it.
export async function draftForm(env, a, b) {
  const about = clean(b.description, 1500);
  if (about.length < 5) throw fail('Say what the form is for.');
  const ai = env.AI || env.MAIN;
  if (!ai?.formDraft) throw fail('AI is not set up yet.', 503);
  await limit(env, 'aiform:' + a.id, 20, 864e5);
  const lang = LANGS.includes(b.lang) ? b.lang : '';
  const got = await ai.formDraft(`${lang ? `Write the form in ${{ en: 'English', he: 'Hebrew', yi: 'Yiddish' }[lang]}.\n` : ''}${about}`);
  if (got.error) throw fail(got.error, 502);
  const f = got.form;
  const questions = cleanQuestions((f.questions || []).slice(0, 10).map((q) => (q.type === 'choice' && !(q.options?.length >= 2) ? { ...q, type: 'short' } : { ...q, options: (q.options || []).slice(0, 10) })));
  const keyword = String(f.keyword || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
  return { draft: { lang: LANGS.includes(f.lang) ? f.lang : 'en', name: oneLine(f.name, 60), keyword, intro: oneLine(f.intro, 160), done_msg: oneLine(f.done_msg, 160), questions } };
}

export async function listForms(env, a, kind = 'form') {
  if (kind === 'test') await needSale(env, a);
  const rows = await all(env, `SELECT f.id, f.name, f.kind, f.keyword, f.intro, f.done_msg, f.mark_msg, f.questions, f.opens, f.closes, f.nudge_mins, f.nudge_msg, f.notify, f.lang,
    (SELECT COUNT(*) FROM form_runs r WHERE r.form_id = f.id AND ${kind === 'test' ? "r.status = 'done'" : "r.answers != '[]'"}) answered,
    (SELECT COUNT(*) FROM form_runs r WHERE r.form_id = f.id AND r.status = 'done' AND r.marked IS NULL) unmarked FROM forms f WHERE f.account_id = ? AND f.kind = ? ORDER BY f.created DESC`, a.id, kind);
  return { forms: rows.map((f) => ({ ...f, first: kind === 'test' ? invite(a, f) : question(f, 0), questions: parseQuestions(f.questions) })) };
}

export async function saveForm(env, a, b, reserved) {
  const name = oneLine(b.name, 60), intro = oneLine(b.intro, 160), done = oneLine(b.done_msg, 160);
  const keyword = oneLine(b.keyword, 30).toUpperCase() || null;
  const old = b.id ? await own(env, a, b.id) : null;
  const kind = old ? old.kind : b.kind === 'test' ? 'test' : 'form';
  if (kind === 'test') await needSale(env, a);
  if (!name) throw fail(`Name the ${kind}.`);
  const time = (v) => { if (v == null || v === '') return null; const t = Math.round(Number(v)); if (!Number.isFinite(t) || t > Date.now() + 366 * 864e5 || t < 0) throw fail('Choose times within the next year.'); return t; };
  const opens = kind === 'test' ? time(b.opens) : null, closes = kind === 'test' ? time(b.closes) : null;
  if (opens && closes && closes <= opens) throw fail('The end must be after the start.');
  const nudgeMins = kind === 'test' ? Math.max(0, Math.round(Number(b.nudge_mins) || 0)) : 0, nudgeMsg = kind === 'test' ? oneLine(b.nudge_msg, 300) : '';
  if (nudgeMins > 60 * 24 * 60) throw fail('A nudge can be up to 60 days later.');
  if (nudgeMins && !nudgeMsg) throw fail('Write what the nudge should say.');
  const questions = cleanQuestions(b.questions, kind === 'test' ? 30 : 10);
  if (keyword && ['BACK', 'GO', 'SUBMIT', 'CONFIRM'].includes(keyword)) throw fail('That word is reserved. Choose another keyword.');
  if (keyword && !/^[A-Z0-9]{2,20}$/.test(keyword)) throw fail('A keyword is 2 to 20 letters or numbers, no spaces.');
  if (keyword && reserved.includes(keyword)) throw fail('That word is reserved. Choose another keyword.');
  if (keyword && await first(env, 'SELECT 1 x FROM groups WHERE account_id = ? AND keyword = ?', a.id, keyword)) throw fail('One of your groups uses that word. Choose another.', 409);
  if (keyword && await first(env, 'SELECT 1 x FROM forms WHERE account_id = ? AND keyword = ? AND id != ?', a.id, keyword, b.id || '')) throw fail('Another of your forms uses that word.', 409);
  if (b.id) {
    if (kind === 'test' && old.questions !== JSON.stringify(questions) && await first(env, 'SELECT 1 x FROM form_runs WHERE form_id = ?', b.id))
      throw fail('Students have already started this test, so its questions cannot change. Make a new test instead.', 409);
    // Answers being given belong to the old questions, so those end here.
    await env.DB.batch([
      stmt(env, `UPDATE form_runs SET status = 'stopped' WHERE form_id = ? AND status = 'open' AND ? != (SELECT questions FROM forms WHERE id = ?)`, b.id, JSON.stringify(questions), b.id),
      stmt(env, 'UPDATE forms SET name = ?, keyword = ?, intro = ?, done_msg = ?, questions = ? WHERE id = ?', name, keyword, intro, done, JSON.stringify(questions), b.id),
    ]);
  } else {
    b.id = null;
    const most = kind === 'test' ? 200 : 30;
    if ((await first(env, 'SELECT COUNT(*) c FROM forms WHERE account_id = ? AND kind = ?', a.id, kind)).c >= most) throw fail(`You can have up to ${most} ${kind}s.`);
    b.id = id();
    await run(env, 'INSERT INTO forms (id, account_id, name, keyword, intro, done_msg, questions, created, kind) VALUES (?,?,?,?,?,?,?,?,?)', b.id, a.id, name, keyword, intro, done, JSON.stringify(questions), Date.now(), kind);
  }
  if (kind === 'form' && b.notify !== undefined) await run(env, 'UPDATE forms SET notify = ? WHERE id = ?', b.notify ? 1 : 0, b.id);
  // A form with Hebrew letters and no language chosen gets the Hebrew wording.
  if (kind === 'form') await run(env, 'UPDATE forms SET lang = ? WHERE id = ?', LANGS.includes(b.lang) ? b.lang : /[\u0590-\u05FF]/.test(questions.map((q) => q.q).join('')) ? 'he' : 'en', b.id);
  if (kind === 'test') {
    await run(env, 'UPDATE forms SET opens = ?, closes = ?, nudge_mins = ?, nudge_msg = ? WHERE id = ?', opens, closes, nudgeMins || null, nudgeMsg, b.id);
    await run(env, `UPDATE broadcasts SET body = ?, send_at = CASE WHEN ? > ? THEN ? ELSE send_at END WHERE form_id = ? AND status = 'scheduled'`, invite(a, { name, closes }), opens || 0, Date.now(), opens || 0, b.id);
  }
  return { ok: true, id: b.id };
}

export async function deleteForm(env, a, b) {
  await own(env, a, b.id);
  await env.DB.batch([stmt(env, 'DELETE FROM form_runs WHERE form_id = ?', b.id), stmt(env, 'DELETE FROM forms WHERE id = ?', b.id)]);
  return { ok: true };
}

export async function results(env, a, fid) {
  const f = await own(env, a, fid);
  if (f.kind === 'test') await needSale(env, a);
  const rows = await all(env, `SELECT r.id, r.phone, r.answers, r.status, r.started, r.at, r.mark, r.mark_note, r.marked, r.mark_sent,
    COALESCE(r.name, (SELECT TRIM(COALESCE(c.first,'') || ' ' || COALESCE(c.last,'')) FROM contacts c WHERE c.account_id = r.account_id AND c.phone = r.phone)) name,
    (SELECT group_concat(g.name, ', ') FROM members m JOIN contacts c ON c.id = m.contact_id JOIN groups g ON g.id = m.group_id WHERE c.account_id = r.account_id AND c.phone = r.phone) groups
    FROM form_runs r WHERE r.form_id = ? ORDER BY r.started DESC LIMIT 1000`, f.id);
  return { form: { id: f.id, name: f.name, kind: f.kind, mark_msg: f.mark_msg || '', questions: parseQuestions(f.questions).map((q) => q.q) },
    runs: rows.map((r) => ({ ...r, answers: JSON.parse(r.answers), status: r.status !== 'done' && f.closes && f.closes <= Date.now() ? 'stopped' : r.status === 'open' && !f.closes && r.at < Date.now() - waits(f.kind) ? 'stopped' : r.status })) };
}

const ownRun = async (env, a, rid) => (await first(env, `SELECT r.*, f.name test, f.kind FROM form_runs r JOIN forms f ON f.id = r.form_id WHERE r.id = ? AND r.account_id = ?`, rid || '', a.id)) || Promise.reject(fail('Not found.', 404));

// Removing one person's answers. For a test this lets them take it again.
export async function deleteRun(env, a, b) {
  await ownRun(env, a, b.run_id);
  await run(env, 'DELETE FROM form_runs WHERE id = ?', b.run_id);
  return { ok: true };
}

// The mark on a submitted test, and texting it to the student when asked.
export async function markRun(env, a, b) {
  const r = await ownRun(env, a, b.run_id);
  if (r.kind !== 'test') throw fail('Only tests are marked.');
  const n = (v) => (v === '' || v == null ? NaN : Number(v));
  let mark;
  if (b.type === 'percent') {
    const p = n(b.percent);
    if (!(p >= 0 && p <= 100)) throw fail('Enter a percentage from 0 to 100.');
    mark = `${p}%`;
  } else {
    const got = n(b.got), of = n(b.of);
    if (!(of > 0 && got >= 0 && got <= of && of <= 1000)) throw fail('Enter how many were correct, and out of how many.');
    mark = `${got} out of ${of}`;
  }
  const note = clean(b.note, 600);
  let sent = null;
  if (b.send) {
    if (!activeNumber(a)) throw fail('Sending the mark needs your own number.', 402);
    if (await first(env, 'SELECT 1 x FROM optouts WHERE phone = ?', r.phone)) throw fail('This person replied STOP, so the mark cannot be texted. Turn off sending to save it.');
    const s = await settings(env), text = fullText(a.org, `Your mark on ${r.test}: ${mark}.${note ? ' ' + note : ''}`);
    await reserve(env, a.id, creditsFor(s, text), `Test “${r.test}”: marks sent`, true);
    await run(env, 'INSERT INTO messages (account_id, phone, body, sender) VALUES (?,?,?,?)', a.id, r.phone, text, a.own_number);
    sent = Date.now();
  }
  await env.DB.batch([
    stmt(env, 'UPDATE form_runs SET mark = ?, mark_note = ?, marked = ?, mark_sent = COALESCE(?, mark_sent) WHERE id = ?', mark, note, Date.now(), sent, r.id),
    stmt(env, 'UPDATE forms SET mark_msg = ? WHERE id = ?', note, r.form_id),
  ]);
  return { ok: true, sent: !!sent };
}

export const formForSend = async (env, a, fid) => {
  if (!activeNumber(a)) throw fail('Forms and tests need your own number ($4.99 a month). Request it on your Account page.', 402);
  const f = await own(env, a, fid);
  if (f.kind === 'test') { await needSale(env, a); if (f.closes && f.closes <= Date.now()) throw fail('This test has already closed. Change its end time first.'); }
  return f;
};
