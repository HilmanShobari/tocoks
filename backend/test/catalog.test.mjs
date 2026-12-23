import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { Checkout } from '../checkout.mjs';
import { loadCatalogs, brandSlug, defaultStoreUrl } from '../config.mjs';
import { FakePayments } from './fake-payments.mjs';
import { fakeAppsScript } from './fake-sheet.mjs';

const secrets = { tocoks: 't'.repeat(40), velocity: 'v'.repeat(40) };
const TITLE = { tocoks: "Produk TOCOK'S", velocity: 'Produk Velocity Runner' }[brandSlug];
const ID = { tocoks: 'nastar-klasik', velocity: 'vol4-singlet' }[brandSlug];
const sheet = { url: 'https://script.google.com/macros/s/AKfy_test/exec', secret: secrets[brandSlug] };

async function fixture(t, { dbPath = ':memory:', google = fakeAppsScript(secrets), down = false, reply } = {}) {
  const state = { down, reply, reads: 0 };
  const fetchImpl = async (target, options) => {
    if (JSON.parse(options.body).action !== 'catalog') return Response.json(google.post(options.body));
    state.reads++;
    if (state.down) throw new Error('offline');
    return Response.json(state.reply || google.post(options.body));
  };
  const catalogs = await loadCatalogs();
  const original = structuredClone(catalogs[brandSlug]);
  const checkout = new Checkout({ dbPath, catalogs, merchants: async () => ({}), payments: new FakePayments(), afihubUrl: 'https://afihub.test/hook', fetchImpl, sheet });
  let open = true;
  const close = () => { if (open) checkout.close(); open = false; };
  t.after(close);
  const read = () => { checkout.live.next = 0; return checkout.liveCatalog(brandSlug); };
  const order = (extra = {}) => checkout.create({ brand_slug: brandSlug, checkout_key: randomUUID(), order_token: randomUUID(), session_token: '', payment_method: 'qris',
    items: [{ product_id: ID, quantity: 1, ...(brandSlug === 'velocity' ? { size: 'XXL' } : {}) }],
    customer: { name: 'Rika', email: 'rika@example.test', phone: '081234567890', address: 'Jl. Margonda 1', city: 'Depok' },
    return_url: defaultStoreUrl + '/checkout/result', ...extra });
  return { checkout, google, state, read, order, original, close, set: (id, label, value) => google.set(TITLE, id, label, value) };
}

test('isi awal spreadsheet mencakup semua produk katalog dan harga uji 10.000', async t => {
  const f = await fixture(t);
  const live = await f.read();
  assert.equal(f.checkout.live.lastIssue, '');
  assert.deepEqual(Object.keys(live.products), f.original.products.map(p => p.id));
  for (const product of Object.values(live.products)) assert.deepEqual(product, { price: 10000, compareAt: null, status: 'active' });
});

test('harga diubah di spreadsheet langsung dipakai checkout, pesanan lama tetap', async t => {
  const f = await fixture(t);
  const before = await f.order();
  assert.equal(before.subtotal, 10000);
  f.set(ID, 'Harga', 95000);
  f.set(ID, 'Harga Coret', 110000);
  const live = await f.read();
  assert.deepEqual(live.products[ID], { price: 95000, compareAt: 110000, status: 'active' });
  await assert.rejects(f.order({ expected_subtotal: 10000 }), { status: 409, message: /Harga produk berubah/ });
  assert.equal((await f.order({ expected_subtotal: 95000 })).subtotal, 95000);
  assert.equal(f.checkout.get(before.order_id).subtotal, 10000);
});

test('Habis dan Sembunyikan tidak bisa dibeli, Aktif bisa lagi', async t => {
  const f = await fixture(t);
  for (const [label, status] of [['Habis', 'soldout'], ['Sembunyikan', 'hidden']]) {
    f.set(ID, 'Status', label);
    assert.equal((await f.read()).products[ID].status, status);
    await assert.rejects(f.order(), { status: 409, message: /sedang habis/ });
  }
  f.set(ID, 'Status', 'Aktif');
  await f.read();
  assert.equal((await f.order()).status, 'pending');
});

test('isi sel salah diabaikan: harga terakhir yang benar tetap berlaku', async t => {
  const f = await fixture(t);
  f.set(ID, 'Harga', 95000);
  await f.read();
  for (const bad of ['', 'sembilan puluh', 0, -5, 90, 90000.5, 99999999, null]) {
    f.set(ID, 'Harga', bad);
    assert.equal((await f.read()).products[ID].price, 95000, String(bad));
  }
  f.set(ID, 'Harga', 95000);
  f.set(ID, 'Harga Coret', 80000);
  f.set(ID, 'Status', 'entah');
  assert.deepEqual((await f.read()).products[ID], { price: 95000, compareAt: null, status: 'active' });
});

test('Google mati: harga terakhir tetap dipakai, juga setelah server restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'katalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'orders.sqlite');
  const f = await fixture(t, { dbPath });
  f.set(ID, 'Harga', 95000);
  await f.read();
  f.state.down = true;
  assert.equal((await f.read()).products[ID].price, 95000);
  f.close();
  const again = await fixture(t, { dbPath, down: true });
  assert.equal((await again.order()).subtotal, 95000);
});

test('skrip Google versi lama: harga katalog dipakai dan Google tidak dipanggil terus', async t => {
  const f = await fixture(t, { reply: { ok: false, error: 'bad_request' } });
  assert.equal((await f.checkout.liveCatalog(brandSlug)).products[ID].price, f.original.products.find(p => p.id === ID).price);
  await f.checkout.liveCatalog(brandSlug);
  await f.checkout.liveCatalog(brandSlug);
  assert.equal(f.state.reads, 1);
  assert.equal(f.checkout.live.lastIssue, 'sheet_catalog_bad_request');
});

test('secret salah tidak bisa membaca isi spreadsheet', async t => {
  const f = await fixture(t);
  assert.deepEqual({ ...f.google.post(JSON.stringify({ secret: 'x'.repeat(40), brand: brandSlug, action: 'catalog' })) }, { ok: false, error: 'unauthorized' });
});

test('toples yang habis tidak bisa dimasukkan ke hampers', async t => {
  const f = await fixture(t);
  f.set(ID, 'Status', 'Habis');
  await f.read();
  const items = jars => ({ items: [{ product_id: 'paket-hampers', quantity: 1, jars }] });
  await assert.rejects(f.order(items(['sago-matcha', 'sago-matcha', ID])), { status: 409, message: /Nastar Klasik sedang habis/ });
  assert.equal((await f.order(items(['sago-matcha', 'sago-matcha', 'sago-matcha']))).subtotal, 10000);
});
