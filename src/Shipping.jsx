import { useEffect, useState } from 'react';
import { brand, formatPrice } from './brand.js';

// Ongkir RajaOngkir lewat backend toko. Browser tidak pernah memegang API key RajaOngkir;
// angka di sini hanya tampilan, server menghitung ulang saat checkout.
const COURIER_NAMES = { jne: 'JNE', jnt: 'J&T', sicepat: 'SiCepat', anteraja: 'AnterAja', pos: 'POS Indonesia', tiki: 'TIKI', ninja: 'Ninja Xpress', lion: 'Lion Parcel', ide: 'ID Express', sap: 'SAP Express' };
export const courierName = option => COURIER_NAMES[option.courier] || option.courier_name;
export function formatEtd(etd) {
  const value = String(etd || '').trim().replace(/\s*days?$/i, '').replace(/-/g, '–');
  if (!value) return '';
  return value === '0' ? 'Hari ini' : `${value} hari`;
}
export const sameOption = (a, b) => Boolean(a && b) && a.courier === b.courier && a.service === b.service;

export function useShipping({ request, items, active }) {
  const [enabled, setEnabled] = useState(null);
  const [destination, setDestinationState] = useState(null);
  const [rates, setRates] = useState(null);
  const [option, setOption] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const itemsKey = JSON.stringify(items);

  useEffect(() => {
    let live = true;
    request('/storefront/shipping/config?brand_slug=' + encodeURIComponent(brand.slug))
      .then(data => { if (live) setEnabled(Boolean(data?.enabled)); })
      .catch(() => { if (live) setEnabled(false); });
    return () => { live = false; };
  }, [request]);

  useEffect(() => {
    if (!enabled || !active || !destination || !items.length) { setRates(null); setError(''); setLoading(false); return undefined; }
    let live = true;
    setLoading(true);
    setError('');
    const timer = setTimeout(async () => {
      try {
        const data = await request('/storefront/shipping/rates', { method: 'POST', body: JSON.stringify({ brand_slug: brand.slug, destination_id: destination.id, items }) });
        if (!live) return;
        setRates(data);
        // Pilihan tetap, tapi harganya mengikuti tarif terbaru dari server.
        setOption(current => data.options.find(item => sameOption(item, current)) || null);
      } catch (loadError) {
        if (!live) return;
        setRates(null);
        setOption(null);
        setError(loadError.message || 'Ongkir belum dapat dihitung.');
      } finally {
        if (live) setLoading(false);
      }
    }, 250);
    return () => { live = false; clearTimeout(timer); };
    // itemsKey mewakili isi keranjang; array items baru tiap render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, active, destination, itemsKey, reload, request]);

  return {
    enabled, destination, rates, option, loading, error,
    setDestination: value => { setDestinationState(value); setOption(null); setRates(null); },
    setOption,
    refresh: () => setReload(value => value + 1),
  };
}

export function DestinationSearch({ request, value, onChange }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [status, setStatus] = useState('');

  useEffect(() => {
    const q = query.trim();
    if (value || q.length < 3) { setResults([]); setStatus(''); return undefined; }
    let live = true;
    setStatus('loading');
    const timer = setTimeout(async () => {
      try {
        const data = await request('/storefront/shipping/destinations?brand_slug=' + encodeURIComponent(brand.slug) + '&q=' + encodeURIComponent(q));
        if (!live) return;
        setResults(data);
        setStatus(data.length ? '' : 'empty');
      } catch (searchError) {
        if (live) { setResults([]); setStatus(searchError.message || 'Pencarian belum berhasil.'); }
      }
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [query, value, request]);

  if (value) {
    return (
      <div className="ship-picked">
        <span><small>Tujuan</small>{value.label}</span>
        <button type="button" className="text-link ship-link" onClick={() => { onChange(null); setQuery(''); }}>Ganti</button>
      </div>
    );
  }
  return (
    <div className="ship-search">
      <label>Kecamatan / kelurahan tujuan
        <input type="search" name="destination" autoComplete="off" enterKeyHint="search" placeholder="Ketik kelurahan, kecamatan, atau kode pos"
          value={query} onChange={event => setQuery(event.target.value)} maxLength="60" aria-describedby="ship-search-hint" />
      </label>
      <p id="ship-search-hint" className="ship-hint" aria-live="polite">
        {status === 'loading' ? 'Mencari wilayah…'
          : status === 'empty' ? 'Wilayah tidak ditemukan. Coba nama kecamatan atau kode pos.'
          : status ? status
          : query.trim().length < 3 ? 'Minimal 3 huruf, contoh: “Tebet” atau “16116”.' : ''}
      </p>
      {results.length > 0 && (
        <ul className="ship-results">
          {results.map(item => (
            <li key={item.id}><button type="button" onClick={() => onChange(item)}>{item.label}</button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

const VISIBLE_OPTIONS = 6;

export function CourierOptions({ shipping }) {
  const { rates, option, loading, error } = shipping;
  const [showAll, setShowAll] = useState(false);
  if (loading) return <p className="ship-hint" aria-live="polite">Menghitung ongkir…</p>;
  if (error) {
    return (
      <div className="form-error" role="alert">
        {error} <button type="button" className="text-link ship-link" onClick={shipping.refresh}>Coba lagi</button>
      </div>
    );
  }
  if (!rates) return null;
  if (!rates.options.length) return <p className="form-error" role="alert">Belum ada kurir yang melayani tujuan ini. Hubungi admin via WhatsApp.</p>;
  return (
    <fieldset className="courier-list">
      <legend>Kurir · berat {(rates.weight_grams / 1000).toLocaleString('id-ID')} kg</legend>
      {(showAll ? rates.options : rates.options.filter((item, index) => index < VISIBLE_OPTIONS || sameOption(item, option))).map(item => {
        const active = sameOption(item, option);
        const etd = formatEtd(item.etd);
        return (
          <label key={item.courier + ':' + item.service} className={'courier-option' + (active ? ' is-active' : '')}>
            <input type="radio" name="courier" checked={active} onChange={() => shipping.setOption(item)} required />
            <span>
              <strong>{courierName(item)} {item.service}</strong>
              <small>{[item.description && item.description !== item.service && !/^\d+$/.test(item.description) ? item.description : '', etd && `Estimasi ${etd}`].filter(Boolean).join(' · ')}</small>
            </span>
            <b>{formatPrice(item.cost)}</b>
          </label>
        );
      })}
      {!showAll && rates.options.length > VISIBLE_OPTIONS && (
        <button type="button" className="text-link ship-link courier-more" onClick={() => setShowAll(true)}>Tampilkan {rates.options.length - VISIBLE_OPTIONS} layanan lain</button>
      )}
    </fieldset>
  );
}
