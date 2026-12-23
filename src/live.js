// Harga, status produk, dan pengaturan PO yang bisa diubah dari spreadsheet tanpa redeploy.
// Dipakai server (backend/catalog.mjs) dan browser (src/catalog.js); src/brand.js adalah nilai awalnya.
export const isAvailable = product => (product?.status || 'active') === 'active';
export const isVisible = product => product?.status !== 'hidden';

/** Bagian katalog yang bisa berubah; ini juga isi GET /storefront/catalog. */
export function liveOf(catalog) {
  return {
    products: Object.fromEntries(catalog.products.map(p => [p.id, { price: p.price, compareAt: p.compareAt || null, status: p.status || 'active' }])),
    ...(catalog.poClosesAt ? { poClosesAt: catalog.poClosesAt, ready: catalog.production.ready, sizeSurcharge: { ...catalog.sizeSurcharge },
      volumes: Object.fromEntries(catalog.volumes.map(v => [v.id, v.poOpen])) } : {}),
  };
}

/** Menimpa nilai katalog dengan data live. Produk yang tidak ada di data live tidak berubah. */
export function applyLive(catalog, live) {
  for (const product of catalog.products) {
    const next = live?.products?.[product.id];
    if (!next || !Number.isInteger(next.price) || next.price <= 0) continue;
    product.price = next.price;
    product.status = next.status;
    if (next.compareAt > next.price) product.compareAt = next.compareAt;
    else delete product.compareAt;
  }
  if (catalog.poClosesAt && live?.poClosesAt) {
    catalog.poClosesAt = live.poClosesAt;
    catalog.production.ready = live.ready;
    catalog.sizeSurcharge = { ...live.sizeSurcharge };
    for (const volume of catalog.volumes) if (typeof live.volumes?.[volume.id] === 'boolean') volume.poOpen = live.volumes[volume.id];
  }
  return catalog;
}
