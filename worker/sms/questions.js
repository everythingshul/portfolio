// Question types for forms by text: how each is asked, and what counts as an answer.
import { fail, oneLine, clean, phone10 } from './lib.js';

export const TYPES = ['short', 'paragraph', 'name', 'email', 'phone', 'digits', 'number', 'choice', 'yesno', 'scale', 'date', 'time', 'url'];
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

// Questions saved before there were types are plain strings.
export const parseQuestions = (json) => JSON.parse(json).map((q) => (typeof q === 'string' ? { q, type: 'short' } : q));

export function cleanQuestions(list, most = 10) {
  const out = (Array.isArray(list) ? list : []).map((x) => {
    const q = typeof x === 'string' ? { q: x } : x || {};
    const type = TYPES.includes(q.type) ? q.type : 'short';
    const r = { q: oneLine(q.q, 200), type };
    if (!r.q) return null;
    if (type === 'choice') {
      r.options = (Array.isArray(q.options) ? q.options : []).map((o) => oneLine(o, 60)).filter(Boolean);
      if (r.options.length < 2 || r.options.length > 10) throw fail(`“${r.q}” needs 2 to 10 choices.`);
      if (q.other) r.other = true;
    }
    if (['short', 'paragraph', 'digits', 'number'].includes(type)) {
      if (num(q.min) != null) r.min = num(q.min);
      if (num(q.max) != null) r.max = num(q.max);
      if (r.min != null && r.max != null && r.min > r.max) throw fail(`In “${r.q}” the smallest is more than the largest.`);
    }
    if (type === 'short') { if (num(q.words) > 1) r.words = Math.min(20, Math.round(num(q.words))); if (q.contains) r.contains = oneLine(q.contains, 40); }
    if (type === 'number' && q.whole) r.whole = true;
    if (type === 'scale') {
      r.min = num(q.min) === 0 ? 0 : 1;
      r.max = Math.min(10, Math.max(2, Math.round(num(q.max) ?? 5)));
      if (q.low) r.low = oneLine(q.low, 30);
      if (q.high) r.high = oneLine(q.high, 30);
    }
    if (q.error) r.error = oneLine(q.error, 120);
    return r;
  }).filter(Boolean);
  if (!out.length) throw fail('Write at least one question.');
  if (out.length > most) throw fail(`You can have up to ${most} questions.`);
  return out;
}

const HINT = { choice: 'Reply with the number.', yesno: 'Reply YES or NO.', date: 'Reply with a date, like 4/15/2027.', time: 'Reply with a time, like 8:30 PM.', email: 'Reply with an email address.', phone: 'Reply with a phone number.', digits: 'Reply with numbers only.' };

// One question as it is texted.
export function askText(form, list, i) {
  const q = list[i];
  const lines = [`${i === 0 && form.intro ? form.intro + ' ' : ''}${i + 1}/${list.length}) ${q.q}`];
  if (q.options) lines.push(...q.options.map((o, n) => `${n + 1}) ${o}`), ...(q.other ? ['Or type your own.'] : []));
  if (q.type === 'scale') lines.push(`Reply ${q.min} to ${q.max}${q.low || q.high ? ` (${q.min}${q.low ? ' = ' + q.low : ''}, ${q.max}${q.high ? ' = ' + q.high : ''})` : ''}.`);
  const first = form.kind === 'test' ? 'Reply BACK to fix the question before. You can check your answers before you send the test. Reply EXIT to leave.' : 'Reply EXIT to leave.';
  const tail = [HINT[q.type], i === 0 ? first : ''].filter(Boolean).join(' ');
  if (tail) lines.push(tail);
  return lines.join('\n');
}

const range = (n, q, unit) => (q.min != null && n < q.min ? `Please send at least ${q.min}${unit}.` : q.max != null && n > q.max ? `Please send no more than ${q.max}${unit}.` : '');

// Returns { value } for a good answer, or { error } saying what to send instead.
export function checkAnswer(q, body) {
  const text = clean(body, 1000), bad = (m) => ({ error: q.error || m });
  if (!text) return bad('Please reply with a text message.');
  const words = text.split(/\s+/).filter(Boolean);
  const ok = (value, problem) => (problem ? bad(problem) : { value });
  switch (q.type) {
    case 'name': return words.length >= 2 && words.every((w) => !/\d/.test(w)) ? { value: text } : bad('Please send your first and last name.');
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text) ? { value: text } : bad('That is not an email address. Please send it like name@example.com.');
    case 'phone': { const d = text.replace(/[\s().+-]/g, ''); return /^\d{10,15}$/.test(d) ? { value: phone10(d) || d } : bad('Please send a phone number with the area code.'); }
    case 'digits': return /^\d+$/.test(text) ? ok(text, range(text.length, q, ' digits')) : bad('Please send numbers only.');
    case 'number': {
      const t = text.replace(/[$,\s]/g, ''), n = Number(t);
      if (!t || !Number.isFinite(n)) return bad('Please send a number.');
      if (q.whole && !Number.isInteger(n)) return bad('Please send a whole number.');
      return ok(t, range(n, q, ''));
    }
    case 'yesno': return /^(yes|y|כן)[.!]?$/i.test(text) ? { value: 'Yes' } : /^(no|n|לא)[.!]?$/i.test(text) ? { value: 'No' } : bad('Please reply YES or NO.');
    case 'choice': {
      const found = /^\d+$/.test(text) ? q.options[Number(text) - 1] : q.options.find((o) => o.toLowerCase() === text.toLowerCase());
      return found ? { value: found } : q.other && !/^\d+$/.test(text) ? { value: text } : bad('Please reply with one of the numbers.');
    }
    case 'scale': { const n = Number(text); return Number.isInteger(n) && n >= q.min && n <= q.max ? { value: text } : bad(`Please reply with a number from ${q.min} to ${q.max}.`); }
    case 'date': {
      const m = text.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/);
      if (!m) return bad('Please send a date like 4/15/2027.');
      const y = !m[3] ? new Date().getUTCFullYear() : Number(m[3].length === 2 ? '20' + m[3] : m[3]);
      const d = new Date(Date.UTC(y, m[1] - 1, m[2]));
      return d.getUTCMonth() === m[1] - 1 && d.getUTCDate() === Number(m[2]) ? { value: `${Number(m[1])}/${Number(m[2])}/${y}` } : bad('That date does not exist. Please send it like 4/15/2027.');
    }
    case 'time': {
      const m = text.match(/^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/i);
      const h = m && Number(m[1]), min = m && Number(m[2] || 0);
      if (!m || min > 59 || (m[3] ? h < 1 || h > 12 : h > 23 || !m[2])) return bad('Please send a time like 8:30 PM.');
      return { value: `${h}:${String(min).padStart(2, '0')}${m[3] ? ' ' + m[3].replace(/\./g, '').toUpperCase() : ''}` };
    }
    case 'url': return /^(https?:\/\/)?[\w-]+(\.[\w-]+)+([/?#]\S*)?$/i.test(text) ? { value: text } : bad('Please send a web address.');
    default: {
      if (q.words && words.length < q.words) return bad(`Please send at least ${q.words} words.`);
      if (q.contains && !text.toLowerCase().includes(q.contains.toLowerCase())) return bad(`Your answer must include “${q.contains}”.`);
      return ok(text, range(text.length, q, ' characters'));
    }
  }
}
