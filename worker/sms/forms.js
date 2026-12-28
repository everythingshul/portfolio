// Forms by text, for accounts with their own number: a list of questions, asked one at a time. A person starts one by
// texting its keyword to that number, or the account sends it to people. Every text, both ways, uses the account's credits.
import { fail, id, clean, oneLine, all, first, run, stmt, settings, fullText, creditsFor, email, activeNumber, limit } from './lib.js';
import { reserve } from './billing.js';
import { parseQuestions, cleanQuestions, askText, checkAnswer } from './questions.js';

const OPEN = 864e5;   // a form waits a day for the next answer
const STOP = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'];

export const question = (f, i) => askText(f, parseQuestions(f.questions), i);
export const openRun = (env, accountId, phone) => first(env, `SELECT * FROM form_runs WHERE account_id = ? AND phone = ? AND status = 'open' AND at > ? ORDER BY at DESC LIMIT 1`, accountId, phone, Date.now() - OPEN);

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
  const started = word && await first(env, 'SELECT * FROM forms WHERE account_id = ? AND keyword = ? AND active = 1', a.id, word);
  if (started) {
    await limit(env, 'form:' + from, 6, 36e5);
    const text = fullText(a.org, question(started, 0));
    if (!await pay(env, a, started, creditsFor(s, body) + creditsFor(s, text))) return 'form: not enough credits';
    await env.DB.batch([
      stmt(env, 'DELETE FROM optouts WHERE phone = ?', from),
      stmt(env, `UPDATE form_runs SET status = 'stopped' WHERE account_id = ? AND phone = ? AND status = 'open'`, a.id, from),
      stmt(env, `INSERT INTO form_runs (id, form_id, account_id, phone, step, answers, status, started, at) VALUES (?,?,?,?,0,'[]','open',?,?)`, id(), started.id, a.id, from, Date.now(), Date.now()),
      stmt(env, 'INSERT INTO messages (phone, body) VALUES (?, ?)', from, text),
    ]);
    return `started form ${started.name}`;
  }
  const r = await openRun(env, a.id, from);
  if (!r || word === 'HELP' || word === 'INFO') return null;
  const f = await first(env, 'SELECT * FROM forms WHERE id = ? AND active = 1', r.form_id);
  if (!f) return null;
  const answers = JSON.parse(r.answers), list = parseQuestions(f.questions), q = list[r.step];
  let status = 'open', step = r.step, tries = r.tries, text, took = false;
  if (word === 'EXIT') { status = 'stopped'; text = 'Okay, the form is closed.'; }
  else if (word === 'SKIP' && !q.required) { answers.push(''); took = true; }
  else {
    const got = checkAnswer(q, body, media);
    if (!got.error) { answers.push(got.value); took = true; }
    else if (++tries >= 5) { status = 'stopped'; text = 'The form is closed. You can start it again.'; }
    else text = `${got.error}${q.required ? '' : ' Or reply SKIP.'} (EXIT to leave)`;
  }
  if (took) {
    step++; tries = 0;
    if (step >= list.length) status = 'done';
    text = status === 'done' ? f.done_msg || 'Thank you, we got your answers.' : askText(f, list, step);
  }
  text = fullText(a.org, text);
  if (!await pay(env, a, f, creditsFor(s, body || ' ', media) + creditsFor(s, text))) status = 'stopped', text = '';
  await run(env, 'UPDATE form_runs SET step = ?, tries = ?, answers = ?, status = ?, at = ? WHERE id = ?', step, tries, JSON.stringify(answers), status, Date.now(), r.id);
  if (text) await say(text);
  return status === 'done' ? `finished form ${f.name}` : `form ${f.name}`;
}

/* ---------- the portal ---------- */
const own = async (env, a, fid) => (await first(env, 'SELECT * FROM forms WHERE id = ? AND account_id = ?', fid || '', a.id)) || Promise.reject(fail('Form not found.', 404));

export async function listForms(env, a) {
  const rows = await all(env, `SELECT f.id, f.name, f.keyword, f.intro, f.done_msg, f.questions,
    (SELECT COUNT(*) FROM form_runs r WHERE r.form_id = f.id AND r.answers != '[]') answered FROM forms f WHERE f.account_id = ? ORDER BY f.created DESC`, a.id);
  return { forms: rows.map((f) => ({ ...f, first: question(f, 0), questions: parseQuestions(f.questions) })) };
}

export async function saveForm(env, a, b, reserved) {
  const name = oneLine(b.name, 60), intro = oneLine(b.intro, 160), done = oneLine(b.done_msg, 160);
  const keyword = oneLine(b.keyword, 30).toUpperCase() || null;
  if (!name) throw fail('Name the form.');
  const questions = cleanQuestions(b.questions);
  if (keyword && !/^[A-Z0-9]{2,20}$/.test(keyword)) throw fail('A keyword is 2 to 20 letters or numbers, no spaces.');
  if (keyword && reserved.includes(keyword)) throw fail('That word is reserved. Choose another keyword.');
  if (keyword && await first(env, 'SELECT 1 x FROM groups WHERE account_id = ? AND keyword = ?', a.id, keyword)) throw fail('One of your groups uses that word. Choose another.', 409);
  if (keyword && await first(env, 'SELECT 1 x FROM forms WHERE account_id = ? AND keyword = ? AND id != ?', a.id, keyword, b.id || '')) throw fail('Another of your forms uses that word.', 409);
  if (b.id) {
    await own(env, a, b.id);
    // Answers being given belong to the old questions, so those end here.
    await env.DB.batch([
      stmt(env, `UPDATE form_runs SET status = 'stopped' WHERE form_id = ? AND status = 'open' AND ? != (SELECT questions FROM forms WHERE id = ?)`, b.id, JSON.stringify(questions), b.id),
      stmt(env, 'UPDATE forms SET name = ?, keyword = ?, intro = ?, done_msg = ?, questions = ? WHERE id = ?', name, keyword, intro, done, JSON.stringify(questions), b.id),
    ]);
  } else {
    if ((await first(env, 'SELECT COUNT(*) c FROM forms WHERE account_id = ?', a.id)).c >= 30) throw fail('You can have up to 30 forms.');
    await run(env, 'INSERT INTO forms (id, account_id, name, keyword, intro, done_msg, questions, created) VALUES (?,?,?,?,?,?,?,?)', id(), a.id, name, keyword, intro, done, JSON.stringify(questions), Date.now());
  }
  return { ok: true };
}

export async function deleteForm(env, a, b) {
  await own(env, a, b.id);
  await env.DB.batch([stmt(env, 'DELETE FROM form_runs WHERE form_id = ?', b.id), stmt(env, 'DELETE FROM forms WHERE id = ?', b.id)]);
  return { ok: true };
}

export async function results(env, a, fid) {
  const f = await own(env, a, fid);
  return { form: { id: f.id, name: f.name, questions: parseQuestions(f.questions).map((q) => q.q) },
    runs: (await all(env, `SELECT r.phone, r.answers, r.status, r.started, r.at, (SELECT TRIM(COALESCE(c.first,'') || ' ' || COALESCE(c.last,'')) FROM contacts c WHERE c.account_id = r.account_id AND c.phone = r.phone) name
      FROM form_runs r WHERE r.form_id = ? ORDER BY r.started DESC LIMIT 1000`, f.id)).map((r) => ({ ...r, answers: JSON.parse(r.answers), status: r.status === 'open' && r.at < Date.now() - OPEN ? 'stopped' : r.status })) };
}

export const formForSend = async (env, a, fid) => {
  if (!activeNumber(a)) throw fail('Forms need your own number ($4.99 a month). Request it on your Account page.', 402);
  return own(env, a, fid);
};
