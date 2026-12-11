import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVerify, createSign, generateKeyPairSync } from 'node:crypto';
import { Qoinhub, loadQoinhubConfig, qoinhubConfigIssues, symmetricSignature, snapTimestamp, SANDBOX_URL } from '../qoinhub.mjs';

const merchantKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const qoinKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const exportPem = (key, type) => key.export({ type, format: 'pem' });

function fixture({ responses = {}, now = () => Date.now() } = {}) {
  const config = loadQoinhubConfig({ QOINHUB_CLIENT_KEY: 'client-key', QOINHUB_CLIENT_SECRET: 'client-secret',
    QOINHUB_PRIVATE_KEY: exportPem(merchantKeys.privateKey, 'pkcs8'), QOINHUB_PUBLIC_KEY: exportPem(qoinKeys.publicKey, 'spki'),
    QOINHUB_QRIS_MERCHANT_ID: 'QRIS-MID' });
  const calls = [];
  const fetchImpl = async (url, options) => {
    const path = new URL(url).pathname;
    calls.push({ url, path, headers: options.headers, body: JSON.parse(options.body) });
    if (path === '/ordersnap/api/v1.0/access-token/b2b') return Response.json({ responseCode: '2007300', responseMessage: 'Successful', accessToken: 'tok-1', expiresIn: '900', tokenType: 'Bearer' });
    const reply = responses[path];
    return typeof reply === 'function' ? reply(JSON.parse(options.body)) : Response.json(reply || { responseCode: '4040000', responseMessage: 'Not Found' }, { status: reply ? 200 : 404 });
  };
  return { qoin: new Qoinhub(config, { fetchImpl, now }), calls, config };
}
const order = { id: '7d1c2e1a-1111-4222-8333-944455556666', payment_reference: '7d1c2e1a-1111-4222-8333-944455556666', total: 264000,
  customer: { name: 'Rika Ayu Lestari', email: 'rika@example.test', phone: '0812-3456-7890' },
  items: [{ product_id: 'nastar-klasik', name: 'Nastar Klasik', quantity: 2, unit_price: 125000 }] };

test('config: default sandbox, missing credentials are listed by name only', () => {
  const config = loadQoinhubConfig({});
  assert.equal(config.baseUrl, SANDBOX_URL);
  assert.deepEqual(qoinhubConfigIssues(config), ['QOINHUB_CLIENT_KEY', 'QOINHUB_CLIENT_SECRET', 'QOINHUB_PRIVATE_KEY', 'QOINHUB_QRIS_MERCHANT_ID']);
  assert.equal(loadQoinhubConfig({ QOINHUB_ENV: 'production' }).baseUrl, 'https://api.qoinhub.id');
  assert.equal(loadQoinhubConfig({ NODE_ENV: 'production' }).baseUrl, 'https://api.qoinhub.id');
  assert.equal(loadQoinhubConfig({ NODE_ENV: 'production', QOINHUB_ENV: 'sandbox' }).baseUrl, SANDBOX_URL);
  // Override base URL (mock lokal) tidak berlaku di production.
  assert.equal(loadQoinhubConfig({ QOINHUB_ENV: 'production', QOINHUB_BASE_URL: 'http://127.0.0.1:1' }).baseUrl, 'https://api.qoinhub.id');
  assert.throws(() => loadQoinhubConfig({ QOINHUB_ENV: 'prod' }), /sandbox atau production/);
});

test('QRIS: B2B token is RSA-signed, request is HMAC-SHA512 signed, amount uses two decimals', async () => {
  const f = fixture({ responses: { '/ordersnap/api/v1.0/qr/qr-mpm-generate': { responseCode: '2004700', responseMessage: 'Successful',
    referenceNo: 'QH-REF-1', partnerReferenceNo: order.payment_reference, qrContent: '000201010212...' } } });
  const payment = await f.qoin.create(order, 'qris');
  assert.equal(payment.qr_content, '000201010212...'); assert.equal(payment.provider_reference, 'QH-REF-1');
  const [token, call] = f.calls;
  assert.equal(token.headers['X-CLIENT-KEY'], 'client-key');
  assert.ok(createVerify('RSA-SHA256').update(`client-key|${token.headers['X-TIMESTAMP']}`).verify(merchantKeys.publicKey, token.headers['X-SIGNATURE'], 'base64'));
  assert.match(token.headers['X-TIMESTAMP'], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+07:00$/);
  assert.equal(call.headers.Authorization, 'Bearer tok-1');
  assert.equal(call.headers['X-PARTNER-ID'], 'client-key');
  assert.match(call.headers['X-EXTERNAL-ID'], /^\d{20,36}$/);
  const expected = symmetricSignature({ secret: 'client-secret', method: 'POST', path: call.path, token: 'tok-1', body: JSON.stringify(call.body), timestamp: call.headers['X-TIMESTAMP'] });
  assert.equal(call.headers['X-SIGNATURE'], expected);
  assert.deepEqual(call.body.amount, { value: '264000.00', currency: 'IDR' });
  assert.equal(call.body.merchantId, 'QRIS-MID');
  assert.equal(call.body.partnerReferenceNo, order.payment_reference);
  assert.deepEqual(call.body.additionalInfo.customerDetails, { email: 'rika@example.test', firstName: 'Rika', lastName: 'Ayu Lestari', phone: '0812-3456-7890' });
  // Token dipakai ulang sampai hampir kedaluwarsa.
  await f.qoin.create(order, 'qris');
  assert.equal(f.calls.filter(item => item.path.endsWith('/access-token/b2b')).length, 1);
});

test('VA BNI: channel code, phone normalised, amount and trxId must match', async () => {
  const f = fixture({ responses: { '/ordersnap/api/v1.0/transfer-va/create-va': body => Response.json({ responseCode: '2002700', responseMessage: 'Successful',
    referenceNo: 'QH-VA-1', virtualAccountData: { virtualAccountNo: '  8808123456789012 ', trxId: body.trxId, totalAmount: { value: body.totalAmount.value, currency: 'IDR' } } }) } });
  const payment = await f.qoin.create(order, 'va_bni');
  assert.equal(payment.va_number, '8808123456789012'); assert.equal(payment.bank, 'BNI');
  const call = f.calls.at(-1);
  assert.equal(call.body.additionalInfo.enabledH2Hpayments, 'BNI');
  assert.equal(call.body.virtualAccountPhone, '6281234567890');
  assert.equal(call.body.trxId, order.payment_reference);
  const bad = fixture({ responses: { '/ordersnap/api/v1.0/transfer-va/create-va': { responseCode: '2002700', virtualAccountData: { virtualAccountNo: '8808123456789012', trxId: order.id, totalAmount: { value: '1.00' } } } } });
  await assert.rejects(bad.qoin.create(order, 'va_bni'), /Nominal/);
});

test('provider errors surface the SNAP response code without secrets', async () => {
  const f = fixture({ responses: { '/ordersnap/api/v1.0/qr/qr-mpm-generate': () => Response.json({ responseCode: '4014700', responseMessage: 'Unauthorized. Invalid Signature' }, { status: 401 }) } });
  await assert.rejects(f.qoin.create(order, 'qris'), error => error.providerCode === '4014700' && /4014700/.test(error.message) && !/client-secret/.test(error.message));
  assert.equal(f.qoin.token, null, 'token cache dibuang setelah 401');
});

test('status mapping: 00 paid with amount, 08/expired, 05/06/09 failed, others pending', async () => {
  const now = Date.now();
  const f = fixture({ now: () => now, responses: {
    '/ordersnap/api/v1.0/qr/qr-mpm-query': { responseCode: '2005100', latestTransactionStatus: '00', amount: { value: '264000.00', currency: 'IDR' } },
    '/ordersnap/api/v1.0/transfer-va/status': { responseCode: '2002600', virtualAccountData: { paymentFlagStatus: '03', paidAmount: { value: '0.00', currency: 'IDR' } } } } });
  const future = new Date(now + 60000).toISOString();
  assert.deepEqual(await f.qoin.status({ payment: { method: 'qris', reference: 'r', provider_reference: 'p', expires_at: future } }), { state: 'paid', amount: 264000, currency: 'IDR', code: '00' });
  assert.equal((await f.qoin.status({ payment: { method: 'va_bni', reference: 'r', va_number: '1', expires_at: future } })).state, 'pending');
  assert.equal((await f.qoin.status({ payment: { method: 'va_bni', reference: 'r', va_number: '1', expires_at: new Date(now - 1).toISOString() } })).state, 'expired');
  for (const code of ['05', '06', '09']) assert.equal(f.qoin.mapStatus(code, 0, 'IDR', { expires_at: future }).state, 'failed');
  assert.equal(f.qoin.mapStatus('08', 0, 'IDR', { expires_at: future }).state, 'expired');
});

test('inbound: QoinHub token request must be signed by QoinHub key; notify token is stateless and expires', () => {
  let now = Date.now();
  const f = fixture({ now: () => now });
  const timestamp = snapTimestamp(new Date(now));
  const signature = createSign('RSA-SHA256').update(`QoinSnap|${timestamp}`).sign(qoinKeys.privateKey, 'base64');
  assert.throws(() => f.qoin.issueInboundToken({ 'x-client-key': 'QoinSnap', 'x-timestamp': timestamp, 'x-signature': 'forged' }), /Signature/);
  const issued = f.qoin.issueInboundToken({ 'x-client-key': 'QoinSnap', 'x-timestamp': timestamp, 'x-signature': signature });
  assert.equal(issued.responseCode, '2007300');
  // Instance lain (serverless) dengan secret sama menerima token yang sama.
  const other = fixture({ now: () => now });
  other.qoin.verifyInbound({ authorization: 'Bearer ' + issued.accessToken });
  assert.throws(() => f.qoin.verifyInbound({ authorization: 'Bearer ' + issued.accessToken.replace(/.$/, 'x') }), /Token/);
  now += 901e3;
  assert.throws(() => f.qoin.verifyInbound({ authorization: 'Bearer ' + issued.accessToken }), /Token/);
});
