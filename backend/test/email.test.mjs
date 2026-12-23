import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Checkout } from '../checkout.mjs';
import { loadCatalogs, brandSlug, defaultStoreUrl, defaultEmailFrom, loadEmailConfig } from '../config.mjs';
import { parseEmails } from '../email.mjs';
import { FakePayments } from './fake-payments.mjs';
import { formatPrice } from '../../src/brand.js';

const ADMIN = ['admin@tocoks.test'];

async function fixture(t, { email = { apiKey: 're_test', from: defaultEmailFrom, admin: ADMIN }, dbPath = ':memory:', resendStatus = () => 200, manualClose = false } = {}) {
  const catalogs = await loadCatalogs();
  const payments = new FakePayments();
  const sent = [];
  const fetchImpl = async (url, options) => {
    if (url === 'https://api.resend.com/emails') {
      assert.equal(options.headers.Authorization, 'Bearer ' + email.apiKey);
      const status = resendStatus(sent.length);
      if (status !== 200) return Response.json({ message: 'fail' }, { status });
      sent.push({ ...JSON.parse(options.body), key: options.headers['Idempotency-Key'] });
      return Response.json({ id: 'email_' + sent.length });
    }
    throw new Error('unexpected fetch ' + url);
  };
  const checkout = new Checkout({ dbPath, catalogs, merchants: async () => ({}), payments,
    afihubUrl: 'https://afihub.test/api/v1/webhooks/custom', fetchImpl, email });
  if (!manualClose) t.after(() => checkout.close());
  return { checkout, payments, sent };
}

const order = (extra = {}) => ({ brand_slug: brandSlug, checkout_key: randomUUID(), order_token: randomUUID(), session_token: '', payment_method: 'va_bni',
  items: [{ product_id: 'paket-hampers', quantity: 1, jars: ['sago-matcha', 'nastar-klasik', 'nastar-klasik'] }, { product_id: 'nastar-klasik', quantity: 2 }],
  customer: { name: 'Rika <script>alert(1)</script>', email: 'rika@example.test', phone: '0812-3456-7890', address: 'Jl. Margonda 1', city: 'Depok', note: 'Kartu ucapan: <b>HBD</b>' },
  return_url: defaultStoreUrl + '/checkout/result', ...extra });
// Lunas di penyedia, lalu notifikasi QoinHub masuk.
const pay = (f, result) => { f.payments.paid(result.order_id); return f.checkout.notify({ originalPartnerReferenceNo: result.order_id }); };

test('pembayaran lunas mengirim email ke customer dan admin, sekali saja', async t => {
  const f = await fixture(t);
  const input = order();
  const result = await f.checkout.create(input);
  assert.equal(f.sent.length, 0, 'belum ada email sebelum bayar');
  assert.deepEqual(await pay(f, result), { accepted: true });
  assert.equal(f.sent.length, 2);
  const [customer, admin] = f.sent;
  assert.deepEqual(customer.to, ['rika@example.test']);
  assert.equal(customer.from, defaultEmailFrom);
  assert.equal(customer.reply_to, ADMIN[0]);
  assert.equal(customer.key, result.order_id + '/customer');
  assert.match(customer.subject, /^Terima kasih! Pesanan TOCOK'S #[0-9A-F]{8} sudah dibayar$/);
  assert.match(customer.html, /Paket Hampers \(Nastar Klasik ×2, Sago Matcha\)/);
  assert.ok(customer.html.includes(formatPrice(f.checkout.get(result.order_id).subtotal)));
  assert.match(customer.html, /H\+3/);
  assert.match(customer.html, /Kartu ucapan: &lt;b&gt;HBD&lt;\/b&gt;/);
  assert.ok(!customer.html.includes('<script>alert(1)</script>'), 'nama customer di-escape');
  assert.match(customer.html, /Rika &lt;script&gt;/);
  assert.deepEqual(admin.to, ADMIN);
  assert.equal(admin.reply_to, 'rika@example.test');
  assert.equal(admin.key, result.order_id + '/admin');
  assert.match(admin.subject, /^\[Pesanan dibayar\] #[0-9A-F]{8} · Rp\d/);
  assert.match(admin.html, /wa\.me\/6281234567890/);
  assert.match(admin.text, /Jl\. Margonda 1, Depok/);
  await pay(f, result);
  await f.checkout.status(result.order_id, brandSlug, input.order_token);
  await f.checkout.tick();
  assert.equal(f.sent.length, 2, 'callback berulang tidak mengirim ulang');
});

test('polling status (tanpa callback) juga mengirim email', async t => {
  const f = await fixture(t);
  const input = order();
  const result = await f.checkout.create(input);
  f.payments.paid(result.order_id);
  await f.checkout.status(result.order_id, brandSlug, input.order_token);
  assert.equal(f.sent.length, 2);
});

test('Resend gagal sementara: email dicoba ulang oleh worker', async t => {
  let fail = true;
  const f = await fixture(t, { resendStatus: () => (fail ? 500 : 200) });
  const result = await f.checkout.create(order());
  await pay(f, result);
  assert.equal(f.sent.length, 0);
  const row = f.checkout.db.prepare("SELECT * FROM email_outbox WHERE kind='customer'").get();
  assert.equal(row.last_error, 'resend_500');
  assert.ok(row.next_attempt > Date.now());
  fail = false;
  f.checkout.db.prepare('UPDATE email_outbox SET next_attempt=0').run();
  await f.checkout.tick();
  assert.equal(f.sent.length, 2);
});

test('Resend menolak (4xx): ditahan sampai konfigurasi diperbaiki, tidak di-spam', async t => {
  const f = await fixture(t, { resendStatus: () => 422 });
  const result = await f.checkout.create(order());
  await pay(f, result);
  const rows = f.checkout.db.prepare('SELECT last_error, next_attempt FROM email_outbox').all();
  assert.ok(rows.every(row => row.last_error === 'resend_422_requires_fix' && row.next_attempt === Number.MAX_SAFE_INTEGER));
});

test('tanpa API key email ditahan, lalu terkirim setelah key diisi dan server restart', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tocoks-email-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'orders.sqlite');
  const first = await fixture(t, { dbPath, manualClose: true, email: { apiKey: '', from: defaultEmailFrom, admin: ADMIN } });
  const result = await first.checkout.create(order());
  await pay(first, result);
  assert.equal(first.sent.length, 0);
  first.checkout.close();
  const second = await fixture(t, { dbPath });
  await second.checkout.tick();
  assert.equal(second.sent.length, 2);
});

test('tanpa email admin: email customer tetap terkirim', async t => {
  const f = await fixture(t, { email: { apiKey: 're_test', from: defaultEmailFrom, admin: [] } });
  const result = await f.checkout.create(order());
  await pay(f, result);
  assert.deepEqual(f.sent.map(mail => mail.to[0]), ['rika@example.test']);
  assert.equal(f.sent[0].reply_to, undefined);
  assert.equal(f.checkout.db.prepare("SELECT last_error FROM email_outbox WHERE kind='admin'").get().last_error, 'admin_email_not_configured_requires_fix');
});

test('tagihan kedaluwarsa tidak mengirim email', async t => {
  const f = await fixture(t);
  const result = await f.checkout.create(order());
  f.payments.set(result.order_id, { state: 'expired' });
  await f.checkout.notify({ originalPartnerReferenceNo: result.order_id });
  assert.equal(f.sent.length, 0);
});

test('konfigurasi email dari env: daftar admin divalidasi, default pengirim domain brand', () => {
  assert.deepEqual(parseEmails(' a@x.test, bukan-email ,b@y.test,a@x.test '), ['a@x.test', 'b@y.test']);
  const config = loadEmailConfig({ STOREFRONT_RESEND_API_KEY: 're_x', STOREFRONT_ADMIN_EMAIL: 'admin@x.test' });
  assert.equal(config.from, '"TOCOK\'S" <pesanan@tocoks.web.id>');
  assert.deepEqual(config.admin, ['admin@x.test']);
});
