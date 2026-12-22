(() => {
  const { esc, money, num, date, api, toast } = window.ES;
  const app = document.getElementById('app'), nav = document.getElementById('nav');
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

  /* ---------- signed out ---------- */
  function authView(view, params) {
    nav.innerHTML = view === 'login' ? '<a class="btn-line" href="#signup">Create account</a>' : '<a class="btn-line" href="#login">Sign in</a>';
    const views = {
      signup: ['Create your account', field('name', 'Your name', 'text', 'required autocomplete="name"') + field('org', 'Organization or business name (shown on every text)', 'text', 'required maxlength="40" autocomplete="organization"') +
        field('email', 'Email', 'email', 'required autocomplete="email"') + field('phone', 'Phone', 'tel', 'required autocomplete="tel"') + field('password', 'Password', 'password', 'required minlength="8" autocomplete="new-password"') +
        '<label class="check"><input type="checkbox" name="accept" required /><span>I agree to the <a href="../terms.html" target="_blank">terms</a> and <a href="../privacy.html" target="_blank">privacy policy</a>, including that payments are non-refundable.</span></label>', 'Create account'],
      login: ['Sign in', field('email', 'Email', 'email', 'required autocomplete="email"') + field('password', 'Password', 'password', 'required autocomplete="current-password"'), 'Sign in'],
      forgot: ['Reset your password', field('email', 'Email', 'email', 'required'), 'Email me a link'],
      reset: ['Choose a new password', field('email', 'Email', 'email', `required readonly value="${esc(params.get('email') || '')}"`) + field('password', 'New password', 'password', 'required minlength="8" autocomplete="new-password"'), 'Save password'],
    };
    const [title, fields, button] = views[view];
    app.innerHTML = `<div class="narrow"><h1>${title}</h1><form>${fields}<button class="btn" type="submit">${button}</button></form>${view === 'login' ? '<p style="margin-top:18px"><a href="#forgot">Forgot your password?</a></p>' : ''}</div>`;
    on('form', 'submit', async (f) => {
      const v = vals(f);
      if (v.password) v.password = await stretch(v.password, v.email);
      if (view === 'reset') v.token = params.get('reset');
      const d = await call('/auth/' + view, v);
      if (view === 'forgot') return toast('If that email has an account, a link is on its way.');
      setToken(d.token); location.hash = 'send';
    });
  }

  /* ---------- signed in ---------- */
  const TABS = [['send', 'Send'], ['groups', 'Groups'], ['contacts', 'Contacts'], ['history', 'History'], ['billing', 'Billing'], ['account', 'Account']];
  function frame(tab, html) {
    const a = me.account;
    const note = a.status !== 'active' ? '<div class="note bad">Your account is suspended. Please contact us.</div>'
      : !a.verified ? '<div class="note">Confirm your email to start sending. <button class="mini" id="resend">Send the email again</button></div>'
        : a.sub_status === 'past_due' ? '<div class="note bad">We could not charge your card for your monthly plan. Please update it under Billing.</div>' : '';
    app.innerHTML = `<div class="tabs">${TABS.map(([k, l]) => `<a href="#${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</div>${note}${html}`;
    on('#resend', 'click', async () => { await call('/resend', {}); toast('Email sent.'); });
  }
  const stats = (list) => `<div class="stats">${list.map(([v, l]) => `<div class="stat"><b>${v}</b>${l}</div>`).join('')}</div>`;
  const balance = () => { const a = me.account; return stats([[num(a.monthly + a.purchased), 'credits available'], [num(me.counts.sent), 'texts sent'], [num(me.counts.contacts), 'contacts'], ...(a.payg || a.owed ? [[money(a.owed), 'pay-as-you-go balance']] : [])]); };
  const table = (head, rows, empty) => rows.length ? `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>` : `<p>${empty}</p>`;
  const groupOptions = (groups, first) => `<option value="">${first}</option>` + groups.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('');

  const views = {
    async send() {
      const { groups } = await call('/groups');
      frame('send', `${balance()}<h1>Send a message</h1>${groups.length ? '' : '<div class="note">First <a href="#groups">make a group</a> and <a href="#contacts">add contacts</a>.</div>'}
        <form id="compose"><label>To</label>${groups.map((g) => `<label class="check"><input type="checkbox" name="g" value="${g.id}" /><span>${esc(g.name)} (${num(g.members)})</span></label>`).join('')}
        <label for="body">Message</label><textarea id="body" maxlength="1200" required></textarea><p class="fine">Starts with “${esc(me.account.org)}: ”</p>
        <label for="pic">Picture (optional)</label><input id="pic" type="file" accept="image/jpeg,image/png,image/gif" />
        <label for="when">Schedule for later (optional, your local time)</label><input id="when" type="datetime-local" />
        <div class="note" id="count" style="margin-top:18px">Choose a group and write a message.</div><button class="btn" type="submit">Send</button></form>`);
      let image = '', info = null, timer, seq = 0;
      const data = () => ({ groups: [...app.querySelectorAll('input[name=g]:checked')].map((x) => x.value), body: $('#body').value, image_url: image });
      const recount = () => { clearTimeout(timer); info = null; timer = setTimeout(guard(async () => {
        const n = ++seq, d = await call('/compose', data());
        if (n !== seq || !$('#count')) return;
        info = d;
        const have = me.account.monthly + me.account.purchased;
        $('#count').innerHTML = `<b>${num(d.recipients)}</b> people × ${d.each} credit${d.each === 1 ? '' : 's'} = <b>${num(d.total)}</b> credits. You have ${num(have)}.${d.total > have ? (me.account.payg ? ` The other ${num(d.total - have)} will be billed pay as you go (${money((d.total - have) * me.pricing.rate)}).` : ' <a href="#billing">Get more credits</a>.') : ''}<br><span class="fine">${d.length} characters${image ? ', picture message' : `, ${d.parts} text part${d.parts === 1 ? '' : 's'}`}</span>`;
      }), 350); };
      on('#body', 'input', recount); on('input[name=g]', 'change', recount);
      on('#pic', 'change', async (el) => {
        image = '';
        if (el.files[0]) { const f = new FormData(); f.append('file', el.files[0]); toast('Uploading picture…'); image = (await call('/upload', f)).url; toast('Picture added.'); }
        recount();
      });
      on('#compose', 'submit', async () => {
        if ($('#pic').files[0] && !image) throw new Error('The picture is not uploaded yet.');
        const d = data(), when = $('#when').value;
        const c = await call('/compose', d);
        if (!c.recipients) throw new Error('Choose a group that has people in it.');
        if (!confirm(`${when ? 'Schedule' : 'Send'} to ${num(c.recipients)} people for ${num(c.total)} credits?`)) return;
        await call('/broadcasts/create', { ...d, send_at: when ? new Date(when).getTime() : 0 });
        toast(when ? 'Scheduled.' : 'On its way.'); location.hash = 'history';
      });
    },

    async groups(params) {
      const { groups } = await call('/groups');
      const edit = groups.find((g) => g.id === params.get('edit'));
      frame('groups', `<h1>Groups</h1>${table(['Name', 'Shortcode', 'People', ''], groups.map((g) => `<tr><td>${esc(g.name)}</td><td>${esc(g.keyword || '—')}</td><td>${num(g.members)}</td><td><a class="mini" href="#groups?edit=${g.id}">Edit</a> <a class="mini" href="#contacts?group=${g.id}">People</a> <button class="mini" data-del="${g.id}">Delete</button></td></tr>`), 'No groups yet.')}
        <h2>${edit ? 'Edit group' : 'New group'}</h2><form class="narrow" id="gf">${field('name', 'Group name', 'text', `required maxlength="60" value="${esc(edit?.name || '')}"`)}
        ${field('keyword', 'Shortcode people text to join (optional)', 'text', `maxlength="20" value="${esc(edit?.keyword || '')}" style="text-transform:uppercase"`)}
        ${field('welcome', 'Extra welcome message (optional)', 'text', `maxlength="120" value="${esc(edit?.welcome || '')}"`)}
        <button class="btn" type="submit">${edit ? 'Save' : 'Create group'}</button></form>`);
      on('#gf', 'submit', async (f) => { await call('/groups/save', { ...vals(f), id: edit?.id }); toast('Saved.'); if (edit) location.hash = 'groups'; else route(); });
      on('[data-del]', 'click', async (b) => { if (!confirm('Delete this group? The contacts stay, and its shortcode is freed.')) return; await call('/groups/delete', { id: b.dataset.del }); route(); });
    },

    async contacts(params) {
      const group = params.get('group') || '', q = params.get('q') || '', page = Number(params.get('page') || 0);
      const [{ groups }, d] = await Promise.all([call('/groups'), call(`/contacts?group=${encodeURIComponent(group)}&q=${encodeURIComponent(q)}&page=${page}`)]);
      const link = (o) => '#contacts?' + new URLSearchParams({ group, q, page, ...o });
      frame('contacts', `<h1>Contacts</h1><form class="row" id="find"><input name="q" placeholder="Search name or number" value="${esc(q)}" /><select name="group">${groupOptions(groups, 'All contacts')}</select><button class="btn-line">Search</button></form>
        <p>${num(d.total)} contact${d.total === 1 ? '' : 's'}</p>
        ${table(['<input type="checkbox" id="all" aria-label="Select all" />', 'Name', 'Phone', 'Groups'], d.contacts.map((c) => `<tr><td><input type="checkbox" class="pick" value="${c.id}" aria-label="Select" /></td><td>${esc([c.first, c.last].filter(Boolean).join(' ') || '—')}</td><td>${esc(c.phone.replace(/(\d{3})(\d{3})(\d{4})/, '($1) $2-$3'))}${c.stopped ? ' <span class="fine">unsubscribed</span>' : ''}</td><td>${esc(c.groups || '—')}</td></tr>`), 'No contacts here yet.')}
        <div class="row">${page > 0 ? `<a class="btn-line" href="${link({ page: page - 1 })}">Previous</a>` : ''}${(page + 1) * 50 < d.total ? `<a class="btn-line" href="${link({ page: page + 1 })}">Next</a>` : ''}</div>
        ${d.contacts.length ? `<div class="row"><select id="bulk">${groupOptions(groups, 'Choose a group')}</select><button class="btn-line" id="add">Add to group</button><button class="btn-line" id="rem">Remove from group</button><button class="btn-line" id="del">Delete</button></div>` : ''}
        <h2>Add contacts</h2><form id="up"><label for="file">Upload a CSV file (in Excel: Save As, CSV)</label><input id="file" type="file" accept=".csv,.txt" />
        <label for="paste">Or paste one per line: phone, first name, last name</label><textarea id="paste" placeholder="845-555-0100, Moshe, Klein"></textarea>
        <label for="into">Put them in</label><select id="into">${groupOptions(groups, 'No group yet')}</select>
        <label class="check"><input type="checkbox" id="consent" required /><span>These people agreed to get text messages from me.</span></label><button class="btn" type="submit">Add contacts</button></form>`);
      $('#find select').value = group; if ($('#into')) $('#into').value = group;
      on('#find', 'submit', async (f) => { location.hash = link({ ...vals(f), page: 0 }).slice(1); });
      on('#all', 'change', async (el) => app.querySelectorAll('.pick').forEach((x) => { x.checked = el.checked; }));
      const picked = () => { const l = [...app.querySelectorAll('.pick:checked')].map((x) => x.value); if (!l.length) throw new Error('Select contacts first.'); return l; };
      const move = async (remove) => { const ids = picked(); if (!$('#bulk').value) throw new Error('Choose a group.'); await call('/contacts/group', { ids, group_id: $('#bulk').value, remove }); toast('Done.'); route(); };
      on('#add', 'click', () => move(false)); on('#rem', 'click', () => move(true));
      on('#del', 'click', async () => { const ids = picked(); if (!confirm(`Delete ${ids.length} contact(s)?`)) return; await call('/contacts/delete', { ids }); route(); });
      on('#up', 'submit', async () => {
        const file = $('#file').files[0];
        const list = parseContacts((file ? await file.text() : '') + '\n' + $('#paste').value);
        if (!list.length) throw new Error('No phone numbers found.');
        let added = 0, skipped = 0;
        for (let i = 0; i < list.length; i += 2000) {
          const r = await call('/contacts/add', { contacts: list.slice(i, i + 2000), group_id: $('#into').value, consent: $('#consent').checked });
          added += r.added; skipped += r.skipped;
        }
        toast(`${num(added)} added${skipped ? `, ${num(skipped)} skipped (not a US or Canada number)` : ''}.`); route();
      });
    },

    async history() {
      const { broadcasts } = await call('/broadcasts');
      const label = { scheduled: 'Scheduled', preparing: 'Starting', sending: 'Sending', sent: 'Sent', failed: 'Failed', canceled: 'Canceled' };
      frame('history', `<h1>History</h1>${table(['When', 'Message', 'Status', 'Sent'], broadcasts.map((b) => `<tr><td>${date(b.send_at)}</td><td>${esc(b.body)}${b.image_url ? ' <span class="fine">(picture)</span>' : ''}</td><td>${label[b.status] || esc(b.status)}${b.error ? `<br><span class="fine">${esc(b.error)}</span>` : ''}${b.status === 'scheduled' ? `<br><button class="mini" data-cancel="${b.id}">Cancel</button>` : ''}</td><td>${num(b.sent)} of ${num(b.recipients)}${b.failed ? `<br><span class="fine">${num(b.failed)} failed, credits returned</span>` : ''}</td></tr>`), 'Nothing sent yet.')}`);
      on('[data-cancel]', 'click', async (el) => { if (!confirm('Cancel this scheduled message?')) return; await call('/broadcasts/cancel', { id: el.dataset.cancel }); route(); });
      if (broadcasts.some((b) => b.status === 'sending' || b.status === 'preparing' || (b.status === 'scheduled' && b.send_at <= Date.now()))) setTimeout(() => { if (location.hash === '#history') route(); }, 5000);
    },

    async billing() {
      const d = await call('/billing'), a = me.account, p = me.pricing;
      const plan = (x) => `<div class="plan"><h3>${esc(x.name)}</h3><div class="price">${money(x.price_cents)}${x.type === 'monthly' ? ' <small>a month</small>' : ''}</div><p>${num(x.credits)} credits</p>${x.blurb ? `<p class="fine">${esc(x.blurb)}</p>` : ''}
        ${a.plan_id === x.id && a.sub_status && a.sub_status !== 'past_due' ? '<p>Your plan</p>' : `<button class="btn" data-buy="${x.id}">${x.type === 'monthly' ? (a.sub_status ? 'Switch' : 'Subscribe') : 'Buy'}</button>`}</div>`;
      const list = (type) => d.plans.filter((x) => x.type === type);
      frame('billing', `<h1>Billing</h1>${stats([[num(a.monthly), 'monthly credits'], [num(a.purchased), 'package credits'], [money(a.owed), 'pay-as-you-go balance']])}
        <h2>Cards on file</h2>${table(['Card', 'Expires', ''], d.cards.map((c) => `<tr><td>${esc(c.brand)} ending ${esc(c.last4)}${c.default ? ' <span class="fine">used for charges</span>' : ''}</td><td>${esc(c.exp)}</td><td>${c.default ? '' : `<button class="mini" data-def="${c.id}">Use for charges</button> `}<button class="mini" data-rm="${c.id}">Remove</button></td></tr>`), 'No card saved yet.')}
        <div class="row"><button class="btn-line" id="addcard">Add a card</button></div><div id="card-box"></div>
        ${a.plan ? `<h2>Monthly plan</h2><p>${esc(a.plan)}, ${money(a.price)} a month. ${a.sub_status === 'canceling' ? `Ends ${date(a.period_end)}.` : `Renews ${date(a.period_end)}.`}</p><div class="row">${a.sub_status === 'canceling' ? '<button class="btn-line" id="resume">Resume</button>' : '<button class="btn-line" id="cancel">Cancel plan</button>'}</div>` : ''}
        ${list('monthly').length ? `<h2>Monthly plans</h2><p class="fine">Charged every month until you cancel. Unused monthly credits do not roll over. Switching charges the new plan now and replaces your monthly credits.</p><div class="plans">${list('monthly').map(plan).join('')}</div>` : ''}
        ${list('onetime').length ? `<h2>One-time packages</h2><div class="plans">${list('onetime').map(plan).join('')}</div>` : ''}
        ${p.payg_enabled || a.payg ? `<h2>Pay as you go</h2><p>${p.rate}¢ a credit after your credits run out. Your card is charged automatically once ${money(p.threshold)} is owed, or monthly.</p><div class="row"><button class="${a.payg ? 'btn-line' : 'btn'}" id="payg">${a.payg ? 'Turn off (charges any balance)' : 'Turn on pay as you go'}</button></div>` : ''}
        <h2>Payments</h2>${table(['Date', 'For', 'Amount', 'Status'], d.payments.map((x) => `<tr><td>${date(x.created)}</td><td>${esc(x.description)}</td><td>${money(x.amount_cents)}</td><td>${esc(x.status)}</td></tr>`), 'No payments yet.')}
        <h2>Credit history</h2>${table(['Date', 'What', 'Credits'], d.ledger.map((x) => `<tr><td>${date(x.at)}</td><td>${esc(x.reason)}</td><td>${x.delta > 0 ? '+' : ''}${num(x.delta)}</td></tr>`), 'Nothing yet.')}`);
      const again = async (msg) => { if (msg) toast(msg); me = await call('/me'); await views.billing(); };
      on('#addcard', 'click', () => addCard(again));
      on('[data-def]', 'click', async (b) => { await call('/cards/default', { id: b.dataset.def }); await again('Saved.'); });
      on('[data-rm]', 'click', async (b) => { if (!confirm('Remove this card?')) return; await call('/cards/remove', { id: b.dataset.rm }); await again('Card removed.'); });
      on('[data-buy]', 'click', async (b) => {
        const x = d.plans.find((y) => y.id === b.dataset.buy);
        if (!d.cards.length) throw new Error('Add a card first.');
        if (!confirm(`Charge ${money(x.price_cents)}${x.type === 'monthly' ? ' now and every month until you cancel' : ' once'}? Payments are non-refundable.`)) return;
        let r = await call('/buy', { plan_id: x.id, accept: true });
        if (r.client_secret) {
          const stripe = await stripeJs(me.pk || (await call('/cards/setup', {})).pk);
          const res = await stripe.handleNextAction({ clientSecret: r.client_secret });
          if (res.error) throw new Error(res.error.message);
          r = await call('/buy/confirm', { payment_id: r.payment_id });
        }
        await again(r.paid ? 'Thank you. Your credits are ready.' : 'Your payment is processing.');
      });
      on('#cancel', 'click', async () => { if (!confirm('Cancel your plan? It stays active until the end of the paid month. There are no refunds.')) return; await call('/plan/cancel', {}); await again('Your plan will not renew.'); });
      on('#resume', 'click', async () => { await call('/plan/resume', {}); await again('Your plan will renew.'); });
      on('#payg', 'click', async () => {
        if (!a.payg && !confirm(`Turn on pay as you go? You authorize automatic, non-refundable charges to your card for what you use, at ${p.rate}¢ a credit.`)) return;
        await call('/payg', { on: !a.payg, accept: true }); await again('Saved.');
      });
    },

    async account() {
      const a = me.account;
      frame('account', `<h1>Account</h1><p>${esc(a.email)}</p><form class="narrow" id="pf">${field('name', 'Your name', 'text', `required value="${esc(a.name)}"`)}${field('org', 'Organization name (shown on every text)', 'text', `required maxlength="40" value="${esc(a.org)}"`)}<button class="btn" type="submit">Save</button></form>
        <p style="margin-top:28px"><a href="../terms.html">Terms</a> · <a href="../privacy.html">Privacy</a></p>`);
      on('#pf', 'submit', async (f) => { await call('/profile', vals(f)); toast('Saved.'); });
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

  // CSV (quoted or not): finds the phone column by its content, and first/last by the header if there is one.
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
    try {
      if (raw.get('verify')) { await call('/auth/verify', { token: raw.get('verify') }); toast('Email confirmed.'); location.hash = token ? 'send' : 'login'; return; }
      if (raw.get('reset')) return authView('reset', raw);
      if (!token) return authView(['signup', 'login', 'forgot'].includes(name) ? name : 'login', raw);
      me = await call('/me');
      nav.innerHTML = '<button class="btn-line" id="out">Sign out</button>';
      document.getElementById('out').onclick = async () => { try { await call('/logout', {}); } catch { /* signed out anyway */ } setToken(''); location.hash = 'login'; };
      await (views[name] || views.send)(new URLSearchParams(query || ''));
    } catch (e) {
      if (token || !location.hash.startsWith('#login')) app.innerHTML = `<div class="note bad">${esc(e.message)}</div>`;
    }
  }
  window.addEventListener('hashchange', route);
  route();
})();
