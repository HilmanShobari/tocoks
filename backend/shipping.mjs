// Ongkos kirim via RajaOngkir (Komerce, https://rajaongkir.komerce.id/api/v1).
// API key hanya dipakai di server: browser memanggil endpoint toko, bukan RajaOngkir.
// Cache + rate-limit disimpan di SQLite pesanan agar kuota RajaOngkir tidak boros.
import { createHmac } from 'node:crypto';

export const RAJAONGKIR_URL = 'https://rajaongkir.komerce.id/api/v1';
export const DEFAULT_COURIERS = 'jne:jnt:sicepat:anteraja:pos:tiki:ninja:lion';
const DESTINATION_TTL = 30 * 24 * 3600 * 1000; // Data wilayah jarang berubah.
const RATE_TTL = 6 * 3600 * 1000;
const PER_MINUTE = { search: 40, rates: 20 }; // Per IP pembeli.
const DEFAULT_UPSTREAM_PER_HOUR = 300; // Batas total panggilan ke RajaOngkir (semua pembeli).
// Layanan yang tidak cocok untuk paket kecil (kargo/barang khusus) disembunyikan.
const EXCLUDED_SERVICE = /dangerous|valuable|kargo|cargo|trucking|\bjtr\b|gokil|document|dokumen|\bdok\b/i;

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

// Nilai env sering tertempel dengan kutip, spasi, atau ikut "NAMA=" dari .env (mis. di dashboard hosting).
const cleanEnv = (value, name) => String(value ?? '').trim().replace(new RegExp(`^${name}\\s*=\\s*`), '').trim().replace(/^(['"])(.*)\1$/s, '$2').trim();

export function loadShippingConfig(env = process.env) {
  const read = name => cleanEnv(env[name], name);
  return {
    apiKey: read('RAJA_ONGKIR_API_KEY'),
    originId: read('RAJA_ONGKIR_ORIGIN_ID'),
    couriers: read('RAJA_ONGKIR_COURIERS').toLowerCase() || DEFAULT_COURIERS,
    upstreamPerHour: Number(read('RAJA_ONGKIR_MAX_CALLS_PER_HOUR')) || DEFAULT_UPSTREAM_PER_HOUR,
  };
}

/** Nama env RajaOngkir yang belum valid (tanpa nilainya), untuk log server. */
export function shippingConfigIssues(config) {
  const issues = [];
  if (!config.apiKey) issues.push('RAJA_ONGKIR_API_KEY kosong');
  if (!/^\d{1,9}$/.test(config.originId)) issues.push(config.originId ? 'RAJA_ONGKIR_ORIGIN_ID bukan angka' : 'RAJA_ONGKIR_ORIGIN_ID kosong');
  if (!/^[a-z]+(:[a-z]+)*$/.test(config.couriers)) issues.push('RAJA_ONGKIR_COURIERS tidak valid');
  return issues;
}

export const normalizeQuery = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
export const roundWeight = grams => Math.max(100, Math.ceil(grams / 100) * 100);

export class Shipping {
  constructor({ db, apiKey = '', originId = '', couriers = DEFAULT_COURIERS, upstreamPerHour = DEFAULT_UPSTREAM_PER_HOUR, fetchImpl = fetch, now = Date.now }) {
    this.db = db;
    this.apiKey = apiKey;
    this.originId = originId;
    this.couriers = couriers;
    this.upstreamPerHour = upstreamPerHour;
    this.fetch = fetchImpl;
    this.now = now;
    this.inflight = new Map();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS shipping_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS shipping_limits (bucket TEXT PRIMARY KEY, window_start INTEGER NOT NULL, hits INTEGER NOT NULL);
    `);
  }

  get enabled() {
    return Boolean(this.apiKey) && /^\d{1,9}$/.test(this.originId) && /^[a-z]+(:[a-z]+)*$/.test(this.couriers);
  }

  requireEnabled() {
    if (!this.enabled) fail('Ongkir otomatis belum dikonfigurasi di server toko.', 503);
  }

  // Jendela tetap: per menit untuk IP pembeli, per jam untuk total panggilan ke RajaOngkir.
  hit(bucket, windowMs, max, message) {
    const window = Math.floor(this.now() / windowMs);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.db.prepare('SELECT window_start, hits FROM shipping_limits WHERE bucket=?').get(bucket);
      if (current && current.window_start === window && current.hits >= max) fail(message, 429);
      this.db.prepare(`INSERT INTO shipping_limits(bucket,window_start,hits) VALUES (?,?,1)
        ON CONFLICT(bucket) DO UPDATE SET hits=CASE WHEN window_start=excluded.window_start THEN hits+1 ELSE 1 END, window_start=excluded.window_start`).run(bucket, window);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  limitClient(kind, ip) {
    const clientIp = typeof ip === 'string' && ip.trim() ? ip : 'unknown';
    const hash = createHmac('sha256', this.apiKey || 'shipping').update(clientIp).digest('hex');
    this.hit(`${kind}:${hash}`, 60000, PER_MINUTE[kind], 'Terlalu banyak permintaan ongkir. Coba lagi sebentar.');
  }

  readCache(key) {
    const row = this.db.prepare('SELECT value, expires_at FROM shipping_cache WHERE key=?').get(key);
    return row && row.expires_at > this.now() ? JSON.parse(row.value) : undefined;
  }

  writeCache(key, value, ttl) {
    this.db.prepare('INSERT INTO shipping_cache(key,value,expires_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at')
      .run(key, JSON.stringify(value), this.now() + ttl);
  }

  async cached(key, ttl, loader) {
    const hit = this.readCache(key);
    if (hit !== undefined) return hit;
    if (!this.inflight.has(key)) {
      this.inflight.set(key, (async () => {
        const value = await loader();
        this.writeCache(key, value, ttl);
        if (Math.random() < 0.02) this.db.prepare('DELETE FROM shipping_cache WHERE expires_at<?').run(this.now());
        return value;
      })().finally(() => this.inflight.delete(key)));
    }
    return this.inflight.get(key);
  }

  async request(path, options = {}) {
    this.hit('upstream', 3600000, this.upstreamPerHour, 'Layanan ongkir sedang sibuk. Coba lagi beberapa menit lagi.');
    let response;
    try {
      response = await this.fetch(RAJAONGKIR_URL + path, { ...options, redirect: 'error', signal: AbortSignal.timeout(12000),
        headers: { key: this.apiKey, Accept: 'application/json', ...options.headers } });
    } catch {
      fail('Layanan ongkir tidak dapat dihubungi. Coba lagi sebentar.', 502);
    }
    const result = await response.json().catch(() => null);
    // RajaOngkir membalas 404 bila wilayah/kurir tidak ditemukan: itu hasil kosong, bukan gangguan.
    if (response.status === 404 || result?.meta?.code === 404) return [];
    if (!response.ok || result?.meta?.code !== 200) fail('Layanan ongkir sedang bermasalah. Coba lagi sebentar.', 502);
    return Array.isArray(result.data) ? result.data : [];
  }

  async searchDestinations(query, ip) {
    this.requireEnabled();
    const q = normalizeQuery(query);
    if (q.length < 3 || q.length > 60 || !/^[\p{L}\p{N} .,'()/-]+$/u.test(q)) fail('Ketik minimal 3 huruf nama kecamatan, kelurahan, kota, atau kode pos.');
    this.limitClient('search', ip);
    const results = await this.cached(`dest:${q}`, DESTINATION_TTL, async () => {
      const data = await this.request(`/destination/domestic-destination?${new URLSearchParams({ search: q, limit: '15', offset: '0' })}`);
      return data.flatMap(row => Number.isInteger(row?.id) && typeof row.label === 'string' ? [{ id: row.id, label: row.label.slice(0, 200) }] : []);
    });
    // Label disimpan agar pesanan memakai teks wilayah resmi, bukan kiriman browser.
    for (const row of results) this.writeCache(`label:${row.id}`, row.label, DESTINATION_TTL);
    return results;
  }

  labelFor(destinationId) {
    return this.readCache(`label:${destinationId}`) || '';
  }

  async rates(destinationId, grams, ip) {
    this.requireEnabled();
    if (!Number.isInteger(destinationId) || destinationId < 1 || destinationId > 999999999) fail('Tujuan pengiriman tidak valid.');
    if (!Number.isInteger(grams) || grams < 1 || grams > 100000) fail('Berat paket tidak valid.');
    if (ip !== undefined) this.limitClient('rates', ip);
    const weight = roundWeight(grams);
    const options = await this.cached(`rate:${this.originId}:${destinationId}:${weight}:${this.couriers}`, RATE_TTL, async () => {
      const data = await this.request('/calculate/domestic-cost', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ origin: this.originId, destination: String(destinationId), weight: String(weight), courier: this.couriers, price: 'lowest' }),
      });
      const seen = new Set();
      return data.flatMap(row => {
        const cost = Number(row?.cost);
        if (typeof row?.code !== 'string' || typeof row.service !== 'string' || !Number.isInteger(cost) || cost <= 0 || cost > 10000000) return [];
        if (EXCLUDED_SERVICE.test(`${row.service} ${row.description || ''}`)) return [];
        const id = `${row.code}:${row.service}`;
        if (seen.has(id)) return [];
        seen.add(id);
        return [{ courier: row.code.slice(0, 20), courier_name: String(row.name || row.code).slice(0, 80), service: row.service.slice(0, 60),
          description: String(row.description || '').slice(0, 120), cost, etd: String(row.etd || '').slice(0, 30) }];
      }).sort((a, b) => a.cost - b.cost).slice(0, 20);
    });
    return { weight_grams: weight, options };
  }

  /** Harga ongkir resmi dari server untuk layanan yang dipilih pembeli. */
  async quote(destinationId, grams, courier, service) {
    const { weight_grams, options } = await this.rates(destinationId, grams);
    const option = options.find(item => item.courier === courier && item.service === service);
    if (!option) fail('Layanan kurir ini tidak tersedia lagi. Pilih ulang kurir pengiriman.', 409);
    return { ...option, weight_grams };
  }
}
