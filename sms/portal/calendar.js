// Date picker with Jewish dates. Dates, holidays and parshiyos come from Hebcal.com (CC BY 4.0), credited in the pop-up.
window.ESCal = (() => {
  const months = new Map();   // 'YYYY-MM' -> { days, events }
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
  const asDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const english = (s, o) => asDate(s).toLocaleDateString('en-US', o);
  const { esc } = window.ES;

  // Only these are marked: Rosh Hashana, Yom Kippur, Sukkos (with Shmini Atzeres and Simchas Torah), Chanuka, Purim,
  // Tu B'Shvat, Pesach, Shavuos, fast days and Rosh Chodesh. No Erev days, minor days or special Shabbosim.
  const SHOWN = /^(Rosh Hashana(?! LaBehemot)|Yom Kippur$|Sukkot |Shmini Atzeret|Simchat Torah|Chanukah: (?!1 Candle)|Purim$|Tu BiShvat|Pesach [IV]|Shavuot|Rosh Chodesh|Tzom |Asara B|Tish.a B|Ta.anit )/;
  const spell = (t) => t.replace(/^Chanukah.*/, 'Chanuka').replace('Sukkot', 'Sukkos').replace('Shavuot', 'Shavuos').replace('Atzeret', 'Atzeres').replace('Simchat', 'Simchas').replace('Ta’anit', 'Ta’anis').replace("Ta'anit", "Ta'anis").replace('BiShvat', 'B’Shvat');

  async function load(y, m) {
    const key = `${y}-${pad(m + 1)}`;
    if (months.has(key)) return months.get(key);
    const range = `start=${iso(y, m, 1)}&end=${iso(y, m, new Date(y, m + 1, 0).getDate())}`;
    const get = async (path) => { const r = await fetch('https://www.hebcal.com/' + path); if (!r.ok) throw new Error('hebcal'); return r.json(); };
    const [conv, hol] = await Promise.all([get(`converter?cfg=json&g2h=1&${range}`), get(`hebcal?cfg=json&v=1&maj=on&min=on&mod=off&nx=on&mf=on&ss=off&s=off&${range}`)]);
    const data = { days: conv.hdates || {}, events: (hol.items || []).filter((e) => SHOWN.test(e.title)).map((e) => ({ ...e, title: spell(e.title) })) };
    months.set(key, data);
    return data;
  }
  const hebrew = (s) => months.get(s.slice(0, 7))?.days[s]?.heDateParts;
  // How a chosen date reads on the page (safe to put in HTML).
  function label(s) {
    const h = hebrew(s);
    return `${english(s, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}${h ? ` · <bdi>${esc(h.d)} ${esc(h.m)}</bdi>` : ''}`;
  }
  const short = (t) => t.replace('Rosh Chodesh', 'R. Chodesh').replace(/^Shabbat /, 'Sh. ').replace(/\(CH[’']{1,2}M\)/, 'Ch. Hamoed');

  // Resolves to { d: 'YYYY-MM-DD', t: 'HH:MM' }, { d: '' } for "Clear", or null when closed.
  function pick({ value = '', time = null, min, zone, clear = false }) {
    return new Promise((done) => {
      let chosen = value && value >= min ? value : '', clock = time ?? '', result = null;
      const start = asDate(chosen || min);
      let y = start.getFullYear(), m = start.getMonth(), turn = 0;
      const box = document.createElement('dialog');
      box.className = 'cal';
      box.innerHTML = `<div class="in"><header><button type="button" class="nav" data-go="-1" aria-label="Previous month">‹</button><div><h2></h2><p></p></div><button type="button" class="nav" data-go="1" aria-label="Next month">›</button></header>
        <div class="g"></div>
        ${time === null ? '' : `<div class="time"><label for="cal-time">Time, ${esc(zone)}</label><input id="cal-time" type="time" value="${esc(clock)}" /></div>`}
        <p class="err" role="alert"></p>
        <div class="actions">${clear ? '<button type="button" class="btn-ghost" data-clear>No last day</button>' : ''}<button type="button" class="btn-line" data-x>Cancel</button><button type="button" class="btn" data-ok></button></div></div>
        <footer>Jewish dates and holidays from <a href="https://www.hebcal.com/" target="_blank" rel="noopener">Hebcal.com</a>, licensed <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>. Diaspora calendar. A Jewish date starts the evening before.</footer>`;
      const $ = (s) => box.querySelector(s);
      function button() {
        const h = chosen && hebrew(chosen);
        $('[data-ok]').innerHTML = chosen ? `Use ${english(chosen, { weekday: 'short', month: 'long', day: 'numeric' })}${h ? ` · <bdi>${esc(h.d)} ${esc(h.m)}</bdi>` : ''}` : 'Choose a day';
        $('[data-ok]').disabled = !chosen;
      }
      function grid(data) {
        const last = new Date(y, m + 1, 0).getDate();
        let cells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Shabbos'].map((d) => `<b>${d}</b>`).join('') + '<span></span>'.repeat(new Date(y, m, 1).getDay());
        for (let n = 1; n <= last; n++) {
          const key = iso(y, m, n), h = data?.days[key], events = data ? data.events.filter((e) => e.date.startsWith(key)) : [], shabbos = new Date(y, m, n).getDay() === 6;
          const parsha = shabbos && h?.events?.find((e) => e.startsWith('Parashat'));
          const name = events.length ? short(events[0].title) : parsha ? parsha.replace('Parashat ', '') : '';
          cells += `<button type="button" class="d${shabbos || events.some((e) => e.yomtov) ? ' rest' : ''}${events.length ? ' hol' : ''}${key === chosen ? ' sel' : ''}" data-day="${key}"${key < min ? ' disabled' : ''} aria-label="${english(key, { month: 'long', day: 'numeric' })} ${esc(events.map((e) => e.title).join(', '))}"><span class="t"><em>${n}</em><i>${esc(h?.heDateParts.d || '')}</i></span><small>${esc(name)}</small></button>`;
        }
        $('.g').innerHTML = cells;
        const a = data?.days[iso(y, m, 1)]?.heDateParts, z = data?.days[iso(y, m, last)]?.heDateParts;
        $('header p').textContent = a && z ? (a.m === z.m ? `${a.m} ${z.y}` : `${a.m}${a.y === z.y ? '' : ' ' + a.y} – ${z.m} ${z.y}`) : '';
      }
      async function show() {
        const t = ++turn;
        $('header h2').textContent = new Date(y, m, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
        const cached = months.get(`${y}-${pad(m + 1)}`);
        $('.err').textContent = '';
        grid(cached); button();
        if (cached) return;
        try { const data = await load(y, m); if (t === turn) { grid(data); button(); } }
        catch { if (t === turn) $('.err').textContent = 'The Jewish dates could not be loaded. You can still choose a date.'; }
      }
      box.addEventListener('click', (e) => {
        const day = e.target.closest('[data-day]'), go = e.target.closest('[data-go]');
        if (day) { chosen = day.dataset.day; box.querySelectorAll('.d').forEach((d) => d.classList.toggle('sel', d === day)); button(); }
        else if (go) { const d = new Date(y, m + Number(go.dataset.go), 1); y = d.getFullYear(); m = d.getMonth(); show(); }
        else if (e.target.closest('[data-x]')) box.close();
        else if (e.target.closest('[data-clear]')) { result = { d: '' }; box.close(); }
        else if (e.target.closest('[data-ok]')) {
          const t = time === null ? '' : $('#cal-time').value;
          if (time !== null && !t) { $('.err').textContent = 'Choose a time.'; return; }
          result = { d: chosen, t }; box.close();
        }
      });
      box.addEventListener('close', () => { box.remove(); done(result); });
      document.body.appendChild(box); box.showModal(); document.activeElement.blur(); show();
    });
  }
  return { pick, label, load };
})();
