// Email konfirmasi pembayaran via Resend (customer + admin TOCOK'S).
// Semua data dari customer di-escape; tidak ada kredensial di template atau log.

const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
export const isEmail = value => typeof value === 'string' && value.length <= 254 && EMAIL_RE.test(value);
export const parseEmails = value => String(value || '').split(',').map(item => item.trim()).filter(Boolean)
  .filter((item, index, list) => isEmail(item) && list.indexOf(item) === index);

export async function sendResend({ fetchImpl = fetch, apiKey, from, to, replyTo, subject, html, text, idempotencyKey }) {
  const response = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(15000), redirect: 'error',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ from, to, subject, html, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
  });
  if (!response.ok) throw Object.assign(new Error('resend_failed'), { status: response.status });
  return response.json().catch(() => ({}));
}

const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const field = (value, max = 500) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const oneLine = value => field(value, 120).replace(/[\r\n]+/g, ' ');
const rupiah = value => 'Rp' + Number(value || 0).toLocaleString('id-ID');
export const orderCode = order => order.id.replace(/-/g, '').slice(0, 8).toUpperCase();
const paidAt = order => new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'long', timeStyle: 'short' })
  .format(new Date(order.paid_at || Date.now())) + ' WIB';
const waNumber = phone => { const digits = String(phone || '').replace(/\D/g, ''); return digits.startsWith('0') ? '62' + digits.slice(1) : digits; };
const waLink = (number, message) => `https://wa.me/${waNumber(number)}?text=${encodeURIComponent(message)}`;

const BG = '#110603';
const PANEL = '#1e120c';
const CREAM = '#fbf1dc';
const DIM = '#c9bba3';
const LINE = '#3a2a20';
const GOLD = '#e8c46a';
const CARAMEL = '#d98b3a';
const sans = "font-family:Arial,Helvetica,sans-serif";
const serif = "font-family:Georgia,'Times New Roman',serif";
const SHIP_DAYS = 'H+3';

function itemRows(order) {
  return order.items.map(item => `
    <tr>
      <td style="padding:12px 0;border-bottom:1px solid ${LINE};${sans};font-size:14px;color:${CREAM};line-height:1.5">
        <strong>${esc(item.name)}</strong><br>
        <span style="color:${DIM};font-size:13px">${item.quantity} × ${rupiah(item.unit_price)}</span>
      </td>
      <td align="right" valign="top" style="padding:12px 0;border-bottom:1px solid ${LINE};${sans};font-size:14px;color:${CREAM};white-space:nowrap">${rupiah(item.gross_amount)}</td>
    </tr>`).join('');
}

function totals(order) {
  const row = (label, value, strong = false) => `
    <tr>
      <td style="padding:6px 0;${sans};font-size:${strong ? 16 : 14}px;color:${strong ? CREAM : DIM}">${strong ? `<strong>${label}</strong>` : label}</td>
      <td align="right" style="padding:6px 0;${sans};font-size:${strong ? 18 : 14}px;color:${strong ? GOLD : CREAM}">${strong ? `<strong>${value}</strong>` : value}</td>
    </tr>`;
  return row('Subtotal', rupiah(order.subtotal)) + row('Ongkir' + esc(courierText(order)), order.shipping ? rupiah(order.shipping) : 'Gratis') + row('Total dibayar', rupiah(order.total), true);
}

const courierText = order => order.shipping_detail ? ` (${field(order.shipping_detail.courier, 20).toUpperCase()} ${field(order.shipping_detail.service, 60)})` : '';
const addressText = order => [field(order.customer.address), field(order.customer.city, 120)].filter(Boolean).join(', ');

function layout(brand, preheader, body) {
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>${esc(brand.name)}</title></head>
<body style="margin:0;padding:0;background:${BG}">
<span style="display:none!important;opacity:0;color:transparent;height:0;width:0;overflow:hidden">${esc(preheader)}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BG}"><tr><td align="center" style="padding:24px 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:${PANEL};border:1px solid ${LINE};border-radius:14px">
    <tr><td align="center" style="padding:26px 28px 20px;border-bottom:1px solid ${LINE}">
      <div style="${sans};font-size:28px;font-weight:900;letter-spacing:1px;color:${CREAM}">${esc(brand.name)}</div>
      <div style="${serif};font-style:italic;font-size:15px;color:${GOLD};padding-top:4px">${esc(brand.descriptor)}</div>
    </td></tr>
    <tr><td style="padding:28px">${body}</td></tr>
    <tr><td align="center" style="padding:18px 28px;border-top:1px solid ${LINE};${sans};font-size:12px;color:${DIM};line-height:1.6">
      ${esc(brand.tagline)}<br>WhatsApp ${esc(brand.whatsappDisplay)} · Pembayaran QRIS &amp; VA BNI via QoinHub
    </td></tr>
  </table>
</td></tr></table></body></html>`;
}

const button = (href, label) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 4px"><tr><td style="background:${GOLD};border-radius:999px">
  <a href="${esc(href)}" style="display:inline-block;padding:13px 24px;${sans};font-size:14px;font-weight:700;color:${BG};text-decoration:none">${esc(label)}</a></td></tr></table>`;
const heading = text => `<p style="margin:0 0 6px;${sans};font-size:11px;letter-spacing:2px;color:${CARAMEL};text-transform:uppercase">${text}</p>`;

export function customerEmail(order, brand) {
  const code = orderCode(order);
  const name = oneLine(order.customer.name);
  const wa = waLink(brand.whatsapp, `Halo ${brand.name}, saya sudah bayar pesanan #${code}.`);
  const note = field(order.customer.note);
  const body = `
    ${heading('Pembayaran diterima')}
    <h1 style="margin:0 0 14px;${serif};font-style:italic;font-weight:400;font-size:32px;line-height:1.15;color:${CREAM}">Terima kasih, ${esc(name)}!</h1>
    <p style="margin:0 0 20px;${sans};font-size:15px;line-height:1.6;color:${DIM}">Pembayaran pesanan <strong style="color:${CREAM}">#${code}</strong> sudah kami terima pada ${esc(paidAt(order))}. Kue kamu dipanggang fresh dan dikirim <strong style="color:${CREAM}">${SHIP_DAYS}</strong> setelah pembayaran.</p>
    ${heading('Pesanan kamu')}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${itemRows(order)}${totals(order)}</table>
    <div style="margin-top:22px">${heading('Dikirim ke')}</div>
    <p style="margin:0;${sans};font-size:14px;line-height:1.6;color:${CREAM}">${esc(addressText(order))}</p>
    ${note ? `<p style="margin:8px 0 0;${sans};font-size:13px;line-height:1.6;color:${DIM}">Catatan: ${esc(note)}</p>` : ''}
    <p style="margin:22px 0 0;${sans};font-size:14px;line-height:1.6;color:${DIM}">Kami akan mengabari nomor resi lewat WhatsApp. Simpan email ini sebagai bukti pembayaran. Pesanan yang sudah dibayar tidak bisa dibatalkan lewat website; ada kendala, chat kami di WhatsApp.</p>
    ${button(wa, 'Chat ' + brand.name)}`;
  const text = [`Terima kasih, ${name}! Pesanan ${brand.name} #${code} sudah dibayar (${paidAt(order)}).`, '',
    ...order.items.map(item => `- ${item.name} — ${item.quantity} × ${rupiah(item.unit_price)} = ${rupiah(item.gross_amount)}`),
    `Subtotal: ${rupiah(order.subtotal)}`, `Ongkir${courierText(order)}: ${order.shipping ? rupiah(order.shipping) : 'Gratis'}`, `Total dibayar: ${rupiah(order.total)}`, '',
    `Dikirim ke: ${addressText(order)}`, ...(note ? [`Catatan: ${note}`] : []), '',
    `Kue dipanggang fresh dan dikirim ${SHIP_DAYS} setelah pembayaran. Nomor resi dikabari via WhatsApp.`, 'Pesanan yang sudah dibayar tidak bisa dibatalkan lewat website; ada kendala, chat kami di WhatsApp.', `Chat ${brand.name}: ${wa}`].join('\n');
  return { subject: `Terima kasih! Pesanan ${brand.name} #${code} sudah dibayar`, html: layout(brand, `Pesanan #${code} sudah dibayar — dikirim ${SHIP_DAYS}.`, body), text };
}

// Metode + nomor referensi QoinHub (untuk rekonsiliasi admin di dashboard QoinHub).
function paymentText(order) {
  const payment = order.payment || {};
  const label = payment.method === 'va_bni' ? `VA ${payment.bank || 'BNI'} ${payment.va_number || ''}`.trim() : payment.method === 'qris' ? 'QRIS' : '-';
  return payment.provider_reference ? `${label} · ref ${payment.provider_reference}` : label;
}

export function adminEmail(order, brand) {
  const code = orderCode(order);
  const c = order.customer;
  const name = oneLine(c.name);
  const note = field(c.note);
  const info = [
    ['Nama', esc(name)],
    ['Email', `<a href="mailto:${esc(field(c.email, 254))}" style="color:${GOLD}">${esc(field(c.email, 254))}</a>`],
    ['WhatsApp', `<a href="${esc(waLink(c.phone, `Halo ${name}, ini ${brand.name} soal pesanan #${code}.`))}" style="color:${GOLD}">${esc(field(c.phone, 30))}</a>`],
    ['Alamat', esc(addressText(order))],
    ...(note ? [['Catatan', esc(note)]] : []),
    ['Dibayar', esc(paidAt(order))],
    ['Kirim', `${SHIP_DAYS} setelah pembayaran`],
    ['ID pesanan', `<span style="font-family:monospace">${esc(order.id)}</span>`],
    ['Pembayaran', esc(paymentText(order))],
    ['Afiliasi', order.session_token ? 'Ya — klik afiliasi Afihub' : 'Tidak'],
  ].map(([label, value]) => `<tr><td valign="top" style="padding:6px 12px 6px 0;${sans};font-size:13px;color:${DIM};white-space:nowrap">${label}</td><td style="padding:6px 0;${sans};font-size:14px;color:${CREAM};line-height:1.5">${value}</td></tr>`).join('');
  const body = `
    ${heading('Pesanan baru dibayar')}
    <h1 style="margin:0 0 18px;${serif};font-style:italic;font-weight:400;font-size:28px;color:${CREAM}">#${code} · ${rupiah(order.total)}</h1>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${info}</table>
    <div style="margin-top:22px">${heading('Item')}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${itemRows(order)}${totals(order)}</table>
    <p style="margin:20px 0 0;${sans};font-size:13px;color:${DIM}">Balas email ini untuk langsung menghubungi pelanggan.</p>`;
  const text = [`Pesanan baru dibayar: #${code} · ${rupiah(order.total)}`, '', `Nama: ${name}`, `Email: ${field(c.email, 254)}`, `WhatsApp: ${field(c.phone, 30)}`,
    `Alamat: ${addressText(order)}`, ...(note ? [`Catatan: ${note}`] : []), `Dibayar: ${paidAt(order)}`, `Kirim: ${SHIP_DAYS} setelah pembayaran`,
    `ID pesanan: ${order.id}`, `Pembayaran: ${paymentText(order)}`, '',
    ...order.items.map(item => `- ${item.name} — ${item.quantity} × ${rupiah(item.unit_price)} = ${rupiah(item.gross_amount)}`),
    `Subtotal: ${rupiah(order.subtotal)}`, `Ongkir${courierText(order)}: ${order.shipping ? rupiah(order.shipping) : 'Gratis'}`, `Total: ${rupiah(order.total)}`].join('\n');
  return { subject: `[Pesanan dibayar] #${code} · ${rupiah(order.total)} · ${name}`, html: layout(brand, `${name} membayar ${rupiah(order.total)}.`, body), text };
}
