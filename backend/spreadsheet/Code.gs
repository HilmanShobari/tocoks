/**
 * Pesanan toko -> Google Spreadsheet. Satu skrip untuk semua toko, satu spreadsheet terpisah per toko.
 *
 * Pemasangan (sekali saja):
 *   1. script.google.com > New project, tempel seluruh file ini, simpan.
 *   2. Pilih fungsi "setup" > Run > beri izin. Link kedua spreadsheet muncul di Execution log.
 *   3. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *   4. Salin URL yang berakhiran /exec ke STOREFRONT_SHEET_URL di backend tiap toko.
 *
 * secret harus sama dengan STOREFRONT_SHEET_SECRET di backend toko itu.
 */
const STORES = {
  tocoks: { title: "Pesanan TOCOK'S", secret: 'ISI_SECRET_TOCOKS' },
  velocity: { title: 'Pesanan Velocity Runner', secret: 'ISI_SECRET_VELOCITY' },
};

const SHEET = 'Pesanan';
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
    const props = PropertiesService.getScriptProperties();
    const id = props.getProperty('sheet_' + brand);
    const book = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.create(STORES[brand].title);
    book.setSpreadsheetTimeZone('Asia/Jakarta');
    if (!book.getSheetByName(SHEET)) format_(book);
    props.setProperty('sheet_' + brand, book.getId());
    console.log(STORES[brand].title + ': ' + book.getUrl());
  });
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
