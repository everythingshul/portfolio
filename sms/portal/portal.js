(() => {
  const { esc, money, num, date, api, toast } = window.ES;
  const app = document.getElementById('app'), nav = document.getElementById('nav');
  let wanted = '';   // where someone was headed before signing in
  let seq = 0;   // the page being shown; a slow load never paints over a newer one
  const KEY = 'es_sms_token';
  let token = localStorage.getItem(KEY) || '', me = null;

  const call = async (path, body) => {
    try { return await api(path, body, token); } catch (e) {
      if (e.status === 401 && token && !path.startsWith('/auth/')) { setToken(''); location.hash = 'login'; }
      throw e;
    }
  };
  const setToken = (t) => { token = t; if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); };
  const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
  const $ = (s) => app.querySelector(s);
  const on = (sel, type, fn) => app.querySelectorAll(sel).forEach((el) => el.addEventListener(type, guard(async (e) => {
    if (type === 'submit') e.preventDefault();
    const btn = type === 'submit' ? el.querySelector('button[type=submit], button:not([type])') : el.tagName === 'BUTTON' ? el : null;
    if (btn) { if (btn.disabled) return; btn.disabled = true; }
    try { await fn(el, e); } finally { if (btn) btn.disabled = false; }
  })));
  const vals = (form) => Object.fromEntries(new FormData(form));
  const field = (name, label, type = 'text', extra = '') => `<label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" type="${type}" ${extra} />`;

  // Slow stretching happens here in the browser; the server only stores a salted hash of the result.
  async function stretch(password, email) {
    if (password.length < 8) throw new Error('Use a password of at least 8 characters.');
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('es-sms:' + email.trim().toLowerCase()), iterations: 300000 }, key, 256);
    return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  /* ---------- little pieces ---------- */
  const ICONS = {
    send: '<path d="M22 2 11 13M22 2l-7 20-4-9-9-4Z"/>',
    groups: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M16 4a4 4 0 0 1 0 8M18 14a7 7 0 0 1 4 7"/>',
    contacts: '<path d="M6 3h13v18H6zM3 7h3M3 12h3M3 17h3"/><circle cx="12.5" cy="10" r="2.5"/><path d="M9 17a3.5 3.5 0 0 1 7 0"/>',
    tests: '<path d="M22 10 12 5 2 10l10 5 10-5zM6 12.5V17c0 1 3 3 6 3s6-2 6-3v-4.5M22 10v5"/>',
    forms: '<path d="M8 4h11a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8 9h8M8 13h8M8 17h5"/>',
    chats: '<path d="M14 9a2 2 0 0 1-2 2H7l-4 4V4a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2zM18 9h1a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"/>',
    messages: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2"/>',
    billing: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
    account: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  };
  const icon = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;
  const fmt = (p) => String(p).replace(/^(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');
  const phone10 = (v) => { let d = String(v).replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1); return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? d : ''; };
  const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many || one + 's'}`;
  const fullName = (c) => [c.first, c.last].filter(Boolean).join(' ');

  // Same rule as worker/sms/lib.js measure(): change both together.
  const GSM = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
  const GSM2 = '^{}\\[~]|€';
  function measure(text) {
    let n = 0, unicode = false;
    for (const c of text) { if (GSM.includes(c)) n += 1; else if (GSM2.includes(c)) n += 2; else { unicode = true; break; } }
    const length = unicode ? text.length : n, per = unicode ? me.pricing.uni : me.pricing.gsm;
    return { unicode, length, per, parts: Math.max(1, Math.ceil(length / per)) };
  }
  const tidy = (v) => v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();

  // The owner's account picks the branding of every message; each choice shows the text people will get.
  const BRANDS = [['both', 'Header and footer'], ['header', 'Header only'], ['none', 'No header, no footer']];
  const LINK = 'Sent with everythingshul.com/sms';
  function branded(body, brand) {
    const text = brand === 'none' ? body : body ? `${me.account.org}: ${body}` : me.account.org;
    return brand === 'both' ? `${text}\n\n-\n${LINK}` : text;
  }
  const brandFields = (pick) => `<div class="brands" role="radiogroup" aria-label="Branding">${BRANDS.map(([v, l]) => `<label class="brand"><input type="radio" name="brand" value="${v}"${pick === v ? ' checked' : ''} /><b>${l}</b><span class="bubble" dir="auto" data-sample="${v}"></span></label>`).join('')}</div>`;
  function brandSamples(root, body, image) {
    root.querySelectorAll('[data-sample]').forEach((el) => {
      el.textContent = branded(body, el.dataset.sample) || (image ? '' : 'Your message');
      if (image) { const img = new Image(); img.src = image; img.alt = 'Your picture'; el.prepend(img); }
    });
  }

  // A dialog in the site's style, instead of the browser's plain pop-ups. Resolves to the form's values, or null.
  function dialog({ title, body = '', ok = 'OK', danger = false, submit }) {
    return new Promise((done) => {
      const d = document.createElement('dialog');
      d.innerHTML = `<form><h2>${title}</h2>${body}<p class="err" role="alert"></p><div class="actions"><button type="button" class="btn-line" data-x>Cancel</button><button type="submit" class="btn${danger ? ' danger' : ''}">${ok}</button></div></form>`;
      let result = null;
      d.addEventListener('close', () => { d.remove(); done(result); });
      d.querySelector('[data-x]').onclick = () => d.close();
      d.querySelector('form').onsubmit = async (e) => {
        e.preventDefault();
        const btn = d.querySelector('[type=submit]'); btn.disabled = true;
        try { const v = vals(e.target); if (submit) await submit(v, d); result = v; d.close(); }
        catch (x) { d.querySelector('.err').textContent = x.message; btn.disabled = false; }
      };
      document.body.appendChild(d); d.showModal();
    });
  }
  const confirmBox = async (title, text, ok, danger) => !!(await dialog({ title, body: `<p>${text}</p>`, ok, danger }));

  /* ---------- signed out ---------- */
  function authView(view, params) {
    nav.innerHTML = view === 'login' ? '<a class="btn-line sm" href="#signup">Create account</a>' : '<a class="btn-line sm" href="#login">Sign in</a>';
    const views = {
      signup: ['Create your account', field('name', 'Your name', 'text', 'required autocomplete="name"') + field('org', 'Organization or business name (shown on every text)', 'text', 'required maxlength="40" autocomplete="organization" dir="auto"') +
        field('email', 'Email', 'email', 'required autocomplete="email"') + field('phone', 'Phone', 'tel', 'required autocomplete="tel"') + field('password', 'Password', 'password', 'required minlength="8" autocomplete="new-password"') +
        '<label class="check"><input type="checkbox" name="accept" required /><span>I agree to the <a href="../terms.html" target="_blank">terms</a> and <a href="../privacy.html" target="_blank">privacy policy</a>, including that payments are non-refundable.</span></label>', 'Create account'],
      login: ['Sign in', field('email', 'Email', 'email', 'required autocomplete="email"') + field('password', 'Password', 'password', 'required autocomplete="current-password"'), 'Sign in'],
      forgot: ['Reset your password', field('email', 'Email', 'email', 'required'), 'Email me a link'],
      reset: ['Choose a new password', field('email', 'Email', 'email', `required readonly value="${esc(params.get('email') || '')}"`) + field('password', 'New password', 'password', 'required minlength="8" autocomplete="new-password"'), 'Save password'],
    };
    const [title, fields, button] = views[view];
    app.className = 'app auth';
    app.innerHTML = `<div class="panel"><h1>${title}</h1><form>${fields}<button class="btn wide" type="submit">${button}</button></form>${view === 'login' ? '<p class="center"><a href="#forgot">Forgot your password?</a></p>' : ''}</div>`;
    on('form', 'submit', async (f) => {
      const v = vals(f);
      if (v.password) v.password = await stretch(v.password, v.email);
      if (view === 'reset') v.token = params.get('reset');
      const d = await call('/auth/' + view, v);
      if (view === 'forgot') return toast('If that email has an account, a link is on its way.');
      setToken(d.token); location.hash = wanted || 'messages'; wanted = '';
    });
  }

  /* ---------- signed in ---------- */
  const TABS = [['messages', 'Messages'], ['chats', 'Chats'], ['groups', 'Groups'], ['contacts', 'Contacts'], ['forms', 'Forms'], ['tests', 'Tests'], ['billing', 'Billing'], ['account', 'Account']];
  const credits = () => me.account.monthly + (me.account.sub_status === 'past_due' ? 0 : me.account.topup) + me.account.purchased;

  /* ---------- time zone: Eastern unless the account says otherwise ---------- */
  const ZONES = [['America/New_York', 'Eastern (New York)'], ['America/Chicago', 'Central (Chicago)'], ['America/Denver', 'Mountain (Denver)'], ['America/Phoenix', 'Arizona (Phoenix)'],
    ['America/Los_Angeles', 'Pacific (Los Angeles)'], ['America/Anchorage', 'Alaska'], ['Pacific/Honolulu', 'Hawaii'], ['America/Toronto', 'Toronto'], ['America/Halifax', 'Atlantic (Halifax)'],
    ['America/Winnipeg', 'Winnipeg'], ['America/Vancouver', 'Vancouver'], ['Europe/London', 'London'], ['Europe/Brussels', 'Belgium and Central Europe'], ['Asia/Jerusalem', 'Israel (Jerusalem)']];
  const zoneName = () => ZONES.find(([z]) => z === me.account.tz)?.[1] || me.account.tz;
  const clockIn = (t) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: me.account.tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(t).map((p) => [p.type, Number(p.value)]));
  // The moment that a date and clock time mean in the account's time zone.
  function zoned(d, t) {
    const offset = (ms) => { const p = clockIn(ms); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / 6e4) * 6e4; };
    const wall = Date.parse(`${d}T${t}:00Z`);
    return wall - offset(wall - offset(wall));
  }
  const today = () => { const p = clockIn(Date.now()); return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`; };
  const price = () => money(me.number_cents);
  async function askNumber() {
    const sent = await dialog({ title: 'Request your own number', ok: 'Send request', submit: (v) => call('/number/request', { agree: !!v.agree }),
      body: `<p>${price()} a month. We get your name, organization, email and phone, and reply to ${esc(me.account.email)}.</p><label class="check"><input type="checkbox" name="agree" required /><span>When my number is set up, charge ${price()} to my card on file, and again every month until I cancel. Non-refundable.</span></label>` });
    if (sent) { toast('Request sent. We will email you.'); await loadMe(); route(); }
  }
  async function loadMe() { me = await call('/me'); window.ES.zone = me.account.tz; }
  async function wish() {
    const sent = await dialog({ title: 'Want a new feature?', ok: 'Send', submit: (v) => call('/feature', v),
      body: `<label for="idea">Tell us what would help you</label><textarea id="idea" name="idea" dir="auto" maxlength="2000" required></textarea><p class="fine">We get your idea with your name, organization, email and phone.</p>` });
    if (sent) toast('Sent. Thank you!');
  }
  function header() {
    nav.innerHTML = `<a class="balance" href="#billing"><b>${num(credits())}</b> credits</a><button class="btn-line sm" id="out">Sign out</button>`;
    document.getElementById('out').onclick = async () => { try { await call('/logout', {}); } catch { /* signed out anyway */ } setToken(''); draft = blank(); location.hash = 'login'; };
  }
  function frame(tab, html) {
    const a = me.account;
    const note = a.status !== 'active' ? '<div class="note bad">Your account is suspended. Please contact us.</div>'
      : !a.verified ? '<div class="note">Confirm your email to start sending. <button class="btn-line sm" id="resend">Send the email again</button></div>'
        : a.sub_status === 'past_due' ? '<div class="note bad">We could not charge your card for your monthly plan. <a href="#billing">Update your card</a></div>' : '';
    app.className = 'app shell';
    app.innerHTML = `<nav class="side" aria-label="Portal">${TABS.filter(([k]) => k !== 'chats' || me.account.chat).map(([k, l]) => `<a href="#${k}"${k === tab ? ' class="on" aria-current="page"' : ''}>${icon(k)}<span>${l}</span>${k === 'chats' && me.account.unread ? `<b class="unread">${me.account.unread}</b>` : ''}</a>`).join('')}</nav><div class="page">${note}${html}<div class="wish"><button type="button" class="btn-line" id="wish">Want a new feature? Let us know!</button></div></div>`;
    document.getElementById('wish').onclick = wish;
    on('#resend', 'click', async () => { await call('/resend', {}); toast('Email sent.'); });
  }
  const title = (text, sub, actions = '') => `<div class="title"><div><h1>${text}</h1>${sub ? `<p>${sub}</p>` : ''}</div><div class="actions">${actions}</div></div>`;
  const stats = (list) => `<div class="stats">${list.map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join('')}</div>`;
  const empty = (head, text, action = '') => `<div class="panel empty"><h2>${head}</h2><p>${text}</p>${action}</div>`;
  const table = (head, rows, none) => rows.length ? `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>` : `<p class="fine">${none}</p>`;
  const groupOptions = (groups, first) => `<option value="">${first}</option>` + groups.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('');

  // What is being written. Kept while you move around the portal, cleared once sent.
  const blank = () => ({ to: '', groups: new Set(), numbers: new Map(), body: '', image: '', imageName: '', mode: 'now', when: '', consent: false,
    dates: [{ d: '', t: '' }], same: true, time: '', freq: 'weekly', weekdays: new Set(), monthday: 1, skipSat: true, until: '' });
  let draft = blank();

  /* ---------- times ---------- */
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const clockText = (t) => { const [h, m] = t.split(':').map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  const andList = (l) => l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0] || '';
  const ordinal = (n) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
  function ruleText(r) {
    const at = ` at ${clockText(r.time)}`;
    if (r.freq === 'monthly') return `Every month on the ${ordinal(r.days[0])}${at}`;
    if (r.freq === 'weekly') return `Every ${andList(r.days.map((d) => DAYS[d]))}${at}`;
    return `Every day${r.days.length === 6 && !r.days.includes(6) ? ' except Saturday' : ''}${at}`;
  }
  // What the "When" step asks the server for. Throws if something is missing.
  function timing() {
    if (draft.mode === 'once') {
      if (!draft.when) throw new Error('Choose a date and time.');
      return { send_at: zoned(...draft.when.split('T')) };
    }
    if (draft.mode === 'dates') {
      const list = draft.dates.filter((x) => x.d).map((x) => ({ d: x.d, t: draft.same ? draft.time : x.t }));
      if (!list.length) throw new Error('Choose at least one date.');
      if (list.some((x) => !x.t)) throw new Error(draft.same ? 'Choose a time.' : 'Every date needs a time.');
      return { send_ats: [...new Set(list.map((x) => zoned(x.d, x.t)))].sort((a, b) => a - b) };
    }
    if (draft.mode === 'repeat') {
      if (!draft.time) throw new Error('Choose a time.');
      const days = draft.freq === 'daily' ? [0, 1, 2, 3, 4, 5, 6].filter((d) => !(draft.skipSat && d === 6)) : draft.freq === 'weekly' ? [...draft.weekdays].sort((a, b) => a - b) : [draft.monthday];
      if (!days.length) throw new Error('Choose a day of the week.');
      return { repeat: { freq: draft.freq, time: draft.time, days, tz: me.account.tz, until: draft.until ? zoned(draft.until, '23:59') : 0 } };
    }
    return {};
  }
  // Fill the Send page from a message in History.
  function reuse(b, groups) {
    let t; try { t = JSON.parse(b.targets); } catch { t = {}; }
    draft = blank();
    draft.body = b.body;
    draft.image = b.image_url || ''; draft.imageName = b.image_url ? 'Same picture' : '';
    draft.groups = new Set((Array.isArray(t) ? t : t.g || []).filter((id) => groups.some((g) => g.id === id)));
    draft.numbers = new Map((t.n || []).map((p) => [p, '']));
    draft.consent = draft.numbers.size > 0;
    draft.to = draft.numbers.size && !draft.groups.size ? 'people' : 'groups';
  }

  /* ---------- the form builder ---------- */
  const QTYPES = [['short', 'Short answer'], ['paragraph', 'Paragraph'], ['name', 'Full name (first and last)'], ['email', 'Email address'], ['phone', 'Phone number'], ['digits', 'Digits only'], ['number', 'Number'],
    ['choice', 'Multiple choice (pick one)'], ['yesno', 'Yes or no'], ['scale', 'Linear scale or rating'], ['date', 'Date'], ['time', 'Time'], ['url', 'Web address']];
  // Under each answer type: what it is, and exactly what the person has to text back.
  const QHELP = {
    short: ['A few words, on any subject.', 'Any text, such as “Chicken”. If you set a word count, length or required text below, it must match that too.'],
    paragraph: ['A longer answer, in their own words.', 'Any text, a sentence or several.'],
    name: ['Their full name.', 'At least two words with no numbers, such as “Moshe Klein”.'],
    email: ['An email address.', 'An address such as name@example.com.'],
    phone: ['A phone number.', 'A number with the area code, such as 845-555-0100.'],
    digits: ['Digits and nothing else, such as a code or an ID.', 'Only 0 to 9, no spaces or dashes, such as 4821.'],
    number: ['An amount or a count.', 'A number, such as 18 or $1,200.50.'],
    choice: ['They pick one from your list. The list is texted to them with numbers.', 'The number next to their choice, such as 2. Typing the choice exactly also works.'],
    yesno: ['A yes or no question.', 'YES or NO. Y, N, כן and לא also work.'],
    scale: ['A rating on a range of numbers.', 'One whole number in the range, such as 4.'],
    date: ['A calendar date (English date).', 'Month/day/year, such as 4/15/2027. Without a year, this year is used.'],
    time: ['A time of day.', 'A time such as 8:30 PM or 20:30.'],
    url: ['A web address.', 'An address such as example.com.'],
  };
  const qhelp = (type) => `<p class="fine qhelp">${QHELP[type][0]}<br><b>They reply:</b> ${QHELP[type][1]}</p>`;
  const hint = (text) => `<p class="fine">${text}</p>`;
  function formEditor(f, kind = f?.kind || 'form') {
    const test = kind === 'test', most = test ? 30 : 10, Word = test ? 'Test' : 'Form';
    const list = f ? f.questions.map((q) => ({ ...q })) : [{ q: '', type: 'short' }];
    const input = (i, k, label, value, extra = '') => `<label>${label}<input data-q="${i}" data-k="${k}" value="${esc(value ?? '')}" ${extra} /></label>`;
    const tick = (i, k, label, on_) => `<label class="check"><input type="checkbox" data-q="${i}" data-k="${k}"${on_ ? ' checked' : ''} /><span>${label}</span></label>`;
    const limits = (i, q, what) => `<div class="two">${input(i, 'min', `Smallest ${what}`, q.min, 'type="number"')}${input(i, 'max', `Largest ${what}`, q.max, 'type="number"')}</div>${hint(`Optional. An answer outside this ${what} is not accepted and they are asked again.`)}`;
    const extras = (q, i) => (q.type === 'choice' ? `<label>Choices, one per line (2 to 10)<textarea data-q="${i}" data-k="options" rows="3" dir="auto">${esc((q.options || []).join('\n'))}</textarea></label>${tick(i, 'other', 'Let them type their own answer', q.other)}${hint('If ticked, they may text words of their own in place of a number.')}`
      : q.type === 'short' ? `${input(i, 'words', 'At least this many words (optional)', q.words, 'type="number" min="1" max="20"')}${hint('With 2, one word alone is not accepted.')}${input(i, 'contains', 'Must include this text (optional)', q.contains, 'maxlength="40" dir="auto"')}${hint('Their answer must have this somewhere in it.')}${limits(i, q, 'length')}`
      : q.type === 'paragraph' ? limits(i, q, 'length') : q.type === 'digits' ? limits(i, q, 'number of digits')
      : q.type === 'number' ? `${limits(i, q, 'value')}${tick(i, 'whole', 'Whole numbers only', q.whole)}${hint('If ticked, 2.5 is not accepted.')}`
      : q.type === 'scale' ? `<div class="two"><label>From<select data-q="${i}" data-k="min"><option value="1">1</option><option value="0"${q.min === 0 ? ' selected' : ''}>0</option></select></label><label>To<select data-q="${i}" data-k="max">${[2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => `<option${(q.max ?? 5) === v ? ' selected' : ''}>${v}</option>`).join('')}</select></label></div><div class="two">${input(i, 'low', 'Low end means (optional)', q.low, 'maxlength="30" dir="auto"')}${input(i, 'high', 'High end means (optional)', q.high, 'maxlength="30" dir="auto"')}</div>${hint('Those words are texted with the question, such as 1 = poor, 5 = great.')}` : '');
    const card = (q, i) => `<fieldset class="qcard"><legend>Question ${i + 1}</legend>
      ${input(i, 'q', 'Question', q.q, 'maxlength="200" dir="auto"')}
      <label>Answer type<select data-q="${i}" data-k="type">${QTYPES.map(([v, l]) => `<option value="${v}"${q.type === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      ${qhelp(q.type)}
      ${extras(q, i)}
      ${input(i, 'error', 'Reply if the answer is not accepted (optional)', q.error, 'maxlength="120" dir="auto"')}${hint('Texted back when their answer does not fit. Left empty, we explain what is needed.')}
      <div class="actions">${i > 0 ? `<button type="button" class="btn-ghost sm" data-up="${i}">Move up</button>` : ''}${list.length > 1 ? `<button type="button" class="btn-ghost sm danger" data-rmq="${i}">Remove</button>` : ''}</div></fieldset>`;
    const when = { opens: f?.opens || 0, closes: f?.closes || 0 };
    const [amount, unit] = f?.nudge_mins ? (f.nudge_mins % 1440 === 0 ? [f.nudge_mins / 1440, 1440] : [+(f.nudge_mins / 60).toFixed(2), 60]) : ['', 60];
    const whenButton = (k, label, empty) => `<label>${label}</label><div class="daterow"><button type="button" class="datebtn" data-when="${k}">${icon('history')}<span>${when[k] ? date(when[k]) : empty}</span></button><button type="button" class="btn-ghost sm" data-clear="${k}"${when[k] ? '' : ' hidden'}>Clear</button></div>`;
    const schedule = !test ? '' : `<fieldset class="qcard"><legend>Schedule (${esc(zoneName())})</legend>${whenButton('opens', 'Starts', 'Right away')}${whenButton('closes', 'Ends', 'No end')}${hint('Students cannot answer before the start or after the end.')}</fieldset>
      <fieldset class="qcard"><legend>Nudge (optional)</legend><div class="two"><label>Send after<input name="nudge_n" type="number" min="0" step="any" value="${amount}" /></label><label>&nbsp;<select name="nudge_unit"><option value="60">hours</option><option value="1440"${unit === 1440 ? ' selected' : ''}>days</option></select></label></div>
        <label>What the nudge says<textarea name="nudge_msg" rows="2" maxlength="300" dir="auto">${esc(f?.nudge_msg || '')}</textarea></label>${hint('One reminder to each student who has not submitted, counted from when the test was sent to them (or from the start). We add “Reply START TEST to take it.” Uses credits.')}</fieldset>`;
    const done = dialog({ title: f ? `Edit ${kind}` : `New ${kind}`, ok: f ? 'Save' : `Create ${kind}`,
      submit: (v) => call('/forms/save', { ...(test ? { opens: when.opens || null, closes: when.closes || null, nudge_mins: Math.round((Number(v.nudge_n) || 0) * Number(v.nudge_unit)), nudge_msg: v.nudge_msg } : { notify: !!v.notify, lang: v.lang }), kind, id: f?.id, name: v.name, keyword: v.keyword, intro: v.intro, done_msg: v.done_msg, questions: list.map((q) => ({ ...q, options: (q.options || []).filter((o) => o.trim()) })) }),
      body: (!test && !f && me.ai ? '<div class="qcard aibox"><span class="spark"><svg viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="spk" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6fd0ff"/><stop offset=".55" stop-color="#25a9ea"/><stop offset="1" stop-color="#a78bfa"/></linearGradient></defs><path fill="url(#spk)" d="M10 3l1.9 5.6L17.5 10.500l-5.600 1.900L10 18l-1.900-5.600L2.500 10.500l5.600-1.900zM18.500 14l.9 2.600 2.600.9-2.600.9-.9 2.600-.9-2.600-2.600-.9 2.600-.9zM18.500 2l.7 1.800 1.800.7-1.800.7-.7 1.800-.7-1.800L16 4.500l1.800-.7z"/></svg></span><label for="aiabout">Describe me your form and I’ll build you a draft.</label><textarea id="aiabout" rows="3" maxlength="1500" dir="auto" placeholder="Bus change requests: parent and child name, new drop-off address, and for how long"></textarea><div class="actions"><button type="button" class="btn sm" id="aigo">Build my draft</button></div></div>' : '') +
        field('name', test ? 'Test name (students see it with their mark)' : 'Form name (only you see it)', 'text', `required maxlength="60" dir="auto" value="${esc(f?.name || '')}"`) +
        field('keyword', 'Keyword people text to start it (optional)', 'text', `maxlength="20" value="${esc(f?.keyword || '')}" style="text-transform:uppercase"`) +
        field('intro', 'Opening words (optional)', 'text', `maxlength="160" dir="auto" value="${esc(f?.intro || '')}"`) +
        (test ? '<p class="fine">The first text tells students they can reply BACK to fix the question before. After the last question they see all their answers, can reply a number to change one, and reply SUBMIT to send the test.</p>' : '') +
        '<div id="qs"></div><button type="button" class="btn-line sm" id="addq">Add a question</button>' +
        schedule + field('done_msg', test ? 'Extra words after “successfully submitted” (optional)' : 'Thank-you message (optional)', 'text', `maxlength="160" dir="auto" value="${esc(f?.done_msg || '')}"`) +
        (test ? '' : `<label>Language of our reply instructions<select name="lang">${[['', 'Choose from the questions'], ['en', 'English'], ['he', 'עברית'], ['yi', 'ייִדיש']].map(([v, l]) => `<option value="${v}"${(f?.lang || '') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label><label class="check"><input type="checkbox" name="notify"${!f || f.notify ? ' checked' : ''} /><span>Email me every time someone fills this out (to ${esc(me.account.email)}).</span></label>`) });
    const box = [...document.querySelectorAll('dialog')].at(-1), qs = box.querySelector('#qs');
    box.classList.add('builder');
    const draw = () => { qs.innerHTML = list.map(card).join(''); box.querySelector('#addq').hidden = list.length >= most; };
    box.querySelector('#aigo')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget, about = box.querySelector('#aiabout').value.trim();
      if (!about) { toast('Say what the form is for.', true); return; }
      btn.disabled = true; btn.textContent = 'Building…';
      try {
        const { draft } = await call('/forms/draft', { description: about });
        for (const k of ['name', 'keyword', 'intro', 'done_msg', 'lang']) box.querySelector(`[name="${k}"]`).value = draft[k] || '';
        list.splice(0, list.length, ...draft.questions);
        draw();
      } catch (err) { toast(err.message, true); }
      btn.disabled = false; btn.textContent = 'Build it again';
    });
    qs.addEventListener('input', (e) => {
      const el = e.target, q = list[el.dataset.q], k = el.dataset.k;
      if (!q) return;
      q[k] = el.type === 'checkbox' ? el.checked : k === 'options' ? el.value.split('\n') : k === 'min' || k === 'max' ? (el.value === '' ? null : Number(el.value)) : el.value;
      // A different type starts with its own settings.
      if (k === 'type') { list[el.dataset.q] = { q: q.q, type: q.type, error: q.error }; draw(); }
    });
    box.addEventListener('click', async (e) => {
      const set = e.target.closest('[data-when]'), clear = e.target.closest('[data-clear]');
      if (set || clear) {
        const k = (set || clear).dataset[set ? 'when' : 'clear'];
        if (clear) when[k] = 0;
        else {
          const p = when[k] ? clockIn(when[k]) : null, two = (n) => String(n).padStart(2, '0');
          const r = await window.ESCal.pick({ value: p ? `${p.year}-${two(p.month)}-${two(p.day)}` : '', time: p ? `${two(p.hour)}:${two(p.minute)}` : k === 'opens' ? '09:00' : '21:00', min: today(), zone: zoneName() });
          if (!r) return;
          when[k] = zoned(r.d, r.t);
        }
        box.querySelector(`[data-when="${k}"] span`).textContent = when[k] ? date(when[k]) : k === 'opens' ? 'Right away' : 'No end';
        box.querySelector(`[data-clear="${k}"]`).hidden = !when[k];
        return;
      }
      const up = e.target.closest('[data-up]'), rm = e.target.closest('[data-rmq]');
      if (up) { const i = Number(up.dataset.up); [list[i - 1], list[i]] = [list[i], list[i - 1]]; }
      else if (rm) list.splice(Number(rm.dataset.rmq), 1);
      else if (e.target.closest('#addq')) list.push({ q: '', type: 'short' });
      else return;
      draw();
    });
    draw();
    return done;
  }

  const upgradeBox = (what) => `<section class="panel upgrade"><h2>${what} need your own number</h2><p>${what} do not work on our shared number. Upgrade to a number of your own for <b>${price()} a month</b>. You can write them now and send them once the number is set up.</p>
    ${me.account.num_agreed ? '<p class="fine">We have your request and will set it up. We will be in touch by email.</p>' : '<div class="row"><button class="btn" id="getnumber">Get your own number</button></div>'}</section>`;
  // What the account can still use for testing.
  const testingLeft = () => {
    const t = me.testing;
    if (t.status === 'active' || t.status === 'canceling') return `${esc(t.plan)}: unlimited tests until ${date(t.until)}`;
    const left = [t.tests ? plural(t.tests, 'test') : '', t.students ? plural(t.students, 'student') : ''].filter(Boolean);
    return left.length ? `You have ${left.join(' and ')} left to use` : '';
  };
  const STATE = { invited: 'Not started', open: 'Still answering', done: 'Submitted', stopped: 'Not finished' };
  // List (a table) or cards, remembered on this device.
  const layout = () => (localStorage.getItem('es_view') === 'cards' ? 'cards' : 'list');
  const layoutPick = () => `<div class="switch" role="group" aria-label="View">${[['list', 'List view'], ['cards', 'Card view']].map(([v, l]) => `<button type="button" data-view="${v}"${layout() === v ? ' class="on"' : ''}>${l}</button>`).join('')}</div>`;
  const layoutWire = () => on('[data-view]', 'click', async (b) => { localStorage.setItem('es_view', b.dataset.view); route(); });
  const stamp = (t) => (t ? date(t) : '—');
  // Each student's test on its own page; the browser's print box also saves it as a PDF.
  async function printTests(form, runs) {
    const box = document.createElement('div');
    box.id = 'printout';
    box.innerHTML = runs.map((r) => `<section class="sheet">
      <header><div><p class="org"><bdi>${esc(me.account.org)}</bdi></p><h1><bdi>${esc(form.name)}</bdi></h1></div><div class="score"><span>Mark</span><b>${esc(r.mark || '—')}</b></div></header>
      <dl><div><dt>Student</dt><dd><bdi>${esc(r.name || '—')}</bdi></dd></div><div><dt>Phone</dt><dd>${fmt(r.phone)}</dd></div>${r.groups ? `<div><dt>Group</dt><dd><bdi>${esc(r.groups)}</bdi></dd></div>` : ''}<div><dt>Date</dt><dd>${date(r.at)}</dd></div><div><dt>Status</dt><dd>${STATE[r.status]}</dd></div></dl>
      ${r.mark_note ? `<div class="comment"><span>Comment</span><p><bdi>${esc(r.mark_note)}</bdi></p></div>` : ''}
      <ol>${form.questions.map((q, i) => `<li><p class="q"><i>${i + 1}</i><bdi>${esc(q)}</bdi></p><p class="a"><bdi>${esc(r.answers[i] || '—')}</bdi></p></li>`).join('')}</ol>
      <footer><span>Powered by Everything Shul</span><img src="/assets/logo.png" alt="Everything Shul" /></footer></section>`).join('');
    document.body.appendChild(box);
    document.body.classList.add('printing');
    const done = () => { box.remove(); document.body.classList.remove('printing'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    await Promise.all([...box.querySelectorAll('img')].map((img) => img.decode().catch(() => {})));
    window.print();
  }
  const sheetRows = (form, runs) => [['Name', 'Phone', 'Group', 'Date', 'Status', 'Mark', 'Comment', ...form.questions],
    ...runs.map((r) => [r.name, fmt(r.phone), r.groups, date(r.at), STATE[r.status], r.mark, r.mark_note, ...form.questions.map((q, i) => r.answers[i])])];
  const oneSheet = (form, r) => [['', ''], ['Test', form.name], ['Name', r.name], ['Phone', fmt(r.phone)], ['Group', r.groups], ['Date', date(r.at)], ['Status', STATE[r.status]], ['Mark', r.mark], ['Comment', r.mark_note], ['', ''], ['Question', 'Answer'],
    ...form.questions.map((q, i) => [q, r.answers[i]])].slice(1);

  // Import from a phone, then either stay on Contacts or go straight to writing the message to them.
  async function importPhone(groups) {
    const r = await window.ESImport.open({ groups, call });
    if (!r) return;
    toast(`${plural(r.count, 'contact')} imported.`);
    if (r.send) { draft.to = 'groups'; draft.groups.add(r.group); }
    const to = r.send ? 'send' : `contacts?group=${r.group}`;
    if (location.hash.slice(1) === to) route(); else location.hash = to;
  }

  // Excel downloads of the account's own groups, contacts and messages.
  const exportButton = (kind, group = '', label = 'Export to Excel') => `<button type="button" class="btn-line sm" data-export="${kind}" data-group="${group}">${label}</button>`;
  function wireExports(groups) {
    on('[data-export]', 'click', async (b) => {
      const kind = b.dataset.export, group = b.dataset.group;
      const { rows } = await call(`/export?kind=${kind}&group=${encodeURIComponent(group)}`);
      if (!rows.length) throw new Error('There is nothing to export yet.');
      const stopped = (r) => (r.stopped ? 'Unsubscribed' : '');
      const to = (r) => { let t; try { t = JSON.parse(r.targets); } catch { return ''; } return [...(Array.isArray(t) ? t : t.g || []).map((id) => groups.find((g) => g.id === id)?.name || 'a deleted group'), ...(t.n || []).map(fmt)].join(', '); };
      const sheet = kind === 'contacts' ? [['First name', 'Last name', 'Phone', 'Groups', 'Status'], ...rows.map((r) => [r.first || '', r.last || '', fmt(r.phone), r.groups || '', stopped(r)])]
        : kind === 'groups' ? [['Group', 'Shortcode', 'First name', 'Last name', 'Phone', 'Status'], ...rows.map((r) => [r.grp, r.keyword || '', r.first || '', r.last || '', r.phone ? fmt(r.phone) : '', stopped(r)])]
        : [['When', 'Status', 'Message', 'To', 'People', 'Sent', 'Failed', 'Credits each', 'Credits used', 'Picture'], ...rows.map((r) => [date(r.send_at), r.status, r.body || '', to(r), r.recipients, r.sent, r.failed, r.credits_each,
          r.status === 'scheduled' || r.status === 'canceled' || (r.status === 'failed' && !r.sent) ? 0 : (r.recipients - (r.failed || 0)) * r.credits_each + (r.fee || 0), r.image_url || ''])];
      const name = group ? `${groups.find((g) => g.id === group)?.name || 'Group'} - ${kind}` : kind[0].toUpperCase() + kind.slice(1);
      window.ESXlsx.save(sheet, name);
    });
  }

  // A sent, scheduled or drafted picture: small in the list, full size when pressed.
  const thumb = (url) => (url ? `<a class="thumb" href="${esc(url)}" target="_blank" rel="noopener" title="View the picture"><img src="${esc(url)}" alt="Picture in this message" loading="lazy" /></a>` : '');

  async function markDialog(form, r) {
    const points = !/%$/.test(r.mark || ''), [, got = '', of = form.questions.length] = (r.mark || '').match(/^([\d.]+) out of ([\d.]+)$/) || [];
    let sent = false;
    const done = dialog({ title: `Mark: ${esc(r.name || fmt(r.phone))}`, ok: 'Save mark',
      body: `<ol class="answers">${form.questions.map((q, i) => `<li><b dir="auto">${esc(q)}</b><span dir="auto">${esc(r.answers[i] ?? '')}</span></li>`).join('')}</ol>
        <label for="m-type">Mark as</label><select id="m-type" name="type"><option value="points">How many were correct</option><option value="percent"${points ? '' : ' selected'}>Percentage</option></select>
        <div class="two" id="m-points"><label>Correct<input name="got" type="number" step="any" min="0" value="${esc(got)}" /></label><label>Out of<input name="of" type="number" step="any" min="1" value="${esc(of)}" /></label></div>
        <label id="m-percent">Percentage<input name="percent" type="number" step="any" min="0" max="100" value="${points ? '' : esc(parseFloat(r.mark))}" /></label>
        <label for="m-note">Message to the student (optional)</label><textarea id="m-note" name="note" rows="3" maxlength="600" dir="auto">${esc(r.mark_note ?? form.mark_msg)}</textarea>
        <label class="check"><input type="checkbox" name="send" /><span>Text the mark and message to the student (uses credits).${r.mark_sent ? ` Last sent ${date(r.mark_sent)}.` : ''}</span></label>`,
      submit: async (v) => { sent = (await call('/forms/mark', { run_id: r.id, type: v.type, got: v.got, of: v.of, percent: v.percent, note: v.note, send: !!v.send })).sent; } });
    const box = [...document.querySelectorAll('dialog')].at(-1), type = box.querySelector('#m-type');
    const show = () => { box.querySelector('#m-points').hidden = type.value !== 'points'; box.querySelector('#m-percent').hidden = type.value !== 'percent'; };
    type.addEventListener('change', show); show();
    if (!await done) return false;
    toast(sent ? 'Mark saved and texted.' : 'Mark saved.');
    return true;
  }

  async function sendDialog(f, groups) {
    let picked;
    const answer = dialog({ title: `Send “${esc(f.name)}”`, ok: 'Next',
      body: `${groups.length ? `<div class="picks">${groups.map((g) => `<label class="pickrow"><input type="checkbox" name="g_${g.id}" /><span dir="auto">${esc(g.name)}</span><small>${plural(g.members, 'person', 'people')}</small></label>`).join('')}</div>` : ''}
        <label for="f-nums">Single numbers (optional, one per line)</label><textarea id="f-nums" name="numbers" rows="3"></textarea>
        <label class="check"><input type="checkbox" name="consent" /><span>The numbers I typed agreed to get text messages from me.</span></label>
        <p class="fine">${f.kind === 'test' ? `Each person gets a text ${f.opens > Date.now() ? `on ${date(f.opens)}, when the test opens,` : 'now'} asking them to reply START TEST. Nothing starts until they do. People who already have this test are skipped.` : 'Each person gets the first question now.'} Every text uses credits.</p>${me.account.house ? `<h3>Branding (required)</h3>${brandFields('')}` : ''}`,
      submit: async (v) => {
        if (me.account.house && !v.brand) throw new Error('Choose the branding for this message.');
        const to = { groups: groups.filter((g) => v[`g_${g.id}`]).map((g) => g.id), numbers: v.numbers.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean) };
        const bad = to.numbers.filter((x) => !phone10(x));
        if (bad.length) throw new Error(`Not a US or Canada number: ${bad[0]}`);
        const c = await call('/compose', { ...to, body: f.first, brand: v.brand });
        if (!c.recipients) throw new Error('Choose a group with people in it, or add a number.');
        if (to.numbers.length && !v.consent) throw new Error('Please tick that the numbers you typed agreed to get your texts.');
        picked = { ...to, brand: v.brand, consent: !!v.consent, people: c.recipients, total: c.total };
      } });
    if (me.account.house) {
      const box = [...document.querySelectorAll('dialog')].at(-1);
      brandSamples(box, f.first, '');
    }
    const sent = await answer;
    if (!sent || !await confirmBox(`Send this ${f.kind}?`, `<b>${plural(picked.people, 'person', 'people')}</b> get ${f.kind === 'test' ? 'the invitation' : 'the first question'}, using up to <b>${plural(picked.total, 'credit')}</b>. Each answer and question uses more.`, f.kind === 'test' && f.opens > Date.now() ? 'Schedule' : 'Send now')) return;
    await call('/forms/send', { groups: picked.groups, numbers: picked.numbers, consent: picked.consent, brand: picked.brand, form_id: f.id });
    toast(f.kind === 'test' && f.opens > Date.now() ? 'Scheduled. See History.' : 'On its way. Check History if anything does not arrive.'); await loadMe(); header();
  }

  function testingPlans(d) {
    const plans = d.plans.filter((x) => x.type.startsWith('test_')), t = me.testing, left = testingLeft();
    if (!plans.length && !left) return '';
    const what = (x) => (x.type === 'test_monthly' ? 'Unlimited tests and students' : x.type === 'test_students' ? `${plural(x.credits, 'student')} taking a test` : `${plural(x.credits, 'test')}, any number of students`);
    return `<h2 id="testing">Testing</h2><p class="fine">${left ? left + '. ' : ''}Questions and answers also use credits. A monthly testing plan renews until you cancel; the others are one payment and do not expire.</p>
      ${t.status ? `<div class="row">${t.status === 'canceling' ? '<button class="btn-line sm" id="testresume">Keep my testing plan</button>' : '<button class="btn-ghost sm danger" id="testcancel">Cancel testing plan</button>'}</div>` : ''}
      <div class="plans">${plans.map((x) => `<div class="plan"><h3>${esc(x.name)}</h3><div class="price">${money(x.price_cents)}${x.type === 'test_monthly' ? ' <small>a month</small>' : ''}</div><p>${what(x)}</p>${x.blurb ? `<p class="fine">${esc(x.blurb)}</p>` : ''}
        ${t.status && t.plan_id === x.id ? '<p class="current">Your plan</p>' : `<button class="btn wide" data-buy="${x.id}">${x.type === 'test_monthly' ? 'Subscribe' : 'Buy'}</button>`}</div>`).join('')}</div>`;
  }

  const views = {
    async send() {
      const n = seq, { groups } = await call('/groups');
      if (n !== seq) return;
      draft.groups = new Set([...draft.groups].filter((id) => groups.some((g) => g.id === id)));
      const tab = () => draft.to || (groups.length ? 'groups' : 'people');   // until one is picked
      frame('messages', `${title('New message', `Reach one person, a few, or whole groups.`, '<a class="btn-line" href="#messages">Back</a>')}
        <form id="compose" class="compose"><div class="composer">
          <section class="panel"><h2><i>1</i>Who gets it</h2>
            <div class="seg" role="tablist"><button type="button" data-to="groups">Groups</button><button type="button" data-to="people">Single numbers</button></div>
            <div data-pane="groups">${groups.length ? `<div class="picks">${groups.map((g) => `<label class="pickrow"><input type="checkbox" name="g" value="${g.id}"${draft.groups.has(g.id) ? ' checked' : ''} /><span dir="auto">${esc(g.name)}</span><small>${plural(g.members, 'person', 'people')}</small></label>`).join('')}</div>` : '<p class="fine">You have no groups yet. <a href="#groups">Make one</a>, or send to single numbers.</p>'}</div>
            <div data-pane="people">
              <label for="num">Type a number or a contact’s name, then press Enter. You can paste a whole list.</label>
              <div class="chips" id="chips"></div>
              <div class="addline"><input id="num" autocomplete="off" placeholder="(845) 555-0100" /><button type="button" class="btn-line" id="addnum">Add</button></div>
              <div class="suggest" id="suggest" hidden></div>
              <label class="check" id="consentline"><input type="checkbox" id="consent"${draft.consent ? ' checked' : ''} /><span>These people agreed to get text messages from me.</span></label>
            </div>
            <p class="fine impline">Making a simcha? <button type="button" class="linkbtn" data-import>Import the contacts from your phone</button></p>
          </section>
          <section class="panel"><h2><i>2</i>Your message</h2>
            <textarea id="body" dir="auto" maxlength="1200" aria-label="Message" placeholder="Write your message…">${esc(draft.body)}</textarea>
            <div class="meter" aria-live="polite"><span id="m-left"></span><span id="m-right"></span></div>
            <div class="bar"><i id="m-bar"></i></div>
            <p class="fine" id="m-rule"></p>
            <div class="row"><label class="btn-line sm filebtn">${icon('image')}<span id="picname">${draft.image ? esc(draft.imageName) : 'Add a picture'}</span><input id="pic" type="file" accept="image/jpeg,image/png,image/gif" /></label><button type="button" class="btn-ghost sm" id="nopic"${draft.image ? '' : ' hidden'}>Remove picture</button></div>
            ${me.account.own_number && !me.account.house ? `<label class="check"><input type="checkbox" id="useheader"${draft.noheader ? '' : ' checked'} /><span>Start with “<bdi>${esc(me.account.org)}</bdi>: ”</span></label><p class="fine">If you turn it off, make sure your message still says who it is from.</p>` : ''}
          </section>
          ${me.account.house ? `<section class="panel"><h2>Branding (required)</h2><p class="fine">This is exactly what people get with each choice.</p>${brandFields(draft.brand)}</section>` : ''}
          <section class="panel"><h2><i>3</i>When</h2>
            <div class="seg"><button type="button" data-when="now">Send now</button><button type="button" data-when="once">Once</button><button type="button" data-when="dates">Several dates</button><button type="button" data-when="repeat">Repeat</button></div>
            <div id="whenbox"></div>
          </section>
        </div>
        <aside class="review">
          <div class="phone"><p class="fine">Preview</p><div class="bubble" dir="auto" id="preview" style="white-space:pre-wrap"></div></div>
          <dl class="cost"><div><dt>People</dt><dd id="c-people">0</dd></div><div><dt>Credits each</dt><dd id="c-each">1</dd></div><div class="total"><dt>Total credits</dt><dd id="c-total">0</dd></div><div><dt id="c-afterlabel">Left after sending</dt><dd id="c-after">${num(credits())}</dd></div></dl>
          <p class="fine" id="c-note"></p>
          <button class="btn wide big" type="submit" id="go">Send</button>
          <button class="btn-line wide" type="button" id="savedraft">Save as draft</button>
        </aside></form>`);

      let people = 0, counting = false, stopped = 0, timer, ticket = 0, uploading = false;
      const house = me.account.house;
      const shown = () => { const body = tidy(draft.body); return house ? branded(body, draft.brand || 'header') : me.account.own_number && draft.noheader ? body : body ? `${me.account.org}: ${body}` : me.account.org; };
      const each = () => measure(shown()).parts + (draft.image ? me.pricing.mms : 0);
      const data = () => ({ groups: [...draft.groups], numbers: [...draft.numbers.keys()], body: draft.body, image_url: draft.image, brand: draft.noheader && !house ? 'noheader' : draft.brand });
      // Everything that depends on the text is worked out right here, on every keystroke.
      function paint() {
        if (n !== seq) return;
        const text = shown(), m = measure(text), e = each(), total = people * e, have = credits();
        const room = m.parts * m.per - m.length;
        $('#m-left').innerHTML = `<b>${num(m.length)}</b> characters${m.unicode ? ' (Hebrew or emoji)' : ''}`;
        $('#m-right').innerHTML = `<b>${plural(e, 'credit')}</b> per person${people && !counting ? ` · <b>${num(total)}</b> total` : ''} · ${num(room)} left`;
        $('#m-bar').style.width = `${Math.min(100, ((m.length - (m.parts - 1) * m.per) / m.per) * 100)}%`;
        $('#m-rule').textContent = `${m.per} characters per credit${m.unicode ? ' because of the Hebrew or emoji' : ''}. ${house ? 'Any header and footer you choose count too.' : me.account.own_number && draft.noheader ? '' : `“${me.account.org}: ” is added at the start and counts.`}${draft.image ? ` The picture adds ${plural(me.pricing.mms, 'credit')}.` : ''}`;
        $('#preview').textContent = house && !draft.brand ? 'Choose the branding under your message.' : text;
        if (house) { brandSamples(app, tidy(draft.body), draft.image); }
        if (draft.image && (!house || draft.brand)) { const img = new Image(); img.src = draft.image; img.alt = 'Your picture'; $('#preview').prepend(img); }
        $('#c-people').textContent = counting ? '…' : num(people);
        $('#c-each').textContent = num(e);
        $('#c-total').textContent = counting ? '…' : num(total);
        const short = total - have, payg = me.account.payg && me.pricing.payg_enabled;
        const charge = Math.max(me.account.reload, me.pricing.min, short * me.pricing.rate);
        $('#c-afterlabel').textContent = short > 0 ? (payg ? 'Card charged first' : 'Credits missing') : 'Left after sending';
        $('#c-after').textContent = counting ? '…' : short > 0 ? (payg ? money(charge) : num(short)) : num(have - total);
        $('#c-after').className = short > 0 && !payg ? 'warn' : '';
        $('#c-note').innerHTML = (stopped ? `${plural(stopped, 'number has', 'numbers have')} unsubscribed and will be skipped. ` : '') + (short > 0 && !payg && !counting ? '<a href="#billing?short=1">Get more credits</a>' : '');
        $('#go').textContent = `${draft.mode === 'now' ? 'Send' : 'Schedule'}${people && !counting ? ` to ${plural(people, 'person', 'people')}` : ''}`;
        $('#go').disabled = uploading;
        app.querySelectorAll('[data-to]').forEach((b) => b.classList.toggle('on', b.dataset.to === tab()));
        app.querySelectorAll('[data-pane]').forEach((b) => { b.hidden = b.dataset.pane !== tab(); });
        app.querySelectorAll('[data-when]').forEach((b) => b.classList.toggle('on', b.dataset.when === draft.mode));
        $('#consentline').hidden = !draft.numbers.size;
      }
      // The fields under "When" for the choice made.
      function whenFields() {
        const box = $('#whenbox'), timeField = (label) => `<label for="w-time">${label}</label><input id="w-time" data-k="time" type="time" value="${esc(draft.time)}" />`;
        box.hidden = draft.mode === 'now';
        const dateButton = (which, value, empty) => `<button type="button" class="datebtn" data-pick="${which}">${icon('history')}<span>${value || empty}</span></button>`;
        box.innerHTML = draft.mode === 'once' ? `<label>Date and time, ${esc(zoneName())}</label>${dateButton('once', draft.when && `${window.ESCal.label(draft.when.split('T')[0])}, ${clockText(draft.when.split('T')[1])}`, 'Choose date and time')}`
          : draft.mode === 'dates' ? `<label class="check"><input type="checkbox" data-k="same"${draft.same ? ' checked' : ''} /><span>Same time on all dates</span></label>
            ${draft.same ? timeField(`Time, ${esc(zoneName())}`) : `<p class="fine">Times are ${esc(zoneName())}.</p>`}
            <div class="dates">${draft.dates.map((x, i) => `<div class="daterow">${dateButton(i, x.d && `${window.ESCal.label(x.d)}${draft.same || !x.t ? '' : `, ${clockText(x.t)}`}`, draft.same ? 'Choose a date' : 'Choose date and time')}${draft.dates.length > 1 ? `<button type="button" class="btn-ghost sm" data-drop="${i}" aria-label="Remove date ${i + 1}">×</button>` : ''}</div>`).join('')}</div>
            <button type="button" class="btn-line sm" data-adddate>Add a date</button>`
          : draft.mode === 'repeat' ? `<label for="w-freq">How often</label><select id="w-freq" data-k="freq">${[['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly']].map(([v, l]) => `<option value="${v}"${draft.freq === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
            ${draft.freq === 'daily' ? `<label class="check"><input type="checkbox" data-k="skipSat"${draft.skipSat ? ' checked' : ''} /><span>Skip Saturdays</span></label>`
              : draft.freq === 'weekly' ? `<div class="days" role="group" aria-label="Days of the week">${DAYS.map((d, i) => `<label class="pickrow"><input type="checkbox" data-day="${i}"${draft.weekdays.has(i) ? ' checked' : ''} /><span>${d.slice(0, 3)}</span></label>`).join('')}</div>`
              : `<label for="w-md">Day of the month</label><select id="w-md" data-k="monthday">${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}"${draft.monthday === i + 1 ? ' selected' : ''}>${ordinal(i + 1)}</option>`).join('')}</select>${draft.monthday > 28 ? '<p class="fine">In shorter months it goes on the last day.</p>' : ''}`}
            ${timeField(`Time, ${esc(zoneName())}`)}
            <label>Last day</label>${dateButton('until', draft.until && window.ESCal.label(draft.until), 'No last day')}` : '';
      }
      async function pickWhen(which) {
        const min = today();
        if (which === 'until') { const r = await window.ESCal.pick({ value: draft.until, min, zone: zoneName(), clear: true }); if (r) draft.until = r.d; }
        else if (which === 'once') {
          const [d, t] = draft.when.split('T');
          const r = await window.ESCal.pick({ value: d, time: t || '09:00', min, zone: zoneName() });
          if (r) draft.when = `${r.d}T${r.t}`;
        } else {
          const x = draft.dates[which];
          const r = await window.ESCal.pick({ value: x.d, time: draft.same ? null : x.t || draft.time || '09:00', min, zone: zoneName() });
          if (r) { x.d = r.d; if (!draft.same) x.t = r.t; }
        }
        if (n === seq) whenFields();
      }
      $('#whenbox').addEventListener('input', (e) => {
        const el = e.target, k = el.dataset.k;
        if (el.dataset.day !== undefined) { if (el.checked) draft.weekdays.add(Number(el.dataset.day)); else draft.weekdays.delete(Number(el.dataset.day)); }
        else if (k) draft[k] = el.type === 'checkbox' ? el.checked : k === 'monthday' ? Number(el.value) : el.value;
        // Turning "same time" off starts each date with the shared time.
        if (k === 'same' && !draft.same) draft.dates.forEach((x) => { x.t = x.t || draft.time; });
        if (k === 'same' && draft.same) draft.time = draft.time || draft.dates.find((x) => x.t)?.t || '';
        if (k === 'same' || k === 'freq' || k === 'monthday') whenFields();
      });
      $('#whenbox').addEventListener('click', (e) => {
        const drop = e.target.closest('[data-drop]'), button = e.target.closest('[data-pick]');
        if (button) { const w = button.dataset.pick; pickWhen(/^\d+$/.test(w) ? Number(w) : w); return; }
        if (drop) draft.dates.splice(Number(drop.dataset.drop), 1);
        else if (e.target.closest('[data-adddate]') && draft.dates.length < 60) draft.dates.push({ d: '', t: draft.dates.at(-1).t });
        else return;
        whenFields();
      });
      // Who it reaches needs the server (duplicates and unsubscribes), so it is asked only when the choice changes.
      function recount() {
        clearTimeout(timer); const t = ++ticket;
        if (!draft.groups.size && !draft.numbers.size) { people = 0; stopped = 0; counting = false; return paint(); }
        counting = true; paint();
        timer = setTimeout(guard(async () => {
          const d = await call('/compose', data());
          if (t !== ticket || n !== seq) return;
          people = d.recipients; stopped = d.stopped; counting = false; paint();
        }), 200);
      }
      function chips() {
        $('#chips').innerHTML = [...draft.numbers].map(([p, label]) => `<span class="chip">${esc(label || fmt(p))}<button type="button" data-x="${p}" aria-label="Remove ${esc(label || fmt(p))}">×</button></span>`).join('');
        app.querySelectorAll('[data-x]').forEach((b) => { b.onclick = () => { draft.numbers.delete(b.dataset.x); chips(); recount(); }; });
      }
      let found = [];
      const hideSuggest = () => { $('#suggest').hidden = true; found = []; };
      function addNumbers(text) {
        const bad = [];
        let added = 0;
        text.split(/[\n,;]+/).flatMap((x) => (x.replace(/\D/g, '').length > 11 ? x.split(/\s+/) : [x])).map((x) => x.trim()).filter(Boolean).forEach((x) => {
          const p = phone10(x);
          if (p && draft.numbers.size < 1000) { if (!draft.numbers.has(p)) draft.numbers.set(p, ''); added++; } else bad.push(x);
        });
        if (bad.length) toast(`Not a US or Canada number: ${bad.slice(0, 3).join(', ')}${bad.length > 3 ? '…' : ''}`, true);
        $('#num').value = bad.join(', '); hideSuggest(); chips(); if (added) recount();
      }
      const choose = (c) => { draft.numbers.set(c.phone, fullName(c) || ''); $('#num').value = ''; hideSuggest(); chips(); recount(); $('#num').focus(); };
      let searching, asked = 0;
      $('#num').addEventListener('input', () => {
        clearTimeout(searching); const q = $('#num').value.trim(), t = ++asked;
        if (q.length < 2 || !/\p{L}/u.test(q)) return hideSuggest();
        searching = setTimeout(guard(async () => {
          const d = await call(`/contacts?q=${encodeURIComponent(q)}`);
          if (t !== asked || n !== seq) return;
          found = d.contacts.filter((c) => !c.stopped && !draft.numbers.has(c.phone)).slice(0, 6);
          $('#suggest').hidden = !found.length;
          $('#suggest').innerHTML = found.map((c, i) => `<button type="button" data-i="${i}"><span dir="auto">${esc(fullName(c) || 'No name')}</span><small>${fmt(c.phone)}</small></button>`).join('');
          app.querySelectorAll('#suggest button').forEach((b) => { b.onclick = () => choose(found[b.dataset.i]); });
        }), 200);
      });
      $('#num').addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ',') return;
        e.preventDefault();
        if (found.length && /\p{L}/u.test($('#num').value)) choose(found[0]); else addNumbers($('#num').value);
      });
      $('#num').addEventListener('paste', (e) => { const t = e.clipboardData.getData('text'); if (/[\n,;]/.test(t)) { e.preventDefault(); addNumbers(t); } });
      on('[data-import]', 'click', async () => importPhone([...groups]));
      on('#addnum', 'click', async () => addNumbers($('#num').value));
      on('[data-to]', 'click', async (b) => { draft.to = b.dataset.to; paint(); });
      on('[data-when]', 'click', async (b) => { draft.mode = b.dataset.when; whenFields(); paint(); });
      on('input[name=g]', 'change', async (el) => { if (el.checked) draft.groups.add(el.value); else draft.groups.delete(el.value); recount(); });
      $('#body').addEventListener('input', (e) => { draft.body = e.target.value; paint(); });
      $('#useheader')?.addEventListener('change', (e) => { draft.noheader = !e.target.checked; paint(); });
      on('input[name=brand]', 'change', async (el) => { draft.brand = el.value; paint(); });
      $('#consent').addEventListener('change', (e) => { draft.consent = e.target.checked; });
      on('#pic', 'change', async (el) => {
        if (!el.files[0]) return;
        const f = new FormData(); f.append('file', el.files[0]);
        uploading = true; $('#picname').textContent = 'Uploading…'; paint();
        try { draft.image = (await call('/upload', f)).url; draft.imageName = el.files[0].name; }
        finally { uploading = false; if (n === seq) { $('#picname').textContent = draft.image ? draft.imageName : 'Add a picture'; $('#nopic').hidden = !draft.image; el.value = ''; paint(); } }
      });
      on('#nopic', 'click', async () => { draft.image = ''; draft.imageName = ''; $('#picname').textContent = 'Add a picture'; $('#nopic').hidden = true; paint(); });
      on('#savedraft', 'click', async () => {
        if (!tidy(draft.body) && !draft.image) throw new Error('Write a message or add a picture first.');
        await call('/saved/save', { id: draft.id, ...data() });
        draft = blank(); toast('Draft saved.'); location.hash = 'messages?tab=drafts';
      });
      on('#compose', 'submit', async () => {
        if ($('#num').value.trim()) throw new Error('Press Add for the number you typed, or clear it.');
        if (!tidy(draft.body) && !draft.image) throw new Error('Write a message or add a picture.');
        if (house && !draft.brand) throw new Error('Choose the branding for this message.');
        const when = timing();
        if (draft.numbers.size && !draft.consent) throw new Error('Please tick that the people you typed in agreed to get your texts.');
        const d = data(), c = await call('/compose', d);
        if (!c.recipients) throw new Error('Choose a group with people in it, or add a number.');
        const each = `<b>${plural(c.recipients, 'person', 'people')}</b> × ${plural(c.each, 'credit')} = <b>${plural(c.total, 'credit')}</b>`;
        const list = when.send_ats;
        const detail = when.repeat ? `${each} each time<br>${esc(ruleText(when.repeat))}${draft.until ? `, until ${window.ESCal.label(draft.until)}` : ''}`
          : list ? `${each} each time<br>${list.slice(0, 8).map(date).join('<br>')}${list.length > 8 ? `<br>and ${list.length - 8} more` : ''}${list.length > 1 ? `<br><b>${plural(c.total * list.length, 'credit')}</b> for all ${list.length}` : ''}`
          : `${each}${when.send_at ? `<br>${date(when.send_at)}` : ''}`;
        const later = draft.mode !== 'now';
        const ok = await confirmBox(later ? 'Schedule this message?' : 'Send this message?', `${detail}<br><span class="bubble sample" dir="auto">${esc(shown())}${draft.image ? ' (with your picture)' : ''}</span>`, later ? 'Schedule' : 'Send now');
        if (!ok) return;
        const made = await call('/broadcasts/create', { ...d, consent: draft.consent, ...when });
        if (draft.id) await call('/saved/delete', { id: draft.id });
        draft = blank(); toast(!later ? 'On its way.' : when.repeat ? `Scheduled. First one: ${date(made.send_at)}.` : made.count > 1 ? `${made.count} messages scheduled.` : 'Scheduled.'); location.hash = later ? 'messages?tab=scheduled' : 'messages';
      });
      whenFields();
      chips(); recount();
    },

    async groups() {
      const n = seq, [{ groups }, pub] = await Promise.all([call('/groups'), api('/public')]);
      if (n !== seq) return;
      const number = pub.number ? fmt(pub.number) : 'our number';
      frame('groups', `${title('Groups', 'Sort people into lists. A shortcode lets them join by text.', `${groups.length ? exportButton('groups', '', 'Export all') : ''} <button class="btn" id="new">${icon('plus')}New group</button>`)}
        ${groups.length ? `<div class="cards">${groups.map((g) => `<article class="panel card"><h2 dir="auto">${esc(g.name)}</h2><p class="count"><b>${num(g.members)}</b> ${g.members === 1 ? 'person' : 'people'}</p>
          ${g.keyword ? `<p class="join">Text <b>${esc(g.keyword)}</b> to ${number}</p>` : '<p class="join none">No shortcode</p>'}
          <div class="actions"><button class="btn sm" data-send="${g.id}">Send</button><a class="btn-line sm" href="#contacts?group=${g.id}">People</a><button class="btn-line sm" data-edit="${g.id}">Edit</button>${exportButton('groups', g.id, 'Export')}<button class="btn-ghost sm danger" data-del="${g.id}">Delete</button></div></article>`).join('')}</div>`
          : empty('No groups yet', 'Make your first group, then add people or share its shortcode.')}`);
      const edit = async (g) => {
        const saved = await dialog({ title: g ? 'Edit group' : 'New group', ok: g ? 'Save' : 'Create group', submit: (v) => call('/groups/save', { ...v, id: g?.id }),
          body: field('name', 'Group name', 'text', `required maxlength="60" dir="auto" value="${esc(g?.name || '')}"`) +
            field('keyword', 'Shortcode people text to join (optional, letters and numbers)', 'text', `maxlength="20" value="${esc(g?.keyword || '')}" style="text-transform:uppercase"`) +
            field('welcome', 'Extra welcome message (optional)', 'text', `maxlength="120" dir="auto" value="${esc(g?.welcome || '')}"`) });
        if (saved) { toast('Saved.'); route(); }
      };
      wireExports(groups);
      on('#new', 'click', () => edit());
      on('[data-edit]', 'click', (b) => edit(groups.find((g) => g.id === b.dataset.edit)));
      on('[data-send]', 'click', async (b) => { draft.to = 'groups'; draft.groups = new Set([b.dataset.send]); location.hash = 'send'; });
      on('[data-del]', 'click', async (b) => { if (!await confirmBox('Delete this group?', 'The contacts stay, and its shortcode is freed.', 'Delete', true)) return; await call('/groups/delete', { id: b.dataset.del }); toast('Group deleted.'); route(); });
    },

    async contacts(params) {
      const n = seq, group = params.get('group') || '', q = params.get('q') || '', page = Number(params.get('page') || 0);
      const [{ groups }, d] = await Promise.all([call('/groups'), call(`/contacts?group=${encodeURIComponent(group)}&q=${encodeURIComponent(q)}&page=${page}`)]);
      if (n !== seq) return;
      const link = (o) => '#contacts?' + new URLSearchParams({ group, q, page, ...o });
      frame('contacts', `${title('Contacts', plural(d.total, 'contact'), `${d.total ? exportButton('contacts', group) : ''} <button class="btn-line" data-import>Import from a phone</button> <button class="btn" id="new">${icon('plus')}Add contacts</button>`)}
        <form class="toolbar" id="find"><input name="q" type="search" placeholder="Search name or number" value="${esc(q)}" aria-label="Search" /><select name="group" aria-label="Group">${groupOptions(groups, 'All contacts')}</select><button class="btn-line">Search</button></form>
        <div class="selbar" id="selbar" hidden><b id="selcount"></b><button class="btn sm" id="msg">Send message</button><select id="bulk" aria-label="Group to use">${groupOptions(groups, 'Choose a group')}</select><button class="btn-line sm" id="add">Add to group</button><button class="btn-line sm" id="rem">Remove from group</button><button class="btn-ghost sm danger" id="del">Delete</button></div>
        ${d.contacts.length ? `<div class="panel flush">${table(['<input type="checkbox" id="all" aria-label="Select all" />', 'Name', 'Phone', 'Groups'], d.contacts.map((c, i) => `<tr><td><input type="checkbox" class="pick" value="${c.id}" data-i="${i}" aria-label="Select" /></td><td dir="auto">${esc(fullName(c) || '—')}</td><td class="nowrap">${fmt(c.phone)}${c.stopped ? ' <span class="fine">unsubscribed</span>' : ''}</td><td dir="auto">${esc(c.groups || '—')}</td></tr>`), '')}</div>`
          : empty(q || group ? 'Nothing found' : 'No contacts yet', q || group ? 'Try another search.' : 'Import them from your phone, upload a spreadsheet or paste a list of numbers.')}
        <div class="row">${page > 0 ? `<a class="btn-line sm" href="${link({ page: page - 1 })}">Previous</a>` : ''}${(page + 1) * 50 < d.total ? `<a class="btn-line sm" href="${link({ page: page + 1 })}">Next</a>` : ''}</div>`);
      $('#find select').value = group;
      wireExports(groups);
      on('[data-import]', 'click', async () => importPhone([...groups]));
      on('#find', 'submit', async (f) => { location.hash = link({ ...vals(f), page: 0 }).slice(1); });
      const rows = () => [...app.querySelectorAll('.pick:checked')];
      const bar = () => { const l = rows().length; $('#selbar').hidden = !l; $('#selcount').textContent = `${num(l)} selected`; };
      on('.pick', 'change', async () => bar());
      on('#all', 'change', async (el) => { app.querySelectorAll('.pick').forEach((x) => { x.checked = el.checked; }); bar(); });
      const picked = () => rows().map((x) => x.value);
      const move = async (remove) => { if (!$('#bulk').value) throw new Error('Choose a group first.'); await call('/contacts/group', { ids: picked(), group_id: $('#bulk').value, remove }); toast('Done.'); route(); };
      on('#add', 'click', () => move(false)); on('#rem', 'click', () => move(true));
      on('#msg', 'click', async () => {
        const list = rows().map((x) => d.contacts[x.dataset.i]).filter((c) => !c.stopped);
        if (!list.length) throw new Error('Those contacts have unsubscribed.');
        draft.to = 'people'; draft.numbers = new Map(list.map((c) => [c.phone, fullName(c)])); location.hash = 'send';
      });
      on('#del', 'click', async () => { const ids = picked(); if (!await confirmBox(`Delete ${plural(ids.length, 'contact')}?`, 'They are removed from every group.', 'Delete', true)) return; await call('/contacts/delete', { ids }); toast('Deleted.'); route(); });
      on('#new', 'click', async () => {
        let msg = '';
        const done = await dialog({
          title: 'Add contacts', ok: 'Add contacts',
          body: `<label for="file">Upload an Excel file (.xlsx)</label><input id="file" type="file" accept=".xlsx" />
            <label for="paste">Or paste one per line: phone, first name, last name</label><textarea id="paste" name="paste" dir="auto" placeholder="845-555-0100, Moshe, Klein"></textarea>
            <label for="into">Put them in</label><select id="into" name="into">${groupOptions(groups, 'No group')}</select>
            <label class="check"><input type="checkbox" name="consent" required /><span>These people agreed to get text messages from me.</span></label>`,
          submit: async (v, box) => {
            const file = box.querySelector('#file').files[0];
            const list = [...(file ? contactsFrom(await window.ESXlsx.read(file)) : []), ...parseContacts(v.paste)];
            if (!list.length) throw new Error('No phone numbers found.');
            let added = 0, skipped = 0;
            for (let i = 0; i < list.length; i += 2000) {
              const r = await call('/contacts/add', { contacts: list.slice(i, i + 2000), group_id: v.into, consent: true });
              added += r.added; skipped += r.skipped;
            }
            msg = `${num(added)} added${skipped ? `, ${num(skipped)} skipped (not a US or Canada number)` : ''}.`;
          },
        });
        if (done) { toast(msg); route(); }
      });
      if (group && $('#bulk')) $('#bulk').value = group;
    },

    history(params) { location.hash = 'messages'; },

    async chats(params) {
      const n = seq, phone = params.get('phone') || '';
      if (!me.account.chat) { location.hash = 'messages'; return; }
      // The open conversation is read first, so the list no longer counts it as unread.
      const load = async () => { const th = phone ? await call(`/chats/thread?phone=${encodeURIComponent(phone)}`) : null; const { chats: list } = await call('/chats'); me.account.unread = list.filter((c) => c.unread).length; return [{ chats: list }, th]; };
      const badge = () => { const a = app.querySelector('.side a[href="#chats"]'); if (!a) return; a.querySelector('.unread')?.remove(); if (me.account.unread) a.insertAdjacentHTML('beforeend', `<b class="unread">${me.account.unread}</b>`); };
      const [{ chats }, t] = await load();
      if (n !== seq) return;
      const at = (ms) => date(ms);
      // Short in the list: the time for today, otherwise the day.
      const short = (ms) => new Intl.DateTimeFormat('en-US', { timeZone: me.account.tz, ...(Date.now() - ms < 20 * 36e5 ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric' }) }).format(ms);
      const row = (c) => `<a class="chatrow${c.phone === phone ? ' on' : ''}${c.unread ? ' new' : ''}" href="#chats?phone=${encodeURIComponent(c.phone)}" data-find="${esc(`${c.name || ''} ${c.phone} ${fmt(c.phone)}`.toLowerCase())}"><b dir="auto">${esc(c.name || fmt(c.phone))}</b><time>${short(c.at)}</time><span dir="auto">${c.dir === 'out' ? 'You: ' : ''}${esc(c.body || 'Picture')}</span>${c.unread ? `<b class="unread" aria-label="${c.unread} unread">${c.unread}</b>` : ''}</a>`;
      const bubble = (m, i) => `<div class="chatmsg ${m.dir}" data-i="${i}" dir="auto">${(m.image || '').split(' ').filter(Boolean).map(thumb).join('')}${m.body ? `<p>${esc(m.body)}</p>` : ''}<time>${at(m.at)}${m.status === 'failed' ? ' · Not delivered' : m.status === 'queued' || m.status === 'sending' ? ' · Sending' : ''}</time><span class="msgdo"><button type="button" data-copy>Copy</button><button type="button" data-forward>Forward</button></span></div>`;
      const rowsHtml = (list) => list.map(row).join('') || '<p class="fine">No conversations yet.</p>';
      frame('chats', `${title('Chats', '')}<div class="chats${phone ? ' open' : ''}">
        <div class="chatlist"><input type="search" id="findchat" placeholder="Search name or number" aria-label="Search chats" /><div id="chatrows">${rowsHtml(chats)}</div></div>
        <section class="chatpane">${t ? `<header><a class="btn-ghost sm back" href="#chats">Back</a><div><b dir="auto">${esc(t.name || fmt(t.phone))}</b>${t.name ? `<span class="fine">${fmt(t.phone)}</span>` : ''}</div></header>
          <div class="chatlog" id="chatlog">${t.messages.map(bubble).join('')}</div>
          ${t.stopped ? '<p class="fine warn">They texted STOP, so you cannot text them.</p>' : t.reply ? '<form id="chatsend"><textarea id="chattext" rows="2" dir="auto" maxlength="1200" placeholder="Write a message" aria-label="Message" required></textarea><button class="btn">Send</button></form>' : ''}`
          : '<p class="fine pick">Choose a conversation.</p>'}</section></div>`);
      badge();
      const filter = () => { const q = $('#findchat').value.trim().toLowerCase(); app.querySelectorAll('.chatrow').forEach((r) => { r.hidden = !r.dataset.find.includes(q); }); };
      const pictures = () => app.querySelectorAll('.chatlog .thumb').forEach((el) => { el.onclick = (e) => { e.preventDefault(); dialog({ title: 'Picture', ok: 'Close', body: `<img class="full" src="${esc(el.href)}" alt="Picture in this message" />` }); }; });
      const down = () => { const log = $('#chatlog'); if (log) log.scrollTop = log.scrollHeight; };
      // New texts appear by themselves, without disturbing what is being typed.
      let last = JSON.stringify([chats, t]), shown = t ? t.messages : [];
      const refresh = async () => {
        if (document.hidden) return;   // not read while nobody is looking
        const [list, th] = await load();
        if (n !== seq) return;
        badge();
        const now = JSON.stringify([list.chats, th]);
        if (now === last) return;
        last = now; $('#chatrows').innerHTML = rowsHtml(list.chats); filter();
        if (th) { const log = $('#chatlog'), end = log.scrollHeight - log.scrollTop - log.clientHeight < 60; shown = th.messages; log.innerHTML = shown.map(bubble).join(''); pictures(); if (end) down(); }
      };
      const again = () => setTimeout(async () => { if (n !== seq || !document.getElementById('chatrows')) return; try { await refresh(); } catch { /* tried again next time */ } again(); }, shown.some((m) => m.status === 'queued' || m.status === 'sending') ? 1500 : 4000);
      $('#findchat').oninput = filter;
      // What is written appears at once, marked Sending until it has gone.
      const form = $('#chatsend');
      if (form) {
        const box = $('#chattext'), button = form.querySelector('button');
        box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); form.requestSubmit(); } });
        form.onsubmit = async (e) => {
          e.preventDefault();
          const text = box.value.trim();
          if (!text || button.disabled) return;
          button.disabled = true; box.value = '';
          $('#chatlog').insertAdjacentHTML('beforeend', bubble({ dir: 'out', body: text, at: Date.now(), status: 'sending' }, shown.length)); down();
          try { await call('/chats/send', { phone, body: text }); } catch (err) { box.value = text; toast(err.message, true); }
          last = ''; button.disabled = false;
          try { await refresh(); } catch { /* the next check shows it */ }
          down();
        };
      }
      // Copy or forward any message. Forwarding opens a new message with it filled in, to choose who gets it.
      const plain = (m) => { let x = (m.body || '').replace(/\n\n-\nSent with everythingshul\.com\/sms$/, ''); const head = `${me.account.org}: `; if (m.dir === 'out' && x.startsWith(head)) x = x.slice(head.length); return x; };
      const log = $('#chatlog');
      if (log) log.onclick = async (e) => {
        const b = e.target.closest('[data-copy], [data-forward]'), m = b && shown[b.closest('.chatmsg').dataset.i];
        if (!m) return;
        const picture = (m.image || '').split(' ').find(Boolean) || '';
        if (b.hasAttribute('data-copy')) {
          try { await navigator.clipboard.writeText(m.body || picture); toast('Copied.'); } catch { toast('Could not copy.', true); }
        } else {
          draft = blank(); draft.body = plain(m); draft.image = picture; draft.imageName = picture ? 'Same picture' : ''; location.hash = 'send';
        }
      };
      pictures(); down(); again();
    },

    async messages(params) {
      const tab = ['scheduled', 'drafts'].includes(params.get('tab')) ? params.get('tab') : 'sent';
      const n = seq, [{ broadcasts }, { groups }, { saved }] = await Promise.all([call('/broadcasts'), call('/groups'), call('/saved')]);
      if (n !== seq) return;
      const label = { scheduled: 'Scheduled', preparing: 'Starting', sending: 'Sending', sent: 'Sent', failed: 'Failed', canceled: 'Canceled' };
      const to = (b) => {
        let t; try { t = JSON.parse(b.targets); } catch { return ''; }
        const g = (Array.isArray(t) ? t : t.g || []).map((id) => groups.find((x) => x.id === id)?.name || 'a deleted group'), nums = t.n || [];
        return [...g, ...(nums.length > 3 ? [`${num(nums.length)} single numbers`] : nums.map(fmt))].join(', ');
      };
      const used = (b) => (b.status === 'canceled' || (b.status === 'failed' && !b.sent) ? 0 : (b.recipients - (b.failed || 0)) * b.credits_each + (b.fee || 0));
      const waiting = broadcasts.filter((b) => b.status === 'scheduled').sort((x, y) => x.send_at - y.send_at), done = broadcasts.filter((b) => b.status !== 'scheduled');
      const shown = tab === 'scheduled' ? waiting : done;
      const tabs = `<nav class="seg msgtabs" aria-label="Messages">${[['sent', 'Sent', ''], ['scheduled', 'Scheduled', waiting.length], ['drafts', 'Drafts', saved.length]].map(([k, l, c]) => `<a href="#messages?tab=${k}" class="${k === tab ? 'on' : ''}"${k === tab ? ' aria-current="page"' : ''}>${l}${c ? ` (${num(c)})` : ''}</a>`).join('')}</nav>`;
      const drafts = saved.length ? saved.map((d) => `<article class="panel msg"><header><span class="status">Draft</span><time>${date(d.at)}</time></header>
          <p class="text" dir="auto">${esc(d.body)}</p>${thumb(d.image_url)}<p class="fine" dir="auto">${to(d) ? `To ${esc(to(d))}` : 'Nobody chosen yet'}</p>
          <div class="actions"><button class="btn sm" data-open="${d.id}">Open</button><button class="btn-ghost sm danger" data-drop="${d.id}">Delete</button></div></article>`).join('')
        : empty('No drafts', 'Press “Save as draft” while writing to keep a message for later.');
      frame('messages', `${title('Messages', '', `${broadcasts.length ? exportButton('messages') : ''} <button class="btn" id="compose-new">${icon('plus')}New</button>`)}
        ${tabs}${tab === 'drafts' ? drafts : shown.length ? shown.map((b) => `<article class="panel msg"><header><span class="status ${b.status}">${label[b.status] || esc(b.status)}</span><time>${date(b.send_at)}</time></header>
          ${b.form_id ? '<p class="fine">From a form or test</p>' : ''}<p class="text" dir="auto">${esc(b.body)}</p>${thumb(b.image_url)}${b.reply_to ? `<p class="fine">Sent by text from ${fmt(b.reply_to)}${b.fee && used(b) ? `. Includes ${plural(b.fee, 'credit')} for the texts back and forth.` : ''}</p>` : ''}<p class="fine" dir="auto">To ${esc(to(b))}</p>
          <dl><div><dt>${b.status === 'scheduled' ? 'People' : 'Sent'}</dt><dd>${b.status === 'scheduled' ? num(b.recipients) : `${num(b.sent)} of ${num(b.recipients)}`}</dd></div><div><dt>Credits each</dt><dd>${num(b.credits_each)}</dd></div><div><dt>${b.status === 'scheduled' ? 'Will use' : 'Credits used'}</dt><dd>${num(used(b))}</dd></div></dl>
          ${b.failed ? `<p class="fine">${plural(b.failed, 'text')} failed; those credits were returned.</p>` : ''}${b.error ? `<p class="fine warn">${esc(b.error)}</p>` : ''}
          ${b.status === 'scheduled' && b.repeat_rule ? `<p class="fine">Repeats: ${esc(ruleText(JSON.parse(b.repeat_rule)))}</p>` : ''}
          ${b.status === 'scheduled' ? `<div class="actions"><button class="btn-line sm" data-cancel="${b.id}"${b.repeat_rule ? ' data-series' : ''}>${b.repeat_rule ? 'Stop repeating' : 'Cancel this message'}</button></div>`
            : !b.form_id && ['sent', 'failed', 'canceled'].includes(b.status) ? `<div class="actions"><button class="btn-line sm" data-again="${b.id}">Send again</button></div>` : ''}</article>`).join('')
          : tab === 'scheduled' ? empty('Nothing scheduled', 'Messages set for later wait here.') : empty('Nothing sent yet', 'Your messages will show here.')}`);
      on('#compose-new', 'click', async () => { draft = blank(); location.hash = 'send'; });
      on('[data-open]', 'click', async (el) => { const d = saved.find((x) => x.id === el.dataset.open); reuse(d, groups); draft.id = d.id; location.hash = 'send'; });
      on('[data-drop]', 'click', async (el) => { if (!await confirmBox('Delete this draft?', 'It can not be brought back.', 'Delete', true)) return; await call('/saved/delete', { id: el.dataset.drop }); toast('Deleted.'); route(); });
      wireExports(groups);
      app.querySelectorAll('.thumb').forEach((t) => t.addEventListener('click', (e) => {
        e.preventDefault();
        dialog({ title: 'Picture', ok: 'Close', body: `<img class="full" src="${esc(t.href)}" alt="Picture in this message" /><p><a href="${esc(t.href)}" target="_blank" rel="noopener">Open in a new tab</a></p>` });
      }));
      on('[data-again]', 'click', async (el) => { reuse(broadcasts.find((b) => b.id === el.dataset.again), groups); location.hash = 'send'; });
      on('[data-cancel]', 'click', async (el) => {
        const series = 'series' in el.dataset;
        if (!await confirmBox(series ? 'Stop this repeating message?' : 'Cancel this message?', series ? 'No more of these will be sent.' : 'It will not be sent and no credits are used.', series ? 'Stop repeating' : 'Cancel message', true)) return;
        await call('/broadcasts/cancel', { id: el.dataset.cancel }); toast(series ? 'Stopped.' : 'Canceled.'); route();
      });
      if (broadcasts.some((b) => b.status === 'sending' || b.status === 'preparing' || (b.status === 'scheduled' && b.send_at <= Date.now()))) setTimeout(() => { if (n === seq) route(); }, 5000);
    },

    async billing(params) {
      const n = seq, d = await call('/billing');
      if (n !== seq) return;
      const a = me.account, p = me.pricing;
      const plan = (x) => { const mine = a.plan_id === x.id && a.sub_status && a.sub_status !== 'past_due';
        return `<div class="plan${mine ? ' mine' : ''}"><h3>${esc(x.name)}</h3><div class="price">${money(x.price_cents)}${x.type === 'monthly' ? ' <small>a month</small>' : ''}</div><p>${num(x.credits)} credits</p>${x.blurb ? `<p class="fine">${esc(x.blurb)}</p>` : ''}
        ${mine ? '<p class="current">Your plan</p>' : `<button class="btn wide" data-buy="${x.id}">${x.type === 'monthly' ? (a.sub_status ? 'Switch to this' : 'Subscribe') : 'Buy'}</button>`}</div>`; };
      const list = (type) => d.plans.filter((x) => x.type === type);
      // Top-ups open once the monthly credits are used up, or when a message needs more than what is left.
      const topupOpen = (a.sub_status === 'active' || a.sub_status === 'canceling') && (a.monthly === 0 || !!params?.get('short')) && list('monthly').length > 0;
      frame('billing', `${title('Billing', 'Your credits, cards and payments.')}
        ${stats([[num(credits()), 'credits available'], [num(me.counts.used30), 'used in the last 30 days'], [num(a.monthly), 'monthly credits'], ...(a.topup ? [[num(a.topup), 'top-up credits']] : []), [num(a.purchased), 'prepaid credits']])}
        <section class="panel"><h2>Cards on file</h2>${d.cards.length ? d.cards.map((c) => `<div class="cardrow"><div><b>${esc(c.brand)} ending ${esc(c.last4)}</b><small>Expires ${esc(c.exp)}${c.default ? ' · used for charges' : ''}</small></div><div class="actions">${c.default ? '' : `<button class="btn-line sm" data-def="${c.id}">Use for charges</button>`}<button class="btn-ghost sm danger" data-rm="${c.id}">Remove</button></div></div>`).join('') : '<p class="fine">No card saved yet.</p>'}
          <div class="row"><button class="btn-line sm" id="addcard">${icon('plus')}Add a card</button></div><div id="card-box"></div></section>
        ${a.plan ? `<section class="panel"><h2>Monthly plan</h2><p>${esc(a.plan)}, ${money(a.price)} a month. ${a.sub_status === 'canceling' ? `Ends ${date(a.period_end)}.` : `Renews ${date(a.period_end)}.`}</p><div class="row">${a.sub_status === 'canceling' ? '<button class="btn sm" id="resume">Resume plan</button>' : '<button class="btn-ghost sm danger" id="cancel">Cancel plan</button>'}</div></section>` : ''}
        ${topupOpen ? `<section class="panel" id="topups"><h2>Top up this month</h2><p>${a.monthly ? 'Need more than your monthly credits?' : 'Your monthly credits are used up.'} Add any plan's credits <b>one time</b>. This is not a new subscription and does not change your plan.</p>
          <p class="fine">Unused top-up credits roll over to the next month only if your monthly plan is still active then. If the plan ends, they end with it.${a.sub_status === 'canceling' ? ` <b>Your plan ends ${date(a.period_end)}.</b>` : ''} Non-refundable.</p>
          <div class="plans">${list('monthly').map((x) => `<div class="plan"><h3>${esc(x.name)}</h3><div class="price">${money(x.price_cents)} <small>one time</small></div><p>${num(x.credits)} credits</p><button class="btn wide" data-topup="${x.id}">Top up</button></div>`).join('')}</div></section>` : ''}
        ${list('monthly').length ? `<h2>Monthly plans</h2><p class="fine">Charged every month until you cancel. Unused monthly credits do not roll over (top-up credits do, while your plan is active). Switching charges the new plan now and replaces your monthly credits.</p><div class="plans">${list('monthly').map(plan).join('')}</div>` : ''}
        ${list('onetime').length ? `<h2>One-time packages</h2><div class="plans">${list('onetime').map(plan).join('')}</div>` : ''}
        ${testingPlans(d)}
        ${p.payg_enabled ? `<section class="panel"><h2>Pay as you go</h2><p>Add money whenever you like, ${money(p.min)} or more. It becomes credits at ${p.rate}¢ each, and they do not expire.</p>
          <form id="topup"><label for="amount">Amount in dollars</label><div class="addline"><input id="amount" type="number" min="${p.min / 100}" max="5000" step="1" value="${p.min / 100}" required /><button class="btn" type="submit">Add money</button></div><p class="fine" id="gets"></p></form>
          <label class="check"><input type="checkbox" id="auto"${a.payg ? ' checked' : ''} /><span>Automatic top-up: if a message needs more credits than I have, charge my card ${money(Math.max(a.reload, p.min))} (more if the message needs it) and send.</span></label></section>` : ''}
        <section class="panel"><h2>Credit history</h2>${table(['Date', 'What happened', 'Credits'], d.ledger.map((x) => `<tr><td class="nowrap">${date(x.at)}</td><td dir="auto">${esc(x.reason)}</td><td class="${x.delta > 0 ? 'plus' : ''}">${x.delta > 0 ? '+' : ''}${num(x.delta)}</td></tr>`), 'Nothing yet.')}</section>
        <section class="panel"><h2>Payments</h2>${table(['Date', 'For', 'Amount', 'Status'], d.payments.map((x) => `<tr><td class="nowrap">${date(x.created)}</td><td>${esc(x.description)}</td><td>${money(x.amount_cents)}</td><td>${esc(x.status)}</td></tr>`), 'No payments yet.')}</section>`);
      const again = async (msg) => { if (msg) toast(msg); await loadMe(); header(); await views.billing(); };
      on('#addcard', 'click', () => addCard(again));
      on('[data-def]', 'click', async (b) => { await call('/cards/default', { id: b.dataset.def }); await again('Saved.'); });
      on('[data-rm]', 'click', async (b) => { if (!await confirmBox('Remove this card?', 'It will no longer be charged.', 'Remove', true)) return; await call('/cards/remove', { id: b.dataset.rm }); await again('Card removed.'); });
      if (params?.get('testing') && $('#testing')) $('#testing').scrollIntoView();
      if ($('#testcancel')) on('#testcancel', 'click', async () => { if (!await confirmBox('Cancel your testing plan?', 'It works until the paid month ends. There are no refunds.', 'Cancel plan', true)) return; await call('/testing/cancel', {}); await again('Your testing plan will not renew.'); });
      if ($('#testresume')) on('#testresume', 'click', async () => { await call('/testing/resume', {}); await again('Your testing plan will renew.'); });
      const finish = async (r) => {
        if (r.client_secret) {
          const stripe = await stripeJs((await call('/cards/setup', {})).pk);
          const res = await stripe.handleNextAction({ clientSecret: r.client_secret });
          if (res.error) throw new Error(res.error.message);
          r = await call('/buy/confirm', { payment_id: r.payment_id });
        }
        await again(r.paid ? 'Thank you. It is ready.' : 'Your payment is processing.');
      };
      on('[data-buy]', 'click', async (b) => {
        const x = d.plans.find((y) => y.id === b.dataset.buy);
        if (!d.cards.length) throw new Error('Add a card first.');
        const monthly = x.type === 'monthly' || x.type === 'test_monthly';
        if (!await confirmBox(`${monthly ? 'Subscribe to' : 'Buy'} ${esc(x.name)}?`, `Your card is charged <b>${money(x.price_cents)}</b>${monthly ? ' now and every month until you cancel' : ' once'}. Payments are non-refundable.`, `Pay ${money(x.price_cents)}`)) return;
        await finish(await call('/buy', { plan_id: x.id, accept: true }));
      });
      on('[data-topup]', 'click', async (b) => {
        const x = d.plans.find((y) => y.id === b.dataset.topup), card = d.cards.find((c) => c.default);
        if (!card) throw new Error('Add a card first.');
        if (!await confirmBox('Confirm your top-up', `<b>One-time payment of ${money(x.price_cents)}</b> to your ${esc(card.brand)} ending ${esc(card.last4)}, for ${num(x.credits)} credits.<br><br>This is a top-up, not a new subscription. Unused top-up credits roll over only if your monthly plan is still active the next month.${a.sub_status === 'canceling' ? ` <b>Your plan ends ${date(a.period_end)}, and these credits end with it.</b>` : ''}<br><br>Non-refundable.`, `Pay ${money(x.price_cents)}`)) return;
        await finish(await call('/buy', { plan_id: x.id, topup: true, accept: true }));
      });
      on('#cancel', 'click', async () => { if (!await confirmBox('Cancel your plan?', 'It stays active until the end of the paid month. There are no refunds.', 'Cancel plan', true)) return; await call('/plan/cancel', {}); await again('Your plan will not renew.'); });
      on('#resume', 'click', async () => { await call('/plan/resume', {}); await again('Your plan will renew.'); });
      const gets = () => { const v = Math.round(Number($('#amount').value) * 100); $('#gets').textContent = v >= p.min ? `${num(Math.floor(v / p.rate))} credits` : `The smallest amount is ${money(p.min)}.`; };
      if ($('#amount')) { gets(); $('#amount').addEventListener('input', gets); }
      on('#topup', 'submit', async () => {
        if (!d.cards.length) throw new Error('Add a card first.');
        const cents = Math.round(Number($('#amount').value) * 100);
        if (!await confirmBox('Add money?', `Your card is charged <b>${money(cents)}</b> once for ${num(Math.floor(cents / p.rate))} credits. Payments are non-refundable.`, `Pay ${money(cents)}`)) return;
        await finish(await call('/topup', { amount_cents: cents, accept: true }));
      });
      on('#auto', 'change', async (el) => {
        const on_ = el.checked, cents = Math.max(p.min, Math.round(Number($('#amount').value) * 100) || 0);
        el.checked = !on_;
        if (on_ && !await confirmBox('Turn on automatic top-up?', `When a message needs more credits than you have, your card is charged <b>${money(cents)}</b> (more if the message needs it). This includes messages sent by text from your trusted numbers. Charges are non-refundable.`, 'Turn on')) return;
        await call('/payg', { on: on_, amount_cents: cents, accept: true }); await again('Saved.');
      });
    },

    async forms(params) {
      const n = seq, open = params.get('id');
      if (open) {
        const d = await call(`/forms/results?id=${encodeURIComponent(open)}`);
        if (n !== seq) return;
        const label = { open: 'Still answering', done: 'Finished', stopped: 'Not finished' };
        const head = ['When', 'Who', ...d.form.questions.map(esc), 'Status'];
        frame('forms', `${title(esc(d.form.name), `${plural(d.runs.length, 'person', 'people')}`, `<a class="btn-line" href="#forms">Back</a>${d.runs.length ? '<button class="btn" id="xlsx">Download Excel</button>' : ''}`)}
          <div class="panel flush">${table(head, d.runs.map((r) => `<tr><td class="nowrap">${date(r.started)}</td><td dir="auto">${esc(r.name || '')}<br><span class="nowrap">${fmt(r.phone)}</span></td>${d.form.questions.map((q, i) => `<td dir="auto">${esc(r.answers[i] ?? '')}</td>`).join('')}<td>${label[r.status]}</td></tr>`), 'Nobody has answered yet.')}</div>`);
        if ($('#xlsx')) on('#xlsx', 'click', async () => {
          const rows = [['When', 'Name', 'Phone', ...d.form.questions, 'Status'], ...d.runs.map((r) => [date(r.started), r.name, fmt(r.phone), ...d.form.questions.map((q, i) => r.answers[i]), label[r.status]])];
          window.ESXlsx.save(rows, d.form.name);
        });
        return;
      }
      const [{ forms }, { groups }] = await Promise.all([call('/forms'), call('/groups')]);
      if (n !== seq) return;
      const own = me.account.own_number;
      const upgrade = own ? '' : `<section class="panel upgrade"><h2>Forms need your own number</h2><p>Forms do not work on our shared number. Upgrade to a number of your own for <b>${price()} a month</b>. You can write your forms now and send them once the number is set up.</p>
        ${me.account.num_agreed ? '<p class="fine">We have your request and will set it up. We will be in touch by email.</p>' : '<div class="row"><button class="btn" id="getnumber">Get your own number</button></div>'}</section>`;
      frame('forms', `${title('Forms', 'Ask questions by text, one at a time, and collect the answers.', `<button class="btn" id="new">${icon('plus')}New form</button>`)}
        ${upgrade}
        <p class="fine">Every text in a form uses credits: each question you send and each answer that comes back. Do not ask for health, card, bank or Social Security information: this service is not HIPAA compliant.</p>
        ${forms.length ? `<div class="cards">${forms.map((f) => `<article class="panel card"><h2 dir="auto">${esc(f.name)}</h2><p class="count"><b>${num(f.answered)}</b> answered · ${plural(f.questions.length, 'question')}</p>
          <p class="join${f.keyword && own ? '' : ' none'}">${f.keyword ? (own ? `Text <b>${esc(f.keyword)}</b> to ${fmt(own)}` : `Keyword <b>${esc(f.keyword)}</b> works once you have your own number`) : 'No keyword'}</p>
          <div class="actions"><button class="btn sm" data-sendform="${f.id}"${own ? '' : ' disabled'}>Send</button><a class="btn-line sm" href="#forms?id=${f.id}">Answers</a><button class="btn-line sm" data-edit="${f.id}">Edit</button><button class="btn-ghost sm danger" data-del="${f.id}">Delete</button></div></article>`).join('')}</div>`
          : empty('No forms yet', 'For example: RSVPs, kiddush sponsorship requests or a registration.')}`);
      const edit = async (f) => { if (await formEditor(f)) { toast('Saved.'); route(); } };
      on('#new', 'click', () => edit());
      on('#getnumber', 'click', askNumber);
      on('[data-edit]', 'click', (b) => edit(forms.find((f) => f.id === b.dataset.edit)));
      on('[data-del]', 'click', async (b) => { if (!await confirmBox('Delete this form?', 'Its answers are deleted too.', 'Delete', true)) return; await call('/forms/delete', { id: b.dataset.del }); toast('Deleted.'); route(); });
      on('[data-sendform]', 'click', (b) => sendDialog(forms.find((x) => x.id === b.dataset.sendform), groups));
    },

    async tests(params) {
      const n = seq, open = params.get('id');
      if (!me.testing.on) {
        frame('tests', `${title('Tests', 'Give tests by text and mark them here.')}<section class="panel soon"><h2>Coming soon</h2><p>Testing by text is not available yet.</p></section>`);
        return;
      }
      if (open) {
        const d = await call(`/forms/results?id=${encodeURIComponent(open)}`);
        if (n !== seq) return;
        const done = d.runs.filter((r) => r.status === 'done');
        const who = (r) => esc(r.name || fmt(r.phone));
        const answers = (r) => `<details><summary>Answers</summary><ol class="answers">${d.form.questions.map((q, i) => `<li><b dir="auto">${esc(q)}</b><span dir="auto">${esc(r.answers[i] ?? '')}</span></li>`).join('')}</ol></details>`;
        const buttons = (r) => `<div class="actions">${r.status === 'done' ? `<button class="btn sm" data-mark="${r.id}">${r.mark ? 'Change mark' : 'Mark'}</button>` : ''}<button class="btn-line sm" data-pdf="${r.id}">PDF</button><button class="btn-line sm" data-xlsx="${r.id}">Excel</button><button class="btn-ghost sm danger" data-rm="${r.id}">Delete</button></div>`;
        const body = !d.runs.length ? empty('No students yet', 'They show up here when you send the test or they text its keyword.')
          : layout() === 'list' ? `<div class="panel flush tests">${table(['Student', 'Phone', 'Group', 'Date', 'Status', 'Mark', ''], d.runs.map((r) => `<tr><td dir="auto"><b>${who(r)}</b>${answers(r)}</td><td class="nowrap">${fmt(r.phone)}</td><td dir="auto">${esc(r.groups || '')}</td><td class="nowrap">${date(r.at)}</td><td>${STATE[r.status]}</td><td class="nowrap"><b>${esc(r.mark || '')}</b></td><td>${buttons(r)}</td></tr>`), '')}</div>`
          : d.runs.map((r) => `<article class="panel student"><header><div><h2 dir="auto">${who(r)}</h2><p class="fine">${fmt(r.phone)}${r.groups ? ' · ' + esc(r.groups) : ''} · ${date(r.at)}</p></div><p class="mark">${r.mark ? esc(r.mark) : STATE[r.status]}</p></header>${answers(r)}${buttons(r)}</article>`).join('');
        frame('tests', `${title(esc(d.form.name), `${plural(done.length, 'test')} submitted`, `<a class="btn-line" href="#tests">Back</a>`)}
          <div class="row exports">${d.runs.length ? layoutPick() : ''}${done.length ? '<button class="btn sm" id="allpdf">All to PDF</button><button class="btn-line sm" id="allxlsx">All to Excel</button>' : ''}</div>${body}`);
        const find = (id) => d.runs.find((r) => r.id === id);
        layoutWire();
        if (done.length) {
          on('#allpdf', 'click', async () => printTests(d.form, done));
          on('#allxlsx', 'click', async () => window.ESXlsx.save(sheetRows(d.form, done), `${d.form.name} - all`));
        }
        on('[data-pdf]', 'click', async (b) => printTests(d.form, [find(b.dataset.pdf)]));
        on('[data-xlsx]', 'click', async (b) => { const r = find(b.dataset.xlsx); window.ESXlsx.save(oneSheet(d.form, r), `${d.form.name} - ${r.name || fmt(r.phone)}`); });
        on('[data-mark]', 'click', async (b) => { if (await markDialog(d.form, find(b.dataset.mark))) { await loadMe(); route(); } });
        on('[data-rm]', 'click', async (b) => { if (!await confirmBox('Delete this student’s test?', 'Their answers and mark are deleted. The test can then be sent to them again.', 'Delete', true)) return; await call('/forms/run-delete', { run_id: b.dataset.rm }); toast('Deleted.'); route(); });
        return;
      }
      const [{ forms: tests }, { groups }] = await Promise.all([call('/forms?kind=test'), call('/groups')]);
      if (n !== seq) return;
      const own = me.account.own_number, left = testingLeft();
      const status = (f) => (f.closes && f.closes <= Date.now() ? 'Ended' : f.opens && f.opens > Date.now() ? 'Not open yet' : 'Open');
      const how = (f) => (f.keyword ? (own ? `Text <b>${esc(f.keyword)}</b> to ${fmt(own)}` : `Keyword <b>${esc(f.keyword)}</b>`) : '—');
      const buttons = (f) => `<div class="actions"><button class="btn sm" data-sendform="${f.id}"${own && status(f) !== 'Ended' ? '' : ' disabled'}>Send</button><a class="btn-line sm" href="#tests?id=${f.id}">Results</a><button class="btn-line sm" data-edit="${f.id}">Edit</button><button class="btn-ghost sm danger" data-del="${f.id}">Delete</button></div>`;
      const body = !tests.length ? empty('No tests yet', 'Write the questions, then send the test or give students its keyword.')
        : layout() === 'list' ? `<div class="panel flush tests">${table(['Test', 'Status', 'Starts', 'Ends', 'Keyword', 'Submitted', 'To mark', ''], tests.map((f) => `<tr><td dir="auto"><b>${esc(f.name)}</b><br><span class="fine">${plural(f.questions.length, 'question')}</span></td><td>${status(f)}</td><td class="nowrap">${stamp(f.opens)}</td><td class="nowrap">${stamp(f.closes)}</td><td>${how(f)}</td><td>${num(f.answered)}</td><td>${num(f.unmarked)}</td><td>${buttons(f)}</td></tr>`), '')}</div>`
        : `<div class="cards">${tests.map((f) => `<article class="panel card"><h2 dir="auto">${esc(f.name)}</h2><p class="count"><b>${num(f.answered)}</b> submitted · ${plural(f.questions.length, 'question')}${f.unmarked ? ` · ${num(f.unmarked)} to mark` : ''}</p>
            <p class="fine">${status(f)}${f.opens ? ` · starts ${date(f.opens)}` : ''}${f.closes ? ` · ends ${date(f.closes)}` : ''}</p><p class="join${f.keyword && own ? '' : ' none'}">${f.keyword ? how(f) : 'No keyword'}</p>${buttons(f)}</article>`).join('')}</div>`;
      frame('tests', `${title('Tests', 'Students answer by text. You mark them here.', `<button class="btn" id="new">${icon('plus')}New test</button>`)}
        ${own ? '' : upgradeBox('Tests')}
        <section class="panel"><h2>Testing plan</h2><p>${left || 'Testing is a paid feature. Choose a plan before your students start.'}</p><div class="row"><a class="btn-line sm" href="#billing?testing=1">${left ? 'Plans' : 'See plans'}</a></div></section>
        <p class="fine">Every text in a test uses credits. Do not collect health or other sensitive information. For students under 18 you need their parents’ permission.</p>
        ${tests.length ? layoutPick() : ''}${body}`);
      layoutWire();
      if ($('#getnumber')) on('#getnumber', 'click', askNumber);
      on('#new', 'click', async () => { if (await formEditor(null, 'test')) { toast('Saved.'); route(); } });
      on('[data-edit]', 'click', async (b) => { if (await formEditor(tests.find((f) => f.id === b.dataset.edit))) { toast('Saved.'); route(); } });
      on('[data-del]', 'click', async (b) => { if (!await confirmBox('Delete this test?', 'All students’ answers and marks are deleted too.', 'Delete', true)) return; await call('/forms/delete', { id: b.dataset.del }); toast('Deleted.'); route(); });
      on('[data-sendform]', 'click', (b) => sendDialog(tests.find((x) => x.id === b.dataset.sendform), groups));
    },

    async account() {
      const a = me.account;
      frame('account', `${title('Account', esc(a.email))}<section class="panel narrow"><form id="pf">${field('name', 'Your name', 'text', `required value="${esc(a.name)}"`)}${field('org', 'Organization name (shown on every text)', 'text', `required maxlength="40" dir="auto" value="${esc(a.org)}"`)}<div class="row"><button class="btn" type="submit">Save</button></div></form></section>
        <section class="panel narrow"><h2>Time zone</h2><p>Scheduled and repeating messages go by this time zone. Messages already scheduled keep their times.</p>
          <form id="zone"><label for="tz">Time zone</label><select id="tz" name="tz">${ZONES.map(([z, l]) => `<option value="${z}"${z === a.tz ? ' selected' : ''}>${l}</option>`).join('')}</select><div class="row"><button class="btn" type="submit">Save</button></div></form></section>
        <section class="panel narrow"><h2>Send by text</h2><p>Up to 3 trusted numbers can send by texting your message${me.number ? ` to <b>${fmt(me.number)}</b>` : ' to our number'}. We reply with the cost, and it goes out after you reply SEND.</p>
          <p class="fine">Nothing is charged unless it is sent. A sent one also uses credits for the texts back and forth.</p>
          ${me.trusted.map((t) => `<div class="cardrow"><div><b>${fmt(t.phone)}</b><small>${esc(t.name || '')}</small></div><button class="btn-ghost sm danger" data-untrust="${t.phone}">Remove</button></div>`).join('')}
          ${me.trusted.length < 3 ? `<form id="trust">${field('tphone', 'Mobile number', 'tel', 'required')}${field('tname', 'Whose it is (optional)', 'text', 'maxlength="40" dir="auto"')}<div class="row"><button class="btn-line" type="submit">${icon('plus')}Add trusted number</button></div></form>` : ''}
          <label class="check"><input type="checkbox" id="smstopup"${a.sms_topup ? ' checked' : ''} /><span>Let my trusted numbers top up by texting TOPUP. It charges the card on file, after they reply with the amount and the card's last four digits.</span></label></section>
        <section class="panel narrow" id="own-number"><h2>Your own number</h2>${a.own_number
          ? `<p><b>${fmt(a.own_number)}</b> is yours, ${price()} a month. ${a.num_status === 'canceling' ? `It ends ${date(a.num_until)}.` : a.num_status === 'past_due' ? '<b>We could not charge your card.</b> <a href="#billing">Update it</a>.' : `Renews ${date(a.num_until)}.`}</p><div class="row">${a.num_status === 'canceling' ? '<button class="btn sm" id="numresume">Keep my number</button>' : '<button class="btn-ghost sm danger" id="numcancel">Cancel my number</button>'}</div>`
          : `<p>Send from a number that is only yours, for <b>${price()} a month</b>. It also turns on <a href="#forms">forms</a>. ${a.num_agreed ? 'We have your request and will set it up.' : ''}</p><div class="row"><button class="btn" id="getnumber">Request your own number</button></div>`}</section>
        <p><a href="../terms.html">Terms</a> · <a href="../privacy.html">Privacy</a></p>`);
      on('#getnumber', 'click', askNumber);
      on('#numcancel', 'click', async () => { if (!await confirmBox('Cancel your number?', 'It works until the paid month ends. After that your messages go from our shared number and forms stop. There are no refunds.', 'Cancel number', true)) return; await call('/number/cancel', {}); await loadMe(); route(); });
      on('#numresume', 'click', async () => { await call('/number/resume', {}); await loadMe(); route(); });
      const again = async (msg) => { toast(msg); await loadMe(); await views.account(); };
      on('#zone', 'submit', async (f) => { await call('/timezone', vals(f)); await again('Time zone saved.'); });
      on('#smstopup', 'change', async (el) => { await call('/sms-topup', { on: el.checked }); await loadMe(); toast('Saved.'); });
      on('#trust', 'submit', async (f) => { const v = vals(f); await call('/trusted/add', { phone: v.tphone, name: v.tname }); await again('Added.'); });
      on('[data-untrust]', 'click', async (b) => { if (!await confirmBox('Remove this number?', 'It can no longer send by text.', 'Remove', true)) return; await call('/trusted/remove', { phone: b.dataset.untrust }); await again('Removed.'); });
      on('#pf', 'submit', async (f) => { await call('/profile', vals(f)); await loadMe(); toast('Saved.'); });
    },
  };

  let stripeLoad;
  async function stripeJs(pk) {
    stripeLoad ||= new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://js.stripe.com/v3/'; s.onload = ok; s.onerror = () => { stripeLoad = null; no(new Error('Could not load the card form.')); }; document.head.appendChild(s); });
    await stripeLoad;
    return window.Stripe(pk);
  }
  async function addCard(done) {
    const d = await call('/cards/setup', {});
    const stripe = await stripeJs(d.pk);
    const elements = stripe.elements({ clientSecret: d.client_secret, appearance: { theme: 'night', variables: { colorPrimary: '#25a9ea', colorBackground: '#0d1526' } } });
    const box = document.getElementById('card-box');
    box.innerHTML = '<form class="narrow"><div id="pe"></div><button class="btn" type="submit">Save card</button></form>';
    elements.create('payment').mount('#pe');
    on('#card-box form', 'submit', async () => {
      const r = await stripe.confirmSetup({ elements, redirect: 'if_required', confirmParams: { return_url: location.origin + location.pathname + '#billing' } });
      if (r.error) throw new Error(r.error.message);
      await done('Card saved.');
    });
  }

  // Pasted lines: finds the phone column by its content, and first/last by the header if there is one.
  function parseContacts(text) {
    const rows = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
      else if (c === '"' && !cell) quoted = true;
      else if (c === ',' || c === '\t' || c === ';') { row.push(cell.trim()); cell = ''; }
      else if (c === '\n' || c === '\r') { row.push(cell.trim()); if (row.some(Boolean)) rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
    return contactsFrom(rows);
  }
  // Rows from a spreadsheet or pasted lines.
  function contactsFrom(all) {
    const rows = [...all];
    const isPhone = (v) => /^[+\d\s().-]{10,}$/.test(v) && v.replace(/\D/g, '').length >= 10;
    let fi = -1, li = -1;
    if (rows[0] && !rows[0].some(isPhone)) { const h = rows.shift().map((x) => x.toLowerCase()); fi = h.findIndex((x) => /first|^name$|full name/.test(x)); li = h.findIndex((x) => /last|surname/.test(x)); }
    return rows.map((r) => {
      const pi = r.findIndex(isPhone);
      if (pi < 0) return null;
      const rest = r.filter((v, i) => i !== pi && v && !v.includes('@') && !/^\d+$/.test(v));
      return { phone: r[pi], first: fi >= 0 ? r[fi] || '' : rest[0] || '', last: li >= 0 ? r[li] || '' : fi >= 0 ? '' : rest[1] || '' };
    }).filter(Boolean);
  }

  async function route() {
    const [name, query] = location.hash.slice(1).split('?');
    const raw = new URLSearchParams(location.hash.slice(1));
    const n = ++seq;
    document.querySelectorAll('dialog').forEach((d) => d.close());
    try {
      if (raw.get('verify')) { await call('/auth/verify', { token: raw.get('verify') }); toast('Email confirmed.'); location.hash = token ? 'messages' : 'login'; return; }
      if (raw.get('reset')) return authView('reset', raw);
      if (!token && name === 'account') wanted = 'account';
      if (!token) return authView(['signup', 'login', 'forgot'].includes(name) ? name : 'login', raw);
      const fresh = await call('/me');
      if (n !== seq) return;
      me = fresh; window.ES.zone = me.account.tz; header();
      await (views[name] || views.messages)(new URLSearchParams(query || ''));
    } catch (e) {
      if (token || !location.hash.startsWith('#login')) app.innerHTML = `<div class="note bad">${esc(e.message)}</div>`;
    }
  }
  window.addEventListener('hashchange', () => { window.scrollTo(0, 0); route(); });
  route();
})();
