import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { Checkout } from '../checkout.mjs';
import { loadCatalogs, brandSlug, defaultStoreUrl } from '../config.mjs';
import { FakePayments } from './fake-payments.mjs';
import { TEST_PRICE, brand, productFromPath, productPath } from '../../src/brand.js';

const price = id => brand.products.find(product => product.id === id).price;

const merchant = { merchant_id: randomUUID(), secret_key: 'tocoks-secret' };

async function fixture(t) {
  const catalogs = await loadCatalogs();
  const payments = new FakePayments();
  const delivered = [];
  const fetchImpl = async (url, options) => {
    const expected = createHmac('sha256', merchant.secret_key).update(options.body).digest('hex');
    assert.equal(options.headers['X-AfiHub-Signature'], 'sha256=' + expected);
    delivered.push(JSON.parse(options.body));
    return Response.json({ success: true, data: { status: 'pending' } });
  };
  const checkout = new Checkout({ dbPath: ':memory:', catalogs, merchants: async () => ({ [brandSlug]: merchant }),
    payments, afihubUrl: 'https://afihub.test/api/v1/webhooks/custom', fetchImpl });
  t.after(() => checkout.close());
  return { checkout, payments, delivered };
}

const base = items => ({ brand_slug: brandSlug, items, checkout_key: randomUUID(), order_token: randomUUID(), session_token: 'click_tocoks', payment_method: 'qris',
  customer: { name: 'Pembeli', email: 'pembeli@example.test', phone: '0812', address: 'Jl. Kenanga 17, Bandung' },
  return_url: defaultStoreUrl + '/checkout/result' });

test('Paket Hampers memakai harga paket server dan nama berisi isi toples', async t => {
  const f = await fixture(t);
  const result = await f.checkout.create(base([{ product_id: 'paket-hampers', quantity: 1, jars: ['sago-matcha', 'nastar-klasik', 'nastar-klasik'], unit_price: 1 }]));
  assert.equal(result.subtotal, price('paket-hampers'));
  assert.equal(result.shipping, 15000);
  assert.equal(result.total, price('paket-hampers') + 15000);
  const order = f.checkout.get(result.order_id);
  assert.equal(order.items[0].name, 'Paket Hampers (Nastar Klasik ×2, Sago Matcha)');
  assert.deepEqual(order.items[0].jars, ['nastar-klasik', 'nastar-klasik', 'sago-matcha']);
});

test('isi hampers wajib tepat 3 toples dari katalog', async t => {
  const f = await fixture(t);
  for (const jars of [undefined, ['nastar-klasik'], ['nastar-klasik', 'sago-matcha', 'paket-hampers'], ['nastar-klasik', 'sago-matcha', 'kastengel'],
    ['nastar-klasik', 'nastar-klasik', 'nastar-klasik', 'nastar-klasik']]) {
    await assert.rejects(f.checkout.create(base([{ product_id: 'paket-hampers', quantity: 1, jars }])), /Paket Hampers/);
  }
  await assert.rejects(f.checkout.create(base([{ product_id: 'nastar-klasik', quantity: 1, jars: ['x'] }])), /tidak valid/);
});

test('hampers berbeda boleh digabung dengan toples satuan; komisi tanpa ongkir dan line key unik', async t => {
  const f = await fixture(t);
  const result = await f.checkout.create(base([
    { product_id: 'paket-hampers', quantity: 1, jars: ['nastar-klasik', 'choco-coconut-cheese', 'palm-sugar-cheese'] },
    { product_id: 'paket-hampers', quantity: 2, jars: ['sago-matcha', 'sago-matcha', 'sago-matcha'] },
    { product_id: 'nastar-klasik', quantity: 2 },
  ]));
  assert.equal(result.subtotal, price('paket-hampers') * 3 + price('nastar-klasik') * 2);
  assert.equal(result.shipping, result.subtotal >= 300000 ? 0 : 15000);
  await assert.rejects(f.checkout.create(base([
    { product_id: 'paket-hampers', quantity: 1, jars: ['sago-matcha', 'nastar-klasik', 'sago-matcha'] },
    { product_id: 'paket-hampers', quantity: 1, jars: ['nastar-klasik', 'sago-matcha', 'sago-matcha'] },
  ])), /tidak valid/);
  f.payments.paid(result.order_id);
  await f.checkout.notify({ originalPartnerReferenceNo: result.order_id });
  await f.checkout.tick();
  const sent = f.delivered[0];
  assert.equal(sent.amount, result.subtotal);
  assert.equal(new Set(sent.items.map(item => item.line_item_key)).size, 3);
  assert.ok(sent.items.every(item => !('jars' in item) && !('line_key' in item)));
  assert.equal(sent.items[0].sku, 'paket-hampers');
});

test('setiap produk punya URL sendiri dan URL asing tidak membuka produk', () => {
  for (const product of brand.products) assert.equal(productFromPath(productPath(product)), product);
  assert.equal(productFromPath(productPath(brand.products[0]) + '/'), brand.products[0]);
  for (const path of ['/', '/checkout', '/product/', '/product/tidak-ada', '/product/a/b']) assert.equal(productFromPath(path), null);
});

test('harga uji: semua produk sama dan tanpa harga coret; tanpa harga uji kembali ke harga katalog', () => {
  for (const product of brand.products) assert.equal(product.price, TEST_PRICE || (product.kind === 'hampers' ? 290000 : 90000), product.id);
  if (TEST_PRICE) assert.ok(brand.products.every(product => !product.compareAt));
});
