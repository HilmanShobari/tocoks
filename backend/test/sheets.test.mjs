import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Checkout } from '../checkout.mjs';
import { loadCatalogs, brandSlug, defaultStoreUrl } from '../config.mjs';
import { sheetConfigIssues } from '../sheets.mjs';
import { FakePayments } from './fake-payments.mjs';
import { fakeAppsScript } from './fake-sheet.mjs';

const secrets = { tocoks: 't'.repeat(40), velocity: 'v'.repeat(40) };
const TITLE = { tocoks: "Pesanan TOCOK'S", velocity: 'Pesanan Velocity Runner' };
const url = 'https://script.google.com/macros/s/AKfy_test/exec';
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

async function fixture(t, sheet = { url, secret: secrets[brandSlug] }) {
  const google = fakeAppsScript(secrets);
  const payments = new FakePayments();
  const state = { down: false, posts: 0 };
  const fetchImpl = async (target, options) => {
    assert.equal(target, url);
    if (JSON.parse(options.body).order) state.posts++;
    if (state.down) return new Response('<html>error</html>', { status: 200 });
    return Response.json(google.post(options.body));
  };
  const catalogs = await loadCatalogs();
  const checkout = new Checkout({ dbPath: ':memory:', catalogs, merchants: async () => ({}), payments,
    afihubUrl: 'https://afihub.test/hook', fetchImpl, sheet });
  t.after(() => checkout.close());
  const product = catalogs[brandSlug].products.find(p => p.kind !== 'hampers' && (!p.volume || catalogs[brandSlug].volumes.find(v => v.id === p.volume)?.poOpen));
  const create = (customer = {}) => checkout.create({ brand_slug: brandSlug, checkout_key: randomUUID(), order_token: randomUUID(), session_token: '', payment_method: 'qris',
    items: [{ product_id: product.id, quantity: 2, ...(product.sizes ? { size: product.sizes[0] } : {}) }],
    customer: { name: 'Rika', email: 'rika@example.test', phone: '081234567890', address: 'Jl. Margonda 1', city: 'Depok', ...customer },
    return_url: defaultStoreUrl + '/checkout/result' });
  const pay = id => { payments.paid(id); return checkout.notify({ originalPartnerReferenceNo: id }); };
  return { checkout, google, payments, state, create, pay, product, rows: () => google.table(TITLE[brandSlug]) };
}

test('pesanan masuk spreadsheet saat checkout, lalu baris yang sama menjadi Lunas', async t => {
  const f = await fixture(t);
  assert.deepEqual(f.google.titles.filter(title => title.startsWith('Pesanan')), Object.values(TITLE), 'spreadsheet tiap toko terpisah');
  const order = await f.create();
  await settle();
  let [row] = f.rows();
  assert.equal(row['Status Bayar'], 'Menunggu bayar');
  assert.equal(row.WhatsApp, '081234567890');
  assert.equal(row.Total, order.total);
  assert.equal(row.Jumlah, 2);
  assert.match(row.Pesanan, /^2× /);
  assert.match(row.Alamat, /Jl\. Margonda 1, Depok/);
  await f.pay(order.order_id);
  await settle();
  assert.equal(f.rows().length, 1);
  [row] = f.rows();
  assert.equal(row['Status Bayar'], 'Lunas');
  assert.match(row['Dibayar Pada'], /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  const posts = f.state.posts;
  await f.checkout.tick();
  assert.equal(f.state.posts, posts, 'tidak dikirim ulang bila tidak berubah');
  assert.equal(f.google.table(TITLE[brandSlug === 'tocoks' ? 'velocity' : 'tocoks']).length, 0, 'spreadsheet toko lain tidak tersentuh');
});

test('isian admin tidak ditimpa, juga setelah tabel diurutkan', async t => {
  const f = await fixture(t);
  const first = await f.create();
  await settle();
  await f.create({ name: 'Budi' });
  await settle();
  f.google.write(TITLE[brandSlug], 0, 'No. Resi', 'JP123');
  f.google.write(TITLE[brandSlug], 0, 'Status Pesanan', 'Dikirim');
  f.google.reverse(TITLE[brandSlug]);
  await f.pay(first.order_id);
  await settle();
  const row = f.rows().find(r => r['ID Order'] === first.order_id);
  assert.deepEqual([row.Nama, row['Status Bayar'], row['No. Resi'], row['Status Pesanan']], ['Rika', 'Lunas', 'JP123', 'Dikirim']);
  const other = f.rows().find(r => r.Nama === 'Budi');
  assert.deepEqual([other['Status Bayar'], other['No. Resi']], ['Menunggu bayar', '']);
});

test('Google gangguan: checkout tetap jalan dan pesanan menyusul', async t => {
  const f = await fixture(t);
  f.state.down = true;
  const order = await f.create();
  await settle();
  assert.equal(order.status, 'pending');
  assert.equal(f.rows().length, 0);
  assert.equal(f.checkout.db.prepare('SELECT last_error FROM sheet_sync').get().last_error, 'sheet_delivery_failed');
  f.state.down = false;
  f.checkout.db.prepare('UPDATE sheet_sync SET next_attempt=0').run();
  await f.checkout.tick();
  assert.equal(f.rows().length, 1);
});

test('isian pembeli tidak bisa menjadi rumus', async t => {
  const f = await fixture(t);
  await f.create({ name: '=IMPORTXML("https://jahat.test","//a")', note: '+1+1' });
  await settle();
  assert.equal(f.rows()[0].Nama, '=IMPORTXML("https://jahat.test","//a")');
});

test('secret salah ditolak dan tidak diulang terus', async t => {
  const f = await fixture(t, { url, secret: 'x'.repeat(40) });
  await f.create();
  await settle();
  await f.checkout.tick();
  assert.equal(f.rows().length, 0);
  assert.equal(f.state.posts, 1);
  assert.equal(f.checkout.db.prepare('SELECT last_error FROM sheet_sync').get().last_error, 'sheet_unauthorized_requires_fix');
});

test('tanpa env fitur mati dan checkout normal', async t => {
  const f = await fixture(t, { url: '', secret: '' });
  assert.equal((await f.create()).status, 'pending');
  await settle();
  assert.equal(f.state.posts, 0);
  assert.equal(sheetConfigIssues({ url: 'https://evil.test/exec', secret: 'a'.repeat(40) }).length, 1);
  assert.equal(sheetConfigIssues({ url, secret: 'a'.repeat(40) }).length, 0);
});
