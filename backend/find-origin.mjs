// Cari ID kecamatan/kelurahan gudang untuk RAJA_ONGKIR_ORIGIN_ID.
// Pakai: npm run ongkir:origin -- "nama kelurahan/kecamatan/kode pos"
import { DatabaseSync } from 'node:sqlite';
import { loadEnvironment } from './config.mjs';
import { Shipping, loadShippingConfig } from './shipping.mjs';

loadEnvironment();
const query = process.argv.slice(2).join(' ');
const config = loadShippingConfig();
if (!config.apiKey) throw new Error('Isi RAJA_ONGKIR_API_KEY di backend/.env terlebih dahulu.');
if (!query) throw new Error('Contoh: npm run ongkir:origin -- "cibinong"');
const shipping = new Shipping({ db: new DatabaseSync(':memory:'), ...config, originId: '1' });
for (const row of await shipping.searchDestinations(query, 'cli')) console.log(`${row.id}\t${row.label}`);
