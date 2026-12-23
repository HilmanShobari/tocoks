/**
 * Spreadsheet toko. Satu skrip untuk semua toko, dua file terpisah per toko:
 *   - "Pesanan ...": pesanan masuk otomatis dari website.
 *   - "Produk ...": admin mengatur harga dan status; website mengikutinya tanpa redeploy.
 *
 * Pemasangan (sekali saja):
 *   1. script.google.com > New project, tempel seluruh file ini, simpan.
 *   2. Pilih fungsi "setup" > Run > beri izin. Link semua spreadsheet muncul di Execution log.
 *   3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *   4. Salin URL yang berakhiran /exec ke STOREFRONT_SHEET_URL di backend tiap toko.
 *
 * Memperbarui skrip: ganti isinya, Run "setup" lagi, lalu Deploy > Manage deployments > Edit > New version (URL tetap sama).
 * secret harus sama dengan STOREFRONT_SHEET_SECRET di backend toko itu.
 */
const STORES = {
  tocoks: {
    title: "Pesanan TOCOK'S", secret: 'ISI_SECRET_TOCOKS', productTitle: "Produk TOCOK'S",
    // Isi awal: id, nama, harga, harga coret, catatan. Setelah file dibuat, yang berlaku adalah isi spreadsheet.
    products: [
      ['nastar-klasik', 'Nastar Klasik', 10000, '', 'Harga uji. Normal: 90.000, coret 100.000'],
      ['choco-coconut-cheese', 'Choco Coconut Cheese', 10000, '', 'Harga uji. Normal: 90.000, coret 100.000'],
      ['palm-sugar-cheese', 'Palm Sugar Cheese', 10000, '', 'Harga uji. Normal: 90.000, coret 100.000'],
      ['sago-matcha', 'Sago Matcha', 10000, '', 'Harga uji. Normal: 90.000, coret 100.000'],
      ['paket-hampers', 'Paket Hampers', 10000, '', 'Harga uji. Normal: 290.000, coret 325.000'],
    ],
  },
  velocity: {
    title: 'Pesanan Velocity Runner', secret: 'ISI_SECRET_VELOCITY', productTitle: 'Produk Velocity Runner',
    products: [
      ['vol4-long-sleeve', 'Vol. 4 Long Sleeve', 10000, '', 'Harga uji. Normal: 165.000'],
      ['vol4-short-sleeve', 'Vol. 4 Short Sleeve', 10000, '', 'Harga uji. Normal: 155.000'],
      ['vol4-singlet', 'Vol. 4 Singlet', 10000, '', 'Harga uji. Normal: 155.000'],
      ['vol3-long-sleeve', 'Vol. 3 Long Sleeve', 10000, '', 'Harga uji. Normal: 165.000'],
      ['vol3-short-sleeve', 'Vol. 3 Short Sleeve', 10000, '', 'Harga uji. Normal: 155.000'],
      ['vol3-singlet', 'Vol. 3 Singlet', 10000, '', 'Harga uji. Normal: 155.000'],
    ],
    // Isi awal: kunci, nama, isi, jenis, catatan.
    settings: [
      ['po_vol4', 'PO Vol. 4', 'Buka', 'po', ''],
      ['po_vol3', 'PO Vol. 3', 'Tutup', 'po', ''],
      ['po_closes', 'Tanggal tutup PO', '2026-12-31', 'date', 'Ditutup pukul 23.59 WIB pada tanggal ini'],
      ['ready', 'Estimasi jersey selesai', 'akhir Januari 2027', 'text', 'Tampil di website dan email'],
      ['xxl', 'Tambahan harga XXL', 0, 'money', 'Isi 0 bila tidak ada. Normal: 15.000'],
    ],
  },
};

const SHEET = 'Pesanan';
const PRODUCT_SHEET = 'Produk';
const SETTING_SHEET = 'Pengaturan';
const PRODUCT_STATUS = ['Aktif', 'Habis', 'Sembunyikan'];
const RUPIAH = '"Rp"#,##0';
const ORDER_STATUS = ['Diproses', 'Dikirim', 'Selesai', 'Batal'];
// admin: true = diisi admin, tidak pernah ditimpa skrip. Urutan kolom jangan diubah setelah dipakai.
const COLUMNS = [
  { key: 'code', label: 'No. Order', width: 100 },
  { key: 'created_at', label: 'Tanggal', width: 130 },
  { key: 'payment_status', label: 'Status Bayar', width: 130 },
  { key: 'order_status', label: 'Status Pesanan', width: 130, admin: true },
  { key: 'resi', label: 'No. Resi', width: 150, admin: true },
  { key: 'admin_note', label: 'Catatan Admin', width: 200, admin: true },
  { key: 'name', label: 'Nama', width: 160 },
  { key: 'phone', label: 'WhatsApp', width: 130 },
  { key: 'items', label: 'Pesanan', width: 320 },
  { key: 'quantity', label: 'Jumlah', width: 70, number: '0' },
  { key: 'total', label: 'Total', width: 110, number: '"Rp"#,##0' },
  { key: 'address', label: 'Alamat', width: 320 },
  { key: 'courier', label: 'Kurir', width: 130 },
  { key: 'note', label: 'Catatan Pembeli', width: 200 },
  { key: 'method', label: 'Metode Bayar', width: 110 },
  { key: 'paid_at', label: 'Dibayar Pada', width: 130 },
  { key: 'subtotal', label: 'Subtotal', width: 110, number: '"Rp"#,##0' },
  { key: 'shipping', label: 'Ongkir', width: 100, number: '"Rp"#,##0' },
  { key: 'email', label: 'Email', width: 200 },
  { key: 'payment_ref', label: 'Ref. Pembayaran', width: 180 },
  { key: 'id', label: 'ID Order', width: 280 },
];
const col = key => COLUMNS.findIndex(c => c.key === key) + 1;

// Aman dijalankan ulang: spreadsheet yang sudah ada dipakai lagi, isinya tidak dihapus.
function setup() {
  Object.keys(STORES).forEach(brand => {
    const store = STORES[brand];
    const orders = open_('sheet_' + brand, store.title);
    if (!orders.getSheetByName(SHEET)) format_(orders);
    const products = open_('produk_' + brand, store.productTitle);
    if (!products.getSheetByName(PRODUCT_SHEET)) formatProducts_(products, store.products);
    if (store.settings && !products.getSheetByName(SETTING_SHEET)) formatSettings_(products, store.settings);
  });
}

function open_(key, title) {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty(key);
  const book = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.create(title);
  book.setSpreadsheetTimeZone('Asia/Jakarta');
  props.setProperty(key, book.getId());
  console.log(title + ': ' + book.getUrl());
  return book;
}

function formatProducts_(book, products) {
  // Format Indonesia: 90.000 dibaca sembilan puluh ribu, bukan 90.
  try { book.setSpreadsheetLocale('in_ID'); } catch (error) { console.error(error); }
  const sheet = table_(book, PRODUCT_SHEET, [['Produk', 200], ['Harga', 120], ['Harga Coret', 120], ['Status', 130], ['Catatan', 300], ['ID', 180]],
    products.map(p => [p[1], p[2], p[3], 'Aktif', p[4], p[0]]), 4);
  const rows = products.length;
  sheet.getRange(2, 2, rows, 2).setNumberFormat(RUPIAH);
  sheet.getRange(2, 2, rows, 1).setDataValidation(money_(1000));
  sheet.getRange(2, 3, rows, 1).setDataValidation(money_(1000));
  sheet.getRange(2, 4, rows, 1).setDataValidation(list_(PRODUCT_STATUS));
  sheet.getRange(1, 2).setNote('Tulis angka saja, contoh 90000. Tampil di website sekitar 1 menit kemudian.');
  sheet.getRange(1, 3).setNote('Harga lama yang dicoret. Harus lebih besar dari Harga. Kosongkan bila tidak ada.');
  sheet.getRange(1, 4).setNote('Aktif: bisa dibeli. Habis: tetap tampil, tidak bisa dibeli. Sembunyikan: tidak tampil di website.');
}

function formatSettings_(book, settings) {
  const sheet = table_(book, SETTING_SHEET, [['Pengaturan', 220], ['Isi', 200], ['Catatan', 320], ['ID', 120]],
    settings.map(s => [s[1], s[3] === 'date' ? '' : s[2], s[4], s[0]]), 1);
  settings.forEach((s, i) => {
    const cell = sheet.getRange(i + 2, 2);
    // Format teks: "Januari 2027" tidak diubah Google menjadi tanggal.
    if (s[3] === 'text') cell.setNumberFormat('@').setValue(s[2]);
    if (s[3] === 'po') cell.setDataValidation(list_(['Buka', 'Tutup']));
    if (s[3] === 'money') cell.setNumberFormat(RUPIAH).setDataValidation(money_(0));
    if (s[3] === 'date') {
      cell.setValue(new Date(s[2] + 'T12:00:00+07:00')).setNumberFormat('dd/mm/yyyy')
        .setDataValidation(SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build());
    }
  });
}

// Tabel dengan kolom kuning (kolom 2 dan seterusnya) yang bisa diisi admin; sisanya dikunci.
function table_(book, name, columns, values, editable) {
  const first = book.getSheets()[0];
  const sheet = first.getLastRow() === 0 ? first.setName(name) : book.insertSheet(name);
  const rows = values.length;
  columns.forEach((c, i) => {
    const admin = i >= 1 && i <= editable;
    sheet.setColumnWidth(i + 1, c[1]);
    sheet.getRange(1, i + 1).setValue(c[0]).setBackground(admin ? '#f9ab00' : '#1f2937').setFontColor(admin ? '#000000' : '#ffffff');
    if (admin) sheet.getRange(2, i + 1, rows, 1).setBackground('#fff8e1');
  });
  sheet.getRange(1, 1, 1, columns.length).setFontWeight('bold');
  sheet.getRange(2, 1, rows, columns.length).setValues(values).setVerticalAlignment('middle').setHorizontalAlignment('left');
  sheet.setFrozenRows(1);
  const protection = sheet.protect().setDescription('Hanya kolom kuning yang bisa diubah');
  protection.setUnprotectedRanges([sheet.getRange(2, 2, rows, editable)]);
  protection.removeEditors(protection.getEditors());
  return sheet;
}

function list_(values) {
  return SpreadsheetApp.newDataValidation().requireValueInList(values, true).setAllowInvalid(false).build();
}

function money_(min) {
  return SpreadsheetApp.newDataValidation().requireNumberBetween(min, 10000000).setAllowInvalid(false)
    .setHelpText('Isi angka saja, dari ' + min + ' sampai 10000000. Contoh: 90000').build();
}

function format_(book) {
  const first = book.getSheets()[0];
  const sheet = first.getLastRow() === 0 ? first.setName(SHEET) : book.insertSheet(SHEET);
  const rows = sheet.getMaxRows();
  if (sheet.getMaxColumns() < COLUMNS.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), COLUMNS.length - sheet.getMaxColumns());
  if (sheet.getMaxColumns() > COLUMNS.length) sheet.deleteColumns(COLUMNS.length + 1, sheet.getMaxColumns() - COLUMNS.length);
  sheet.getRange(1, 1, rows, COLUMNS.length).setVerticalAlignment('top').setWrap(true);
  COLUMNS.forEach((c, i) => {
    sheet.setColumnWidth(i + 1, c.width);
    sheet.getRange(2, i + 1, rows - 1, 1).setNumberFormat(c.number || '@');
    sheet.getRange(1, i + 1).setValue(c.label).setBackground(c.admin ? '#f9ab00' : '#1f2937').setFontColor(c.admin ? '#000000' : '#ffffff');
    if (c.admin) sheet.getRange(2, i + 1, rows - 1, 1).setBackground('#fff8e1');
  });
  sheet.getRange(1, 1, 1, COLUMNS.length).setFontWeight('bold').setVerticalAlignment('middle');
  sheet.getRange(1, col('order_status')).setNote('Kolom kuning diisi admin. Kolom lain terisi otomatis dari website.');
  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(1);
  sheet.getRange(2, col('order_status'), rows - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(ORDER_STATUS, true).setAllowInvalid(false).build());
  const paid = sheet.getRange(2, col('payment_status'), rows - 1, 1);
  const rule = (value, color) => SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(value).setBackground(color).setRanges([paid]).build();
  sheet.setConditionalFormatRules([rule('Lunas', '#b7e1cd'), rule('Menunggu bayar', '#fce8b2'), rule('Kedaluwarsa', '#e0e0e0'), rule('Gagal', '#f4c7c3')]);
  sheet.getRange(1, 1, rows, COLUMNS.length).createFilter();
  // Hanya kolom admin yang bisa diedit oleh orang yang diberi akses; pemilik dan skrip tetap bisa semuanya.
  const protection = sheet.protect().setDescription('Terisi otomatis dari website');
  protection.setUnprotectedRanges([sheet.getRange(2, col('order_status'), rows - 1, COLUMNS.filter(c => c.admin).length)]);
  protection.removeEditors(protection.getEditors());
}

function doPost(e) {
  let input;
  try { input = JSON.parse(e.postData.contents); } catch (error) { return reply_({ ok: false, error: 'bad_request' }); }
  const store = Object.prototype.hasOwnProperty.call(STORES, input.brand) ? STORES[input.brand] : null;
  if (!store) return reply_({ ok: false, error: 'unknown_brand' });
  if (store.secret.length < 32 || input.secret !== store.secret) return reply_({ ok: false, error: 'unauthorized' });
  if (input.action === 'catalog') {
    try { return reply_(catalog_(input.brand)); } catch (error) {
      console.error(error);
      return reply_({ ok: false, error: 'failed' });
    }
  }
  if (!input.order || !/^[\w-]{8,64}$/.test(input.order.id || '')) return reply_({ ok: false, error: 'bad_request' });
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return reply_({ ok: false, error: 'busy' });
  try {
    upsert_(input.brand, input.order);
    SpreadsheetApp.flush();
    return reply_({ ok: true });
  } catch (error) {
    console.error(error);
    return reply_({ ok: false, error: 'failed' });
  } finally { lock.releaseLock(); }
}

// Dibaca lewat kolom ID, jadi aman walau admin mengurutkan tabel. Isinya diperiksa lagi di server toko.
function catalog_(brand) {
  const id = PropertiesService.getScriptProperties().getProperty('produk_' + brand);
  if (!id) return { ok: false, error: 'not_ready' };
  const book = SpreadsheetApp.openById(id);
  const rows = (name, width) => {
    const sheet = book.getSheetByName(name);
    return sheet && sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues() : [];
  };
  const plain = value => (value && value.getTime ? Utilities.formatDate(value, 'Asia/Jakarta', 'yyyy-MM-dd') : value);
  const settings = {};
  rows(SETTING_SHEET, 4).forEach(r => { settings[r[3]] = plain(r[1]); });
  return { ok: true, settings: settings, products: rows(PRODUCT_SHEET, 6).map(r => ({ id: r[5], price: r[1], compare_at: r[2], status: r[3] })) };
}

// Baris dicari lewat ID order, jadi aman walau admin mengurutkan atau memfilter tabel.
function upsert_(brand, order) {
  const sheet = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('sheet_' + brand)).getSheetByName(SHEET);
  const last = sheet.getLastRow();
  const ids = last > 1 ? sheet.getRange(2, col('id'), last - 1, 1).getValues().map(r => String(r[0])) : [];
  const index = ids.indexOf(order.id);
  const isNew = index < 0;
  const row = isNew ? last + 1 : index + 2;
  if (row > sheet.getMaxRows()) {
    // Baris baru meniru format, pilihan dan warna baris di atasnya.
    sheet.insertRowsAfter(sheet.getMaxRows(), 200);
    unprotect_(sheet);
  }
  // Tulis per blok kolom otomatis; kolom admin dilewati.
  let start = 0;
  while (start < COLUMNS.length) {
    if (COLUMNS[start].admin) { start++; continue; }
    let end = start;
    while (end < COLUMNS.length && !COLUMNS[end].admin) end++;
    sheet.getRange(row, start + 1, 1, end - start).setValues([COLUMNS.slice(start, end).map(c => cell_(c, order[c.key]))]);
    start = end;
  }
}

function unprotect_(sheet) {
  const protection = sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET)[0];
  if (protection) protection.setUnprotectedRanges([sheet.getRange(2, col('order_status'), sheet.getMaxRows() - 1, COLUMNS.filter(c => c.admin).length)]);
}

// Tanda ' memaksa teks apa adanya: nomor HP tidak kehilangan angka 0, isian pembeli tidak bisa menjadi rumus.
function cell_(column, value) {
  if (column.number) return Number(value) || 0;
  return value === undefined || value === null || value === '' ? '' : "'" + String(value);
}

function reply_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
