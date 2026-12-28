/* Reading and writing Excel (.xlsx) files in the browser, without a library. */
(() => {
  const enc = new TextEncoder();
  const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc = (b) => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const xml = (v) => String(v ?? '').replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const col = (i) => (i >= 26 ? col(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const NS = 'http://schemas.openxmlformats.org';

  // A zip file with its parts stored uncompressed.
  function zip(files) {
    const parts = [], dir = [];
    let at = 0;
    for (const [name, text] of files) {
      const n = enc.encode(name), data = enc.encode(text), sum = crc(data);
      const local = new DataView(new ArrayBuffer(30)), entry = new DataView(new ArrayBuffer(46));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(12, 0x21, true);
      local.setUint32(14, sum, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true); local.setUint16(26, n.length, true);
      entry.setUint32(0, 0x02014b50, true); entry.setUint16(4, 20, true); entry.setUint16(6, 20, true); entry.setUint16(14, 0x21, true);
      entry.setUint32(16, sum, true); entry.setUint32(20, data.length, true); entry.setUint32(24, data.length, true); entry.setUint16(28, n.length, true); entry.setUint32(42, at, true);
      parts.push(local.buffer, n, data); dir.push(entry.buffer, n);
      at += 30 + n.length + data.length;
    }
    const size = dir.reduce((s, x) => s + x.byteLength, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
    return new Blob([...parts, ...dir, end.buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  // rows[0] is the heading row. Every cell is written as text, so nothing in it can run as a formula.
  function build(rows) {
    const wide = rows[0].map((_, i) => Math.min(60, Math.max(10, ...rows.map((r) => String(r[i] ?? '').length + 2))));
    const sheet = `${HEAD}<worksheet xmlns="${NS}/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols>${wide.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${
      rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => `<c r="${col(x)}${y + 1}" t="inlineStr" s="${y ? 0 : 1}"><is><t xml:space="preserve">${xml(v)}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`;
    const rel = (list) => `${HEAD}<Relationships xmlns="${NS}/package/2006/relationships">${list.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${NS}/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join('')}</Relationships>`;
    const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
    return zip([
      ['[Content_Types].xml', `${HEAD}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/></Types>`],
      ['_rels/.rels', rel([['officeDocument', 'xl/workbook.xml']])],
      ['xl/workbook.xml', `${HEAD}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', rel([['worksheet', 'worksheets/sheet1.xml'], ['styles', 'styles.xml']])],
      ['xl/styles.xml', `${HEAD}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`],
      ['xl/worksheets/sheet1.xml', sheet],
    ]);
  }

  function save(rows, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(build(rows));
    a.download = `${name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'export'}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function unzip(buf) {
    const v = new DataView(buf), bytes = new Uint8Array(buf), dec = new TextDecoder();
    let end = buf.byteLength - 22;
    while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new Error('not a zip');
    const files = {};
    let at = v.getUint32(end + 16, true);
    for (let i = v.getUint16(end + 10, true); i > 0; i--) {
      const method = v.getUint16(at + 10, true), size = v.getUint32(at + 20, true), n = v.getUint16(at + 28, true), local = v.getUint32(at + 42, true);
      const name = dec.decode(bytes.subarray(at + 46, at + 46 + n));
      const from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true), data = bytes.subarray(from, from + size);
      files[name] = async () => (method === 0 ? dec.decode(data) : new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text());
      at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    }
    return files;
  }

  // The first sheet as rows of text.
  async function read(file) {
    try {
      if (file.size > 8e6) throw new Error('big');
      const files = await unzip(await file.arrayBuffer());
      const doc = async (name) => new DOMParser().parseFromString(await files[name](), 'application/xml');
      const all = (node, tag) => [...node.getElementsByTagNameNS('*', tag)];
      // Text runs, leaving out the phonetic guides some languages add.
      const text = (node) => all(node, 't').filter((t) => t.parentNode.localName !== 'rPh').map((t) => t.textContent).join('');
      const shared = files['xl/sharedStrings.xml'] ? all(await doc('xl/sharedStrings.xml'), 'si').map(text) : [];
      const first = all(await doc('xl/workbook.xml'), 'sheet')[0];
      const rid = first.getAttributeNS(`${NS}/officeDocument/2006/relationships`, 'id');
      const target = all(await doc('xl/_rels/workbook.xml.rels'), 'Relationship').find((r) => r.getAttribute('Id') === rid).getAttribute('Target');
      const sheet = await doc(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
      // Which cell styles show a date: Excel stores dates as day counts.
      const dated = new Set();
      if (files['xl/styles.xml']) {
        const st = await doc('xl/styles.xml'), codes = new Map(all(st, 'numFmt').map((f) => [Number(f.getAttribute('numFmtId')), f.getAttribute('formatCode') || '']));
        all(all(st, 'cellXfs')[0] || st.documentElement, 'xf').forEach((xf, i) => {
          const f = Number(xf.getAttribute('numFmtId'));
          if ((f >= 14 && f <= 17) || f === 22 || /[dy]/i.test((codes.get(f) || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''))) dated.add(String(i));
        });
      }
      const from1904 = ['1', 'true'].includes(all(await doc('xl/workbook.xml'), 'workbookPr')[0]?.getAttribute('date1904'));
      const day = (n) => new Date(Math.round((Math.floor(n) + (from1904 ? 1462 : 0) - 25569) * 864e5)).toISOString().slice(0, 10);
      return all(sheet, 'row').map((row) => {
        const out = [];
        for (const c of all(row, 'c')) {
          const letters = (c.getAttribute('r') || '').match(/^[A-Z]+/);
          const x = letters ? [...letters[0]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : out.length;
          const t = c.getAttribute('t'), raw = all(c, 'v')[0]?.textContent ?? '';
          out[x] = t === 's' ? shared[Number(raw)] ?? '' : t === 'inlineStr' ? text(c) : (!t || t === 'n') && raw && Number.isFinite(Number(raw)) ? (dated.has(c.getAttribute('s')) && Number(raw) >= 1 ? day(Number(raw)) : String(Number(raw))) : raw;
        }
        return Array.from(out, (cell) => String(cell ?? '').trim());
      }).filter((r) => r.some(Boolean));
    } catch (e) {
      throw new Error(e.message === 'big' ? 'That file is too big. Split it into smaller files.' : 'Could not read that file. Please upload an Excel file (.xlsx).');
    }
  }

  window.ESXlsx = { save, build, read };
})();
