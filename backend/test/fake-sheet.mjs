// Google Apps Script tiruan: menjalankan spreadsheet/Code.gs yang asli terhadap spreadsheet di memori.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const chain = target => new Proxy(target, { get: (object, key) => (key in object ? object[key] : () => chain(object)) });

export function fakeAppsScript(secrets) {
  const books = new Map();
  const props = new Map();
  const createSheet = first => {
    const rows = [];
    let name = first;
    const sheet = chain({
      getMaxRows: () => 1000, getMaxColumns: () => 26, getLastRow: () => rows.length, rows, getName: () => name,
      setName(value) { name = value; return sheet; },
      getRange: (row, column, height = 1, width = 1) => {
        const range = chain({
          setValue(value) { return range.setValues([[value]]); },
          setValues(values) {
            values.forEach((line, y) => line.forEach((value, x) => {
              while (rows.length < row + y) rows.push([]);
              // Sama seperti Google: ' di depan = teks, = di depan = rumus.
              if (typeof value === 'string' && value.startsWith('=')) throw new Error('rumus dari pembeli');
              rows[row + y - 1][column + x - 1] = typeof value === 'string' && value.startsWith("'") ? value.slice(1) : value;
            }));
            return range;
          },
          getValues: () => Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => rows[row + y - 1]?.[column + x - 1] ?? '')),
        });
        return range;
      },
      protect: () => chain({ getEditors: () => [] }),
    });
    return sheet;
  };
  const createBook = title => {
    const sheets = [createSheet('Sheet1')];
    const book = chain({ getId: () => title, getUrl: () => 'https://docs.google.com/' + title, getSheets: () => sheets,
      getSheetByName: value => sheets.find(sheet => sheet.getName() === value) || null,
      insertSheet: value => { const sheet = createSheet(value); sheets.push(sheet); return sheet; }, rows: sheets[0].rows });
    books.set(title, book);
    return book;
  };
  const source = readFileSync(new URL('../spreadsheet/Code.gs', import.meta.url), 'utf8')
    .replace('ISI_SECRET_TOCOKS', secrets.tocoks).replace('ISI_SECRET_VELOCITY', secrets.velocity);
  const context = {
    console: { log() {}, error() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => props.get(key) ?? null, setProperty: (key, value) => props.set(key, value) }) },
    SpreadsheetApp: chain({ create: createBook, openById: id => books.get(id), ProtectionType: {} }),
    Utilities: { formatDate: value => value.toISOString().slice(0, 10) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    ContentService: { MimeType: {}, createTextOutput: text => ({ setMimeType: () => text }) },
  };
  runInNewContext(source, context);
  context.setup();
  return {
    context, titles: [...books.keys()],
    post: body => JSON.parse(context.doPost({ postData: { contents: body } })),
    // Baris sebagai objek berjudul kolom.
    table(title) {
      const [head, ...rows] = books.get(title).rows;
      return rows.map(row => Object.fromEntries(head.map((label, i) => [label, row[i] ?? ''])));
    },
    // Mengubah sel berdasarkan isi kolom ID di tab mana pun.
    set(title, id, label, value) {
      for (const { rows } of books.get(title).getSheets()) {
        const row = rows.find((line, i) => i && line[rows[0].indexOf('ID')] === id);
        if (row) row[rows[0].indexOf(label)] = value;
      }
    },
    write(title, index, label, value) { const { rows } = books.get(title); rows[index + 1][rows[0].indexOf(label)] = value; },
    reverse(title) { const { rows } = books.get(title); rows.splice(1, rows.length, ...rows.slice(1).reverse()); },
  };
}
