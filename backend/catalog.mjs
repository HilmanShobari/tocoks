// Harga dan status produk dari Google Spreadsheet (spreadsheet/Code.gs, file "Produk ...").
// Isi sel yang tidak valid diabaikan dan nilai terakhir yang benar tetap dipakai; Google mati tidak menghentikan toko.
import { applyLive, liveOf } from '../src/live.js';
import { fetchSheetCatalog } from './sheets.mjs';

const STATUS = { Aktif: 'active', Habis: 'soldout', Sembunyikan: 'hidden' };
const PO = { Buka: true, Tutup: false };
export const PRICE_MIN = 1000;
export const PRICE_MAX = 10000000;
const FRESH_MS = 45000;
const RETRY_MS = 30000;

const number = value => (typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN);
const between = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

/** Isi spreadsheet -> data live yang sudah divalidasi. current = nilai yang sedang berlaku. */
export function parseSheetCatalog(raw, current) {
  const live = structuredClone(current);
  const issues = [];
  for (const [id, product] of Object.entries(live.products)) {
    const row = raw?.products?.find(entry => entry?.id === id);
    if (!row) { issues.push(`${id}: baris tidak ada`); continue; }
    const price = number(row.price);
    if (between(price, PRICE_MIN, PRICE_MAX)) {
      product.price = price;
      const compareAt = number(row.compare_at);
      product.compareAt = between(compareAt, price + 1, PRICE_MAX) ? compareAt : null;
    } else issues.push(`${id}: harga tidak valid`);
    if (Object.hasOwn(STATUS, row.status)) product.status = STATUS[row.status];
    else issues.push(`${id}: status tidak valid`);
  }
  if (live.poClosesAt) {
    const settings = raw?.settings || {};
    const date = String(settings.po_closes || '');
    const closes = `${date}T23:59:59+07:00`;
    if (/^20\d\d-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(closes))) live.poClosesAt = closes;
    else issues.push('tanggal tutup PO tidak valid');
    const ready = String(settings.ready || '').trim();
    if (ready && ready.length <= 60) live.ready = ready;
    else issues.push('estimasi selesai tidak valid');
    const xxl = settings.xxl === '' ? NaN : number(settings.xxl);
    if (between(xxl, 0, 1000000)) live.sizeSurcharge = xxl ? { XXL: xxl } : {};
    else issues.push('tambahan harga XXL tidak valid');
    for (const id of Object.keys(live.volumes)) {
      if (Object.hasOwn(PO, settings['po_' + id])) live.volumes[id] = PO[settings['po_' + id]];
      else issues.push(`PO ${id} tidak valid`);
    }
  }
  return { live, issues };
}

export class LiveCatalog {
  constructor({ db, catalogs, sheet, enabled, fetchImpl }) {
    Object.assign(this, { db, catalogs, sheet, enabled, fetch: fetchImpl, next: 0, running: null, lastIssue: '' });
    db.exec('CREATE TABLE IF NOT EXISTS live_catalog (brand TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL)');
    if (!enabled) return;
    // Setelah restart, harga terakhir dari spreadsheet langsung berlaku walau Google sedang mati.
    for (const slug of Object.keys(catalogs)) {
      const row = db.prepare('SELECT data FROM live_catalog WHERE brand=?').get(slug);
      if (row) this.apply(slug, JSON.parse(row.data));
    }
  }

  // Objek baru, bukan diubah di tempat: checkout yang sedang berjalan tetap memakai satu katalog utuh.
  apply(slug, live) { this.catalogs[slug] = applyLive(structuredClone(this.catalogs[slug]), live); }

  /** Memperbarui bila sudah lewat 45 detik. Menunggu paling lama waitMs; sisanya lanjut di belakang. */
  async refresh(waitMs = 2000) {
    if (!this.enabled) return;
    if (!this.running && Date.now() >= this.next) this.running = this.load().finally(() => { this.running = null; });
    if (!this.running) return;
    let timer;
    await Promise.race([this.running, new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
    clearTimeout(timer);
  }

  async load() {
    try {
      for (const slug of Object.keys(this.catalogs)) {
        const raw = await fetchSheetCatalog({ fetchImpl: this.fetch, ...this.sheet, brand: slug });
        const { live, issues } = parseSheetCatalog(raw, liveOf(this.catalogs[slug]));
        this.db.prepare('INSERT INTO live_catalog VALUES (?,?,?) ON CONFLICT(brand) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at')
          .run(slug, JSON.stringify(live), Date.now());
        this.apply(slug, live);
        this.report(issues.join('; '));
      }
      this.next = Date.now() + FRESH_MS;
    } catch (error) {
      this.next = Date.now() + RETRY_MS;
      this.report(/^sheet_\w+$/.test(error.message) ? error.message : 'sheet_unreachable');
    }
  }

  report(issue) {
    if (issue && issue !== this.lastIssue) console.warn(`Spreadsheet produk: ${issue}. Nilai terakhir yang benar tetap dipakai.`);
    this.lastIssue = issue;
  }
}
