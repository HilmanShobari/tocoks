// QoinHub BI-SNAP: QRIS (MPM) dan Virtual Account (BNI) host-to-host.
// Kunci & secret hanya dibaca dari env server; tidak pernah dikirim ke browser atau ditulis ke log.
import { createHash, createHmac, createSign, createVerify, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const SANDBOX_URL = 'https://dev-sb-api-hw.qoinhub.id';
export const PRODUCTION_URL = 'https://api.qoinhub.id';
const fail = (message, status = 502, code = '') => { throw Object.assign(new Error(message), { status, providerCode: code }); };

// "2026-12-11T14:12:50+07:00" (WIB), format X-TIMESTAMP SNAP.
export function snapTimestamp(date = new Date()) {
  return new Date(date.getTime() + 7 * 3600e3).toISOString().slice(0, 19) + '+07:00';
}
export const amountValue = rupiah => `${Math.round(rupiah)}.00`;
const pem = (value, type) => {
  if (!value) return '';
  const text = value.replace(/\\n/g, '\n').trim();
  if (text.includes('-----BEGIN')) return text;
  // Isi base64 tanpa header juga diterima (umum di dashboard payment gateway).
  return `-----BEGIN ${type}-----\n${text.replace(/\s+/g, '').match(/.{1,64}/g).join('\n')}\n-----END ${type}-----`;
};

export function loadQoinhubConfig(env = process.env) {
  // QOINHUB_ENV menang; bila kosong, server NODE_ENV=production otomatis memakai QoinHub production.
  const mode = env.QOINHUB_ENV || (env.NODE_ENV === 'production' ? 'production' : 'sandbox');
  if (!['sandbox', 'production'].includes(mode)) throw new Error('QOINHUB_ENV harus sandbox atau production.');
  const sandbox = mode === 'sandbox';
  return {
    // QOINHUB_BASE_URL hanya untuk uji lokal (mock); di production selalu host resmi QoinHub.
    baseUrl: sandbox ? (env.QOINHUB_BASE_URL || SANDBOX_URL) : PRODUCTION_URL,
    sandbox,
    clientKey: env.QOINHUB_CLIENT_KEY || '',
    clientSecret: env.QOINHUB_CLIENT_SECRET || '',
    privateKey: pem(env.QOINHUB_PRIVATE_KEY || '', 'PRIVATE KEY'),
    // Public key milik QoinHub, untuk memverifikasi permintaan token saat QoinHub mengirim notifikasi.
    qoinhubPublicKey: pem(env.QOINHUB_PUBLIC_KEY || '', 'PUBLIC KEY'),
    channelId: env.QOINHUB_CHANNEL_ID || '95221',
    qrisMerchantId: env.QOINHUB_QRIS_MERCHANT_ID || '',
    qrisTerminalId: env.QOINHUB_QRIS_TERMINAL_ID || '',
    vaChannel: env.QOINHUB_VA_CHANNEL || 'BNI',
    qrisMinutes: Number(env.QOINHUB_QRIS_MINUTES || 30),
    vaHours: Number(env.QOINHUB_VA_HOURS || 24),
  };
}

export function qoinhubConfigIssues(config) {
  const missing = [];
  if (!config.clientKey) missing.push('QOINHUB_CLIENT_KEY');
  if (!config.clientSecret) missing.push('QOINHUB_CLIENT_SECRET');
  if (!config.privateKey) missing.push('QOINHUB_PRIVATE_KEY');
  if (!config.qrisMerchantId) missing.push('QOINHUB_QRIS_MERCHANT_ID');
  return missing;
}

// SNAP symmetric signature: HMAC-SHA512(secret, METHOD:path:token:sha256hex(minified body):timestamp), base64.
export function symmetricSignature({ secret, method, path, token, body, timestamp }) {
  const digest = createHash('sha256').update(body || '').digest('hex').toLowerCase();
  return createHmac('sha512', secret).update(`${method}:${path}:${token}:${digest}:${timestamp}`).digest('base64');
}

export const METHODS = { qris: 'QRIS', va_bni: 'Virtual Account BNI' };

export class Qoinhub {
  constructor(config, { fetchImpl = fetch, now = () => Date.now() } = {}) {
    this.config = config;
    this.fetch = fetchImpl;
    this.now = now;
    this.token = null;
  }

  get enabled() { return qoinhubConfigIssues(this.config).length === 0; }

  async accessToken() {
    if (this.token && this.token.expires > this.now()) return this.token.value;
    if (!this.tokenPromise) {
      this.tokenPromise = (async () => {
        const timestamp = snapTimestamp(new Date(this.now()));
        const signature = createSign('RSA-SHA256').update(`${this.config.clientKey}|${timestamp}`).sign(this.config.privateKey, 'base64');
        const data = await this.send('/ordersnap/api/v1.0/access-token/b2b', { grantType: 'client_credentials', additionalInfo: {} },
          { 'X-TIMESTAMP': timestamp, 'X-SIGNATURE': signature, 'X-CLIENT-KEY': this.config.clientKey });
        if (typeof data.accessToken !== 'string' || !data.accessToken) fail('Token QoinHub tidak valid.');
        const seconds = Math.max(60, Number(data.expiresIn) || 900);
        this.token = { value: data.accessToken, expires: this.now() + (seconds - 60) * 1000 };
        return this.token.value;
      })().finally(() => { this.tokenPromise = null; });
    }
    return this.tokenPromise;
  }

  async send(path, payload, headers) {
    const body = JSON.stringify(payload);
    let response;
    try {
      response = await this.fetch(this.config.baseUrl + path, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/json', ...headers } });
    } catch { fail('Layanan pembayaran tidak dapat dihubungi. Coba lagi sebentar.'); }
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { fail(`Layanan pembayaran belum berhasil (${response.status}).`, 502, `http_${response.status}`); }
    const code = String(data.responseCode || '');
    if (!response.ok || !code.startsWith('200')) {
      fail(`Layanan pembayaran belum berhasil (${code || response.status}${data.responseMessage ? ': ' + String(data.responseMessage).slice(0, 120) : ''}).`, 502, code);
    }
    return data;
  }

  async call(path, payload, externalId) {
    const token = await this.accessToken();
    const timestamp = snapTimestamp(new Date(this.now()));
    const body = JSON.stringify(payload);
    const signature = symmetricSignature({ secret: this.config.clientSecret, method: 'POST', path, token, body, timestamp });
    try {
      return await this.send(path, payload, { Authorization: `Bearer ${token}`, 'X-TIMESTAMP': timestamp, 'X-SIGNATURE': signature,
        'X-PARTNER-ID': this.config.clientKey, 'X-EXTERNAL-ID': externalId || this.externalId(), 'CHANNEL-ID': this.config.channelId });
    } catch (error) {
      // Token kedaluwarsa/dicabut: buang cache supaya permintaan berikutnya meminta token baru.
      if (/^401/.test(error.providerCode || '')) this.token = null;
      throw error;
    }
  }

  // X-EXTERNAL-ID wajib unik per hari; angka 36 digit acak cukup.
  externalId() { return `${Date.now()}${randomInt(1e9, 1e10)}${randomInt(1e9, 1e10)}`.slice(0, 36); }

  // Membuat tagihan. Mengembalikan data pembayaran yang aman ditampilkan ke pembeli.
  async create(order, method) {
    const expires = new Date(this.now() + (method === 'qris' ? this.config.qrisMinutes * 60e3 : this.config.vaHours * 3600e3));
    const reference = order.payment_reference;
    const [firstName, ...rest] = order.customer.name.trim().split(/\s+/);
    if (method === 'qris') {
      const data = await this.call('/ordersnap/api/v1.0/qr/qr-mpm-generate', {
        partnerReferenceNo: reference,
        amount: { value: amountValue(order.total), currency: 'IDR' },
        merchantId: this.config.qrisMerchantId,
        ...(this.config.qrisTerminalId ? { terminalId: this.config.qrisTerminalId } : {}),
        validityPeriod: snapTimestamp(expires),
        additionalInfo: {
          items: order.items.map(item => ({ id: item.product_id, name: item.name.slice(0, 100), quantity: String(item.quantity),
            price: { value: amountValue(item.unit_price), currency: 'IDR' } })),
          customerDetails: { email: order.customer.email, firstName: firstName.slice(0, 50), lastName: rest.join(' ').slice(0, 50) || firstName.slice(0, 50), phone: order.customer.phone },
        },
      });
      if (typeof data.qrContent !== 'string' || !data.qrContent) fail('QRIS tidak diterima dari layanan pembayaran.');
      if (data.partnerReferenceNo && data.partnerReferenceNo !== reference) fail('QRIS tidak cocok dengan pesanan.');
      return { method, provider: 'qoinhub', reference, provider_reference: String(data.referenceNo || ''), qr_content: data.qrContent, expires_at: expires.toISOString() };
    }
    if (method === 'va_bni') {
      const data = await this.call('/ordersnap/api/v1.0/transfer-va/create-va', {
        virtualAccountName: order.customer.name.slice(0, 255),
        virtualAccountEmail: order.customer.email,
        virtualAccountPhone: order.customer.phone.replace(/\D/g, '').replace(/^0/, '62').slice(0, 30),
        trxId: reference,
        totalAmount: { value: amountValue(order.total), currency: 'IDR' },
        expiredDate: snapTimestamp(expires),
        additionalInfo: { enabledH2Hpayments: this.config.vaChannel },
      });
      const va = data.virtualAccountData || {};
      const number = String(va.virtualAccountNo || '').trim();
      if (!/^\d{6,28}$/.test(number)) fail('Nomor virtual account tidak diterima dari layanan pembayaran.');
      if (va.trxId && va.trxId !== reference) fail('Virtual account tidak cocok dengan pesanan.');
      if (va.totalAmount?.value && Number(va.totalAmount.value) !== order.total) fail('Nominal virtual account tidak cocok.');
      return { method, provider: 'qoinhub', reference, provider_reference: String(data.referenceNo || ''), va_number: number, bank: 'BNI',
        expires_at: va.expiredDate ? new Date(va.expiredDate).toISOString() : expires.toISOString() };
    }
    fail('Metode pembayaran tidak didukung.', 400);
  }

  // Status dari QoinHub (bukan dari browser/notifikasi): 'paid' | 'pending' | 'expired' | 'failed'.
  async status(order) {
    const payment = order.payment;
    if (payment.method === 'qris') {
      const data = await this.call('/ordersnap/api/v1.0/qr/qr-mpm-query', { originalReferenceNo: payment.provider_reference,
        originalPartnerReferenceNo: payment.reference, serviceCode: '47' });
      const amount = Number(data.amount?.value);
      return this.mapStatus(String(data.latestTransactionStatus || ''), amount, data.amount?.currency, payment);
    }
    const data = await this.call('/ordersnap/api/v1.0/transfer-va/status', { virtualAccountNo: payment.va_number, trxId: payment.reference });
    const va = data.virtualAccountData || {};
    const paidAmount = Number(va.paidAmount?.value);
    return this.mapStatus(String(va.paymentFlagStatus || ''), paidAmount, va.paidAmount?.currency, payment);
  }

  mapStatus(code, amount, currency, payment) {
    // 00 sukses, 01 initiated, 02 paying, 03 pending, 04 refunded, 05 cancelled, 06 failed, 07 not found, 08 expired, 09 rejected.
    if (code === '00') return { state: 'paid', amount, currency: currency || 'IDR', code };
    const expired = Date.parse(payment.expires_at) <= this.now();
    if (code === '08' || (['01', '03', '07'].includes(code) && expired)) return { state: 'expired', code };
    if (['05', '06', '09'].includes(code)) return { state: 'failed', code };
    return { state: 'pending', code };
  }

  // ---- Permintaan masuk dari QoinHub (notifikasi pembayaran) ----
  // QoinHub meminta token ke merchant dulu (asymmetric), lalu mengirim notifikasi dengan Bearer token itu.
  // Isi notifikasi tidak dipercaya: server selalu menanyakan ulang status ke QoinHub sebelum mengubah pesanan,
  // jadi token di sini hanya penyaring. Token stateless (HMAC) supaya jalan di banyak instance serverless.
  issueInboundToken(headers) {
    const timestamp = headers['x-timestamp'] || '';
    const skew = Math.abs(Date.parse(timestamp) - this.now());
    if (!timestamp || !Number.isFinite(skew) || skew > 15 * 60e3) fail('Timestamp tidak valid.', 401, '4017300');
    if (this.config.qoinhubPublicKey) {
      let valid = false;
      try { valid = createVerify('RSA-SHA256').update(`${headers['x-client-key'] || ''}|${timestamp}`).verify(this.config.qoinhubPublicKey, headers['x-signature'] || '', 'base64'); }
      catch { valid = false; }
      if (!valid) fail('Signature tidak valid.', 401, '4017300');
    }
    const expiry = String(this.now() + 900e3);
    const nonce = randomBytes(12).toString('base64url');
    const mac = createHmac('sha256', this.config.clientSecret).update(`inbound:${expiry}:${nonce}`).digest('base64url');
    return { responseCode: '2007300', responseMessage: 'Successful', accessToken: `${expiry}.${nonce}.${mac}`, tokenType: 'Bearer', expiresIn: '900', additionalInfo: {} };
  }

  verifyInbound(headers) {
    const [expiry, nonce, mac] = String(headers.authorization || '').replace(/^Bearer /, '').split('.');
    const expected = expiry && nonce ? createHmac('sha256', this.config.clientSecret).update(`inbound:${expiry}:${nonce}`).digest('base64url') : '';
    if (!mac || mac.length !== expected.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(expected)) || Number(expiry) <= this.now()) {
      fail('Token tidak valid.', 401, '4017301');
    }
  }
}
