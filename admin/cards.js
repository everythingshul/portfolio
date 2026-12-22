/* Charge a card yourself, and cards on file. The card number is typed into Stripe's own fields (Stripe.js Payment Element), never into this page's own inputs,
   so it does not pass through our server. Saved cards are kept by Stripe; we only list them. Plugs into the invoice page, customer page and "Take a payment". */
(() => {
  const U = window.ESUI;
  const { esc, money, toCents, dollars, toast } = U;
  const B = () => window.ESBilling;
  const api = (p, o) => B().getApi()(p, o);
  const post = (path, body) => api('/admin/b/' + path, { method: 'POST', body });

  const loadStripe = () => new Promise((resolve, reject) => {
    if (window.Stripe) return resolve(window.Stripe);
    const s = document.createElement('script');
    s.src = 'https://js.stripe.com/v3/'; s.async = true;
    s.onload = () => (window.Stripe ? resolve(window.Stripe) : reject(new Error('Could not load Stripe.')));
    s.onerror = () => reject(new Error('Could not load Stripe. Check your connection.'));
    document.head.appendChild(s);
  });
  const brandName = (b) => ({ visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover', diners: 'Diners Club', jcb: 'JCB', unionpay: 'UnionPay' }[b] || 'Card');
  const cardLine = (k) => `${esc(brandName(k.brand))} ending ${esc(k.last4)} <span class="subtle">· expires ${String(k.exp_month).padStart(2, '0')}/${String(k.exp_year).slice(-2)}</span>`;
  const settings = async () => (await api('/admin/b/settings')).settings;

  /* ---------------- charge a card for an invoice (draft or sent) */
  async function charge(invoiceId, after) {
    let d, s, cards = [];
    try {
      [d, s] = await Promise.all([api('/admin/b/invoice?id=' + encodeURIComponent(invoiceId)), settings()]);
      cards = (await api('/admin/b/cards?customer_id=' + encodeURIComponent(d.customer.id)).catch(() => ({ cards: [] }))).cards || [];
    } catch (e) { toast(e.message); return; }
    const i = d.invoice, c = d.customer;
    if (!s.stripe_pk) { toast('Add your Stripe publishable key in Billing → Settings first.'); return; }
    if (i.balance <= 0) { toast('There is no balance left to charge.'); return; }
    const m = U.modal('Charge a card', `<div class="cform">
      <p class="anote">${esc(i.number)} · ${esc(c.org || c.name)} · balance ${esc(money(i.balance, i.currency))}${i.status === 'draft' ? '. This invoice is a draft: it will be marked as sent (no email) once the payment goes through.' : ''}</p>
      <label class="f"><span>Amount ($)</span><input id="cc-amt" inputmode="decimal" value="${esc(dollars(i.balance))}"></label>
      <div class="fsec"><strong>Card</strong></div>
      ${cards.map((k, n) => `<label class="check pad"><input type="radio" name="cc-pm" value="${esc(k.id)}"${n === 0 ? ' checked' : ''}> ${cardLine(k)}</label>`).join('')}
      <label class="check pad"><input type="radio" name="cc-pm" value="new"${cards.length ? '' : ' checked'}> ${cards.length ? 'A different card' : 'Enter a card'}</label>
      <div id="cc-new"><div id="cc-el" class="cc-el"></div>
        <label class="check pad"><input type="checkbox" id="cc-save"> Save this card on file for ${esc(c.org || c.name)}</label>
        <p class="anote">The card is typed into Stripe's secure field and never touches our servers.</p></div>
      <label class="check pad"><input type="checkbox" id="cc-rc" ${c.email ? 'checked' : 'disabled'}> Email ${c.email ? esc(c.email) : 'a receipt (no email saved)'} a receipt</label>
      <p class="form-err" role="alert"></p><div id="cc-out"></div>
      <div class="modal-actions"><span class="grow"></span><button type="button" class="small-btn primary" id="cc-go">Charge</button></div></div>`);
    const root = m.el, q = (x) => root.querySelector(x);
    const pmVal = () => (root.querySelector('input[name=cc-pm]:checked') || {}).value;
    const cents = () => { const v = toCents(q('#cc-amt').value); if (!(v >= 50)) throw new Error('Enter an amount of at least $0.50.'); if (v > i.balance) throw new Error(`The balance is ${money(i.balance, i.currency)}.`); return v; };
    const label = () => { try { q('#cc-go').textContent = 'Charge ' + money(cents(), i.currency); } catch { q('#cc-go').textContent = 'Charge'; } };
    let stripe, elements;
    const mount = async () => {
      const amt = (() => { try { return cents(); } catch { return i.balance; } })();
      if (!stripe) stripe = (await loadStripe())(s.stripe_pk);
      q('#cc-el').innerHTML = '';
      elements = stripe.elements({ mode: 'payment', amount: amt, currency: i.currency, paymentMethodTypes: ['card'], ...(q('#cc-save').checked ? { setupFutureUsage: 'off_session' } : {}), appearance: { theme: 'night', variables: { colorPrimary: '#25a9ea' } } });
      elements.create('payment', { fields: { billingDetails: { name: 'auto', email: 'never' } } }).mount('#cc-el');
    };
    const sync = async () => {
      const isNew = pmVal() === 'new'; q('#cc-new').hidden = !isNew;
      if (isNew && !elements) { try { await mount(); } catch (e) { q('.form-err').textContent = e.message; } }
    };
    root.addEventListener('change', (e) => { if (e.target.id === 'cc-save') { elements = null; mount().catch((x) => { q('.form-err').textContent = x.message; }); } else sync(); label(); });
    q('#cc-amt').addEventListener('input', () => { label(); try { if (elements) elements.update({ amount: cents() }); } catch { /* shows on submit */ } });
    label(); sync();
    q('#cc-go').onclick = async () => {
      const err = q('.form-err'); err.textContent = ''; const go = q('#cc-go'); go.disabled = true;
      try {
        const amount = cents(); const body = { invoice_id: i.id, amount_cents: amount, send_receipt: q('#cc-rc').checked };
        let r;
        if (pmVal() !== 'new') r = await post('card/charge', { ...body, payment_method_id: pmVal() });
        else {
          const sub = await elements.submit(); if (sub.error) throw new Error(sub.error.message);
          const pi = await post('card/intent', { ...body, save: q('#cc-save').checked });
          const res = await stripe.confirmPayment({ elements, clientSecret: pi.client_secret, redirect: 'if_required', confirmParams: { payment_method_data: { billing_details: { name: c.name || c.org || '', email: c.email || undefined } } } });
          if (res.error) throw new Error(res.error.message);
          r = await post('card/confirm', { invoice_id: i.id, pi_id: pi.id });
          if (r.status !== 'succeeded') throw new Error('The payment is not complete yet. Check the invoice before trying again.');
        }
        q('.cform').innerHTML = `<div class="notice good"><strong>${esc(money(amount, i.currency))} charged.</strong> ${r.state === 'paid' ? 'The invoice is paid in full.' : `Balance left: ${esc(money(r.balance, i.currency))}.`}${r.saved ? ' The card is saved on file.' : ''}</div><div class="modal-actions"><span class="grow"></span><button type="button" class="small-btn primary" id="cc-done">Done</button></div>`;
        q('#cc-done').onclick = () => { m.close(); after && after(); };
        after && after(true);
      } catch (x) { err.textContent = x.message; go.disabled = false; }
    };
  }

  /* ---------------- cards on file, on the customer page */
  async function box(el, c) {
    const draw = async () => {
      let cards = [], note = '';
      try { cards = (await api('/admin/b/cards?customer_id=' + encodeURIComponent(c.id))).cards || []; } catch (e) { note = e.message; }
      el.innerHTML = `<h3>Cards on file</h3>${note ? `<div class="subtle">${esc(note)}</div>` : cards.length ? cards.map((k) => `<div class="line"><span>${cardLine(k)}</span><button type="button" class="small-btn danger" data-rm="${esc(k.id)}">Remove</button></div>`).join('') : '<div class="subtle">No saved cards.</div>'}
        <div class="row" style="margin-top:8px"><button type="button" class="small-btn" id="cd-add">Add a card</button></div>`;
      el.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', async () => { if (await U.ask('Remove this card?', 'It will no longer be offered when you charge this customer.', 'Remove', true)) { try { await post('card/remove', { customer_id: c.id, payment_method_id: b.dataset.rm }); toast('Card removed'); draw(); } catch (e) { toast(e.message); } } }));
      el.querySelector('#cd-add').addEventListener('click', () => addCard(c, draw));
    };
    draw();
  }

  async function addCard(c, after) {
    const m = U.modal('Save a card', `<div class="cform"><p class="anote">For ${esc(c.org || c.name)}. The card is saved with Stripe, not charged now.</p><div id="sc-el" class="cc-el"></div><p class="anote">Typed into Stripe's secure field; it never touches our servers.</p><p class="form-err" role="alert"></p>
      <div class="modal-actions"><span class="grow"></span><button type="button" class="small-btn primary" id="sc-go" disabled>Save card</button></div></div>`);
    const q = (x) => m.el.querySelector(x); let stripe, elements;
    try {
      const si = await post('card/setup', { customer_id: c.id });
      stripe = (await loadStripe())(si.pk);
      elements = stripe.elements({ clientSecret: si.client_secret, appearance: { theme: 'night', variables: { colorPrimary: '#25a9ea' } } });
      elements.create('payment', { fields: { billingDetails: { name: 'auto', email: 'never' } } }).mount('#sc-el');
      q('#sc-go').disabled = false;
      q('#sc-go').onclick = async () => {
        q('.form-err').textContent = ''; q('#sc-go').disabled = true;
        try {
          const res = await stripe.confirmSetup({ elements, redirect: 'if_required', confirmParams: { payment_method_data: { billing_details: { name: c.name || c.org || '', email: c.email || undefined } } } });
          if (res.error) throw new Error(res.error.message);
          m.close(); toast('Card saved'); after && after();
        } catch (x) { q('.form-err').textContent = x.message; q('#sc-go').disabled = false; }
      };
    } catch (e) { q('.form-err').textContent = e.message; }
  }

  window.ESCards = { charge, box, addCard };
})();
