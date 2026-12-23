// Mengambil harga & status terbaru dari server sebelum toko ditampilkan.
// Server tidak menjawab: pakai data terakhir di browser ini, lalu src/brand.js. Harga akhir tetap dihitung server saat checkout.
import { allJars, brand, syncJars } from './brand.js';
import { applyLive, isVisible } from './live.js';
import { configureStage } from './sequence.js';

const API_BASE = (import.meta.env.VITE_CHECKOUT_API_URL || '/api/v1').replace(/\/$/, '');
const KEY = 'store-catalog:' + brand.slug;

export async function loadCatalog() {
  let live = null;
  try {
    const response = await fetch(API_BASE + '/storefront/catalog?brand_slug=' + encodeURIComponent(brand.slug), { signal: AbortSignal.timeout(3000) });
    live = response.ok ? (await response.json()).data : null;
  } catch { /* Pakai data tersimpan di bawah. */ }
  try {
    if (live?.products) window.localStorage.setItem(KEY, JSON.stringify(live));
    else live = JSON.parse(window.localStorage.getItem(KEY) || 'null');
  } catch { /* Penyimpanan browser opsional. */ }
  applyLive(brand, live);
  syncJars();
  configureStage(allJars.map(isVisible));
}
