import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Checkout } from '../checkout.mjs';
import { createApp } from '../server.mjs';
import { loadCatalogs, brandSlug, defaultStoreUrl } from '../config.mjs';
import { loadShippingConfig, shippingConfigIssues } from '../shipping.mjs';

// Khusus brand ini: 1 Paket Hampers (1.800 g) + 1 toples (500 g) = 2.300 g.
const sampleItems = () => [{ product_id: 'paket-hampers', quantity: 1, jars: ['nastar-klasik', 'sago-matcha', 'palm-sugar-cheese'] }, { product_id: 'nastar-klasik', quantity: 1 }];
const SAMPLE_GRAMS = 2300;
const SUBTOTAL = 290000 + 90000;

const RO_KEY = 'ro-test-key-never-leaks';
const destinations = [
  { id: 8118, label: 'BALUNGBANG JAYA, BOGOR BARAT - KOTA, BOGOR, JAWA BARAT, 16116', province_name: 'JAWA BARAT' },
  { id: 8119, label: 'BUBULAK, BOGOR BARAT - KOTA, BOGOR, JAWA BARAT, 16115', province_name: 'JAWA BARAT' },
];
const costs = [
  { name: 'Jalur Nugraha Ekakurir (JNE)', code: 'jne', service: 'REG', description: 'Layanan Reguler', cost: 10000, etd: '1 day' },
  { name: 'SiCepat Express', code: 'sicepat', service: 'HALU', description: 'Ekonomis', cost: 8500, etd: '3-5 day' },
  { name: 'POS Indonesia (POS)', code: 'pos', service: 'PAKETPOS DANGEROUS GOODS', description: 'Pdg', cost: 16500, etd: '3 day' },
  { name: 'SiCepat Express', code: 'sicepat', service: 'GOKIL', description: 'Kargo', cost: 18300, etd: '3-5 day' },
];

async function fixture(t, { shipping = { apiKey: RO_KEY, originId: '17485' }, cost = 10000 } = {}) {
  const catalogs = await loadCatalogs();
  const calls = { search: 0, cost: 0, bodies: [] };
  const invoices = new Map();
  const fetchImpl = async (url, options = {}) => {
    if (url.startsWith('https://rajaongkir.komerce.id/api/v1/')) {
      assert.equal(options.headers.key, RO_KEY);
      if (url.includes('/destination/domestic-destination')) {
        calls.search++;
        return Response.json({ meta: { code: 200, status: 'success' }, data: destinations });
      }
      assert.equal(new URL(url).pathname, '/api/v1/calculate/domestic-cost');
      calls.cost++;
      calls.bodies.push(Object.fromEntries(new URLSearchParams(String(options.body))));
      return Response.json({ meta: { code: 200, status: 'success' }, data: costs.map((row, i) => i === 0 ? { ...row, cost } : row) });
    }
    if (url.startsWith('https://api.xendit.co/')) {
      if (options.method === 'POST') {
        const request = JSON.parse(options.body);
        const invoice = { id: 'inv_' + request.external_id, external_id: request.external_id, invoice_url: 'https://checkout.xendit.co/test',
          amount: request.amount, currency: 'IDR', status: 'PENDING', fees: request.fees };
        invoices.set(invoice.id, invoice);
        return Response.json(invoice);
      }
      return Response.json([]);
    }
    throw new Error('unexpected fetch ' + url);
  };
  const checkout = new Checkout({ dbPath: ':memory:', catalogs, merchants: async () => ({}), apiKey: 'xnd_development_test',
    afihubUrl: 'https://afihub.test/api/v1/webhooks/custom', fetchImpl, shipping });
  t.after(() => checkout.close());
  return { checkout, calls, invoices, set cost(value) { cost = value; } };
}

const order = (shipping, extra = {}) => ({ brand_slug: brandSlug, items: sampleItems(), checkout_key: randomUUID(), order_token: randomUUID(),
  customer: { name: 'Pembeli', email: 'pembeli@example.test', phone: '0812', address: 'Jl. Contoh No. 1' },
  return_url: defaultStoreUrl + '/checkout/result', shipping, ...extra });

test('cari tujuan lewat server: key hanya di header ke RajaOngkir, hasil di-cache', async t => {
  const f = await fixture(t);
  const first = await f.checkout.shippingDestinations(brandSlug, '  Bogor   Barat ', { ip: '1.1.1.1' });
  assert.deepEqual(first, destinations.map(({ id, label }) => ({ id, label })));
  await f.checkout.shippingDestinations(brandSlug, 'bogor barat', { ip: '1.1.1.2' });
  assert.equal(f.calls.search, 1);
  await assert.rejects(f.checkout.shippingDestinations(brandSlug, 'bo', { ip: '1.1.1.1' }), /minimal 3/);
  await assert.rejects(f.checkout.shippingDestinations('brand-lain', 'bogor', { ip: '1.1.1.1' }), /Brand tidak dikenal/);
});

test('rate-limit per IP untuk pencarian dan tarif', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 40; i++) await f.checkout.shippingDestinations(brandSlug, 'bogor', { ip: '9.9.9.9' });
  await assert.rejects(f.checkout.shippingDestinations(brandSlug, 'bogor', { ip: '9.9.9.9' }), error => error.status === 429);
  await f.checkout.shippingDestinations(brandSlug, 'bogor', { ip: '9.9.9.8' });
  for (let i = 0; i < 20; i++) await f.checkout.shippingRates({ brand_slug: brandSlug, destination_id: 8118, items: sampleItems() }, { ip: '7.7.7.7' });
  await assert.rejects(f.checkout.shippingRates({ brand_slug: brandSlug, destination_id: 8118, items: sampleItems() }, { ip: '7.7.7.7' }), error => error.status === 429);
  assert.equal(f.calls.cost, 1);
});

test('tarif: berat dari katalog server, layanan kargo disaring, urut termurah', async t => {
  const f = await fixture(t);
  const result = await f.checkout.shippingRates({ brand_slug: brandSlug, destination_id: 8118, items: sampleItems(), weight: 1 }, { ip: '1.1.1.1' });
  assert.equal(result.weight_grams, SAMPLE_GRAMS);
  assert.equal(f.calls.bodies[0].weight, String(SAMPLE_GRAMS));
  assert.equal(f.calls.bodies[0].origin, '17485');
  assert.equal(f.calls.bodies[0].destination, '8118');
  assert.deepEqual(result.options.map(o => `${o.courier}:${o.service}`), ['sicepat:HALU', 'jne:REG']);
  await assert.rejects(f.checkout.shippingRates({ brand_slug: brandSlug, destination_id: 'x', items: sampleItems() }, { ip: '1.1.1.1' }), /Tujuan/);
});

test('checkout memakai ongkir hasil hitung server; angka dari browser tidak dipercaya', async t => {
  const f = await fixture(t);
  await f.checkout.shippingDestinations(brandSlug, 'bogor', { ip: '1.1.1.1' });
  await assert.rejects(f.checkout.create(order({ destination_id: 8118, courier: 'jne', service: 'REG', cost: 1 })), error => error.status === 409);
  await assert.rejects(f.checkout.create(order({ destination_id: 8118, courier: 'jne', service: 'KILAT' })), error => error.status === 409);
  await assert.rejects(f.checkout.create(order(undefined)), /tujuan/);
  const result = await f.checkout.create(order({ destination_id: 8118, courier: 'jne', service: 'REG', cost: 10000, destination_label: 'PALSU' }));
  assert.equal(result.shipping, 10000);
  assert.equal(result.total, SUBTOTAL + 10000);
  assert.equal(result.courier, 'JNE REG');
  const saved = f.checkout.get(result.order_id);
  assert.equal(saved.shipping_detail.destination_label, destinations[0].label);
  assert.equal(saved.shipping_detail.weight_grams, SAMPLE_GRAMS);
  assert.equal(saved.customer.city, destinations[0].label);
  const invoice = f.invoices.get(saved.invoice_id);
  assert.equal(invoice.amount, SUBTOTAL + 10000);
  assert.deepEqual(invoice.fees, [{ type: 'Ongkir JNE REG', value: 10000 }]);
});

test('ongkir berubah setelah cache kedaluwarsa: checkout menolak sampai pembeli melihat harga baru', async t => {
  const f = await fixture(t, { cost: 12000 });
  await assert.rejects(f.checkout.create(order({ destination_id: 8118, courier: 'jne', service: 'REG', cost: 10000, destination_label: 'BALUNGBANG JAYA' })), /berubah/);
  const result = await f.checkout.create(order({ destination_id: 8118, courier: 'jne', service: 'REG', cost: 12000, destination_label: 'BALUNGBANG JAYA' }));
  assert.equal(result.shipping, 12000);
});

test('tanpa origin RajaOngkir: ongkir lama tetap jalan dan endpoint ongkir menolak dengan jelas', async t => {
  const f = await fixture(t, { shipping: { apiKey: RO_KEY, originId: '' } });
  assert.deepEqual(f.checkout.shippingStatus(brandSlug), { enabled: false });
  await assert.rejects(f.checkout.shippingDestinations(brandSlug, 'bogor', {}), error => error.status === 503);
  const result = await f.checkout.create(order(undefined));
  assert.equal(result.total, SUBTOTAL + result.shipping);
  assert.equal(f.calls.search + f.calls.cost, 0);
});

test('HTTP: endpoint ongkir tidak pernah membocorkan API key', async t => {
  const f = await fixture(t);
  const server = createApp(f.checkout);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/api/v1/storefront/shipping`;
  const config = await (await fetch(`${base}/config?brand_slug=${brandSlug}`)).text();
  const search = await (await fetch(`${base}/destinations?brand_slug=${brandSlug}&q=bogor`)).text();
  const rates = await fetch(`${base}/rates`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ brand_slug: brandSlug, destination_id: 8118, items: sampleItems() }) });
  assert.equal(rates.status, 200);
  const text = config + search + await rates.text();
  assert.ok(text.includes('"enabled":true') && text.includes('BUBULAK') && text.includes('HALU'));
  assert.ok(!text.includes(RO_KEY));
});

test('konfigurasi env: nama variabel RajaOngkir', () => {
  const config = loadShippingConfig({ RAJA_ONGKIR_API_KEY: 'k', RAJA_ONGKIR_ORIGIN_ID: ' 17485 ' });
  assert.equal(config.apiKey, 'k');
  assert.equal(config.originId, '17485');
  assert.match(config.couriers, /^[a-z:]+$/);
});

test('konfigurasi env: salah tempel di dashboard hosting tetap terbaca, masalah dilaporkan tanpa nilai', () => {
  const config = loadShippingConfig({ RAJA_ONGKIR_API_KEY: ' "abc123" \n', RAJA_ONGKIR_ORIGIN_ID: 'RAJA_ONGKIR_ORIGIN_ID="17673"', RAJA_ONGKIR_COURIERS: ' JNE:Pos ' });
  assert.equal(config.apiKey, 'abc123');
  assert.equal(config.originId, '17673');
  assert.equal(config.couriers, 'jne:pos');
  assert.deepEqual(shippingConfigIssues(config), []);
  const bad = shippingConfigIssues(loadShippingConfig({ RAJA_ONGKIR_ORIGIN_ID: 'Cakung' }));
  assert.deepEqual(bad, ['RAJA_ONGKIR_API_KEY kosong', 'RAJA_ONGKIR_ORIGIN_ID bukan angka']);
  assert.ok(!bad.join().includes('Cakung'));
});
