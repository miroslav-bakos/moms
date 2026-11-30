'use strict';
const { config } = require('../config');

const API = 'https://api.stripe.com/v1';
const LOOKBACK_SECONDS = 90 * 24 * 60 * 60;

async function stripeGet(path, params) {
  if (!/^(?:sk|rk)_(?:test|live)_[A-Za-z0-9]+$/.test(config.stripe.secretKey)) {
    throw new Error('Configure a valid Stripe secret key in MOMS settings.');
  }
  const url = new URL(API + path);
  for (const [key, value] of Object.entries(params || {})) {
    for (const item of Array.isArray(value) ? value : [value]) url.searchParams.append(key, item);
  }
  const response = await fetch(url, { headers: { Authorization: `Bearer ${config.stripe.secretKey}` }, signal: AbortSignal.timeout(20000) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload.error?.type === 'authentication_error'
      ? 'Stripe rejected the secret key configured in MOMS.'
      : `Stripe order synchronization failed (HTTP ${response.status}).`;
    throw new Error(message);
  }
  return payload;
}

function shippingAddress(session) {
  const details = session.collected_information?.shipping_details || session.shipping_details || {};
  const address = details.address || {};
  const customer = session.customer_details || {};
  const lines = [details.name || customer.name, address.line1, address.line2,
    [address.postal_code, address.city].filter(Boolean).join(' '), address.state, address.country,
    customer.phone, customer.email].filter(Boolean);
  return lines.join('\n');
}

async function getLineItems(sessionId) {
  const lines = [];
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const params = { limit: '100', 'expand[]': 'data.price.product' };
    if (cursor) params.starting_after = cursor;
    const result = await stripeGet(`/checkout/sessions/${encodeURIComponent(sessionId)}/line_items`, params);
    for (const line of result.data || []) {
      const product = line.price?.product;
      const metadata = product && typeof product === 'object' ? product.metadata || {} : {};
      const title = product && typeof product === 'object' ? product.name : line.description;
      lines.push({
        source_id: String(line.id || ''),
        sku: metadata.sku || metadata.jm_variant_id || title || 'No SKU',
        title: title || '',
        quantity: Number(line.quantity || 1),
        variantTitle: metadata.variant_title || '',
        unitAmount: Number(line.price?.unit_amount || 0),
        productId: metadata.jm_product_id || '',
        variantId: metadata.jm_variant_id || ''
      });
    }
    if (!result.has_more || !result.data?.length) return lines;
    cursor = result.data[result.data.length - 1].id;
  }
  throw new Error('Stripe order has too many line items to import safely.');
}

async function poll() {
  const createdGte = Math.floor(Date.now() / 1000) - LOOKBACK_SECONDS;
  const orders = [];
  let cursor = '';
  for (let page = 0; page < 100; page++) {
    const params = { limit: '100', status: 'complete', 'created[gte]': String(createdGte), 'expand[]': ['data.payment_intent.latest_charge'] };
    if (cursor) params.starting_after = cursor;
    const result = await stripeGet('/checkout/sessions', params);
    for (const session of result.data || []) {
      if (session.mode !== 'payment' || session.metadata?.order_source !== 'jacobsmontessori_static') continue;
      const lines = await getLineItems(session.id);
      const shipping = session.total_details?.amount_shipping || 0;
      const discount = session.total_details?.amount_discount || 0;
      const tax = session.total_details?.amount_tax || 0;
      const paid = session.payment_status === 'paid' || session.payment_status === 'no_payment_required';
      const paymentIntent = session.payment_intent && typeof session.payment_intent === 'object' ? session.payment_intent : null;
      const charge = paymentIntent?.latest_charge && typeof paymentIntent.latest_charge === 'object' ? paymentIntent.latest_charge : null;
      const refunded = Boolean(charge?.refunded);
      const address = shippingAddress(session);
      orders.push({
        channel: 'stripe', vendor: 'Stripe', externalOrderId: session.id,
        orderName: session.metadata?.store_attempt ? `Web ${session.id.slice(-8).toUpperCase()}` : session.id,
        status: refunded ? 'refunded' : (Number(charge?.amount_refunded || 0) > 0 ? 'partially refunded' : paid ? 'paid' : 'awaiting payment'),
        rawSkus: lines, createdAt: new Date(session.created * 1000).toISOString(),
        updatedAtSource: new Date(session.created * 1000).toISOString(), address,
        note: [shipping ? `Shipping €${(shipping / 100).toFixed(2)}` : '', discount ? `Discount €${(discount / 100).toFixed(2)}` : '', tax ? `Tax €${(tax / 100).toFixed(2)}` : ''].filter(Boolean).join(' · '),
        orderUrl: `https://dashboard.stripe.com/${session.livemode ? '' : 'test/'}payments/${encodeURIComponent(typeof session.payment_intent === 'string' ? session.payment_intent : paymentIntent?.id || session.id)}`,
        sourcePayload: { ...session, financial_status: refunded ? 'refunded' : '', amount_refunded: Number(charge?.amount_refunded || 0), imported_by: 'moms-stripe-poller' },
        revenueAmount: Number(session.amount_total || 0) / 100,
        revenueCurrency: (session.currency || 'eur').toUpperCase()
      });
    }
    if (!result.has_more || !result.data?.length) break;
    cursor = result.data[result.data.length - 1].id;
    if (page === 99) throw new Error('Stripe returned more than 10,000 sessions in the synchronization window.');
  }
  return { orders, nextCursor: new Date().toISOString() };
}

module.exports = { poll };
