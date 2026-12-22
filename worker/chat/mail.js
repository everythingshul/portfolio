// Sends one email through Brevo (sender comes from the Worker's SENDER_EMAIL / SENDER_NAME).
// The shared email header has a <!--legal--> mark under the logo; it becomes the small company line from Billing -> Settings.
import { getSettings, DEFAULTS } from './billing.js';
async function legalLine(env) {
  if (!env.BILL) return DEFAULTS.biz_legal;
  try { return (await getSettings(env)).biz_legal || ''; } catch { return DEFAULTS.biz_legal; }
}
export async function brevo(env, payload) {
  if (payload.htmlContent && payload.htmlContent.includes('<!--legal-->')) {
    const l = await legalLine(env);
    const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    payload = { ...payload, htmlContent: payload.htmlContent.replace('<!--legal-->', l ? `<div style="font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#c9a76a;margin-top:6px;font-weight:600;">${esc(l)}</div>` : '') };
  }
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: { name: env.SENDER_NAME, email: env.SENDER_EMAIL }, ...payload }),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status}: ${await res.text()}`);
}
