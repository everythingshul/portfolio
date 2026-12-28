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

// The words we add around someone's own questions, in the language of the form.
export const LANGS = ['en', 'he', 'yi'];
export const SAY = {
  en: {
    choice: 'Reply with the number.', yesno: 'Reply YES or NO.', date: 'Reply with a date, like 4/15/2027.', time: 'Reply with a time, like 8:30 PM.', email: 'Reply with an email address.', phone: 'Reply with a phone number.', digits: 'Reply with numbers only.',
    other: 'Or type your own.', scale: (a, b) => `Reply ${a} to ${b}`, exit: 'Reply EXIT to leave.', exitShort: 'EXIT to leave', done: 'Thank you, we got your answers.', closed: 'Okay, the form is closed.', again: 'The form is closed. You can start it again.',
    needText: 'Please reply with a text message.', needName: 'Please send your first and last name.', badEmail: 'That is not an email address. Please send it like name@example.com.', needPhone: 'Please send a phone number with the area code.',
    needDigits: 'Please send numbers only.', needNumber: 'Please send a number.', needWhole: 'Please send a whole number.', needYes: 'Please reply YES or NO.', needChoice: 'Please reply with one of the numbers.',
    needScale: (a, b) => `Please reply with a number from ${a} to ${b}.`, needDate: 'Please send a date like 4/15/2027.', noDate: 'That date does not exist. Please send it like 4/15/2027.', needTime: 'Please send a time like 8:30 PM.', needUrl: 'Please send a web address.',
    words: (n) => `Please send at least ${n} words.`, contains: (t) => `Your answer must include “${t}”.`, min: (n, u) => `Please send at least ${n}${u}.`, max: (n, u) => `Please send no more than ${n}${u}.`, digitUnit: ' digits', charUnit: ' characters',
  },
  he: {
    choice: 'השיבו במספר.', yesno: 'השיבו כן או לא.', date: 'השיבו תאריך, למשל 4/15/2027.', time: 'השיבו שעה, למשל 8:30 PM.', email: 'השיבו כתובת אימייל.', phone: 'השיבו מספר טלפון.', digits: 'השיבו בספרות בלבד.',
    other: 'או כתבו תשובה אחרת.', scale: (a, b) => `השיבו ${a} עד ${b}`, exit: 'ליציאה השיבו EXIT.', exitShort: 'EXIT ליציאה', done: 'תודה, קיבלנו את תשובותיכם.', closed: 'הטופס נסגר.', again: 'הטופס נסגר. אפשר להתחיל מחדש.',
    needText: 'נא להשיב בהודעת טקסט.', needName: 'נא לשלוח שם פרטי ושם משפחה.', badEmail: 'זו לא כתובת אימייל. למשל name@example.com.', needPhone: 'נא לשלוח מספר טלפון עם קידומת.',
    needDigits: 'נא לשלוח ספרות בלבד.', needNumber: 'נא לשלוח מספר.', needWhole: 'נא לשלוח מספר שלם.', needYes: 'נא להשיב כן או לא.', needChoice: 'נא להשיב באחד המספרים.',
    needScale: (a, b) => `נא להשיב מספר מ-${a} עד ${b}.`, needDate: 'נא לשלוח תאריך, למשל 4/15/2027.', noDate: 'התאריך לא קיים. למשל 4/15/2027.', needTime: 'נא לשלוח שעה, למשל 8:30 PM.', needUrl: 'נא לשלוח כתובת אתר.',
    words: (n) => `נא לשלוח לפחות ${n} מילים.`, contains: (t) => `התשובה חייבת לכלול “${t}”.`, min: (n, u) => `המינימום הוא ${n}${u}.`, max: (n, u) => `המקסימום הוא ${n}${u}.`, digitUnit: ' ספרות', charUnit: ' תווים',
  },
  yi: {
    choice: 'ענטפערט מיטן נומער.', yesno: 'ענטפערט יא אדער ניין.', date: 'ענטפערט א דאטום, למשל 4/15/2027.', time: 'ענטפערט א צייט, למשל 8:30 PM.', email: 'ענטפערט מיט אן אימעיל אדרעס.', phone: 'ענטפערט מיט א טעלעפאן נומער.', digits: 'ענטפערט נאר מיט נומערן.',
    other: 'אדער שרייבט אייער אייגענס.', scale: (a, b) => `ענטפערט ${a} ביז ${b}`, exit: 'ארויסצוגיין ענטפערט EXIT.', exitShort: 'EXIT ארויסצוגיין', done: 'א דאנק, מיר האבן באקומען אייערע ענטפערס.', closed: 'דער פארם איז פארמאכט.', again: 'דער פארם איז פארמאכט. איר קענט אנהייבן פון ניי.',
    needText: 'ביטע ענטפערט מיט א טעקסט.', needName: 'ביטע שיקט אייער ערשטן און לעצטן נאמען.', badEmail: 'דאס איז נישט קיין אימעיל אדרעס. למשל name@example.com.', needPhone: 'ביטע שיקט א טעלעפאן נומער מיטן עריא קאוד.',
    needDigits: 'ביטע שיקט נאר נומערן.', needNumber: 'ביטע שיקט א נומער.', needWhole: 'ביטע שיקט א גאנצע צאל.', needYes: 'ביטע ענטפערט יא אדער ניין.', needChoice: 'ביטע ענטפערט מיט איינע פון די נומערן.',
    needScale: (a, b) => `ביטע ענטפערט א נומער פון ${a} ביז ${b}.`, needDate: 'ביטע שיקט א דאטום, למשל 4/15/2027.', noDate: 'אזא דאטום איז נישטא. למשל 4/15/2027.', needTime: 'ביטע שיקט א צייט, למשל 8:30 PM.', needUrl: 'ביטע שיקט א וועבזייטל אדרעס.',
    words: (n) => `ביטע שיקט כאטש ${n} ווערטער.`, contains: (t) => `אייער ענטפער מוז האבן “${t}”.`, min: (n, u) => `ביטע שיקט כאטש ${n}${u}.`, max: (n, u) => `ביטע שיקט נישט מער ווי ${n}${u}.`, digitUnit: ' נומערן', charUnit: ' אותיות',
  },
};
// Tests are in English; a form says its language.
export const words = (form) => SAY[form?.kind !== 'test' && SAY[form?.lang] ? form.lang : 'en'];

// One question as it is texted.
export function askText(form, list, i) {
  const q = list[i], w = words(form);
  const lines = [`${i === 0 && form.intro ? form.intro + ' ' : ''}${i + 1}/${list.length}) ${q.q}`];
  if (q.options) lines.push(...q.options.map((o, n) => `${n + 1}) ${o}`), ...(q.other ? [w.other] : []));
  if (q.type === 'scale') lines.push(`${w.scale(q.min, q.max)}${q.low || q.high ? ` (${q.min}${q.low ? ' = ' + q.low : ''}, ${q.max}${q.high ? ' = ' + q.high : ''})` : ''}.`);
  const first = form.kind === 'test' ? 'Reply BACK to fix the question before. You can check your answers before you send the test. Reply EXIT to leave.' : w.exit;
  const tail = [w[q.type], i === 0 ? first : ''].filter((x) => typeof x === 'string' && x).join(' ');
  if (tail) lines.push(tail);
  return lines.join('\n');
}

// Returns { value } for a good answer, or { error } saying what to send instead.
export function checkAnswer(q, body, form) {
  const w = words(form), range = (n, x, unit) => (x.min != null && n < x.min ? w.min(x.min, unit) : x.max != null && n > x.max ? w.max(x.max, unit) : '');
  const text = clean(body, 1000), bad = (m) => ({ error: q.error || m });
  if (!text) return bad(w.needText);
  const parts = text.split(/\s+/).filter(Boolean);
  const ok = (value, problem) => (problem ? bad(problem) : { value });
  switch (q.type) {
    case 'name': return parts.length >= 2 && parts.every((p) => !/\d/.test(p)) ? { value: text } : bad(w.needName);
    case 'email': return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text) ? { value: text } : bad(w.badEmail);
    case 'phone': { const d = text.replace(/[\s().+-]/g, ''); return /^\d{10,15}$/.test(d) ? { value: phone10(d) || d } : bad(w.needPhone); }
    case 'digits': return /^\d+$/.test(text) ? ok(text, range(text.length, q, w.digitUnit)) : bad(w.needDigits);
    case 'number': {
      const t = text.replace(/[$,\s]/g, ''), n = Number(t);
      if (!t || !Number.isFinite(n)) return bad(w.needNumber);
      if (q.whole && !Number.isInteger(n)) return bad(w.needWhole);
      return ok(t, range(n, q, ''));
    }
    case 'yesno': return /^(yes|y|כן|יא)[.!]?$/i.test(text) ? { value: 'Yes' } : /^(no|n|לא|ניין)[.!]?$/i.test(text) ? { value: 'No' } : bad(w.needYes);
    case 'choice': {
      const found = /^\d+$/.test(text) ? q.options[Number(text) - 1] : q.options.find((o) => o.toLowerCase() === text.toLowerCase());
      return found ? { value: found } : q.other && !/^\d+$/.test(text) ? { value: text } : bad(w.needChoice);
    }
    case 'scale': { const n = Number(text); return Number.isInteger(n) && n >= q.min && n <= q.max ? { value: text } : bad(w.needScale(q.min, q.max)); }
    case 'date': {
      const m = text.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/);
      if (!m) return bad(w.needDate);
      const y = !m[3] ? new Date().getUTCFullYear() : Number(m[3].length === 2 ? '20' + m[3] : m[3]);
      const d = new Date(Date.UTC(y, m[1] - 1, m[2]));
      return d.getUTCMonth() === m[1] - 1 && d.getUTCDate() === Number(m[2]) ? { value: `${Number(m[1])}/${Number(m[2])}/${y}` } : bad(w.noDate);
    }
    case 'time': {
      const m = text.match(/^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/i);
      const h = m && Number(m[1]), min = m && Number(m[2] || 0);
      if (!m || min > 59 || (m[3] ? h < 1 || h > 12 : h > 23 || !m[2])) return bad(w.needTime);
      return { value: `${h}:${String(min).padStart(2, '0')}${m[3] ? ' ' + m[3].replace(/\./g, '').toUpperCase() : ''}` };
    }
    case 'url': return /^(https?:\/\/)?[\w-]+(\.[\w-]+)+([/?#]\S*)?$/i.test(text) ? { value: text } : bad(w.needUrl);
    default: {
      if (q.words && parts.length < q.words) return bad(w.words(q.words));
      if (q.contains && !text.toLowerCase().includes(q.contains.toLowerCase())) return bad(w.contains(q.contains));
      return ok(text, range(text.length, q, w.charUnit));
    }
  }
}
