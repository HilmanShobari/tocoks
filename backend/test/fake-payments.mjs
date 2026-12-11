// Penyedia pembayaran palsu (pengganti QoinHub) untuk tes checkout.
export class FakePayments {
  constructor() {
    this.enabled = true;
    this.records = new Map();
    this.creates = 0;
    this.unavailable = false;
  }

  async create(order, method) {
    if (this.unavailable) throw Object.assign(new Error('Layanan pembayaran tidak dapat dihubungi.'), { status: 502 });
    this.creates++;
    const record = { method, total: order.total, state: 'pending', amount: 0, currency: 'IDR' };
    this.records.set(order.payment_reference, record);
    return { method, provider: 'fake', reference: order.payment_reference, provider_reference: 'ref-' + order.id,
      ...(method === 'qris' ? { qr_content: '00020101021226' + order.id } : { va_number: '988800001234', bank: 'BNI' }),
      expires_at: new Date(Date.now() + 1800e3).toISOString() };
  }

  async status(order) {
    if (this.unavailable) throw Object.assign(new Error('Layanan pembayaran tidak dapat dihubungi.'), { status: 502 });
    const record = this.records.get(order.payment.reference);
    return { state: record.state, amount: record.amount, currency: record.currency };
  }

  set(orderId, changes) { Object.assign(this.records.get(orderId), changes); }
  paid(orderId, amount) { const record = this.records.get(orderId); Object.assign(record, { state: 'paid', amount: amount ?? record.total }); }
}
