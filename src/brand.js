// Katalog TOCOK'S. Dibaca frontend dan backend (backend/config.mjs).
// Harga di sini hanya nilai awal: bila spreadsheet "Produk TOCOK'S" aktif, harga dan status mengikuti spreadsheet.
import { isVisible } from './live.js';

export const brand = {
  slug: 'tocoks',
  name: "TOCOK'S",
  descriptor: 'Premium Homemade Cookies',
  tagline: 'Semua rasa favorit, dalam satu gigitan.',
  whatsapp: '62895396850847',
  whatsappDisplay: '0895-3968-50847',
  htmlTitle: "TOCOK'S — Premium Homemade Cookies",
  port: 3021,
  hamperSlots: 3,
  // Berat kirim (gram, termasuk kemasan) per produk untuk hitung ongkir RajaOngkir di server.
  shipWeight: 500,
  products: [
    {
      id: 'nastar-klasik',
      kind: 'jar',
      name: 'Nastar Klasik',
      short: 'Nastar',
      weight: '350 g',
      price: 90000,
      compareAt: 100000,
      tagline: 'Selai nanas lembut, dibungkus butter Wisman.',
      composition: 'Tepung, butter Wisman, kuning telur, selai nanas',
      note: 'Selai nanas dimasak perlahan sampai pekat, lalu dibalut kulit butter yang rapuh.',
      accent: '#E39A3B',
      image: '/media/thumb-nastar-klasik.webp',
      still: '/media/still-nastar-klasik.webp',
    },
    {
      id: 'choco-coconut-cheese',
      kind: 'jar',
      name: 'Choco Coconut Cheese',
      short: 'Choco Coconut',
      weight: '350 g',
      price: 90000,
      compareAt: 100000,
      tagline: 'Cokelat, kelapa, dan keju dalam satu gigitan.',
      composition: 'Tepung, butter Wisman, cokelat, kelapa parut, keju',
      note: 'Kue cokelat berbalut kelapa sangrai, dengan keju lumer di tengahnya.',
      accent: '#B9824F',
      image: '/media/thumb-choco-coconut-cheese.webp',
      still: '/media/still-choco-coconut-cheese.webp',
    },
    {
      id: 'palm-sugar-cheese',
      kind: 'jar',
      name: 'Palm Sugar Cheese',
      short: 'Palm Sugar',
      weight: '350 g',
      price: 90000,
      compareAt: 100000,
      tagline: 'Manis gula aren, gurih keju, renyah sampai remah terakhir.',
      composition: 'Tepung, butter Wisman, gula aren, keju',
      note: 'Bulat tebal, dibalut remah gula aren dan keju yang karamel di oven.',
      accent: '#D58B3E',
      image: '/media/thumb-palm-sugar-cheese.webp',
      still: '/media/still-palm-sugar-cheese.webp',
    },
    {
      id: 'sago-matcha',
      kind: 'jar',
      name: 'Sago Matcha',
      short: 'Sago Matcha',
      weight: '350 g',
      price: 90000,
      compareAt: 100000,
      tagline: 'Lumer di lidah, wangi matcha.',
      composition: 'Tepung sagu, butter Wisman, matcha, susu',
      note: 'Kue sagu semprit yang lumer begitu digigit, wangi matcha tanpa keju.',
      accent: '#9DBB5A',
      image: '/media/thumb-sago-matcha.webp',
      still: '/media/still-sago-matcha.webp',
    },
    {
      id: 'paket-hampers',
      kind: 'hampers',
      name: 'Paket Hampers',
      short: 'Hampers',
      weight: '3 × 350 g',
      shipWeight: 1800,
      price: 290000,
      compareAt: 325000,
      tagline: 'Tiga toples pilihan, sudah termasuk box.',
      image: '/media/thumb-nastar-klasik.webp',
    },
  ],
};

export const allJars = brand.products.filter(product => product.kind === 'jar');
/** Toples yang tampil di website, berurutan. Diisi ulang setelah status terbaru dimuat. */
export const jars = [...allJars];
export function syncJars() {
  // Panggung butuh minimal satu varian: bila semua disembunyikan, semuanya tampil sebagai habis.
  if (!allJars.some(isVisible)) allJars.forEach(jar => { jar.status = 'soldout'; });
  jars.splice(0, jars.length, ...allJars.filter(isVisible));
}
export const hampers = brand.products.find(product => product.kind === 'hampers');
export const productById = id => brand.products.find(product => product.id === id);
/** URL publik tiap produk, mis. /product/nastar-klasik. Dipakai sebagai "URL produk" di Afihub. */
export const productPath = product => '/product/' + product.id;
export function productFromPath(pathname) {
  const match = /^\/product\/([a-z0-9-]+)\/?$/.exec(pathname);
  return (match && brand.products.find(product => product.id === match[1] && isVisible(product))) || null;
}
export const formatPrice = value => 'Rp' + Number(value || 0).toLocaleString('id-ID');
