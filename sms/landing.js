(async () => {
  const { api, esc, money, num } = window.ES;
  const box = document.getElementById('plans');
  try {
    const d = await api('/public');
    const card = (p) => `<div class="plan"><h3>${esc(p.name)}</h3><div class="price">${money(p.price_cents)}${p.type === 'monthly' ? ' <small>a month</small>' : ''}</div>
      <p>${num(p.credits)} credits${p.type === 'monthly' ? ' every month' : ''}</p>${p.blurb ? `<p class="fine">${esc(p.blurb)}</p>` : ''}<a class="btn" href="portal/#signup">Sign up</a></div>`;
    const group = (type, title) => { const l = d.plans.filter((p) => p.type === type); return l.length ? `<h3>${title}</h3><div class="plans" style="margin-top:14px">${l.map(card).join('')}</div>` : ''; };
    const payg = d.payg ? `<h3>Pay as you go</h3><p>${(d.payg.rate).toLocaleString('en-US')}¢ a credit, paid in advance, ${money(d.payg.min)} or more at a time. No monthly fee.</p>` : '';
    const html = group('monthly', 'Monthly plans') + group('onetime', 'One-time packages') + payg;
    if (html) box.innerHTML = html + `<p class="fine" style="margin-top:20px">One credit sends up to ${num(d.gsm)} English characters, or ${num(d.uni)} with Hebrew or emoji, to one person. A picture adds ${num(d.mms)} credits. Payments are non-refundable.</p>`;
    if (d.plans.some((p) => p.type.startsWith('test'))) { document.getElementById('testing-go').hidden = false; document.getElementById('testing-soon').hidden = true; }
    if (d.free) document.getElementById('free').textContent = `New accounts start with ${num(d.free)} free credits.`;
    if (d.number) document.querySelectorAll('[data-number]').forEach((e) => { e.textContent = d.number.replace(/^(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3'); });
  } catch { /* keeps the default text */ }
})();
