// Salinan pesanan ke Google Spreadsheet admin, lewat web app Google Apps Script (spreadsheet/Code.gs).
// Database server tetap sumber utama; spreadsheet hanya menerima salinan dan tidak pernah mengubah status bayar.
import { orderCode } from './email.mjs';

export function loadSheetConfig(env = process.env) {
  return { url: (env.STOREFRONT_SHEET_URL || '').trim(), secret: (env.STOREFRONT_SHEET_SECRET || '').trim() };
}

/** Masalah konfigurasi (hanya nama env, tanpa nilai). Dua-duanya kosong = fitur mati, bukan kesalahan. */
export function sheetConfigIssues({ url = '', secret = '' } = {}) {
  if (!url && !secret) return ['STOREFRONT_SHEET_URL dan STOREFRONT_SHEET_SECRET kosong'];
  const issues = [];
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) issues.push('STOREFRONT_SHEET_URL harus https://script.google.com/macros/s/.../exec');
  if (secret.length < 32) issues.push('STOREFRONT_SHEET_SECRET kosong atau terlalu pendek');
  return issues;
}

const STATUS = { pending: 'Menunggu bayar', invoice_error: 'Gagal buat tagihan', paid: 'Lunas', fulfilled: 'Lunas', completed: 'Lunas',
  expired: 'Kedaluwarsa', failed: 'Gagal', refunded: 'Dana dikembalikan', cancelled: 'Dibatalkan' };
const time = value => (value ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : '');
const text = (value, max = 500) => String(value ?? '').trim().slice(0, max);

// Nama field = kunci kolom di spreadsheet/Code.gs.
export function sheetOrder(order) {
  const c = order.customer;
  const payment = order.payment || {};
  const shipping = order.shipping_detail;
  return {
    id: order.id, code: '#' + orderCode(order), created_at: time(order.created_at), payment_status: STATUS[order.status] || order.status,
    paid_at: time(order.paid_at),
    method: order.payment_method === 'va_bni' ? `VA ${payment.bank || 'BNI'}` : order.payment_method === 'qris' ? 'QRIS' : '',
    name: text(c.name, 120), phone: text(c.phone, 30), email: text(c.email, 254),
    address: [text(c.address), text(c.city, 200)].filter(Boolean).join(', '), note: text(c.note),
    items: order.items.map(item => `${item.quantity}× ${item.name}`).join('\n'),
    quantity: order.items.reduce((sum, item) => sum + item.quantity, 0),
    subtotal: order.subtotal, shipping: order.shipping, total: order.total,
    courier: order.delivery === 'pickup' ? 'Ambil sendiri' : shipping ? `${shipping.courier.toUpperCase()} ${shipping.service}` : '',
    payment_ref: text(payment.provider_reference, 100),
  };
}

export async function sendSheet({ fetchImpl = fetch, url, secret, brand, order }) {
  // Apps Script menjawab lewat redirect ke script.googleusercontent.com (GET, tanpa body), jadi redirect harus diikuti.
  const response = await fetchImpl(url, { method: 'POST', redirect: 'follow', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret, brand, order }) });
  const data = response.ok ? await response.json().catch(() => null) : null;
  if (data?.ok === true) return;
  // Secret/toko salah tidak akan sembuh dengan retry: tunggu perbaikan env + restart.
  if (['unauthorized', 'unknown_brand'].includes(data?.error)) throw new Error(`sheet_${data.error}_requires_fix`);
  throw new Error('sheet_delivery_failed');
}

/** Isi file "Produk ..." apa adanya; divalidasi di catalog.mjs. */
export async function fetchSheetCatalog({ fetchImpl = fetch, url, secret, brand }) {
  const response = await fetchImpl(url, { method: 'POST', redirect: 'follow', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret, brand, action: 'catalog' }) });
  const data = response.ok ? await response.json().catch(() => null) : null;
  if (data?.ok === true && Array.isArray(data.products)) return data;
  // Skrip versi lama membalas bad_request; not_ready = fungsi setup belum dijalankan.
  throw new Error(/^\w{1,40}$/.test(data?.error || '') ? `sheet_catalog_${data.error}` : 'sheet_catalog_failed');
}
