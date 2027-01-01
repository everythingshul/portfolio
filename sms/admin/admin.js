(() => {
  const { esc, money, num, date, api, toast } = window.ES;
  const app = document.getElementById('app');
  const KEY = 'es-admin-token';   // the main admin's sign-in: signing in once covers both
  let token = localStorage.getItem(KEY) || '';
  const call = (path, body) => api('/admin/' + path, body, token);
  const guard = (fn) => async (e) => { if (e && e.type === 'submit') e.preventDefault(); try { await fn(e); } catch (x) { toast(x.message, true); } };
  const on = (sel, type, fn) => app.querySelectorAll(sel).forEach((el) => el.addEventListener(type, guard(() => fn(el))));
  const table = (head, rows) => rows.length ? `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>` : '<p>Nothing yet.</p>';
  const stats = (list) => `<div class="stats">${list.map(([v, l]) => `<div class="stat"><b>${v}</b>${l}</div>`).join('')}</div>`;
  const TABS = ['overview', 'pricing', 'accounts', 'incoming', 'messages', 'payments'];
  const frame = (tab, html) => { app.innerHTML = `<div class="tabs">${TABS.map((t) => `<a href="#${t}" class="${t === tab ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</a>`).join('')}<a href="/admin/">Main admin</a></div><p><button class="btn" id="house">Send messages</button> <button class="btn" id="contact">Contact account</button> <span class="fine">Your own accounts. No card, no charge.</span></p>${html}`; on('#house', 'click', async () => { const r = await call('house', {}); localStorage.setItem('es_sms_token', r.token); location.href = '/sms/portal/#send'; }); on('#contact', 'click', async () => { const r = await call('house', { contact: true }); localStorage.setItem('es_sms_token', r.token); location.href = '/sms/portal/#chats'; }); };

  const views = {
    async overview() {
      const d = await call('overview'), t = d.totals, u = d.upstream;
      const names = { number: 'Sending number (Pricing, Settings)', sending: 'Sending (SMS_API_KEY)', webhook: 'Incoming texts (SMS_WEBHOOK_SECRET)', cards: 'Card charges (main site Stripe key)', email: 'Emails (main site Brevo key)' };
      const missing = Object.keys(names).filter((k) => !d.ready[k]);
      frame('overview', `${missing.length ? `<div class="note bad">Still to set up: ${missing.map((k) => names[k]).join(', ')}.</div>` : ''}
        <p>Last incoming delivery from SimpleSender: ${d.hook ? `<b>${esc(d.hook.what)}</b>, ${date(d.hook.at)}` : '<b>none yet</b>. Set the webhook there to <code>' + esc(window.SMS_API) + '/hook/sms</code>'}</p>
        ${stats([[num(t.accounts), 'accounts'], [num(t.sent), 'texts sent'], [num(t.queued), 'waiting to send'], [money(t.revenue), 'collected'], [u ? (u.creditsRemaining != null ? num(u.creditsRemaining) : '$' + u.balanceRemaining) : '—', 'left at SimpleSender']])}`);
    },
    async pricing() {
      const [{ settings: s }, { plans }] = await Promise.all([call('settings'), call('plans')]);
      const input = (k, label, v, extra = 'type="number" min="0"') => `<label for="s-${k}">${label}</label><input id="s-${k}" name="${k}" value="${esc(v)}" ${extra} />`;
      const planForm = (p) => `<form class="row plan-row" data-id="${p.id || ''}"><select name="type" aria-label="Type">${[['monthly', 'Monthly credits'], ['onetime', 'One-time credits'], ['test_monthly', 'Testing: monthly'], ['test_students', 'Testing: per student'], ['test_tests', 'Testing: per test']].map(([v, l]) => `<option value="${v}"${p.type === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <input name="name" placeholder="Name" value="${esc(p.name || '')}" required /><input name="price" type="number" step="0.01" min="0.5" placeholder="Price $" value="${p.price_cents ? (p.price_cents / 100).toFixed(2) : ''}" required />
        <input name="credits" type="number" min="1" placeholder="Credits, students or tests" value="${p.credits || ''}" /><input name="blurb" placeholder="Short note" value="${esc(p.blurb || '')}" /><input name="sort" type="number" min="0" placeholder="Order" value="${p.sort || 0}" />
        <label class="check"><input type="checkbox" name="active"${p.active === 0 ? '' : ' checked'} /><span>Offered</span></label><button class="btn-line">${p.id ? 'Save' : 'Add package'}</button></form>`;
      frame('pricing', `<h1>Packages</h1><p class="fine">A new price applies to new purchases; current subscribers keep theirs. For testing, the number box is how many students or tests the price buys (1 charges per student or per test); leave it empty for a monthly testing plan.</p>${plans.map(planForm).join('<hr style="border-color:var(--rule);margin-top:16px">')}<h2>New package</h2>${planForm({})}
        <h2>Settings</h2><form class="narrow" id="sf"><label for="s-on">Pay as you go</label><select id="s-on" name="payg_enabled"><option value="1">Offered</option><option value="0"${s.payg_enabled === '1' ? '' : ' selected'}>Off</option></select>
        ${input('payg_rate_cents', 'Pay-as-you-go price per credit (cents)', s.payg_rate_cents)}${input('topup_min_cents', 'Smallest amount a customer can add (cents)', s.topup_min_cents)}
        ${input('sms_number', 'Sending number', s.sms_number, 'type="tel"')}${input('gsm_chars', 'Characters per credit, English', s.gsm_chars)}${input('uni_chars', 'Characters per credit, Hebrew and emoji', s.uni_chars)}${input('mms_credits', 'Extra credits for a picture (on top of the text)', s.mms_credits)}${input('free_credits', 'Free credits for new accounts', s.free_credits)}<button class="btn" type="submit">Save settings</button></form>`);
      on('.plan-row', 'submit', async (f) => { const v = Object.fromEntries(new FormData(f)); await call('plans', { ...v, id: f.dataset.id, price_cents: Math.round(Number(v.price) * 100), active: !!v.active }); toast('Saved.'); await views.pricing(); });
      on('#sf', 'submit', async (f) => { await call('settings', Object.fromEntries(new FormData(f))); toast('Saved.'); });
    },
    async accounts() {
      const { accounts } = await call('accounts');
      frame('accounts', `<h1>Accounts</h1>${table(['Account', 'Groups', 'Credits', 'Own number', 'Sent', ''], accounts.map((a) => `<tr><td><b>${esc(a.org)}</b>${a.house ? ` <span class="fine">(${a.house === 2 ? 'contact' : 'yours'}, no charge)</span>` : ''}<br>${esc(a.name)}<br><span class="fine">${esc(a.email)} ${esc(a.phone || '')}${a.verified ? '' : ' · email not confirmed'}${a.status === 'suspended' ? ' · SUSPENDED' : ''}</span></td><td>${esc(a.groups || '—')}</td>
        <td>${num(a.monthly_credits + a.topup_credits + a.purchased_credits)}<br><span class="fine">${esc(a.plan_name || '')}${a.payg ? ' auto top-up' : ''}</span></td><td>${a.own_number ? `${esc(a.own_number)}<br><span class="fine">${a.house ? 'no charge' : a.num_status ? `${esc(a.num_status)}, paid to ${date(a.num_until)}` : 'not charged yet'}</span><br>${a.num_status ? '' : `<button class="mini" data-charge="${a.id}">Charge $4.99</button> `}<button class="mini" data-number="${a.id}" data-now="${esc(a.own_number)}">Change</button>` : `${a.num_agreed ? '<b>Asked for one</b><br>' : ''}<button class="mini" data-number="${a.id}" data-now="">Add number</button>`}</td><td>${num(a.sent)}</td><td><button class="mini" data-credit="${a.id}">Add credits</button>${a.verified ? '' : ` <button class="mini" data-verify="${a.id}">Confirm email</button>`} <button class="mini" data-status="${a.id}" data-to="${a.status === 'active' ? 'suspended' : 'active'}">${a.status === 'active' ? 'Suspend' : 'Restore'}</button></td></tr>`))}`);
      const act = async (body) => { const r = await call('account', body); toast(r.note || 'Done.', !!r.note); await views.accounts(); };
      on('[data-credit]', 'click', async (b) => { const n = prompt('How many credits to add? (a minus number takes away)'); if (n) await act({ id: b.dataset.credit, add_credits: Number(n) }); });
      on('[data-number]', 'click', async (b) => { const v = prompt('Their number (buy it in SimpleSender first). Leave empty to remove it.', b.dataset.now); if (v !== null && v !== b.dataset.now) await act({ id: b.dataset.number, own_number: v.trim() }); });
      on('[data-charge]', 'click', async (b) => { if (confirm('Charge their card $4.99 now? It then renews every month by itself.')) await act({ id: b.dataset.charge, number_charge: true }); });
      on('[data-verify]', 'click', (b) => act({ id: b.dataset.verify, verify: true }));
      on('[data-status]', 'click', async (b) => { if (confirm(b.dataset.to === 'suspended' ? 'Suspend this account?' : 'Restore this account?')) await act({ id: b.dataset.status, status: b.dataset.to }); });
    },
    async incoming() {
      const { inbound } = await call('inbound');
      frame('incoming', `<h1>Incoming texts</h1><p class="fine">Only you see these.</p>${table(['When', 'From', 'Message', 'Accounts with this number'], inbound.map((m) => `<tr><td>${date(m.at)}</td><td>${esc(m.from_phone)}</td><td>${esc(m.body)}${m.media_url ? ` <span class="fine">${esc(m.media_url)}</span>` : ''}${m.action ? `<br><span class="fine">${esc(m.action)}</span>` : ''}</td><td>${esc(m.orgs || '—')}</td></tr>`))}`);
    },
    async messages() {
      const { broadcasts } = await call('broadcasts');
      frame('messages', `<h1>Messages</h1>${table(['When', 'Account', 'Message', 'Status'], broadcasts.map((b) => `<tr><td>${date(b.send_at)}</td><td>${esc(b.org)}</td><td>${esc(b.body)}${b.image_url ? ` <a class="mini" href="${esc(b.image_url)}" target="_blank" rel="noopener">picture</a>` : ''}</td><td>${esc(b.status)} ${num(b.sent)}/${num(b.recipients)}${b.error ? `<br><span class="fine">${esc(b.error)}</span>` : ''}</td></tr>`))}`);
    },
    async payments() {
      const { payments } = await call('payments');
      frame('payments', `<h1>Payments</h1>${table(['When', 'Account', 'For', 'Amount', 'Status'], payments.map((p) => `<tr><td>${date(p.created)}</td><td>${esc(p.org)}</td><td>${esc(p.description)}</td><td>${money(p.amount_cents)}</td><td>${esc(p.status)}${p.error ? `<br><span class="fine">${esc(p.error)}</span>` : ''}</td></tr>`))}`);
    },
  };

  function login(msg) {
    app.innerHTML = `<div class="narrow"><h1>Texting admin</h1>${msg ? `<div class="note bad">${esc(msg)}</div>` : ''}<form id="lf"><label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required /><button class="btn">Sign in</button></form></div>`;
    on('#lf', 'submit', async () => { token = document.getElementById('pw').value; localStorage.setItem(KEY, token); await route(); });
  }
  async function route() {
    if (!token) return login();
    try { await (views[location.hash.slice(1)] || views.overview)(); }
    catch (e) { if (e.status === 401) { token = ''; localStorage.removeItem(KEY); } login(e.message); }
  }
  window.addEventListener('hashchange', route);
  route();
})();
