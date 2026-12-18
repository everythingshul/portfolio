/* Apps tab: upload and replace the app file that the website's download button gives out. */
(() => {
  const U = window.ESUI;
  const { esc, toast, ask } = U;
  const $ = (id) => document.getElementById(id);
  let api = null;
  const mb = (n) => (n / 1048576 >= 10 ? (n / 1048576).toFixed(0) : (n / 1048576).toFixed(1)) + ' MB';

  async function draw() {
    const root = $('apps');
    root.innerHTML = '<div class="aempty">Loading…</div>';
    let list;
    try { list = (await api('/admin/apps')).apps; } catch (e) { root.innerHTML = `<div class="aempty">${esc(e.message)}</div>`; return; }
    root.innerHTML = `<p class="anote">The download button on the website gives visitors the file you upload here. Upload a newer one any time and the button switches to it straight away. Every press of the button is counted and emailed to you (see Analytics, then Conversions).</p>`
      + list.map((a) => `<section class="acard" data-app="${esc(a.id)}"><h3>${esc(a.name)}</h3>
        ${a.file
          ? `<div class="notice good"><strong>${esc(a.file.name)}</strong> · ${esc(mb(a.file.size))}${a.file.version ? ' · version ' + esc(a.file.version) : ''} · uploaded ${esc(U.fmtTime(a.file.uploaded))}<br><span class="subtle">${a.downloads} download${a.downloads === 1 ? '' : 's'} so far. Visitors who press the button get this file.</span></div>`
          : `<div class="notice">No file uploaded yet. ${a.fallback === 'link' ? 'The button sends visitors to the link set on the Worker (AIRCHAT_APK_URL).' : 'The button looks for the file assets/downloads/AirChat.apk on the site, and visitors see a "not ready yet" page if it is not there.'}<br><span class="subtle">${a.downloads} download${a.downloads === 1 ? '' : 's'} so far.</span></div>`}
        <div class="cform" style="max-width:520px">
          <label class="f"><span>Version (optional, shown in your emails and the file name)</span><input class="v" maxlength="20" placeholder="e.g. 2.2" value=""></label>
          <label class="f"><span>${a.file ? 'Replace with a newer app file' : 'App file'} (.apk, up to 95 MB)</span><input type="file" class="file" accept=".apk,application/vnd.android.package-archive,application/octet-stream"></label>
          <div class="bar" hidden><i style="display:block;height:8px;width:0;background:var(--cyan);border-radius:4px"></i></div>
          <p class="form-err" role="alert"></p>
          <div class="row"><button class="small-btn primary up">${a.file ? 'Upload and replace' : 'Upload'}</button>${a.file ? '<button class="small-btn copy">Download a copy (not counted)</button><button class="small-btn danger rm">Remove the file</button>' : ''}</div>
        </div></section>`).join('');
    root.querySelectorAll('.acard').forEach((card) => {
      const id = card.dataset.app; const err = card.querySelector('.form-err');
      card.querySelector('.up').onclick = () => {
        const f = card.querySelector('.file').files[0]; err.textContent = '';
        if (!f) { err.textContent = 'Choose the app file first.'; return; }
        if (f.size > 95 * 1048576) { err.textContent = 'That file is over 95 MB.'; return; }
        const bar = card.querySelector('.bar'); const fill = bar.firstElementChild; bar.hidden = false; fill.style.width = '0';
        const btn = card.querySelector('.up'); btn.disabled = true; btn.textContent = 'Uploading…';
        const x = new XMLHttpRequest();
        x.open('POST', `${api.base}/admin/apps/upload?app=${encodeURIComponent(id)}&version=${encodeURIComponent(card.querySelector('.v').value.trim())}`);
        x.setRequestHeader('Authorization', 'Bearer ' + api.token()); x.setRequestHeader('X-File-Name', encodeURIComponent(f.name)); x.setRequestHeader('Content-Type', 'application/octet-stream');
        x.upload.onprogress = (e) => { if (e.lengthComputable) { fill.style.width = Math.round((e.loaded / e.total) * 100) + '%'; btn.textContent = `Uploading… ${Math.round((e.loaded / e.total) * 100)}%`; } };
        x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch (e) { /* ignore */ } if (x.status === 200) { toast('Uploaded. The download button now gives this file.'); draw(); } else { err.textContent = j.error || `Upload failed (${x.status}).`; btn.disabled = false; btn.textContent = 'Upload and replace'; bar.hidden = true; } };
        x.onerror = () => { err.textContent = 'The upload was interrupted. Check your connection and try again.'; btn.disabled = false; btn.textContent = 'Upload and replace'; bar.hidden = true; };
        x.send(f);
      };
      const copy = card.querySelector('.copy');
      if (copy) copy.onclick = async () => {
        try {
          const res = await fetch(`${api.base}/admin/apps/file?app=${encodeURIComponent(id)}`, { headers: { Authorization: 'Bearer ' + api.token() } });
          if (!res.ok) throw new Error('Could not get the file');
          U.download(`${id}.apk`, await res.blob());
        } catch (e) { toast(e.message); }
      };
      const rm = card.querySelector('.rm');
      if (rm) rm.onclick = async () => {
        if (!(await ask('Remove the app file?', 'Visitors who press the download button will no longer get a file until you upload another one.', 'Remove', true))) return;
        try { await api('/admin/apps/remove', { method: 'POST', body: { app: id } }); toast('File removed'); draw(); } catch (e) { toast(e.message); }
      };
    });
  }

  window.ESApps = { show(a) { api = a; draw(); } };
})();
