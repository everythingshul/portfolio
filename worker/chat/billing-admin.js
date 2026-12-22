// The /admin/b/* API used by the Customers and Billing tabs of /admin/. Only reached after the admin password is checked.
import * as B from './billing.js';
import { sendInvoice, stripeStatus, refundPayment } from './billing-pay.js';
import { buildXlsx, XLSX_TYPE } from './xlsx.js';
import * as G from './billing-ledger.js';
import * as K from './billing-cards.js';

const need = (v, what) => { if (!v) throw B.fail(`Missing ${what}`); return v; };

export async function billingAdmin(request, url, env, h, json, getChats) {
  if (!env.BILL) return json({ error: 'Billing storage is not set up yet.' }, 503, h);
  const path = url.pathname.slice('/admin/b/'.length);
  const sp = url.searchParams;
  try {
    if (request.method === 'GET') {
      const q = Object.fromEntries(sp.entries());
      switch (path) {
        case 'dashboard': return json(await B.dashboard(env, q), 200, h);
        case 'settings': return json({ settings: await B.getSettings(env) }, 200, h);
        case 'cards': return json({ cards: await K.listCards(env, q.customer_id) }, 200, h);
        case 'stripe': return json(await stripeStatus(env), 200, h);
        case 'customers': return json(await B.listCustomers(env, q), 200, h);
        case 'customer': {
          const c = await B.getCustomer(env, need(q.id, 'id'));
          return json({ ...c, chats: getChats ? await getChats(c.customer.email) : [] }, 200, h);
        }
        case 'items': return json({ items: await B.listItems(env) }, 200, h);
        case 'invoices': return json(await B.listInvoices(env, q), 200, h);
        case 'invoice': return json(await B.getInvoice(env, need(q.id, 'id')), 200, h);
        case 'payments': return json(await B.listPayments(env, q), 200, h);
        case 'recurring': return json({ recurring: await B.listRecurring(env) }, 200, h);
        case 'reports': return json(await B.reports(env, q.from, q.to, q), 200, h);
        case 'search': return json(await B.search(env, q.q), 200, h);
        case 'ledger': return json(await G.ledgerList(env, q), 200, h);
        case 'ledger/options': return json(await G.ledgerOptions(env), 200, h);
        case 'ledger/file': {
          const f = await G.ledgerFile(env, need(q.id, 'id'));
          if (!f) return json({ error: 'No file attached.' }, 404, h);
          return new Response(f.buf, { status: 200, headers: { ...h, 'Content-Type': f.type, 'Content-Disposition': `inline; filename="${f.name.replace(/[^\x20-\x7E]/g, '_')}"`, 'Cache-Control': 'no-store' } });
        }
        case 'invoice/pdf': {
          const pdf = await G.invoicePdf(env, need(q.id, 'id'));
          const num = (await B.getInvoice(env, q.id)).invoice.number;
          return new Response(pdf, { status: 200, headers: { ...h, 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${String(num).replace(/[^A-Za-z0-9._-]/g, '_')}.pdf"`, 'Cache-Control': 'no-store' } });
        }
        case 'labels': return json({ labels: await G.allLabels(env), links: await G.allLinks(env), palette: G.PALETTE, types: G.LABEL_TYPES }, 200, h);
        case 'export': {
          const kind = ['customers', 'payments', 'ledger'].includes(q.kind) ? q.kind : 'invoices';
          const sheet = kind === 'ledger' ? await G.ledgerExport(env, q.from, q.to, q.business) : await B.exportData(env, kind, q.from, q.to);
          return new Response(buildXlsx([sheet]), { status: 200, headers: { ...h, 'Content-Type': XLSX_TYPE, 'Content-Disposition': `attachment; filename="${kind}.xlsx"`, 'Cache-Control': 'no-store' } });
        }
        default: return json({ error: 'Not found' }, 404, h);
      }
    }
    if (request.method !== 'POST') return json({ error: 'Not found' }, 404, h);
    if (path === 'ledger/file') {   // the file itself is the request body; the entry id is in the address
      let name = ''; try { name = decodeURIComponent(request.headers.get('x-file-name') || ''); } catch { /* ignore */ }
      await G.ledgerAttach(env, Number(need(sp.get('id'), 'id')), await request.arrayBuffer(), name);
      return json({ ok: true }, 200, h);
    }
    let b;
    try { b = await request.json(); } catch { return json({ error: 'Invalid request' }, 400, h); }
    switch (path) {
      case 'settings': return json({ settings: await B.saveSettings(env, b) }, 200, h);
      case 'customer/save': return json({ id: await B.saveCustomer(env, b) }, 200, h);
      case 'customer/delete': await B.deleteCustomer(env, need(b.id, 'id')); return json({ ok: true }, 200, h);
      case 'note': await B.addNote(env, b); return json({ ok: true }, 200, h);
      case 'task/save': return json({ id: await B.saveTask(env, b) }, 200, h);
      case 'task/toggle': await B.toggleTask(env, need(b.id, 'id'), !!b.done); return json({ ok: true }, 200, h);
      case 'task/delete': await B.deleteTask(env, need(b.id, 'id')); return json({ ok: true }, 200, h);
      case 'item/save': return json({ id: await B.saveItem(env, b) }, 200, h);
      case 'item/delete': await B.deleteItem(env, need(b.id, 'id')); return json({ ok: true }, 200, h);
      case 'invoice/save': {
        const id = await B.saveInvoice(env, b);
        let sent = null;
        if (b.send) { try { sent = await sendInvoice(env, id); } catch (e) { return json({ id, sent: false, sendError: e.message }, 200, h); } }
        return json({ id, sent: !!sent }, 200, h);
      }
      case 'invoice/send': return json(await sendInvoice(env, need(b.id, 'id')), 200, h);
      case 'invoice/remind': return json(await sendInvoice(env, need(b.id, 'id'), { reminder: { kind: 'overdue' } }), 200, h);
      case 'invoice/status': await B.setStatus(env, need(b.id, 'id'), b.action); return json({ ok: true }, 200, h);
      case 'invoice/duplicate': return json({ id: await B.duplicateInvoice(env, need(b.id, 'id')) }, 200, h);
      case 'invoice/convert': return json({ id: await B.convertQuote(env, need(b.id, 'id')) }, 200, h);
      case 'invoice/auto-remind': await env.BILL.prepare('UPDATE invoices SET auto_remind = ? WHERE id = ?').bind(b.on ? 1 : 0, need(b.id, 'id')).run(); return json({ ok: true }, 200, h);
      case 'payment/add': {
        const date = B.validDate(b.date) ? Date.parse(b.date + 'T12:00:00Z') : Date.now();
        const r = await B.addPayment(env, { invoice_id: need(b.invoice_id, 'invoice'), amount_cents: b.amount_cents, method: b.method, ref: b.ref, note: b.note, received_at: date });
        return json({ ok: true, becamePaid: !!(r && r.becamePaid) }, 200, h);
      }
      case 'card/charge': return json(await K.chargeSaved(env, b), 200, h);
      case 'card/intent': return json(await K.newCardIntent(env, b), 200, h);
      case 'card/confirm': return json(await K.confirmCharge(env, b), 200, h);
      case 'card/setup': return json(await K.setupIntent(env, b), 200, h);
      case 'card/remove': return json(await K.removeCard(env, b), 200, h);
      case 'payment/refund': return json(await refundPayment(env, need(b.id, 'id'), b), 200, h);
      case 'invoice/online-pay': await env.BILL.prepare('UPDATE invoices SET online_pay = ?, updated = ? WHERE id = ?').bind(b.on ? 1 : 0, Date.now(), need(b.id, 'id')).run(); return json({ ok: true }, 200, h);
      case 'payment/delete': await B.deletePayment(env, need(b.id, 'id')); return json({ ok: true }, 200, h);
      case 'recurring/save': return json({ id: await B.saveRecurring(env, b) }, 200, h);
      case 'recurring/delete': await B.deleteRecurring(env, need(b.id, 'id')); return json({ ok: true }, 200, h);
      case 'recurring/run': {
        const r = (await B.listRecurring(env)).find((x) => x.id === b.id);
        if (!r) throw B.fail('Not found', 404);
        return json({ id: await B.runRecurring(env, r, null) }, 200, h);
      }
      case 'import/customers': return json(await B.importCustomers(env, Array.isArray(b.rows) ? b.rows : [], b.mode, !!b.dry), 200, h);
      case 'import/invoices': return json(await B.importInvoices(env, Array.isArray(b.rows) ? b.rows : [], { source: b.source }, !!b.dry), 200, h);
      case 'ledger/save': {
        const actor = 'admin';
        const row = b.id ? await G.ledgerUpdate(env, Number(b.id), b, actor) : await G.ledgerCreate(env, b, actor);
        return json(row, 200, h);
      }
      case 'business/save': return json(await G.saveBusiness(env, b), 200, h);
      case 'business/delete': await G.deleteBusiness(env, Number(need(b.id, 'id'))); return json({ ok: true }, 200, h);
      case 'ledger/delete': await G.ledgerDelete(env, Number(need(b.id, 'id'))); return json({ ok: true }, 200, h);
      case 'ledger/maaser': return json(await G.ledgerMaaser(env, Number(need(b.id, 'id')), !!b.given, 'admin'), 200, h);
      case 'ledger/file-remove': await G.ledgerRemoveFile(env, Number(need(b.id, 'id'))); return json({ ok: true }, 200, h);
      case 'payment/quick': return json(await G.quickPayment(env, b), 200, h);
      case 'label/save': {
        const row = b.id ? await G.updateLabel(env, Number(b.id), b) : await G.createLabel(env, b);
        return json(row, 200, h);
      }
      case 'label/delete': await G.deleteLabel(env, Number(need(b.id, 'id'))); return json({ ok: true }, 200, h);
      case 'label/assign': return json({ label_ids: await G.setLabels(env, String(b.type || ''), need(b.id, 'id'), b.label_ids) }, 200, h);
      case 'cleanup': return json(await B.cleanImported(env), 200, h);
      case 'wipe':
        if (b.confirm !== 'DELETE EVERYTHING') throw B.fail('Type DELETE EVERYTHING to confirm.');
        await B.wipeAll(env); return json({ ok: true }, 200, h);
      default: return json({ error: 'Not found' }, 404, h);
    }
  } catch (e) {
    if (e && e.status) return json({ error: e.message }, e.status, h);
    console.error('billing admin', path, e && e.message);
    return json({ error: 'Something went wrong: ' + (e && e.message ? e.message.slice(0, 160) : 'unknown') }, 500, h);
  }
}
