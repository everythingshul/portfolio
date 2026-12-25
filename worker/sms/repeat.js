// Repeating messages. A rule is {freq: 'daily'|'weekly'|'monthly', time: 'HH:MM', days: [...], tz, until}.
// days are weekdays (0 = Sunday) for daily and weekly, and one day of the month for monthly.
// Times are the customer's own clock time, so they hold across daylight saving changes.
import { fail } from './lib.js';

const clock = (tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
const parts = (f, t) => Object.fromEntries(f.formatToParts(t).map((p) => [p.type, Number(p.value)]));

export function cleanRule(r) {
  const freq = ['daily', 'weekly', 'monthly'].find((x) => x === r?.freq);
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(r?.time) ? r.time : '';
  if (!freq || !time) throw fail('Choose how often and what time.');
  const [lo, hi] = freq === 'monthly' ? [1, 31] : [0, 6];
  const days = [...new Set((Array.isArray(r.days) ? r.days : []).map(Number).filter((d) => Number.isInteger(d) && d >= lo && d <= hi))].sort((a, b) => a - b);
  if (!days.length) throw fail('Choose a day.');
  let tz = String(r.tz || '');
  try { clock(tz); } catch { tz = ''; }
  return { freq, time, days: freq === 'monthly' ? days.slice(0, 1) : days, tz: tz || 'America/New_York', until: Number(r.until) || 0 };
}

// The first time the rule comes up after `after` (ms), or 0 when it has ended.
export function nextTime(rule, after) {
  const f = clock(rule.tz), [h, min] = rule.time.split(':').map(Number), today = parts(f, after);
  const offset = (t) => { const p = parts(f, t); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(t / 6e4) * 6e4; };
  for (let i = 0; i <= 62; i++) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    // A day the month doesn't have (the 31st) means its last day.
    if (rule.freq === 'monthly' ? d.getUTCDate() !== Math.min(rule.days[0], last) : !rule.days.includes(d.getUTCDay())) continue;
    const wall = d.getTime() + (h * 60 + min) * 6e4;
    const t = wall - offset(wall - offset(wall));
    if (t > after) return rule.until && t > rule.until ? 0 : t;
  }
  return 0;
}
