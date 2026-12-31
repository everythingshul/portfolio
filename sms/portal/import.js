// Bring contacts over from a phone: pick the phone, follow the steps, choose the file, tick who to import.
// The file is read here in the browser; only the people ticked are sent to the server.
window.ESImport = (() => {
  const { esc, num } = window.ES;

  /* ---------- reading the files ---------- */
  const phone10 = (v) => { let d = String(v).replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1); return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? d : ''; };

  // Older phones write Hebrew as "=D7=A9..." (quoted-printable); put the bytes back together.
  function decodeQP(v, charset) {
    const bytes = [];
    for (let i = 0; i < v.length; i++) {
      if (v[i] === '=' && /^[0-9A-F]{2}$/i.test(v.slice(i + 1, i + 3))) { bytes.push(parseInt(v.slice(i + 1, i + 3), 16)); i += 2; }
      else bytes.push(...new TextEncoder().encode(v[i]));
    }
    try { return new TextDecoder(charset || 'utf-8').decode(new Uint8Array(bytes)); } catch { return new TextDecoder().decode(new Uint8Array(bytes)); }
  }
  const unescape = (v) => v.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();

  // vCard (.vcf): what iPhones, Android phones, Google and most flip phones export.
  function fromVcard(text) {
    // Long lines are folded onto the next one, either with a leading space or (quoted-printable) with a trailing "=".
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
    const people = [];
    let card = null;
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      if (/QUOTED-PRINTABLE/i.test(line)) while (line.endsWith('=') && i + 1 < lines.length) line = line.slice(0, -1) + lines[++i];
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const [rawName, ...params] = line.slice(0, colon).split(';'), name = rawName.replace(/^[\w-]+\./, '').toUpperCase();
      let value = line.slice(colon + 1);
      if (params.some((p) => /QUOTED-PRINTABLE/i.test(p))) value = decodeQP(value, params.find((p) => /^CHARSET=/i.test(p))?.slice(8));
      if (name === 'BEGIN') card = { phones: [] };
      else if (!card) continue;
      else if (name === 'N') { const [last = '', first = '', middle = ''] = value.split(/(?<!\\);/).map(unescape); card.first = [first, middle].filter(Boolean).join(' '); card.last = last; }
      else if (name === 'FN') card.full = unescape(value);
      else if (name === 'ORG') card.org = unescape(value.split(';')[0]);
      else if (name === 'TEL') card.phones.push({ raw: value.replace(/^tel:/i, ''), type: params.join(' ').toUpperCase() });
      else if (name === 'END') {
        if (!card.first && !card.last) card.first = card.full || card.org || '';
        people.push(card); card = null;
      }
    }
    return people;
  }

  // Spreadsheet rows (Excel, or a CSV from Google or a phone), with or without a heading row.
  function fromRows(all) {
    const rows = all.map((r) => r.map((c) => String(c ?? '').trim())).filter((r) => r.some(Boolean));
    const looksPhone = (v) => /^[+\d\s().-]{10,}$/.test(v) && v.replace(/\D/g, '').length >= 10;
    if (!rows.length) return [];
    const head = rows[0].some((v) => looksPhone(v.split(':::')[0].trim())) ? [] : rows.shift().map((x) => x.toLowerCase());
    const col = (re) => head.findIndex((h) => re.test(h));
    const fi = col(/^(first ?name|given ?name)$/), mi = col(/^(middle ?name)$/), li = col(/^(last ?name|family ?name|surname)$/), ni = col(/^(name|full ?name|display ?name|file as)$/);
    return rows.map((r) => {
      const phones = [];
      r.forEach((v, i) => {
        // Google puts two numbers of one kind in one cell, with ":::" between them.
        for (const one of v.split(':::')) if (looksPhone(one.trim())) phones.push({ raw: one.trim(), type: (head[i - 1] || '').includes('label') ? String(r[i - 1]).toUpperCase() : (head[i] || '').toUpperCase() });
      });
      let first = fi >= 0 ? [r[fi], mi >= 0 ? r[mi] : ''].filter(Boolean).join(' ') : '', last = li >= 0 ? r[li] : '';
      if (!first && !last) first = ni >= 0 ? r[ni] : head.length ? '' : r.find((v) => v && !looksPhone(v)) || '';
      return { first, last, phones };
    });
  }

  function csvRows(text) {
    const rows = [], sep = text.split('\n')[0].includes('\t') ? '\t' : ',';
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
      else if (c === '"' && !cell) quoted = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  // One line per phone number. Where a person has a cell number, only that one starts ticked (a house phone can't get texts).
  function toList(people) {
    const seen = new Map();
    let skipped = 0;
    for (const p of people) {
      const numbers = [];
      for (const t of p.phones) {
        const phone = phone10(t.raw);
        if (!phone) { skipped++; continue; }
        if (!numbers.some((x) => x.phone === phone)) numbers.push({ phone, cell: /CELL|MOBILE|IPHONE/.test(t.type), kind: /CELL|MOBILE|IPHONE/.test(t.type) ? 'Cell' : /HOME/.test(t.type) ? 'Home' : /WORK/.test(t.type) ? 'Work' : /FAX/.test(t.type) ? 'Fax' : '' });
      }
      const hasCell = numbers.some((x) => x.cell);
      for (const x of numbers) if (!seen.has(x.phone)) seen.set(x.phone, { phone: x.phone, kind: x.kind, first: (p.first || '').slice(0, 60), last: (p.last || '').slice(0, 60), on: x.kind !== 'Fax' && (!hasCell || x.cell) });
    }
    const list = [...seen.values()].sort((a, b) => `${a.first} ${a.last}`.localeCompare(`${b.first} ${b.last}`));
    return { list, skipped };
  }

  async function read(file) {
    if (file.size > 20e6) throw new Error('That file is too big. Export the contacts only, without pictures.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) return toList(fromRows([...(await window.ESXlsx.read(file))]));
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : '';
    const text = new TextDecoder(utf16 || 'utf-8').decode(bytes);
    return toList(/BEGIN:VCARD/i.test(text) ? fromVcard(text) : fromRows(csvRows(text)));
  }

  /* ---------- the window ---------- */
  const SOURCES = [
    ['iphone', 'iPhone', ['Open <b>Contacts</b> and tap <b>Lists</b> (top left).', 'Press and hold <b>All Contacts</b> (or <b>All iCloud</b>), then tap <b>Export</b> and <b>Done</b>.', 'Choose <b>Save to Files</b>, then pick that file below. On a computer, email or AirDrop it to yourself first.']],
    ['android', 'Android', ['Open <b>Contacts</b> and tap the menu (☰ or ⋮), or <b>Fix &amp; manage</b>.', 'Tap <b>Export</b> (on Samsung: <b>Manage contacts</b>, <b>Import or export</b>, <b>Export</b>).', 'Save the <b>.vcf</b> file, then pick it below.']],
    ['google', 'Google Contacts', ['Press the button below and sign in to Google.', 'Press the <b>Export</b> icon at the top of your contact list, on the right.', 'Choose <b>vCard</b> and press <b>Export</b>. Then pick the downloaded file below.']],
    ['flip', 'Flip phone', ['Open <b>Contacts</b> (or Phonebook), then <b>Options</b> or <b>Menu</b>.', 'Choose <b>Export</b> or <b>Backup</b>, to the memory card or phone storage. It saves a <b>.vcf</b> file.', 'Connect the phone to a computer with its cable (or put the memory card in), and pick that file below. Menus differ a little between phones.']],
    ['excel', 'Excel list', ['Use any Excel file with names and phone numbers, then pick it below.']],
  ];

  // Returns { group, count, send } once people are imported, or null if closed.
  function open({ groups, call }) {
    return new Promise((done) => {
      const box = document.createElement('dialog');
      box.className = 'imp';
      let found = [], skipped = 0, query = '', result = null, busy = false;
      const $ = (s) => box.querySelector(s);
      const head = (title, sub) => `<header><div><h2>${title}</h2><p class="fine">${sub}</p></div><button type="button" class="btn-ghost sm" data-x>Close</button></header>`;

      function start() {
        box.innerHTML = `<div class="imp-in">${head('Import contacts', 'Where are your contacts now?')}
          <div class="sources">${SOURCES.map(([v, l]) => `<button type="button" data-src="${v}">${l}</button>`).join('')}</div>
          <div id="how" hidden><ol></ol><p id="glink" hidden><a class="btn-line sm" href="https://contacts.google.com/" target="_blank" rel="noopener">Open Google Contacts</a></p>
            <label class="drop"><input type="file" accept=".vcf,.vcard,.xlsx,.csv,text/vcard,text/x-vcard,text/csv" /><b>Choose your contacts file</b><span class="fine">or drag it here</span></label></div>
          <p class="err" role="alert"></p></div>`;
      }

      const shown = () => { const q = query.toLowerCase(), digits = q.replace(/\D/g, ''); return found.filter((c) => !q || `${c.first} ${c.last}`.toLowerCase().includes(q) || (digits && c.phone.includes(digits))); };
      const fmt = (p) => `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}`;
      function rows() {
        const list = shown();
        $('.imp-list').innerHTML = list.length ? list.map((c) => `<label class="imp-row"><input type="checkbox" value="${c.phone}"${c.on ? ' checked' : ''} /><span dir="auto">${esc([c.first, c.last].filter(Boolean).join(' ') || 'No name')}</span><small>${fmt(c.phone)}${c.kind ? ` · ${c.kind}` : ''}</small></label>`).join('') : '<p class="fine">Nobody matches that search.</p>';
      }
      function count() {
        const n = found.filter((c) => c.on).length;
        $('#imp-count').textContent = `${num(n)} of ${num(found.length)} selected`;
        $('#imp-go').textContent = `Import ${num(n)}`; $('#imp-send').textContent = 'Import and write a message';
        $('#imp-go').disabled = $('#imp-send').disabled = !n || busy;
      }
      function review() {
        box.innerHTML = `<div class="imp-in">${head('Who should be imported?', `${num(found.length)} numbers found${skipped ? `, ${num(skipped)} left out (not US or Canada numbers)` : ''}. Untick anyone you don’t want.`)}
          <div class="imp-tools"><input type="search" id="imp-q" placeholder="Search name or number" aria-label="Search" /><button type="button" class="btn-line sm" data-all="1">Select all</button><button type="button" class="btn-line sm" data-all="">Select none</button><b id="imp-count"></b></div>
          <div class="imp-list"></div>
          <footer><div class="two"><label>Put them in<select id="imp-group"><option value="">A new group</option>${groups.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}</select></label>
            <label id="imp-newwrap">New group name<input id="imp-new" maxlength="60" dir="auto" value="Phone contacts" /></label></div>
          <label class="check"><input type="checkbox" id="imp-ok" /><span>These people agreed to get text messages from me.</span></label>
          <p class="err" role="alert"></p>
          <div class="actions"><button type="button" class="btn-line" id="imp-go"></button><button type="button" class="btn" id="imp-send"></button></div></footer></div>`;
        rows(); count();
      }

      async function take(file) {
        if (!file) return;
        $('.err').textContent = 'Reading…';
        try {
          const r = await read(file);
          if (!r.list.length) throw new Error('No US or Canada phone numbers found in that file.');
          found = r.list; skipped = r.skipped; query = ''; review();
        } catch (e) { $('.err').textContent = e.message; const input = $('input[type=file]'); if (input) input.value = ''; }
      }

      async function save(send) {
        const chosen = found.filter((c) => c.on), name = $('#imp-new').value.trim();
        const fail = (m) => { $('footer .err').textContent = m; };
        let group = $('#imp-group').value;
        if (!group && !name) return fail('Name the new group.');
        if (!$('#imp-ok').checked) return fail('Please tick that these people agreed to get your texts.');
        busy = true; count(); fail('Importing…');
        try {
          // A second try after a hiccup finds the group made the first time, instead of making another.
          group ||= groups.find((g) => g.name === name)?.id;
          if (!group) { group = (await call('/groups/save', { name })).id; groups.push({ id: group, name }); }
          for (let i = 0; i < chosen.length; i += 2000) await call('/contacts/add', { contacts: chosen.slice(i, i + 2000).map(({ phone, first, last }) => ({ phone, first, last })), group_id: group, consent: true });
          result = { group, count: chosen.length, send }; box.close();
        } catch (e) { busy = false; count(); fail(e.message); }
      }

      box.addEventListener('click', (e) => {
        const src = e.target.closest('[data-src]'), all = e.target.closest('[data-all]');
        if (e.target.closest('[data-x]')) box.close();
        else if (src) {
          box.querySelectorAll('[data-src]').forEach((b) => b.classList.toggle('on', b === src));
          $('#how').hidden = false; $('#how ol').innerHTML = SOURCES.find((s) => s[0] === src.dataset.src)[2].map((s) => `<li>${s}</li>`).join('');
          $('#glink').hidden = src.dataset.src !== 'google';
        } else if (all) { shown().forEach((c) => { c.on = !!all.dataset.all; }); rows(); count(); }
        else if (e.target.id === 'imp-go') save(false);
        else if (e.target.id === 'imp-send') save(true);
      });
      box.addEventListener('input', (e) => { if (e.target.id === 'imp-q') { query = e.target.value.trim(); rows(); } });
      box.addEventListener('change', (e) => {
        if (e.target.type === 'file') take(e.target.files[0]);
        else if (e.target.id === 'imp-group') $('#imp-newwrap').hidden = !!e.target.value;
        else if (e.target.closest('.imp-row')) { found.find((c) => c.phone === e.target.value).on = e.target.checked; count(); }
      });
      box.addEventListener('dragover', (e) => e.preventDefault());
      box.addEventListener('drop', (e) => { e.preventDefault(); if ($('.drop')) take(e.dataTransfer.files[0]); });
      box.addEventListener('close', () => { box.remove(); done(result); });
      start(); document.body.appendChild(box); box.showModal();
    });
  }
  return { open, read };
})();
