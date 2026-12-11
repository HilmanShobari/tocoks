import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { formatPrice } from './brand.js';

export const PAYMENT_OPTIONS = [
  { id: 'qris', label: 'QRIS', detail: 'Scan pakai m-banking atau e-wallet (GoPay, OVO, DANA, ShopeePay)' },
  { id: 'va_bni', label: 'Virtual Account BNI', detail: 'Transfer dari BNI, bank lain, ATM, atau m-banking' },
];

export function PaymentOptions({ value, onChange }) {
  return (
    <fieldset className="courier-list payment-list">
      <legend>Metode pembayaran</legend>
      {PAYMENT_OPTIONS.map(option => (
        <label key={option.id} className={'courier-option' + (value === option.id ? ' is-active' : '')}>
          <input type="radio" name="payment_method" value={option.id} checked={value === option.id} onChange={() => onChange(option.id)} />
          <span><strong>{option.label}</strong><small>{option.detail}</small></span>
        </label>
      ))}
    </fieldset>
  );
}

const deadline = value => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' }) + ' WIB';
};

function Qris({ content }) {
  const [image, setImage] = useState('');
  useEffect(() => {
    let active = true;
    QRCode.toDataURL(content, { errorCorrectionLevel: 'M', margin: 2, width: 560, color: { dark: '#120703', light: '#ffffff' } })
      .then(url => { if (active) setImage(url); })
      .catch(() => { if (active) setImage(''); });
    return () => { active = false; };
  }, [content]);
  return (
    <figure className="qris-box">
      {image ? <img src={image} alt="Kode QRIS pembayaran" width="280" height="280" /> : <div className="qris-placeholder" aria-hidden="true" />}
      <figcaption>Buka aplikasi m-banking atau e-wallet, pilih Scan/QRIS, lalu arahkan ke kode ini. Di HP? Screenshot kode, lalu unggah dari galeri di aplikasi pembayaranmu.</figcaption>
      {image && <a className="text-link" href={image} download="qris-tocoks.png">Simpan gambar QRIS</a>}
    </figure>
  );
}

function VirtualAccount({ number, bank }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(number); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { setCopied(false); }
  }
  return (
    <div className="va-box">
      <span className="fact-label">Nomor Virtual Account {bank}</span>
      <div className="va-number">
        <strong>{number.replace(/(\d{4})(?=\d)/g, '$1 ')}</strong>
        <button type="button" className="button button-ghost" onClick={copy}>{copied ? 'Tersalin' : 'Salin'}</button>
      </div>
      <ol className="va-steps">
        <li>Buka m-banking, ATM, atau internet banking.</li>
        <li>Pilih Transfer → Virtual Account{bank === 'BNI' ? ' (BNI) / antarbank ke BNI' : ''}.</li>
        <li>Masukkan nomor di atas. Nominal harus sama persis dengan total.</li>
      </ol>
    </div>
  );
}

export function PaymentInstructions({ order }) {
  const payment = order.payment;
  if (!payment) return null;
  return (
    <section className="payment-box" aria-label="Instruksi pembayaran">
      <div className="payment-head">
        <span className="fact-label">Total dibayar</span>
        <strong>{formatPrice(order.total)}</strong>
        {payment.expires_at && <small>Bayar sebelum {deadline(payment.expires_at)}</small>}
      </div>
      {payment.method === 'qris' && payment.qr_content && <Qris content={payment.qr_content} />}
      {payment.method === 'va_bni' && payment.va_number && <VirtualAccount number={payment.va_number} bank={payment.bank || 'BNI'} />}
      <p className="picker-note">Halaman ini memeriksa pembayaran otomatis setiap beberapa detik. Jangan tutup sampai status berubah.</p>
    </section>
  );
}
