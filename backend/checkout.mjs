import { createAfihubClient, AfihubError } from './afihub/client.mjs';
import { sendResend, customerEmail, adminEmail, isEmail } from './email.mjs';
import { sendSheet, sheetConfigIssues, sheetOrder } from './sheets.mjs';
import { Shipping } from './shipping.mjs';
import { LiveCatalog } from './catalog.mjs';
import { isAvailable, liveOf } from '../src/live.js';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync } from 'node:fs';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const sha = value => createHash('sha256').update(value).digest('hex');
export const sameSecret = (a, b) => Boolean(a && b) && timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export const PAYMENT_METHODS = ['qris', 'va_bni'];

export class Checkout {
  constructor({ dbPath, catalogs, merchants, payments, quotaSecret = '', adminToken = '', afihubUrl, fetchImpl = fetch, email = {}, shipping = {}, sheet = {} }) {
    this.db = new DatabaseSync(dbPath);
    this.catalogs = catalogs;
    this.merchants = merchants;
    // Penyedia pembayaran (QoinHub): create(order, method) & status(order); lihat qoinhub.mjs.
    this.payments = payments;
    this.quotaSecret = quotaSecret || 'checkout-quota';
    this.adminToken = adminToken;
    this.afihubUrl = afihubUrl;
    this.fetch = fetchImpl;
    // Resend: apiKey + from wajib; admin = daftar email admin brand; tanpa keduanya email ditahan (bukan dibuang).
    this.email = { apiKey: email.apiKey || '', from: email.from || '', admin: (email.admin || []).filter(isEmail) };
    this.emailLocks = new Set();
    // Spreadsheet admin (Google Apps Script); nonaktif bila env belum lengkap.
    this.sheet = sheet;
    this.sheetEnabled = sheetConfigIssues(sheet).length === 0;
    this.sheetLocks = new Set();
    this.paymentLocks = new Map();
    this.busy = false;
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS orders (
        id TEXT PRIMARY KEY, brand TEXT NOT NULL, checkout_key TEXT NOT NULL, request_hash TEXT NOT NULL,
        token_hash TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE(brand, checkout_key)
      );
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL REFERENCES orders(id),
        event TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt INTEGER NOT NULL DEFAULT 0, delivered INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '', UNIQUE(order_id, event)
      );
      CREATE TABLE IF NOT EXISTS email_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL REFERENCES orders(id), kind TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '', UNIQUE(order_id, kind)
      );
      CREATE TABLE IF NOT EXISTS sheet_sync (
        order_id TEXT PRIMARY KEY REFERENCES orders(id), synced TEXT NOT NULL DEFAULT '', attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS checkout_limits (ip_hash TEXT PRIMARY KEY, window_start INTEGER NOT NULL, attempts INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS checkout_limits_window_idx ON checkout_limits(window_start);
    `);
    // After operator fixes configuration and restarts, allow one retry for blocked requests.
    for (const file of [dbPath, dbPath + '-wal', dbPath + '-shm']) {
      try { chmodSync(file, 0o600); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    // Harga & status dari spreadsheet menimpa this.catalogs.
    this.live = new LiveCatalog({ db: this.db, catalogs: this.catalogs, sheet, enabled: this.sheetEnabled, fetchImpl });
    this.shipping = new Shipping({ db: this.db, fetchImpl, ...shipping });
    this.db.prepare("UPDATE outbox SET next_attempt=0 WHERE delivered=0 AND last_error LIKE '%_requires_fix'").run();
    this.db.prepare("UPDATE email_outbox SET next_attempt=0 WHERE sent=0 AND last_error LIKE '%_requires_fix'").run();
    this.db.prepare("UPDATE sheet_sync SET next_attempt=0 WHERE last_error LIKE '%_requires_fix'").run();
  }

  get(id) {
    const row = this.db.prepare('SELECT data FROM orders WHERE id=?').get(id);
    return row ? JSON.parse(row.data) : null;
  }

  save(order) {
    this.db.prepare('UPDATE orders SET data=?, updated_at=? WHERE id=?').run(JSON.stringify(order), Date.now(), order.id);
  }

  async config(slug) { return (await this.merchants())[slug] || {}; }

  consumeCheckoutQuota(ip) {
    const clientIp = typeof ip === 'string' && ip.trim() ? ip : 'unknown';
    const ipHash = createHmac('sha256', this.quotaSecret).update(clientIp).digest('hex');
    const windowStart = Math.floor(Date.now() / 60000);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM checkout_limits WHERE window_start < ?').run(windowStart - 1440);
      const current = this.db.prepare('SELECT window_start, attempts FROM checkout_limits WHERE ip_hash=?').get(ipHash);
      if (current && current.window_start === windowStart && current.attempts >= 30) fail('Terlalu banyak checkout. Coba lagi sebentar.', 429);
      if (current && current.window_start === windowStart) {
        this.db.prepare('UPDATE checkout_limits SET attempts=attempts+1 WHERE ip_hash=?').run(ipHash);
      } else {
        this.db.prepare('INSERT INTO checkout_limits(ip_hash,window_start,attempts) VALUES (?,?,1) ON CONFLICT(ip_hash) DO UPDATE SET window_start=excluded.window_start,attempts=1').run(ipHash, windowStart);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  catalog(slug) {
    const catalog = this.catalogs[slug];
    if (!catalog) fail('Brand tidak dikenal.');
    return catalog;
  }

  /** Harga & status terbaru untuk browser. */
  async liveCatalog(slug) {
    this.catalog(slug);
    await this.live.refresh();
    return liveOf(this.catalog(slug));
  }

  parseItems(catalog, rawItems) {
    if (!Array.isArray(rawItems) || !rawItems.length || rawItems.length > 30) fail('Keranjang tidak valid.');
    const seen = new Set();
    const jarProducts = catalog.products.filter(product => product.kind !== 'hampers');
    return rawItems.map(item => {
      const product = catalog.products.find(product => product.id === item.product_id);
      if (!product || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99) fail('Produk atau jumlah tidak valid.');
      if (!isAvailable(product)) fail(`${product.name} sedang habis. Hapus dari keranjang.`, 409);
      let lineKey = product.id;
      let name = product.name;
      let jars;
      if (product.kind === 'hampers') {
        // Paket Hampers: harga paket dari katalog server, isi wajib tepat N toples dari katalog yang sama.
        const slots = catalog.hamperSlots || 3;
        if (!Array.isArray(item.jars) || item.jars.length !== slots || item.jars.some(id => typeof id !== 'string' || !jarProducts.some(jar => jar.id === id))) {
          fail(`Isi Paket Hampers harus tepat ${slots} toples dari katalog.`);
        }
        const empty = jarProducts.find(jar => item.jars.includes(jar.id) && !isAvailable(jar));
        if (empty) fail(`${empty.name} sedang habis. Ganti isi hampers di keranjang.`, 409);
        jars = [...item.jars].sort();
        lineKey = `${product.id}:${jars.join('+')}`;
        const counts = jars.reduce((map, id) => map.set(id, (map.get(id) || 0) + 1), new Map());
        name = `${product.name} (${[...counts].map(([id, n]) => jarProducts.find(jar => jar.id === id).name + (n > 1 ? ` ×${n}` : '')).join(', ')})`;
      } else if (item.jars !== undefined) fail('Produk atau jumlah tidak valid.');
      if (seen.has(lineKey)) fail('Produk atau jumlah tidak valid.');
      seen.add(lineKey);
      return { product_id: product.id, name, quantity: item.quantity, unit_price: product.price, gross_amount: product.price * item.quantity,
        ...(jars ? { jars, line_key: lineKey } : {}) };
    });
  }

  // Berat kirim (gram) dihitung server dari katalog, bukan dari browser.
  weightOf(catalog, items) {
    return items.reduce((sum, item) => {
      const product = catalog.products.find(product => product.id === item.product_id);
      return sum + (product.shipWeight || catalog.shipWeight || 1000) * item.quantity;
    }, 0);
  }

  shippingStatus(slug) {
    this.catalog(slug);
    return { enabled: this.shipping.enabled };
  }

  async shippingDestinations(slug, query, context = {}) {
    this.catalog(slug);
    return this.shipping.searchDestinations(query, context.ip);
  }

  async shippingRates(input, context = {}) {
    const catalog = this.catalog(input?.brand_slug);
    const items = this.parseItems(catalog, input.items);
    return this.shipping.rates(input.destination_id, this.weightOf(catalog, items), context.ip);
  }

  // Pilihan kurir dari browser hanya berupa ID; harga selalu diambil ulang dari RajaOngkir/cache server.
  parseShippingChoice(raw) {
    const choice = raw || {};
    if (!Number.isInteger(choice.destination_id) || choice.destination_id < 1) fail('Pilih kecamatan/kelurahan tujuan pengiriman.');
    if (typeof choice.courier !== 'string' || !/^[a-z]{2,20}$/.test(choice.courier) || typeof choice.service !== 'string' || !choice.service || choice.service.length > 60) fail('Pilih kurir pengiriman.');
    const label = typeof choice.destination_label === 'string' ? choice.destination_label.trim().slice(0, 200) : '';
    return { destination_id: choice.destination_id, courier: choice.courier, service: choice.service, destination_label: label,
      expected_cost: Number.isInteger(choice.cost) ? choice.cost : undefined };
  }

  async create(input, context = {}) {
    if (!this.payments?.enabled) fail('Pembayaran QoinHub belum dikonfigurasi di server.', 503);
    this.consumeCheckoutQuota(context.ip);
    await this.live.refresh();
    const catalog = this.catalog(input.brand_slug);
    const merchant = await this.config(catalog.slug);
    if (!/^[a-zA-Z0-9-]{16,80}$/.test(input.checkout_key || '')) fail('checkout_key wajib berupa ID unik per percobaan checkout.');
    const items = this.parseItems(catalog, input.items);
    // Halaman yang sudah lama terbuka bisa masih menampilkan harga lama: pembeli harus melihat harga baru dulu.
    if (input.expected_subtotal !== undefined && input.expected_subtotal !== items.reduce((sum, item) => sum + item.gross_amount, 0)) fail('Harga produk berubah. Periksa ulang total lalu bayar.', 409);
    const method = input.payment_method;
    if (!PAYMENT_METHODS.includes(method)) fail('Pilih metode pembayaran: QRIS atau Virtual Account BNI.');

    const customer = input.customer || {};
    for (const [field, max] of Object.entries({ name: 120, email: 254, phone: 30, address: 500 })) {
      if (typeof customer[field] !== 'string' || !customer[field].trim() || customer[field].length > max) fail(`Data ${field} tidak valid.`);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) fail('Email tidak valid.');
    let returnUrl;
    try { returnUrl = new URL(input.return_url); } catch { fail('Alamat kembali tidak valid.'); }
    const storeOrigin = new URL(merchant.store_url || catalog.origin).origin;
    if (returnUrl.origin !== storeOrigin || returnUrl.pathname !== '/checkout/result' || returnUrl.username || returnUrl.password) fail('Alamat kembali harus milik website brand.');
    const sessionToken = input.session_token ?? '';
    if (typeof sessionToken !== 'string' || sessionToken.length > 256 || (sessionToken && !/^[a-zA-Z0-9_-]+$/.test(sessionToken))) fail('ID klik tidak valid.');
    const choice = this.shipping.enabled ? this.parseShippingChoice(input.shipping) : null;
    const requestHash = sha(JSON.stringify({ items, customer, sessionToken, storeOrigin, method,
      ...(choice ? { shipping: [choice.destination_id, choice.courier, choice.service] } : {}) }));
    let order;
    const existing = this.db.prepare('SELECT * FROM orders WHERE brand=? AND checkout_key=?').get(catalog.slug, input.checkout_key);
    if (existing) {
      if (existing.request_hash !== requestHash) fail('checkout_key sudah digunakan untuk pesanan berbeda.', 409);
      if (!sameSecret(existing.token_hash, sha(input.order_token || ''))) fail('Token pesanan wajib untuk mengulang checkout.', 403);
      order = JSON.parse(existing.data);
    } else {
      const token = input.order_token;
      if (typeof token !== 'string' || !/^[a-zA-Z0-9-]{32,128}$/.test(token)) fail('Token pesanan tidak valid.');
      const subtotal = items.reduce((sum, item) => sum + item.gross_amount, 0);
      // Aturan lama hanya dipakai bila RajaOngkir belum dikonfigurasi (RAJA_ONGKIR_ORIGIN_ID kosong).
      let shipping = subtotal >= 300000 ? 0 : 15000;
      let shippingDetail;
      const orderCustomer = { ...customer };
      if (choice) {
        const quote = await this.shipping.quote(choice.destination_id, this.weightOf(catalog, items), choice.courier, choice.service);
        if (choice.expected_cost !== undefined && choice.expected_cost !== quote.cost) fail('Ongkir untuk kurir ini berubah. Periksa ulang total lalu bayar.', 409);
        const label = this.shipping.labelFor(choice.destination_id) || choice.destination_label;
        if (!label) fail('Pilih ulang kecamatan/kelurahan tujuan pengiriman.');
        shipping = quote.cost;
        shippingDetail = { provider: 'rajaongkir', destination_id: choice.destination_id, destination_label: label, courier: quote.courier,
          courier_name: quote.courier_name, service: quote.service, description: quote.description, etd: quote.etd, weight_grams: quote.weight_grams, cost: quote.cost };
        orderCustomer.city = label;
      }
      returnUrl.search = '';
      returnUrl.hash = '';
      order = { id: randomUUID(), brand_slug: catalog.slug, customer: orderCustomer, items, afihub_click_id: sessionToken, session_token: sessionToken,
        merchant_id: merchant.merchant_id || '', customer_fingerprint: sha(customer.email.trim().toLowerCase()),
        customer_ip: context.ip || '', customer_user_agent: context.userAgent || '',
        subtotal, shipping, ...(shippingDetail ? { shipping_detail: shippingDetail } : {}), total: subtotal + shipping, currency: 'IDR', status: 'creating',
        payment_method: method, payment: null, return_url: returnUrl.href, created_at: new Date().toISOString() };
      // Nomor referensi ke QoinHub = ID pesanan (36 karakter, unik, aman untuk partnerReferenceNo/trxId).
      order.payment_reference = order.id;
      returnUrl.searchParams.set('order_id', order.id);
      order.return_url = returnUrl.href;
      this.db.prepare('INSERT INTO orders VALUES (?,?,?,?,?,?,?)').run(order.id, catalog.slug, input.checkout_key, requestHash, sha(token), JSON.stringify(order), Date.now());
    }
    try { if (!order.payment) await this.ensurePayment(order); }
    finally { await this.syncSheetSoon(order.id); }
    return this.publicOrder(this.get(order.id));
  }

  async ensurePayment(order) {
    if (!this.paymentLocks.has(order.id)) {
      this.paymentLocks.set(order.id, this.createPayment(this.get(order.id)).finally(() => this.paymentLocks.delete(order.id)));
    }
    return this.paymentLocks.get(order.id);
  }

  async createPayment(order) {
    if (order.payment) return;
    try {
      const payment = await this.payments.create(order, order.payment_method);
      order.payment = payment;
      order.status = 'pending';
      this.save(order);
    } catch (error) {
      order.status = 'invoice_error';
      order.payment_error = String(error.providerCode || 'error').slice(0, 20);
      this.save(order);
      throw error;
    }
  }

  publicOrder(order) {
    const sync = this.db.prepare('SELECT COUNT(*) AS pending FROM outbox WHERE order_id=? AND delivered=0').get(order.id);
    const payment = order.payment;
    return { order_id: order.id, brand_slug: order.brand_slug, status: order.status, payment_method: order.payment_method,
      payment: payment ? { method: payment.method, qr_content: payment.qr_content, va_number: payment.va_number, bank: payment.bank,
        expires_at: payment.expires_at } : null,
      subtotal: order.subtotal, shipping: order.shipping, total: order.total, currency: order.currency,
      ...(order.shipping_detail ? { courier: `${order.shipping_detail.courier.toUpperCase()} ${order.shipping_detail.service}` } : {}),
      afihub_sync: sync.pending ? 'pending' : ['paid', 'fulfilled', 'completed', 'refunded', 'cancelled'].includes(order.status) ? 'sent' : 'waiting_payment' };
  }

  authorizeOrder(id, slug, token) {
    const row = this.db.prepare('SELECT * FROM orders WHERE id=? AND brand=?').get(id, slug);
    if (!row || !sameSecret(row.token_hash, sha(token || ''))) fail('Pesanan tidak ditemukan atau token tidak valid.', 404);
    return JSON.parse(row.data);
  }

  async status(id, slug, token) {
    const order = this.authorizeOrder(id, slug, token);
    const now = Date.now();
    if (order.payment && ['pending', 'creating', 'invoice_error'].includes(order.status) &&
        now - Number(order.last_status_check_at || 0) >= 10000) {
      order.last_status_check_at = now;
      this.save(order);
      try { this.applyPayment(order, await this.payments.status(order)); }
      catch { /* Status tersimpan tetap jujur saat QoinHub tidak bisa dihubungi. Worker mencoba lagi. */ }
    }
    // Tanpa worker permanen (mis. serverless), email terkirim saat halaman hasil memeriksa status.
    await this.sendEmails(id);
    await this.syncSheetSoon(id);
    return this.publicOrder(this.get(id));
  }

  transition(order, status, event = '') {
    const current = this.get(order.id);
    if (current.status === status) return;
    // Expired/pending callbacks must never regress a paid/refunded order.
    if (['refunded', 'cancelled'].includes(current.status)) return;
    if (['expired', 'failed'].includes(status) && !['pending', 'creating', 'invoice_error'].includes(current.status)) return;
    if (status === 'paid' && ['paid', 'fulfilled', 'completed'].includes(current.status)) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      current.status = status;
      if (status === 'paid' && !current.paid_at) current.paid_at = new Date().toISOString();
      this.save(current);
      if (event) this.db.prepare('INSERT OR IGNORE INTO outbox(order_id,event,status) VALUES (?,?,?)').run(current.id, event, status);
      // Email pembayaran dicatat dalam transaksi yang sama: tidak hilang bila proses mati, tidak terkirim dua kali.
      if (status === 'paid') this.db.prepare("INSERT OR IGNORE INTO email_outbox(order_id,kind) VALUES (?,'customer'),(?,'admin')").run(current.id, current.id);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  // Hanya hasil query status ke QoinHub yang dipakai; nominal & mata uang wajib cocok sebelum pesanan dianggap lunas.
  applyPayment(order, result) {
    if (result.state === 'paid') {
      if ((result.currency || 'IDR') !== 'IDR' || !Number.isFinite(result.amount) || result.amount < order.total) fail('Nominal pembayaran tidak cocok.');
      this.transition(order, 'paid', 'order.paid');
    } else if (result.state === 'expired') this.transition(order, 'expired');
    else if (result.state === 'failed') this.transition(order, 'failed');
  }

  // Notifikasi QoinHub: isi tidak dipercaya, hanya dipakai untuk menemukan pesanan lalu status ditanyakan ulang.
  async notify(payload) {
    const reference = [payload?.originalPartnerReferenceNo, payload?.partnerReferenceNo, payload?.trxId]
      .find(value => typeof value === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(value));
    const row = reference ? this.db.prepare("SELECT data FROM orders WHERE json_extract(data,'$.payment_reference')=?").get(reference) : null;
    if (!row) return { ignored: true };
    const order = JSON.parse(row.data);
    if (!order.payment || !['pending', 'creating', 'invoice_error'].includes(order.status)) return { accepted: true };
    order.last_status_check_at = Date.now();
    this.save(order);
    this.applyPayment(order, await this.payments.status(order));
    await this.sendEmails(order.id);
    await this.syncSheetSoon(order.id);
    return { accepted: true };
  }

  // Kirim email yang jatuh tempo (opsional hanya untuk satu pesanan). Tidak pernah melempar error.
  async sendEmails(orderId) {
    const rows = orderId
      ? this.db.prepare('SELECT * FROM email_outbox WHERE sent=0 AND next_attempt<=? AND order_id=? ORDER BY id').all(Date.now(), orderId)
      : this.db.prepare('SELECT * FROM email_outbox WHERE sent=0 AND next_attempt<=? ORDER BY id LIMIT 20').all(Date.now());
    for (const row of rows) {
      if (this.emailLocks.has(row.id)) continue;
      this.emailLocks.add(row.id);
      try { await this.deliverEmail(row); } finally { this.emailLocks.delete(row.id); }
    }
  }

  async deliverEmail(row) {
    try {
      const { apiKey, from, admin } = this.email;
      if (!apiKey || !from) throw new Error('email_not_configured_requires_fix');
      const order = this.get(row.order_id);
      const brand = this.catalogs[order.brand_slug];
      const toCustomer = row.kind === 'customer';
      const to = toCustomer ? [order.customer.email] : admin;
      if (!to.length || !to.every(isEmail)) throw new Error(toCustomer ? 'customer_email_invalid_requires_fix' : 'admin_email_not_configured_requires_fix');
      const message = toCustomer ? customerEmail(order, brand) : adminEmail(order, brand);
      await sendResend({ fetchImpl: this.fetch, apiKey, from, to, ...message,
        replyTo: toCustomer ? admin[0] : order.customer.email,
        // Resend menolak duplikat dengan key yang sama: aman untuk retry & instance paralel.
        idempotencyKey: `${order.id}/${row.kind}` });
      this.db.prepare("UPDATE email_outbox SET sent=1,attempts=attempts+1,last_error='' WHERE id=?").run(row.id);
    } catch (error) {
      const attempts = row.attempts + 1;
      const status = error.status;
      // Konfigurasi/isi salah (4xx kecuali 429) tidak akan sembuh dengan retry: tunggu perbaikan + restart.
      const permanent = error.message.endsWith('_requires_fix') || (status >= 400 && status < 500 && status !== 429);
      const code = error.message.endsWith('_requires_fix') ? error.message : status ? `resend_${status}${permanent ? '_requires_fix' : ''}` : 'email_delivery_failed';
      const next = permanent ? Number.MAX_SAFE_INTEGER : Date.now() + Math.min(600000, 1000 * 2 ** Math.min(attempts, 9));
      this.db.prepare('UPDATE email_outbox SET attempts=?,next_attempt=?,last_error=? WHERE id=?').run(attempts, next, code, row.id);
    }
  }

  // Kirim di latar supaya pembeli tidak menunggu Google; worker mengulang bila gagal.
  // Di serverless proses berhenti setelah respons, jadi di sana harus ditunggu.
  async syncSheetSoon(id) {
    const job = this.syncSheet(id);
    if (process.env.VERCEL) await job;
  }

  // Salin pesanan yang status/tagihannya berbeda dari yang terakhir terkirim ke spreadsheet. Tidak pernah melempar error.
  async syncSheet(orderId) {
    if (!this.sheetEnabled) return;
    try {
      // Pesanan uji lama (sebelum QoinHub) tidak punya payment_method dan tidak ikut disalin.
      const rows = this.db.prepare(`SELECT o.data, COALESCE(s.attempts,0) AS attempts FROM orders o LEFT JOIN sheet_sync s ON s.order_id=o.id
        WHERE json_extract(o.data,'$.payment_method') IS NOT NULL AND json_extract(o.data,'$.status')<>'creating'
        AND COALESCE(s.synced,'')<>json_extract(o.data,'$.status')||'|'||COALESCE(json_extract(o.data,'$.payment.provider_reference'),'')
        AND COALESCE(s.next_attempt,0)<=? AND (? IS NULL OR o.id=?) ORDER BY json_extract(o.data,'$.created_at') LIMIT 20`)
        .all(Date.now(), orderId ?? null, orderId ?? null);
      for (const row of rows) {
        const order = JSON.parse(row.data);
        if (this.sheetLocks.has(order.id)) continue;
        this.sheetLocks.add(order.id);
        try { await this.deliverSheet(order, row.attempts); } finally { this.sheetLocks.delete(order.id); }
      }
    } catch { /* Database ditutup saat server berhenti; pesanan tersalin setelah server menyala lagi. */ }
  }

  async deliverSheet(order, previousAttempts) {
    const save = this.db.prepare(`INSERT INTO sheet_sync(order_id,synced,attempts,next_attempt,last_error) VALUES (?,?,?,?,?)
      ON CONFLICT(order_id) DO UPDATE SET synced=CASE WHEN excluded.synced='' THEN synced ELSE excluded.synced END,
      attempts=excluded.attempts,next_attempt=excluded.next_attempt,last_error=excluded.last_error`);
    let failure;
    try {
      await sendSheet({ fetchImpl: this.fetch, ...this.sheet, brand: order.brand_slug, order: sheetOrder(order) });
    } catch (error) { failure = error.message.startsWith('sheet_') ? error.message : 'sheet_delivery_failed'; }
    if (!failure) { save.run(order.id, `${order.status}|${order.payment?.provider_reference ?? ''}`, 0, 0, ''); return; }
    const attempts = previousAttempts + 1;
    const next = failure.endsWith('_requires_fix') ? Number.MAX_SAFE_INTEGER : Date.now() + Math.min(600000, 5000 * 2 ** Math.min(attempts, 7));
    save.run(order.id, '', attempts, next, failure);
  }

  updateStatus(id, slug, status, token) {
    if (!sameSecret(this.adminToken, token)) fail('Akses server brand diperlukan.', 401);
    const order = this.get(id);
    if (!order || order.brand_slug !== slug) fail('Pesanan tidak ditemukan.', 404);
    const allowed = {
      fulfilled: ['paid', 'fulfilled'], completed: ['paid', 'fulfilled', 'completed'],
      refunded: ['paid', 'fulfilled', 'completed', 'refunded'], cancelled: ['paid', 'fulfilled', 'completed', 'cancelled'],
    };
    if (!allowed[status]) fail('Status tidak didukung.');
    if (!allowed[status].includes(order.status)) fail('Pesanan harus sudah dibayar dan status tidak boleh mundur.', 409);
    this.transition(order, status, `order.${status}`);
    return this.publicOrder(this.get(id));
  }

  async tick() {
    this.live.refresh(0).catch(() => {});
    if (this.busy) return;
    this.busy = true;
    try {
      // Oldest checked orders first: a failing provider cannot starve newer orders forever.
      const rows = this.db.prepare("SELECT data FROM orders WHERE json_extract(data,'$.status') IN ('pending','creating','invoice_error') ORDER BY updated_at LIMIT 20").all();
      for (const row of rows) {
        const order = JSON.parse(row.data);
        try {
          // Pesanan lama dari Xendit (sebelum QoinHub) tidak dibuatkan tagihan baru.
          if (!order.payment_method) this.transition(order, 'expired');
          else if (!order.payment) await this.ensurePayment(order);
          else this.applyPayment(order, await this.payments.status(order));
        } catch { /* Keep the persistent order available for reconciliation. */ }
        this.db.prepare('UPDATE orders SET updated_at=? WHERE id=?').run(Date.now(), order.id);
      }
      const events = this.db.prepare(`SELECT * FROM outbox WHERE delivered=0 AND next_attempt<=?
        AND NOT EXISTS(SELECT 1 FROM outbox earlier WHERE earlier.order_id=outbox.order_id AND earlier.id<outbox.id AND earlier.delivered=0)
        ORDER BY id LIMIT 20`).all(Date.now());
      for (const event of events) await this.deliver(event);
      await this.sendEmails();
      await this.syncSheet();
    } finally { this.busy = false; }
  }

  async deliver(event) {
    try {
      const order = this.get(event.order_id);
      const config = await this.config(order.brand_slug);
      if (!config.merchant_id || !config.secret_key) throw new Error('merchant_not_configured');
      if (order.merchant_id && order.merchant_id !== config.merchant_id) throw new Error('merchant_mapping_changed');
      if (!order.merchant_id) { order.merchant_id = config.merchant_id; this.save(order); }
      const destination = new URL(this.afihubUrl);
      const allowHttp = destination.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]', '::1'].includes(destination.hostname);
      if (destination.protocol !== 'https:' && !allowHttp) throw new Error('afihub_https_required');
      const client = createAfihubClient({ merchantId: config.merchant_id, secret: config.secret_key,
        url: destination.href, allowHttp, fetchImpl: (url, options) => this.fetch(url, { ...options, redirect: 'error' }) });
      await client.sendOrder({ order_id: order.id, session_token: order.afihub_click_id ?? order.session_token ?? '',
        amount: order.subtotal, currency: 'IDR', customer_fingerprint: order.customer_fingerprint,
        customer_ip: order.customer_ip, customer_user_agent: order.customer_user_agent,
        items: order.items.map((item, index) => ({ product_id: item.product_id, name: item.name, quantity: item.quantity,
          unit_price: item.unit_price, gross_amount: item.gross_amount, sku: item.sku || item.product_id,
          line_item_key: item.line_item_key || (order.afihub_click_id === undefined ? `${item.product_id}::${index}` : `${order.id}:${item.line_key || item.product_id}`) }))
      }, { status: event.status, paymentVerified: ['paid', 'fulfilled', 'completed', 'refunded', 'cancelled'].includes(order.status) });
      this.db.prepare("UPDATE outbox SET delivered=1,last_error='' WHERE id=?").run(event.id);
    } catch (error) {
      const attempts = event.attempts + 1;
      if (error instanceof AfihubError && !error.retryable) {
        this.db.prepare('UPDATE outbox SET attempts=?,next_attempt=?,last_error=? WHERE id=?').run(attempts, Number.MAX_SAFE_INTEGER, error.code + '_requires_fix', event.id);
        return;
      }
      const delay = Math.min(300000, 1000 * 2 ** Math.min(attempts, 8));
      // No customer payloads or credentials in retry logs.
      this.db.prepare('UPDATE outbox SET attempts=?,next_attempt=?,last_error=? WHERE id=?').run(attempts, Date.now() + delay, error.message === 'merchant_not_configured' ? error.message : 'delivery_failed', event.id);
    }
  }

  close() { this.db.close(); }
}
