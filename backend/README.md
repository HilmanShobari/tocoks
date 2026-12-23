# Backend checkout tocoks

Backend ini dimiliki **tocoks**, berada di repo brand, dan berjalan mandiri di port **8120**. Ia hanya memuat katalog `../src/brand.js` milik brand ini. Tidak mengimpor source, membaca `.env`, atau memakai database dari Afihub maupun backend brand lain.

Website :3021 → backend brand :8120 → QoinHub (BI-SNAP: QRIS + VA BNI). Setelah pembayaran diverifikasi server, backend mengirim webhook bertanda tangan ke Afihub :8080 untuk atribusi/komisi. Afihub tidak membuat tagihan checkout toko.

## Menjalankan sendiri

Node >=22.13. SDK @afihub/node dipasang dari tarball vendor: jalankan `npm --prefix backend install`. Dari root repo brand:

```powershell
# Jika backend/.env belum ada: Copy-Item backend/.env.example backend/.env
# Isi QOINHUB_* di backend/.env (lihat .env.example).
npm --prefix backend run setup:local
npm --prefix backend run build
npm --prefix backend test
npm --prefix backend start
```

Terminal frontend terpisah: `npm run dev`. Alternatif launcher dari root repo brand: `./start-local.ps1`. Launcher me-restart backend dan frontend brand yang sudah berjalan, atau menyalakan layanan jika port kosong. Dari parent dummy-brand, `./start-all.ps1` berlaku untuk semua sepuluh brand. Gunakan `-WhatIf` untuk pratinjau, `-NoRestart` untuk mempertahankan proses aktif, `-SkipFrontend` untuk backend saja, atau `-SkipBackend` untuk frontend saja. Pemilik port harus cocok dengan brand; layanan lain tidak dihentikan.

Konfigurasi hanya `backend/.env` atau environment proses (environment proses diutamakan). Path DB/config relatif folder backend. Default DB `data/orders.sqlite`,  log `logs/`; semuanya diabaikan Git. `QOINHUB_ENV` default sandbox. Key pembayaran tidak dikirim ke browser. `STOREFRONT_ADMIN_TOKEN` wajib untuk perubahan status server; berbeda setiap brand.

Frontend mem-proxy `/api` ke port 8120; `.env.example` frontend menyediakan `VITE_CHECKOUT_PROXY_TARGET`. Deployment: reverse proxy `/api` ke backend brand sendiri, atau `VITE_CHECKOUT_API_URL=https://checkout.brand.example/api/v1`.

## Merchant Afihub

`npm --prefix backend run setup:local` hanya memeriksa tiga konfigurasi SDK dari backend/.env. Tidak membaca database Afihub atau file JSON merchant, tidak membuat akun, dan tidak menulis secret. Ambil Merchant ID/secret/endpoint dari Brand Portal. SKU produk website harus cocok dengan katalog Afihub. Mengganti merchant ID menahan order lama agar tidak dikirim ke brand lain.

Daftarkan brand, buat program aktif, isi dana komisi, daftarkan produk dan setujui kreator agar klik dapat menghasilkan komisi. Tanpa Merchant ID/secret, checkout tetap berjalan tetapi konversi ditahan dalam outbox.

`GET /health` hanya menampilkan status dasar service dan tidak membuka konfigurasi atau jumlah event outbox.

## Peralihan dari layanan lama

Snapshot pesanan lama disalin ke database brand yang sesuai tanpa mengubah order ID, token hash, invoice atau outbox. Database/proses lama tidak dihentikan atau dihapus otomatis. **Hentikan layanan bersama port 8090 secara manual sebelum memulai backend baru** agar tidak ada dua worker untuk pesanan yang sama. Jangan melakukan checkout/pembayaran ke backend lama setelah snapshot; jika ada perubahan, lakukan salinan ulang sebelum beralih.

SQLite dipakai untuk simulasi satu instance per brand. Pindahkan folder repo beserta backend/.env, secrets dan database secara aman bila deploy. Runtime backend tidak bergantung pada struktur folder Afihub.

## Pembayaran QoinHub

Akun QoinHub milik TOCOK'S. Alur host-to-host BI-SNAP:

- Token B2B: `POST /ordersnap/api/v1.0/access-token/b2b`, header `X-CLIENT-KEY` (API Key) dan `X-SIGNATURE` = SHA256withRSA(`clientKey|X-TIMESTAMP`) dengan `QOINHUB_PRIVATE_KEY`. Public key pasangannya harus terdaftar di Web Merchant QoinHub. Token di-cache ±14 menit.
- Request layanan: `X-SIGNATURE` = base64 HMAC-SHA512(`QOINHUB_CLIENT_SECRET`, `POST:path:token:sha256hex(body):X-TIMESTAMP`), plus `X-PARTNER-ID`, `X-EXTERNAL-ID` unik, `CHANNEL-ID`.
- QRIS: `qr/qr-mpm-generate` (partnerReferenceNo = ID pesanan, berlaku `QOINHUB_QRIS_MINUTES`, default 30) lalu `qr/qr-mpm-query`.
- VA BNI: `transfer-va/create-va` (trxId = ID pesanan, `additionalInfo.enabledH2Hpayments` = `QOINHUB_VA_CHANNEL`, berlaku `QOINHUB_VA_HOURS`, default 24) lalu `transfer-va/status`.
- Lunas hanya bila status `00` dan nominal ≥ total serta IDR. Status `08` atau lewat masa berlaku → `expired`; `05/06/09` → `failed`.

Worker dan halaman hasil menanyakan status ke QoinHub (maks. tiap 10 detik per pesanan). Redirect/parameter URL dan isi notifikasi bukan bukti pembayaran.

Notifikasi (opsional, butuh URL HTTPS publik): daftarkan `https://<domain>/api/qoinhub` di Web Merchant. QoinHub memanggil `/api/qoinhub/v1.0/access-token/b2b` (diverifikasi dengan `QOINHUB_PUBLIC_KEY` bila diisi), lalu `/api/qoinhub/v1.0/qr/qr-mpm-notify` atau `/api/qoinhub/v1.0/transfer-va/payment` dengan Bearer token dari kita. Server hanya memakai referensi pesanan dari notifikasi lalu query ulang status ke QoinHub.

Pesanan lama dari Xendit (tanpa `payment_method`) yang masih pending ditandai kedaluwarsa oleh worker; tidak dibuatkan tagihan baru.

Hosted callback dan webhook brand membutuhkan URL HTTPS publik. `localhost` hanya bekerja di mesin/jaringan yang sesuai. Setel `VITE_PUBLIC_INGEST_URL` di Brand Portal untuk menghasilkan panduan dengan alamat publik Afihub yang benar. Jangan membuka endpoint atau mengubah dashboard callback secara otomatis.

## Paket Hampers

Item `{ product_id: 'paket-hampers', quantity, jars: [...] }` wajib berisi tepat 3 id toples dari `src/brand.js` (boleh sama). Harga paket Rp290.000 diambil dari katalog server. Isi diurutkan dan dipakai sebagai kunci baris, jadi dua hampers dengan isi berbeda menjadi dua baris; isi yang sama harus digabung lewat `quantity`. Ke Afihub hanya dikirim field item standar (tanpa `jars`), dengan SKU `paket-hampers`.

## API checkout, persistensi dan retry

- `POST /api/v1/storefront/checkout`: brand_slug, items (product_id/quantity), customer, payment_method (`qris` | `va_bni`), return_url, session_token, checkout_key, order_token. Respons memuat `payment` (kode QRIS atau nomor VA + masa berlaku). Harga/ongkir dihitung server: ongkir RajaOngkir (lihat bagian Ongkir), atau bila RajaOngkir belum dikonfigurasi Rp15.000 untuk subtotal <300.000, selain itu gratis.
- Request bersamaan/retry memakai checkout_key dan order token sama. Pergantian keranjang/customer/atribusi memakai key baru. Tagihan QoinHub dibuat sekali per pesanan (dikunci per order); bila gagal, worker mencoba lagi dengan referensi yang sama.
- `GET /api/v1/storefront/orders/{id}?brand_slug=...` wajib `Authorization: Bearer ORDER_TOKEN`. Respons tidak memuat customer, secret, atau ID klik. Token disimpan di sessionStorage browser pembeli; storefront memakai referrer policy no-referrer.
- Order dan outbox disimpan di `backend/data/orders.sqlite` (WAL). Paid dan event disimpan atomik. Setelah restart, pembayaran pending direkonsiliasi dan event belum terkirim di-retry dengan backoff maksimum 5 menit.
- Event paid harus terkirim sebelum completed/refund pada order yang sama. Timestamp/signature dibuat ulang saat retry. Event idempotent memakai merchant+order_id yang stabil, sehingga tidak membuat komisi ganda.
- Komisi memakai subtotal produk tanpa ongkir, integer rupiah, serta item produk yang sesuai. Email di-hash untuk pemeriksaan self-referral. Nama/alamat pembeli tidak dikirim ke Afihub.

Database ini untuk satu instance simulasi. Multi-instance memerlukan database bersama, leasing outbox, kebijakan retensi PII, backup, autentikasi operator, dan pemisahan akun pembayaran.

## Webhook custom Afihub

Endpoint `POST /api/v1/webhooks/custom` wajib HMAC-SHA256 hex dari **raw JSON body**, header `X-AfiHub-Signature: sha256=...` dan `X-AfiHub-Timestamp` unix detik. Field string `timestamp` dalam body harus sama dengan header agar timestamp ikut ditandatangani. Umur maksimal 5 menit, toleransi clock ke depan 1 menit. Event platform tidak diterima endpoint custom.

Pasangan event/status: `order.paid`/`paid`, `order.fulfilled`/`fulfilled`, `order.completed`/`completed`, `order.refunded`/`refunded`, `order.cancelled`/`cancelled`. IDR dan amount integer positif wajib. Tanpa klik valid transaksi menjadi organik. Respons sukses berarti diterima, bukan jaminan komisi: cek status konversi/fraud, program dan saldo.

Panduan Website Custom pada Brand Portal berisi kredensial, kode capture klik, contoh Node.js server untuk HMAC dan payload, tabel status, serta langkah pengujian.

## Update selesai dan refund

Layanan tidak melakukan refund uang lewat QoinHub. Setelah backend/operator brand mengonfirmasi pesanan selesai/refund pada payment gateway, laporkan status melalui endpoint server-only. Isi `STOREFRONT_ADMIN_TOKEN` lalu:

```http
POST /api/v1/storefront/orders/ORDER_UUID/status
Authorization: Bearer SERVER_ADMIN_TOKEN
Content-Type: application/json

{"brand_slug":"nara-atelier","status":"completed"}
```

Status: fulfilled, completed, refunded, cancelled untuk order yang sudah dibayar. Update sama idempotent. Token admin tidak boleh berada di frontend. Refund diterima Afihub sebagai delivery sukses meskipun konversi menjadi rejected dan komisi voided.

## Pengujian

`npm test` mencakup harga server, isolasi brand/token, concurrency, duplikat/palsu callback, status provider, key live, persistensi, outage retry, konfigurasi merchant kosong, urutan paid/fulfilled/completed/refund, HTTP, katalog brand ini dan penolakan request/config brand lain. QoinHub/Afihub memakai fixture di tes ini (`test/fake-payments.mjs`, `test/qoinhub.test.mjs` memverifikasi tanda tangan RSA/HMAC); bukan transaksi sandbox riil.

Uji sandbox penuh: link kreator disetujui → checkout → bayar QRIS/VA sandbox → paid terverifikasi → worker → log Brand Portal/Konversi/komisi kreator. Uji update/refund secara terpisah. Jangan menyebut fixture sebagai bukti pembayaran sandbox yang sudah selesai.

Referensi: dokumentasi QoinHub BI-SNAP (docs.qoinhub.id): Access Token B2B, Generate QRIS, QR MPM Query, Create VA, Status VA, Payment Notification.

## SDK Afihub

Gunakan tiga AFIHUB_* environment backend dari Brand Portal. Konfigurasi JSON merchant lama tidak dibaca.

## Installer Afihub (website custom)

Integrasi TOCOK'S sekarang memakai hasil `afihub init`. Tracking bootstrap dipasang pada `src/main.jsx`, helper berada di `src/afihub/`, dan helper backend di `backend/afihub/client.mjs`. Hook checkout/outbox TOCOK'S menyimpan ID klik pada order dan mengirimnya hanya setelah gateway terverifikasi. Payment gateway, database order, dan antrean tetap milik TOCOK'S.

Dari root TOCOK'S:

```powershell
npx --no-install afihub doctor
npx --no-install afihub init --yes --backend backend --checkout-path /api/v1/storefront/checkout
npm run build
```

Init dapat diulang; file generated yang Anda modifikasi tidak ditimpa. `.afihub/backups/` dapat berisi salinan env lama dan diabaikan Git. Doctor memeriksa pemasangan lokal, bukan bukti komisi; uji transaksi sandbox tetap diperlukan. Tidak ada layanan yang dijalankan/dihentikan installer. Restart sendiri setelah env berubah.

## Ongkir (RajaOngkir)

Ongkir dihitung lewat RajaOngkir Komerce (`https://rajaongkir.komerce.id/api/v1`) dan **hanya dari backend**; API key tidak pernah dikirim ke browser.

- Env: `RAJA_ONGKIR_API_KEY` (key "Shipping Cost") dan `RAJA_ONGKIR_ORIGIN_ID` (ID kelurahan gudang). Cari ID origin: `npm --prefix backend run ongkir:origin -- "nama kelurahan"`. Opsional: `RAJA_ONGKIR_COURIERS`, `RAJA_ONGKIR_MAX_CALLS_PER_HOUR`.
- Tanpa `RAJA_ONGKIR_ORIGIN_ID`, ongkir otomatis nonaktif dan checkout tetap jalan dengan aturan ongkir lama.
- `GET /api/v1/storefront/shipping/config?brand_slug=…` → `{ enabled }`.
- `GET /api/v1/storefront/shipping/destinations?brand_slug=…&q=…` → `[{ id, label }]` (min. 3 huruf; cache 30 hari).
- `POST /api/v1/storefront/shipping/rates` `{ brand_slug, destination_id, items }` → `{ weight_grams, options: [{ courier, courier_name, service, description, cost, etd }] }`. Berat dihitung server dari `shipWeight` di `src/brand.js` (gram, dibulatkan ke atas per 100 g); cache tarif 6 jam.
- Checkout mengirim `shipping: { destination_id, destination_label, courier, service, cost }`. Server menghitung ulang tarif; `cost` hanya pembanding (bila beda → 409, pembeli melihat harga baru). Total tagihan QoinHub = subtotal + ongkir. Detail tersimpan di `order.shipping_detail`; komisi Afihub tetap dari subtotal tanpa ongkir.
- Rate-limit per IP: 40 pencarian & 20 hitung tarif per menit, plus batas total panggilan RajaOngkir per jam.

## Spreadsheet pesanan (admin)

Setiap pesanan disalin ke Google Spreadsheet toko: satu baris saat checkout, lalu status bayar di baris itu diperbarui.
Skripnya `spreadsheet/Code.gs` (petunjuk pasang ada di dalamnya); satu skrip melayani semua toko dengan spreadsheet terpisah.

- Env: `STOREFRONT_SHEET_URL` (berakhiran `/exec`) dan `STOREFRONT_SHEET_SECRET` (acak, min. 32 karakter, sama dengan `secret` toko di skrip).
- Kolom kuning (Status Pesanan, No. Resi, Catatan Admin) milik admin dan tidak pernah ditimpa. Kolom lain dikunci.
- Database server tetap sumber utama. Perubahan di spreadsheet tidak kembali ke website dan tidak mengubah status bayar.
- Kalau Google sedang gangguan, worker mengulang sampai berhasil (tabel `sheet_sync`). Secret/URL salah: perbaiki env lalu restart.
- Setelah mengubah skrip: Deploy > Manage deployments > Edit > New version, supaya URL tetap sama.

## Spreadsheet produk (harga dan status)

File "Produk ..." dibuat fungsi `setup` di skrip yang sama, terpisah dari spreadsheet pesanan. Env-nya sama dengan di atas.

- Server membacanya tiap ±45 detik (`catalog.mjs`), jadi perubahan tampil di website sekitar 1 menit kemudian tanpa redeploy.
- Harga: angka bulat 1.000–10.000.000. Status: Aktif, Habis (tampil, tidak bisa dibeli), Sembunyikan (tidak tampil).
- Isi yang tidak valid diabaikan dan nilai terakhir yang benar tetap dipakai. Nilai terakhir disimpan di tabel `live_catalog`, jadi tetap berlaku saat Google mati atau server restart.
- `src/brand.js` hanya nilai awal selama spreadsheet belum pernah terbaca. Produk baru, foto, dan teks tetap lewat kode; baris produk baru juga harus ditambahkan di spreadsheet dengan ID yang sama.
- `GET /api/v1/storefront/catalog?brand_slug=…` → harga dan status yang sedang berlaku. Checkout mengirim `expected_subtotal`; bila berbeda dari hitungan server → 409 dan halaman memuat harga terbaru.
