import express from 'express';
import multer from 'multer';
import { parse as parseCsv } from 'csv-parse/sync';
import { readSheet } from 'read-excel-file/node';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createNotifier } from './notifications.js';

const E = process.env, config = loadConfig(E), dir = path.dirname(fileURLToPath(import.meta.url));
const notifier = createNotifier(config);
const need = ['EGANOW_BASE_URL','EGANOW_USERNAME','EGANOW_PASSWORD','EGANOW_X_AUTH','COUNTRY_CODE','CURRENCY','LANGUAGE_ID','PUBLIC_URL','ADMIN_API_KEY', 'SESSION_SECRET'];
const missing = need.filter(k => !String(E[k] || '').trim());
if (missing.length) { console.error('Missing environment variables: ' + missing.join(', ')); process.exit(1); }
const base = E.EGANOW_BASE_URL.trim().replace(/\/+$/, ''), pub = E.PUBLIC_URL.trim().replace(/\/+$/, ''), fee = config.platformFeePercent;
try {
  const providerUrl = new URL(base);
  if (!['http:', 'https:'].includes(providerUrl.protocol)) throw new Error();
} catch {
  console.error('EGANOW_BASE_URL must be a valid HTTP(S) API base URL configured for your account.');
  process.exit(1);
}
try {
  if (new URL(pub).protocol !== 'https:') throw new Error();
} catch {
  console.error('PUBLIC_URL must be a valid HTTPS URL reachable by Eganow callbacks.');
  process.exit(1);
}
const countryCode = E.COUNTRY_CODE.trim(), languageId = E.LANGUAGE_ID.trim().toLowerCase();
const cat = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8'));
const seedProductIds = new Set(cat.products.map(p => p.id));
const DB = config.dbPath, FINAL = ['SUCCESSFUL', 'FAILED', 'EXPIRED', 'CANCELLED'];
let db = { records: {}, accounts: {} };
try { db = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}
const save = () => { fs.mkdirSync(path.dirname(DB), { recursive: true }); fs.writeFileSync(DB, JSON.stringify(db)); };
const money = n => Math.round(n * 100) / 100;
const megabytes = bytes => String(Number((bytes / 1024 / 1024).toFixed(2)));
const validCoordinates = (lat, lon) => lat !== null && lat !== undefined && String(lat).trim() !== '' && lon !== null && lon !== undefined && String(lon).trim() !== '' && Number.isFinite(Number(lat)) && Number(lat) >= -90 && Number(lat) <= 90 && Number.isFinite(Number(lon)) && Number(lon) >= -180 && Number(lon) <= 180;
const UP = path.join(path.dirname(path.resolve(DB)), 'uploads');
db.records ||= {}; db.accounts ||= {}; db.tenants ||= {}; db.products ||= {};
db.settings ||= { freeOver: config.freeDeliveryThreshold, delivery: config.deliveryOptions };
const geocodeCache = new Map(), geocodeRequests = new Map();
let geocodeQueue = Promise.resolve(), nextGeocodeAt = 0;
const publicLimits = {
  orderQuantity: config.limits.orderQuantity,
  productOptions: config.limits.productOptions,
  productVariants: config.limits.productVariants,
  productImages: config.limits.productImages,
  productImageBytes: config.limits.productImageBytes,
  productImageDimension: config.limits.productImageDimension,
  productImageJpegQuality: config.limits.productImageJpegQuality,
  productImportBytes: config.limits.productImportBytes,
  productImportRows: config.limits.productImportRows,
  productName: config.limits.productName,
  productSku: config.limits.productSku,
  productCategory: config.limits.productCategory,
  productDescription: config.limits.productDescription,
  productTag: config.limits.productTag,
  productEmoji: config.limits.productEmoji,
  productOptionsInput: config.limits.productOptionsInput,
  pickupAddress: config.limits.pickupAddress,
  shopName: config.limits.shopName,
  deliveryText: config.limits.deliveryText
};
const publicMap = {
  tileUrl: config.map.tileUrl,
  tileAttribution: config.map.tileAttribution,
  viewUrlTemplate: config.map.viewUrlTemplate,
  searchCountry: config.map.searchCountry,
  defaultCenter: config.map.defaultCenter,
  maxZoom: config.map.maxZoom,
  defaultZoom: config.map.defaultZoom,
  detailZoom: config.map.detailZoom,
  searchMinLength: config.map.searchMinLength,
  searchMaxLength: config.map.searchMaxLength
};
const publicPaymentPolling = config.paymentPolling;
const variantKey = (size = '', color = '') => JSON.stringify([String(size || ''), String(color || '')]);
function adjustStock(product, line, amount) {
  if (line.size || line.color) {
    const variant = (product.variants || []).find(v => variantKey(v.size, v.color) === variantKey(line.size, line.color));
    if (!variant) throw new Error(`The ${line.name} size/color combination is no longer available.`);
    variant.stock += amount;
    product.stock += amount;
    return;
  }
  if ((product.variants || []).length) throw new Error(`Choose a size or color for ${line.name}.`);
  product.stock += amount;
}
function assertInventoryCompatible(productId, nextVariants, previousVariants = []) {
  const nextKeys = new Set((nextVariants || []).map(v => variantKey(v.size, v.color)));
  if ((previousVariants || []).some(v => v.stock > 0 && !nextKeys.has(variantKey(v.size, v.color)))) {
    throw new Error('Set stock to 0 for removed size/color combinations before removing those options.');
  }
  for (const rec of Object.values(db.records)) {
    if (rec.type !== 'order' || FINAL.includes(rec.status) || rec.restocked) continue;
    for (const line of rec.lines || []) {
      if (line.id !== productId) continue;
      const hasVariant = Boolean(line.size || line.color);
      if (hasVariant && !(nextVariants || []).some(v => variantKey(v.size, v.color) === variantKey(line.size, line.color))) {
        throw new Error('A size/color combination cannot be removed while a payment for it is being confirmed.');
      }
      if (!hasVariant && (nextVariants || []).length) {
        throw new Error('Variants cannot be added while a payment for this product is being confirmed.');
      }
    }
  }
}
if (!Object.keys(db.products).length && !Object.keys(db.tenants).length) { // first start only: demo products, claimed by the first shop created with "demo products" ticked
  for (const p of cat.products) db.products[p.id] = { ...p, tenantId: '*seed*', stock: config.seedProductStock, active: true, image: '' };
  save();
}
function restock(rec) { for (const l of rec.lines || []) if (db.products[l.id]) adjustStock(db.products[l.id], l, l.qty); rec.restocked = true; }

async function notifyPaidOrder(rec) {
  if (!rec || rec.type !== 'order' || rec.status !== 'SUCCESSFUL') return;
  rec.notifications ||= {};
  if (rec.notifications.paid) return;
  rec.notifications.paid = true;
  const tenants = [...new Set((rec.lines || []).map(line => line.tenantId))]
    .map(id => ({ id, ...db.tenants[id] }))
    .filter(tenant => tenant && tenant.id);
  await notifier.notifyOrderPaid({ order: rec, tenants, currency: E.CURRENCY });
  save();
}

async function notifyFulfillmentStatus(rec, stage) {
  if (!rec || rec.type !== 'order') return;
  rec.notifications ||= {};
  rec.notifications.fulfil ||= {};
  if (rec.notifications.fulfil[stage]) return;
  rec.notifications.fulfil[stage] = true;
  await notifier.notifyFulfillment({ order: rec, stage, currency: E.CURRENCY });
  save();
}

// ---- Eganow client: token (cached, 1h expiry) + Bearer + x-Auth on every call
class EganowError extends Error {
  constructor(message, { status, uncertain = false } = {}) {
    super(message);
    this.name = 'EganowError';
    this.status = status;
    this.uncertain = uncertain;
  }
}
async function providerFetch(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.eganow.requestTimeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (e) {
    const message = e.name === 'AbortError' ? 'Eganow request timed out' : 'Could not connect to Eganow';
    throw new EganowError(message, { uncertain: options.method === 'POST' });
  } finally {
    clearTimeout(timeout);
  }
}
const jsonResponse = async r => {
  const text = await r.text();
  if (!text) return {};
  try { return JSON.parse(text); }
  catch { throw new EganowError('Eganow returned an invalid response (HTTP ' + r.status + ')', { status: r.status }); }
};
const txStatus = d => String(d.transactionStatus ?? d.transactionstatus ?? '').toUpperCase();
let tok = { v: null, exp: 0 }, tokenFlight = null;
async function token(force) {
  if (!force && tok.v && Date.now() < tok.exp) return tok.v;
  if (tokenFlight) return tokenFlight;
  tokenFlight = (async () => {
    const basic = Buffer.from(E.EGANOW_USERNAME + ':' + E.EGANOW_PASSWORD).toString('base64');
    const r = await providerFetch(base + '/api/auth/token', {
      headers: { 'x-Auth': E.EGANOW_X_AUTH, Authorization: 'Basic ' + basic, Accept: 'application/json' }
    });
    const j = await jsonResponse(r);
    if (!r.ok || j.isSuccess !== true || typeof j.developerJwtToken !== 'string' || !j.developerJwtToken) {
      throw new EganowError('Eganow authentication failed (HTTP ' + r.status + ')', { status: r.status });
    }
    tok = { v: j.developerJwtToken, exp: Date.now() + config.eganow.tokenCacheMs };
    return tok.v;
  })();
  try { return await tokenFlight; }
  finally { tokenFlight = null; }
}
async function eg(p, body, method = 'POST', retry = true) {
  const r = await providerFetch(base + p, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-Auth': E.EGANOW_X_AUTH, Authorization: 'Bearer ' + await token() } });
  if (r.status === 401 && retry) { await token(true); return eg(p, body, method, false); }
  try { return { ok: r.ok, status: r.status, data: await jsonResponse(r) }; }
  catch (e) {
    if (e instanceof EganowError) e.uncertain = method === 'POST';
    throw e;
  }
}
let pc = { v: null, exp: 0 };
async function partners() {
  if (pc.v && Date.now() < pc.exp) return pc.v;
  const r = await eg('/api/partners/search', { countryCode, languageId });
  if (!r.ok) throw new Error('Payment partner lookup failed (HTTP ' + r.status + ')');
  if (!Array.isArray(r.data)) throw new Error('Payment partner lookup returned an unexpected response');
  pc = { v: r.data, exp: Date.now() + config.eganow.partnerCacheMs };
  return pc.v;
}

// ---- Pricing is always computed on the server from catalog.json
function price(items, ship, fulfillment = 'delivery') {
  if (!Array.isArray(items) || !items.length) throw new Error('Cart is empty');
  if (!['delivery', 'pickup'].includes(fulfillment)) throw new Error('Choose delivery or pickup.');
  const want = new Map();
  for (const item of items) {
    const id = String(item?.id || ''), size = String(item?.size || ''), color = String(item?.color || '');
    const qty = Math.floor(Number(item?.qty)), key = JSON.stringify([id, size, color]);
    const line = want.get(key) || { id, size, color, qty: 0 };
    line.qty += qty;
    want.set(key, line);
  }
  const productTotals = new Map();
  for (const line of want.values()) productTotals.set(line.id, (productTotals.get(line.id) || 0) + line.qty);
  if ([...productTotals.values()].some(qty => qty > config.limits.orderQuantity)) throw new Error(`You can order no more than ${config.limits.orderQuantity} of one product.`);
  let sub = 0; const byTenant = {}, lines = [];
  for (const { id, size, color, qty: q } of want.values()) {
    const p = db.products[id];
    if (!p || !p.active || !(q >= 1 && q <= config.limits.orderQuantity)) throw new Error('An item in your cart is no longer available.');
    let available = p.stock;
    if ((p.variants || []).length) {
      const variant = p.variants.find(v => variantKey(v.size, v.color) === variantKey(size, color));
      if (!variant) throw new Error(`Choose a valid size and color for ${p.name}.`);
      available = variant.stock;
    } else if (size || color) {
      throw new Error(`Choose a valid size and color for ${p.name}.`);
    }
    if (available < q) throw new Error(p.name + (available ? ' has only ' + available + ' left in that size/color.' : ' is sold out in that size/color.'));
    sub += p.price * q; byTenant[p.tenantId] = (byTenant[p.tenantId] || 0) + p.price * q;
    lines.push({ id, name: p.name, size, color, qty: q, price: p.price, tenantId: p.tenantId });
  }
  const d = fulfillment === 'delivery' ? db.settings.delivery[ship] : null;
  if (fulfillment === 'delivery' && !d) throw new Error('Invalid delivery option');
  const delivery = fulfillment === 'pickup' || sub >= db.settings.freeOver ? 0 : d.fee;
  return { sub, delivery, total: money(sub + delivery), byTenant, lines };
}

// ---- Status reconciliation: never trust a callback body, always re-check with the status API
async function reconcile(rec) {
  if (FINAL.includes(rec.status)) return;
  if (rec.type === 'payout' && ['COLLECTION_TO_PAYOUT', 'INTERNAL_TRANSFER'].includes(rec.stage)) return;
  rec.last = Date.now();
  const r = await eg('/api/transactions/status', { transactionId: rec.id, languageId });
  const s = txStatus(r.data);
  if (r.ok && s) {
    rec.status = s;
    rec.reason = r.data.reason || r.data.explanation || rec.reason;
    save();
    if (rec.type === 'order' && s === 'SUCCESSFUL') await notifyPaidOrder(rec);
  }
  if (rec.type === 'payout' && FINAL.includes(rec.status)) {
    const orderIds = new Set([
      ...(rec.orderId ? [rec.orderId] : []),
      ...(Array.isArray(rec.allocations) ? rec.allocations.map(allocation => allocation.orderId) : [])
    ]);
    for (const orderId of orderIds) {
      const order = db.records[orderId];
      if (order?.type === 'order') refreshSettlement(order);
    }
    if (orderIds.size) save();
  }
  if (rec.type === 'order' && ['FAILED', 'EXPIRED', 'CANCELLED'].includes(rec.status) && !rec.restocked) { restock(rec); save(); }
  if (rec.type === 'order' && rec.status === 'SUCCESSFUL' && config.autoSettle && !rec.settled) await settle(rec);
}

// ---- Settlement: collection -> Eganow internal transfer -> external payout
function refreshSettlement(rec) {
  const statuses = Object.values(rec.payouts || {}).map(id => db.records[id]?.status || 'SUBMISSION_UNKNOWN');
  rec.settled = !statuses.length || statuses.every(s => s === 'SUCCESSFUL') ? 'DONE'
    : statuses.some(s => s === 'FAILED') ? 'FAILED' : 'PENDING';
}
function payoutAllocation(payout, orderId) {
  if (Array.isArray(payout.allocations)) {
    return money(payout.allocations.filter(allocation => allocation.orderId === orderId)
      .reduce((sum, allocation) => sum + Number(allocation.amount || 0), 0));
  }
  return payout.orderId === orderId ? Number(payout.amount) || 0 : 0;
}
function shopLedger(tenantId) {
  const owner = 'tenant:' + tenantId;
  const payouts = Object.values(db.records).filter(record => record.type === 'payout' && record.owner === owner);
  const orders = Object.values(db.records)
    .filter(record => record.type === 'order' && Object.hasOwn(record.byTenant || {}, tenantId))
    .sort((a, b) => b.createdAt - a.createdAt);
  const entries = orders.map(order => {
    const gross = money(Number(order.byTenant[tenantId]) || 0);
    const orderPayouts = payouts.map(payout => ({
      payout,
      amount: payoutAllocation(payout, order.id)
    })).filter(item => item.amount > 0);
    const feePercent = Number.isFinite(Number(order.platformFeePercent)) ? Number(order.platformFeePercent) : fee;
    const legacyPayout = orderPayouts.find(({ payout }) => !Array.isArray(payout.allocations));
    const net = legacyPayout ? money(Math.min(gross, legacyPayout.amount)) : money(gross - money(gross * feePercent / 100));
    const platformFee = money(gross - net);
    const paidOut = money(orderPayouts.filter(item => item.payout.status === 'SUCCESSFUL')
      .reduce((sum, item) => sum + item.amount, 0));
    const reserved = money(orderPayouts.filter(item => !FINAL.includes(item.payout.status))
      .reduce((sum, item) => sum + item.amount, 0));
    const available = order.status === 'SUCCESSFUL' ? money(Math.max(0, net - paidOut - reserved)) : 0;
    return {
      orderId: order.id,
      short: order.id.slice(0, 8).toUpperCase(),
      at: order.createdAt,
      paymentStatus: order.status,
      gross,
      platformFee,
      net: order.status === 'SUCCESSFUL' ? net : 0,
      paidOut: order.status === 'SUCCESSFUL' ? paidOut : 0,
      reserved: order.status === 'SUCCESSFUL' ? reserved : 0,
      available,
      payouts: orderPayouts.map(({ payout, amount }) => ({
        id: payout.id,
        status: payout.status,
        amount,
        reference: payout.ref || null
      }))
    };
  });
  const successful = entries.filter(entry => entry.paymentStatus === 'SUCCESSFUL');
  const transfers = payouts.map(payout => ({
    id: payout.id,
    at: payout.createdAt,
    amount: Number(payout.amount) || 0,
    status: payout.status,
    stage: payout.stage,
    reference: payout.ref || null,
    orderIds: Array.isArray(payout.allocations)
      ? payout.allocations.map(allocation => allocation.orderId)
      : payout.orderId ? [payout.orderId] : []
  })).sort((a, b) => b.at - a.at);
  return {
    currency: E.CURRENCY,
    summary: {
      grossSales: money(successful.reduce((sum, entry) => sum + entry.gross, 0)),
      platformFees: money(successful.reduce((sum, entry) => sum + entry.platformFee, 0)),
      netEarnings: money(successful.reduce((sum, entry) => sum + entry.net, 0)),
      paidOut: money(successful.reduce((sum, entry) => sum + entry.paidOut, 0)),
      pendingPayouts: money(successful.reduce((sum, entry) => sum + entry.reserved, 0)),
      available: money(successful.reduce((sum, entry) => sum + entry.available, 0)),
      pendingCollections: money(entries.filter(entry => entry.paymentStatus === 'PENDING')
        .reduce((sum, entry) => sum + entry.gross, 0)),
      failedPayouts: money(payouts.filter(payout => FINAL.includes(payout.status) && payout.status !== 'SUCCESSFUL')
        .reduce((sum, payout) => sum + (Array.isArray(payout.allocations)
          ? payout.allocations.reduce((allocationSum, allocation) => allocationSum + Number(allocation.amount || 0), 0)
          : Number(payout.amount) || 0), 0))
    },
    entries,
    transfers
  };
}
async function payTo(owner, amount, narration, allocations = []) {
  const a = db.accounts[owner]; if (!a) throw new Error('No Eganow wallet destination set for ' + owner);
  const outstanding = Object.values(db.records).find(r => r.type === 'payout' && r.owner === owner && !FINAL.includes(r.status));
  if (outstanding) throw new Error('A previous Eganow wallet transfer is still being confirmed. Check its status before requesting another.');
  const id = crypto.randomUUID();
  db.records[id] = {
    type: 'payout', id, owner, amount, status: 'PENDING', stage: 'INTERNAL_TRANSFER',
    ...(allocations.length ? { allocations } : {}), createdAt: Date.now()
  };
  const payoutKey = owner.startsWith('tenant:') ? owner.slice('tenant:'.length) : owner;
  for (const allocation of allocations) {
    const order = db.records[allocation.orderId];
    if (!order || order.type !== 'order') continue;
    order.payouts ||= {};
    order.payouts[payoutKey] = id;
  }
  save();
  let t;
  try {
    t = await eg('/api/transactions/collection-to-payout', { narration, TransactionAmount: amount, countryCode, languageId });
  } catch (e) {
    if (e instanceof EganowError && e.uncertain) {
      db.records[id].status = 'SUBMISSION_UNKNOWN'; save();
      e.transactionId = id;
    } else {
      db.records[id].status = 'FAILED'; save();
    }
    throw e;
  }
  const transferStatus = String(t.data.messageSuccessfulOrFailed || '').toUpperCase();
  if ((!t.ok && t.status >= 500) || (t.data.isSuccess === true && !['SUCCESSFUL', 'FAILED'].includes(transferStatus))) {
    db.records[id].status = 'SUBMISSION_UNKNOWN'; save();
    const e = new EganowError('Eganow could not confirm the collection-to-internal-transfer status.', { status: t.status, uncertain: true });
    e.transactionId = id;
    throw e;
  }
  if (!t.ok || t.data.isSuccess !== true || transferStatus !== 'SUCCESSFUL') {
    db.records[id].status = 'FAILED'; save();
    throw new EganowError('Eganow collection-to-internal-transfer step failed (HTTP ' + t.status + ')', { status: t.status });
  }
  db.records[id].stage = 'PAYOUT'; save();
  let p;
  try {
    p = await eg('/api/transactions/payout', { paypartnerCode: a.paypartnerCode, amount, accountNoOrCardNoOrMSISDN: a.accountNo, accountName: a.accountName,
      transactionId: id, narration, transCurrencyIso: E.CURRENCY, expiryDateMonth: 0, expiryDateYear: 0, cvv: '', languageId, callback: pub + '/api/callback/eganow' });
  } catch (e) {
    if (e instanceof EganowError && e.uncertain) {
      db.records[id].status = 'SUBMISSION_UNKNOWN';
      save();
      e.transactionId = id;
    } else { db.records[id].status = 'FAILED'; save(); }
    throw e;
  }
  const status = txStatus(p.data);
  if ((!p.ok && p.status >= 500) || (p.data.isSuccess !== true && p.data.isSuccess !== false && !status)) {
    db.records[id].status = 'SUBMISSION_UNKNOWN'; save();
    const e = new EganowError('Eganow could not confirm the payout request status.', { status: p.status, uncertain: true });
    e.transactionId = id;
    throw e;
  }
  if (!p.ok || p.data.isSuccess === false || status === 'FAILED') {
    db.records[id].status = 'FAILED'; save();
    throw new EganowError('Eganow transfer request rejected (HTTP ' + p.status + ')', { status: p.status });
  }
  db.records[id].status = status || 'PENDING'; db.records[id].ref = p.data.eganowReferenceNo || null; save();
  for (const allocation of allocations) {
    const order = db.records[allocation.orderId];
    if (order?.type === 'order') refreshSettlement(order);
  }
  return id;
}
async function settle(rec) {
  rec.settled = 'IN_PROGRESS'; rec.payouts = rec.payouts || {};
  try {
    for (const [t, amt] of Object.entries(rec.byTenant)) {
      const feePercent = Number.isFinite(Number(rec.platformFeePercent)) ? Number(rec.platformFeePercent) : fee;
      const share = money(amt - money(amt * feePercent / 100));
      if (!rec.payouts[t] && share > 0) {
        await payTo('tenant:' + t, share, 'Order ' + rec.id.slice(0, 8), [{ orderId: rec.id, amount: share }]);
      }
    }
    refreshSettlement(rec);
  } catch (e) {
    if (Object.keys(rec.payouts).length) refreshSettlement(rec);
    else rec.settled = 'FAILED';
    rec.settleError = e.message;
  }
  save();
}

// ---- Routes
const app = express(); app.set('trust proxy', config.trustProxyHops); app.use((req, res, next) => req.path.endsWith('/image') ? next() : express.json({ limit: config.jsonBodyLimitBytes })(req, res, next));
app.use('/uploads', express.static(UP));
app.use('/vendor/leaflet', express.static(path.join(dir, 'node_modules/leaflet/dist')));
const reactBuild = path.join(dir, 'dist');
app.use('/app', express.static(reactBuild));
app.get(['/app', '/app/*'], (req, res) => {
  const entry = path.join(reactBuild, 'index.html');
  if (!fs.existsSync(entry)) return res.status(404).send('The React app has not been built. Run npm run build.');
  res.sendFile(entry);
});
app.get('/dashboard.html', (req, res, next) => {
  const entry = path.join(reactBuild, 'dashboard.html');
  if (!fs.existsSync(entry)) return next();
  res.sendFile(entry);
});
app.use(express.static(path.join(dir, 'public')));

app.get('/api/maps/search', async (req, res) => {
  const query = String(req.query.q || '').trim().replace(/\s+/g, ' ');
  if (query.length < config.map.searchMinLength || query.length > config.map.searchMaxLength) {
    return res.status(400).json({ error: `Search for a community or landmark using ${config.map.searchMinLength} to ${config.map.searchMaxLength} characters.` });
  }
  const key = query.toLocaleLowerCase('en');
  if (geocodeCache.has(key)) return res.json(geocodeCache.get(key));
  const now = Date.now();
  if (geocodeRequests.size >= config.map.searchMaxTrackedIps) {
    let remove = config.map.searchEvictIps;
    for (const ip of geocodeRequests.keys()) {
      geocodeRequests.delete(ip);
      if (--remove === 0) break;
    }
  }
  const recent = (geocodeRequests.get(req.ip) || []).filter(time => time > now - config.map.searchWindowMs);
  if (recent.length >= config.map.searchRequestsPerWindow) {
    const waitMinutes = Math.max(1, Math.ceil(config.map.searchWindowMs / 60000));
    return res.status(429).json({ error: `Map search limit reached. Wait ${waitMinutes} minute${waitMinutes === 1 ? '' : 's'} before searching again.` });
  }
  recent.push(Date.now()); geocodeRequests.set(req.ip, recent);

  const lookup = geocodeQueue.then(async () => {
    const delay = Math.max(0, nextGeocodeAt - Date.now());
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    nextGeocodeAt = Date.now() + config.map.searchMinIntervalMs;
    const url = new URL(config.map.searchUrl);
    url.search = new URLSearchParams({ format: 'jsonv2', limit: '1', countrycodes: config.map.searchCountry, q: query }).toString();
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), config.map.searchTimeoutMs);
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': `AdinkraCoStore/1.0 (+${pub})` },
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`OpenStreetMap search failed (HTTP ${response.status}).`);
      const result = await response.json();
      const match = Array.isArray(result) ? result[0] : null;
      if (!match || !validCoordinates(match.lat, match.lon)) return null;
      return { lat: Number(match.lat), lon: Number(match.lon), label: String(match.display_name || query).slice(0, 240) };
    } finally { clearTimeout(timeout); }
  });
  geocodeQueue = lookup.catch(() => {});
  try {
    const result = await lookup;
    if (!result) return res.status(404).json({ error: 'No matching place found. Search for a nearby community or landmark, or place the pin on the map.' });
    geocodeCache.set(key, result);
    if (geocodeCache.size > config.map.searchCacheMaxEntries) geocodeCache.delete(geocodeCache.keys().next().value);
    res.json(result);
  } catch (e) {
    console.error('OpenStreetMap place search failed:', e.message);
    res.status(502).json({ error: 'Map search is temporarily unavailable. Place the pin on the map or try again later.' });
  }
});

app.get('/api/catalog', async (_q, res) => {
  res.set('Cache-Control', 'no-store');
  const products = Object.values(db.products).filter(p => p.active).sort((a, b) => {
    const seedOrder = Number(seedProductIds.has(a.id)) - Number(seedProductIds.has(b.id));
    return seedOrder || (b.createdAt || 0) - (a.createdAt || 0);
  }).map(({ id, name, cat, price, stock, emoji, color, tag, image, images, description, sizes, colors, variants, tenantId }) => ({
    id, name, cat, price, stock, emoji, color, tag, image, description: description || '',
    shopName: db.tenants[tenantId]?.name || (tenantId === '*seed*' ? 'Adinkra & Co.' : ''),
    shopId: tenantId,
    pickupLocation: db.tenants[tenantId]?.pickupLocation || null,
    sizes: Array.isArray(sizes) ? sizes : [], colors: Array.isArray(colors) ? colors : [],
    variants: Array.isArray(variants) ? variants.map(({ size, color, stock }) => ({ size, color, stock })) : [],
    images: Array.isArray(images) && images.length ? images : image ? [image] : []
  }));
  const shops = Object.entries(db.tenants).map(([id, tenant]) => ({ id, name: tenant.name }));
  if (Object.values(db.products).some(p => p.tenantId === '*seed*')) shops.push({ id: '*seed*', name: 'Adinkra & Co.' });
  let availablePartners = [];
  let paymentProviderAvailable = true;
  try {
    availablePartners = (await partners()).filter(p => ['MOMO', 'CARD'].includes(p.transType));
  } catch (e) {
    paymentProviderAvailable = false;
  }
  res.json({
    ...db.settings, products, shops, currency: E.CURRENCY, partners: availablePartners,
    paymentProviderAvailable, limits: publicLimits, map: publicMap, paymentPolling: publicPaymentPolling
  });
});

app.post('/api/checkout', async (req, res) => {
  let rec;
  try {
    const { items, ship, customer = {}, pay = {} } = req.body, isCard = pay.type === 'CARD';
    const fulfillment = req.body.fulfillment || 'delivery';
    const name = String(customer.name || '').trim(), phone = String(customer.phone || '').trim();
    const address = String(customer.address || '').trim();
    const email = String(customer.email || '').trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Enter a valid email address or leave it blank.' });
    }
    if (!name || !phone || (fulfillment === 'delivery' && !address)) return res.status(400).json({ error: 'Enter your name and phone, plus a delivery address when using delivery.' });
    if (fulfillment === 'delivery' && req.body.fulfillment && !validCoordinates(customer.location?.lat, customer.location?.lon)) {
      return res.status(400).json({ error: 'Choose the delivery location on the map before paying.' });
    }
    if (!(await partners()).some(p => p.paypartnerCode === pay.paypartnerCode && p.transType === (isCard ? 'CARD' : 'MOMO'))) return res.status(400).json({ error: 'Unsupported payment method.' });
    const pr = price(items, ship, fulfillment), id = crypto.randomUUID();
    let pickupLocation = null;
    if (fulfillment === 'pickup') {
      const tenantIds = new Set(pr.lines.map(line => line.tenantId));
      if (tenantIds.size !== 1) throw new Error('Pickup is available only when every item comes from the same shop.');
      pickupLocation = db.tenants[[...tenantIds][0]]?.pickupLocation;
      if (!pickupLocation || !validCoordinates(pickupLocation.lat, pickupLocation.lon)) throw new Error('This shop has not set a pickup location. Choose delivery instead.');
    }
    const orderCustomer = { name, phone, ...(email ? { email } : {}), address: fulfillment === 'delivery' ? address : '' };
    if (fulfillment === 'delivery' && validCoordinates(customer.location?.lat, customer.location?.lon)) {
      orderCustomer.location = { lat: Number(customer.location.lat), lon: Number(customer.location.lon) };
    }
    for (const l of pr.lines) adjustStock(db.products[l.id], l, -l.qty); // reserve stock
    rec = db.records[id] = {
      type: 'order', id, status: 'PENDING', ...pr, platformFeePercent: fee, fulfillment,
      ship: fulfillment === 'delivery' ? ship : null, customer: orderCustomer,
      pickupLocation: fulfillment === 'pickup' ? { ...pickupLocation } : null,
      createdAt: Date.now()
    }; save();
    const r = await eg(isCard ? '/api/transactions/card/collect' : '/api/transactions/collection', {
      paypartnerCode: pay.paypartnerCode, amount: String(pr.total), accountNoOrCardNoOrMSISDN: isCard ? pay.cardNumber : pay.msisdn,
      accountName: isCard ? pay.cardName : customer.name, transactionId: id, narration: 'Order ' + id.slice(0, 8), transCurrencyIso: E.CURRENCY,
      expiryDateMonth: isCard ? Number(pay.expMonth) : 0, expiryDateYear: isCard ? Number(pay.expYear) : 0, cvv: isCard ? String(pay.cvv) : '',
      languageId, callback: pub + '/api/callback/eganow' });
    const status = txStatus(r.data);
    if (!r.ok && r.status >= 500) {
      rec.status = 'PENDING'; rec.reason = 'Eganow is confirming whether the collection was accepted.';
      save();
      return res.status(202).json({ orderId: id, status: rec.status });
    }
    if (!r.ok || r.data.isSuccess === false || ['FAILED', 'EXPIRED', 'CANCELLED'].includes(status)) {
      rec.status = status || 'FAILED'; rec.reason = r.data.message || 'Eganow rejected the collection request.';
      restock(rec); save();
      return res.status(402).json({ error: 'Eganow could not start this collection. Check the payment details and try again.' });
    }
    rec.status = status || 'PENDING'; rec.ref = r.data.eganowReferenceNo || null; save();
    if (rec.status === 'SUCCESSFUL') await notifyPaidOrder(rec);
    res.json({ orderId: id, status: rec.status, redirectHtml: r.data.redirectHtml || r.data.redirectUrl || null });
  } catch (e) {
    if (rec && e instanceof EganowError && e.uncertain) {
      rec.status = 'PENDING'; rec.reason = 'Payment status is being confirmed.';
      save();
      return res.status(202).json({ orderId: rec.id, status: rec.status });
    }
    if (rec && !FINAL.includes(rec.status) && !rec.restocked) { rec.status = 'FAILED'; restock(rec); save(); }
    res.status(e instanceof EganowError ? 502 : 400).json({ error: e.message });
  }
});

app.post('/api/callback/eganow', (req, res) => {
  res.sendStatus(200);
  const rec = db.records[req.body?.TransactionId];
  if (rec) reconcile(rec).catch(() => {});
});

app.get('/api/orders/:id', async (req, res) => {
  const rec = db.records[req.params.id]; if (!rec || rec.type !== 'order') return res.sendStatus(404);
  if (!FINAL.includes(rec.status) && Date.now() - (rec.last || 0) > config.orderStatusRefreshMs) await reconcile(rec).catch(() => {});
  res.json({ status: rec.status, reason: rec.reason || null });
});

// ---- Admin: payout accounts for the platform and each tenant, manual settlement
const admin = (req, res, next) => {
  const a = Buffer.from(String(req.get('x-admin-key') || '')), b = Buffer.from(E.ADMIN_API_KEY);
  a.length === b.length && crypto.timingSafeEqual(a, b) ? next() : res.sendStatus(401);
};
app.post('/api/admin/settle/:orderId', admin, async (req, res) => {
  const rec = db.records[req.params.orderId];
  if (!rec || rec.type !== 'order' || rec.status !== 'SUCCESSFUL') return res.status(400).json({ error: 'Order not found or not paid' });
  if (rec.settled === 'IN_PROGRESS') return res.status(409).json({ error: 'Settlement already running' });
  delete rec.settled; await settle(rec);
  res.status(rec.settled === 'PENDING' ? 202 : rec.settled === 'FAILED' ? 502 : 200)
    .json({ settled: rec.settled, error: rec.settleError || null });
});
app.post('/api/admin/payout/platform', admin, async (req, res) => {
  try {
    const amt = money(Number(req.body.amount)); if (!(amt > 0)) throw new Error('Invalid amount');
    const payoutId = await payTo('platform', amt, 'Platform settlement');
    res.json({ payoutId, status: db.records[payoutId].status });
  }
  catch (e) {
    if (e instanceof EganowError && e.uncertain) return res.status(202).json({ payoutId: e.transactionId || null, status: 'SUBMISSION_UNKNOWN', error: e.message });
    res.status(e instanceof EganowError ? 502 : 400).json({ error: e.message });
  }
});

// ---- Shop owner / platform dashboard API (no code needed to run a shop)
const sign = o => { const p = Buffer.from(JSON.stringify(o)).toString('base64url'); return p + '.' + crypto.createHmac('sha256', E.SESSION_SECRET).update(p).digest('base64url'); };
const verify = t => { try { const [p, s] = String(t).split('.'), ok = crypto.createHmac('sha256', E.SESSION_SECRET).update(p).digest('base64url');
  if (s.length !== ok.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(ok))) return null;
  const o = JSON.parse(Buffer.from(p, 'base64url')); return o.e > Date.now() ? o : null; } catch { return null; } };
const hash = (pw, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const check = (pw, h) => { const x = hash(pw, h.split(':')[0]); return x.length === h.length && crypto.timingSafeEqual(Buffer.from(x), Buffer.from(h)); };
const auth = (req, res, next) => { const o = verify((req.get('authorization') || '').replace('Bearer ', '')); if (!o) return res.sendStatus(401); req.who = o; next(); };
const adminOnly = (req, res, next) => req.who.t === '*' ? next() : res.sendStatus(403);
const own = (req, res, next) => req.who.t === '*' ? res.status(403).json({ error: 'Sign in as a shop owner to manage products.' }) : next();
const ownerKey = req => req.who.t === '*' ? 'platform' : 'tenant:' + req.who.t;
const mask = o => { const a = db.accounts[o]; return a ? { paypartnerCode: a.paypartnerCode, accountName: a.accountName, accountNo: '****' + a.accountNo.slice(-4) } : null; };
const tries = {}, palette = ['#e2a52c', '#b3261e', '#0e3b2e', '#6b2d5c', '#4a6fa5', '#c97b2a', '#2f7d6d', '#5a4fcf'];
const bad = (res, e) => res.status(400).json({ error: e.message });
async function payoutAccount({ paypartnerCode, accountNo, accountName }) {
  const p = (await partners()).find(x => x.paypartnerCode === paypartnerCode && ['MOMO', 'BANK'].includes(x.transType));
  if (!p || !accountNo) throw new Error('Choose an Eganow network and enter the wallet or bank account number.');
  let name = accountName;
  if (p.transType === 'MOMO') {
    const k = await eg('/api/vas/kyc', { paypartnerCode, accountNoOrCardNoOrMSISDN: accountNo, languageId, countryCode });
    if (!k.ok || !k.data.isSuccess) throw new Error('We could not verify that wallet number.');
    name = k.data.accountName;
  }
  if (!name) throw new Error('Enter the account name exactly as the bank has it.');
  return { paypartnerCode, accountNo: String(accountNo), accountName: name, type: p.transType };
}

app.post('/api/owner/login', (req, res) => {
  const a = tries[req.ip] = (tries[req.ip] || []).filter(t => t > Date.now() - config.login.windowMs);
  if (a.length >= config.login.maxAttempts) {
    const minutes = Math.max(1, Math.ceil(config.login.windowMs / 60000));
    return res.status(429).json({ error: `Too many attempts. Try again in ${minutes} minutes.` });
  }
  const { email, password, adminKey } = req.body; let t;
  if (adminKey) { const x = Buffer.from(String(adminKey)), y = Buffer.from(E.ADMIN_API_KEY); if (x.length === y.length && crypto.timingSafeEqual(x, y)) t = '*'; }
  else { const s = Object.values(db.tenants).find(s => s.email === String(email || '').trim().toLowerCase()); if (s && check(String(password || ''), s.pass)) t = s.id; }
  if (!t) { a.push(Date.now()); return res.status(401).json({ error: 'Wrong login details.' }); }
  res.json({ token: sign({ t, e: Date.now() + config.sessionTtlMs }) });
});
app.get('/api/owner/me', auth, (req, res) => res.json({
  admin: req.who.t === '*',
  shop: req.who.t === '*' ? 'Platform admin' : db.tenants[req.who.t]?.name,
  shopId: req.who.t === '*' ? null : req.who.t,
  currency: E.CURRENCY,
  account: mask(ownerKey(req)),
  limits: publicLimits,
  map: publicMap
}));

app.get('/api/owner/pickup-location', auth, own, (req, res) => res.json(db.tenants[req.who.t]?.pickupLocation || null));
app.put('/api/owner/pickup-location', auth, own, (req, res) => {
  const tenant = db.tenants[req.who.t];
  if (!tenant) return res.sendStatus(404);
  const address = String(req.body.address || '').trim().slice(0, config.limits.pickupAddress);
  const lat = Number(req.body.lat), lon = Number(req.body.lon);
  if (!address || !validCoordinates(lat, lon)) return bad(res, new Error('Enter the public pickup address and choose its exact position on the map.'));
  tenant.pickupLocation = { address, lat, lon };
  save(); res.json(tenant.pickupLocation);
});
app.delete('/api/owner/pickup-location', auth, own, (req, res) => {
  const tenant = db.tenants[req.who.t];
  if (!tenant) return res.sendStatus(404);
  delete tenant.pickupLocation;
  save(); res.json({ ok: true });
});

// payout account (name enquiry for mobile money, exact name for banks)
app.get('/api/owner/partners', auth, async (_q, res) => {
  try { res.json((await partners()).filter(p => ['MOMO', 'BANK'].includes(p.transType))); }
  catch (e) { console.error('Eganow partner lookup failed:', e.message); res.status(502).json({ error: e.message }); }
});
app.put('/api/owner/account', auth, async (req, res) => {
  try {
    db.accounts[ownerKey(req)] = await payoutAccount(req.body);
    save();
    res.json(mask(ownerKey(req)));
  } catch (e) { bad(res, e); }
});

// products and stock
const optionList = (value, label) => {
  const entries = Array.isArray(value) ? value : String(value ?? '').split(',');
  const seen = new Set(), options = [];
  for (const entry of entries) {
    if (typeof entry !== 'string') throw new Error(`${label} options must be text.`);
    const option = String(entry ?? '').trim(), key = option.toLocaleLowerCase('en');
    if (option && !seen.has(key)) { seen.add(key); options.push(option); }
  }
  if (options.length > config.limits.productOptions) throw new Error(`Use no more than ${config.limits.productOptions} ${label.toLowerCase()} options.`);
  return options;
};
const fields = b => {
  const name = String(b.name || '').trim().slice(0, config.limits.productName), price = money(Number(b.price));
  const legacyStock = Math.floor(Number(b.stock ?? 0));
  const sizes = optionList(b.sizes, 'Size'), colors = optionList(b.colors, 'Color');
  if (!name || !(price > 0) || !Number.isFinite(legacyStock) || legacyStock < 0) throw new Error('Enter a name, a price above 0 and a stock number.');

  const hasVariants = sizes.length > 0 || colors.length > 0;
  const combinations = hasVariants
    ? (sizes.length ? sizes : ['']).flatMap(size => (colors.length ? colors : ['']).map(color => ({ size, color })))
    : [];
  if (combinations.length > config.limits.productVariants) {
    throw new Error(`A product can have no more than ${config.limits.productVariants} size/color combinations.`);
  }

  const supplied = b.variants === undefined ? [] : b.variants;
  if (!Array.isArray(supplied)) throw new Error('Variant stock must be a list.');
  const stocks = new Map();
  for (const variant of supplied) {
    if (!variant || typeof variant !== 'object') throw new Error('Each variant must include a size, color and stock number.');
    const size = String(variant.size || '').trim(), color = String(variant.color || '').trim(), stock = Number(variant.stock);
    if (!Number.isInteger(stock) || stock < 0) throw new Error('Variant stock must be a whole number of 0 or more.');
    const key = variantKey(size, color);
    if (stocks.has(key)) throw new Error('Each size/color combination must be unique.');
    stocks.set(key, stock);
  }
  if (!hasVariants && supplied.length) throw new Error('Add sizes or colors before setting variant stock.');
  const variants = combinations.map(({ size, color }, index) => ({
    size, color,
    stock: stocks.has(variantKey(size, color)) ? stocks.get(variantKey(size, color)) : supplied.length || index ? 0 : legacyStock
  }));
  const stock = variants.length ? variants.reduce((sum, variant) => sum + variant.stock, 0) : legacyStock;
  return {
    name, sku: String(b.sku || '').trim().slice(0, config.limits.productSku),
    cat: String(b.cat || 'General').trim().slice(0, config.limits.productCategory) || 'General',
    price, stock, sizes, colors, variants, description: String(b.description || '').trim().slice(0, config.limits.productDescription),
    tag: String(b.tag || '').trim().slice(0, config.limits.productTag),
    emoji: String(b.emoji || '🛍️').slice(0, config.limits.productEmoji), active: b.active !== false
  };
};
const skuKey = sku => String(sku || '').trim().toLocaleLowerCase('en');
function assertUniqueSku(tenantId, sku, excludeId) {
  const key = skuKey(sku);
  if (key && Object.values(db.products).some(p => p.tenantId === tenantId && p.id !== excludeId && skuKey(p.sku) === key)) {
    throw new Error('That SKU is already used by another product in your shop.');
  }
}
const productUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.limits.productImportBytes } }).single('file');
const receiveProductUpload = (req, res, next) => productUpload(req, res, e => {
  if (!e) return next();
  const error = e instanceof multer.MulterError && e.code === 'LIMIT_FILE_SIZE'
    ? `Upload files must be ${megabytes(config.limits.productImportBytes)} MB or smaller.`
    : 'Upload one CSV or XLSX file.';
  res.status(400).json({ error });
});
app.get('/api/owner/products', auth, own, (req, res) => res.json(Object.values(db.products).filter(p => p.tenantId === req.who.t)));
app.post('/api/owner/products', auth, own, (req, res) => {
  try { const data = fields(req.body); assertUniqueSku(req.who.t, data.sku); const id = 'p' + crypto.randomBytes(4).toString('hex'); db.products[id] = { id, tenantId: req.who.t, createdAt: Date.now(), color: palette[Math.floor(Math.random() * palette.length)], image: '', images: [], ...data }; save(); res.json(db.products[id]); } catch (e) { bad(res, e); }
});
app.put('/api/owner/products/:id', auth, own, (req, res) => {
  const p = db.products[req.params.id]; if (!p || p.tenantId !== req.who.t) return res.sendStatus(404);
  try {
    if (req.body.stock !== undefined && (p.variants || []).length && !Array.isArray(req.body.variants)) throw new Error('Update stock by size/color combination in the product editor.');
    const data = fields({ ...p, ...req.body });
    assertUniqueSku(req.who.t, data.sku, p.id);
    assertInventoryCompatible(p.id, data.variants, p.variants);
    Object.assign(p, data); save(); res.json(p);
  } catch (e) { bad(res, e); }
});
app.post('/api/owner/products/import', auth, own, receiveProductUpload, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a CSV or XLSX file to upload. PDF files are not supported.' });
  const ext = path.extname(req.file.originalname).toLowerCase();
  if (ext === '.pdf') return res.status(400).json({ error: 'PDF files are not supported. Convert the product list to CSV or XLSX and upload again.' });
  if (!['.csv', '.xlsx'].includes(ext)) return res.status(400).json({ error: 'Upload a CSV or XLSX file.' });
  try {
    const rows = ext === '.csv'
      ? parseCsv(req.file.buffer.toString('utf8'), { bom: true, skip_empty_lines: true, trim: true })
      : await readSheet(req.file.buffer);
    if (rows.length < 2) throw new Error('The spreadsheet must contain a header row and at least one product row.');
    if (rows.length > config.limits.productImportRows + 1) {
      throw new Error(`Upload no more than ${config.limits.productImportRows.toLocaleString('en')} product rows at a time.`);
    }
    const columns = new Map([
      ['id', 'id'], ['productid', 'id'], ['sku', 'sku'], ['name', 'name'],
      ['category', 'cat'], ['cat', 'cat'], ['price', 'price'], ['stock', 'stock'],
      ['badge', 'tag'], ['tag', 'tag'], ['active', 'active'], ['emoji', 'emoji'],
      ['description', 'description'], ['shortdescription', 'description'], ['comment', 'description'],
      ['sizes', 'sizes'], ['colors', 'colors'], ['size', 'size'], ['color', 'color'], ['variantstock', 'variantStock']
    ]);
    const headerNames = rows[0].map(value => String(value ?? '').trim());
    const headers = headerNames.map(name => {
      if (!name) return null;
      const key = columns.get(name.toLowerCase().replace(/[\s_-]+/g, ''));
      if (!key) throw new Error(`Unsupported product column "${name}".`);
      return key;
    });
    if (!headers.includes('id') && !headers.includes('sku')) throw new Error('Include an id or sku column to identify products to update.');
    const editable = headers.filter(key => key && key !== 'id' && key !== 'sku');
    if (!editable.length && !(headers.includes('id') && headers.includes('sku'))) throw new Error('Include at least one product field to update, such as name, price or stock.');
    const seenHeaders = new Set();
    for (const header of headers.filter(Boolean)) {
      if (seenHeaders.has(header)) throw new Error('The file contains duplicate product columns.');
      seenHeaders.add(header);
    }

    const owned = Object.values(db.products).filter(p => p.tenantId === req.who.t);
    const grouped = new Map();
    for (let index = 1; index < rows.length; index++) {
      const row = rows[index];
      if (row.every(value => String(value ?? '').trim() === '')) continue;
      const values = {};
      headers.forEach((key, column) => { if (key) values[key] = row[column]; });
      const id = String(values.id ?? '').trim(), sku = String(values.sku ?? '').trim();
      if (!id && !sku) throw new Error(`Row ${index + 1}: provide a product id or sku.`);
      let product;
      if (id) {
        product = db.products[id];
        if (!product || product.tenantId !== req.who.t) throw new Error(`Row ${index + 1}: product id was not found in your shop.`);
        if (sku) {
          const skuMatch = owned.find(p => skuKey(p.sku) === skuKey(sku));
          if (skuMatch && skuMatch.id !== product.id) throw new Error(`Row ${index + 1}: the id and sku refer to different products.`);
        }
      } else {
        product = owned.find(p => skuKey(p.sku) === skuKey(sku));
        if (!product) throw new Error(`Row ${index + 1}: SKU was not found in your shop.`);
      }
      const group = grouped.get(product.id) || { product, patch: {}, productRow: false, variantStocks: new Map() };
      const variantStock = String(values.variantStock ?? '').trim();
      const size = String(values.size ?? '').trim(), color = String(values.color ?? '').trim();
      if (!variantStock && (size || color)) throw new Error(`Row ${index + 1}: include variantStock when specifying a size or color.`);

      if (variantStock) {
        const conflicting = ['name', 'cat', 'price', 'stock', 'tag', 'active', 'emoji', 'description', 'sizes', 'colors']
          .some(key => values[key] !== undefined && String(values[key]).trim() !== '');
        if (conflicting) throw new Error(`Row ${index + 1}: keep product fields blank on variant stock rows.`);
        if (!size && !color) throw new Error(`Row ${index + 1}: provide a size or color for variant stock.`);
        const stock = Number(variantStock);
        if (!Number.isInteger(stock) || stock < 0) throw new Error(`Row ${index + 1}: variantStock must be a whole number of 0 or more.`);
        const key = variantKey(size, color);
        if (group.variantStocks.has(key)) throw new Error(`Row ${index + 1}: this size/color combination appears more than once.`);
        group.variantStocks.set(key, { size, color, stock, row: index + 1 });
        grouped.set(product.id, group);
        continue;
      }

      if (group.productRow) throw new Error(`Row ${index + 1}: this product has more than one product update row.`);

      const patch = {};
      for (const key of ['name', 'sku', 'cat', 'tag', 'emoji', 'description', 'sizes', 'colors']) {
        const value = values[key];
        if (value !== undefined && String(value).trim() !== '') patch[key] = String(value).trim();
      }
      for (const key of ['price', 'stock']) {
        const value = values[key];
        if (value !== undefined && String(value).trim() !== '') {
          const number = Number(value);
          if (!Number.isFinite(number) || (key === 'price' && number <= 0) || (key === 'stock' && (!Number.isInteger(number) || number < 0))) {
            throw new Error(`Row ${index + 1}: ${key} must be ${key === 'price' ? 'a number greater than 0' : 'a whole number of 0 or more'}.`);
          }
          patch[key] = number;
        }
      }
      if (values.active !== undefined && String(values.active).trim() !== '') {
        const active = String(values.active).trim().toLowerCase();
        if (!['true', 'false', 'yes', 'no', '1', '0'].includes(active)) throw new Error(`Row ${index + 1}: active must be true/false, yes/no or 1/0.`);
        patch.active = ['true', 'yes', '1'].includes(active);
      }
      if (!Object.keys(patch).length) throw new Error(`Row ${index + 1}: include at least one non-empty product field to update.`);
      group.patch = patch;
      group.productRow = true;
      grouped.set(product.id, group);
    }
    if (!grouped.size) throw new Error('No product rows were found to update.');

    const updates = new Map();
    for (const [id, group] of grouped) {
      const data = fields({ ...group.product, ...group.patch });
      if (group.patch.stock !== undefined && data.variants.length) {
        throw new Error('Use variantStock rows to update stock for size/color products.');
      }
      for (const variantPatch of group.variantStocks.values()) {
        const variant = data.variants.find(v => variantKey(v.size, v.color) === variantKey(variantPatch.size, variantPatch.color));
        if (!variant) throw new Error(`Row ${variantPatch.row}: size/color combination was not found on this product.`);
        variant.stock = variantPatch.stock;
      }
      if (data.variants.length) data.stock = data.variants.reduce((sum, variant) => sum + variant.stock, 0);
      assertInventoryCompatible(id, data.variants, group.product.variants);
      updates.set(id, data);
    }

    const finalSkus = new Set();
    for (const product of owned) {
      const sku = skuKey(updates.get(product.id)?.sku ?? product.sku);
      if (sku && finalSkus.has(sku)) throw new Error('The upload would create duplicate SKUs in your shop.');
      if (sku) finalSkus.add(sku);
    }
    for (const [id, data] of updates) Object.assign(db.products[id], data);
    save();
    res.json({ updated: updates.size });
  } catch (e) { bad(res, e); }
});
app.delete('/api/owner/products/:id', auth, own, (req, res) => {
  const p = db.products[req.params.id]; if (!p || p.tenantId !== req.who.t) return res.sendStatus(404);
  if (Object.values(db.records).some(r => r.type === 'order' && !FINAL.includes(r.status) && !r.restocked && (r.lines || []).some(l => l.id === p.id))) {
    return res.status(409).json({ error: 'This product has a payment being confirmed. Try deleting it after the order is resolved.' });
  }
  for (const image of [...new Set([...(Array.isArray(p.images) ? p.images : []), p.image].filter(Boolean))]) fs.rm(path.join(UP, path.basename(image)), () => {});
  delete db.products[p.id]; save(); res.json({ ok: true });
});
app.post('/api/owner/products/:id/image', auth, own, express.json({ limit: config.limits.productImageRequestBytes }), (req, res) => {
  const p = db.products[req.params.id]; if (!p || p.tenantId !== req.who.t) return res.sendStatus(404);
  const dataUrls = Array.isArray(req.body.dataUrls) ? req.body.dataUrls : [req.body.dataUrl];
  if (!dataUrls.length || dataUrls.length > config.limits.productImages) {
    return res.status(400).json({ error: `Choose between 1 and ${config.limits.productImages} product photos.` });
  }
  const uploads = [];
  for (const dataUrl of dataUrls) {
    const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m) return res.status(400).json({ error: 'Use PNG, JPG or WebP photos.' });
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > config.limits.productImageBytes) {
      return res.status(400).json({ error: `Each photo must be ${megabytes(config.limits.productImageBytes)} MB or smaller.` });
    }
    uploads.push({ ext: m[1] === 'jpeg' ? 'jpg' : m[1], buf });
  }
  fs.mkdirSync(UP, { recursive: true });
  const files = uploads.map(({ ext, buf }) => ({ path: `${p.id}-${crypto.randomBytes(6).toString('hex')}.${ext}`, buf }));
  try { for (const file of files) fs.writeFileSync(path.join(UP, file.path), file.buf); }
  catch (e) {
    for (const file of files) fs.rm(path.join(UP, file.path), () => {});
    console.error('Product photo save failed:', e.message);
    return res.status(500).json({ error: 'Could not save product photos. Please try again.' });
  }
  const oldImages = [...new Set([...(Array.isArray(p.images) ? p.images : []), p.image].filter(Boolean))];
  p.images = files.map(file => '/uploads/' + file.path);
  p.image = p.images[0];
  save();
  for (const image of oldImages) fs.rm(path.join(UP, path.basename(image)), () => {});
  res.json(p);
});

// paid orders and delivery progress
const STAGES = ['Paid', 'Packed', 'Dispatched', 'Delivered'];
const PICKUP_STAGES = ['Paid', 'Ready for pickup', 'Collected'];
const stake = (req, r) => req.who.t === '*' || r.byTenant[req.who.t] !== undefined;
app.get('/api/owner/orders', auth, (req, res) => res.json(Object.values(db.records).filter(r => r.type === 'order' && r.status === 'SUCCESSFUL' && stake(req, r)).sort((a, b) => b.createdAt - a.createdAt).slice(0, config.orderHistoryLimit)
  .map(r => ({
    id: r.id, short: r.id.slice(0, 8).toUpperCase(), at: r.createdAt,
    customer: r.customer, total: r.total, fulfillment: r.fulfillment || 'delivery',
    pickupLocation: r.pickupLocation || null, fulfil: r.fulfil || 'Paid',
    stages: r.fulfillment === 'pickup' ? PICKUP_STAGES : STAGES,
    lines: r.lines.filter(l => req.who.t === '*' || l.tenantId === req.who.t)
  }))));
app.get('/api/owner/ledger', auth, own, (req, res) => {
  const tenant = db.tenants[req.who.t];
  if (!tenant) return res.sendStatus(404);
  res.json({ shop: tenant.name, ...shopLedger(req.who.t) });
});
app.put('/api/owner/orders/:id', auth, (req, res) => {
  const r = db.records[req.params.id], stages = r?.fulfillment === 'pickup' ? PICKUP_STAGES : STAGES;
  if (!r || r.type !== 'order' || !stake(req, r) || !stages.includes(req.body.fulfil)) return res.sendStatus(400);
  r.fulfil = req.body.fulfil; save();
  notifyFulfillmentStatus(r, req.body.fulfil).catch(error => console.error('Fulfillment notification failed:', error.message));
  res.json({ ok: true });
});

// platform admin: shops, delivery rules, platform payout
app.get('/api/owner/shops', auth, adminOnly, (_q, res) => res.json(Object.values(db.tenants).map(({ id, name, email, phone }) => ({
  id,
  name,
  email,
  phone: phone ? `****${String(phone).replace(/\D/g, '').slice(-4)}` : '',
  account: mask('tenant:' + id),
  settlement: shopLedger(id).summary
}))));
app.post('/api/owner/shops', auth, adminOnly, async (req, res) => {
  const { name, email, password, demo, phone } = req.body, em = String(email || '').trim().toLowerCase();
  const ownerPhone = String(phone || '').replace(/\D/g, '');
  if (!String(name || '').trim() || !em.includes('@') || String(password || '').length < 8) return bad(res, new Error('Enter a shop name, an email and a password of at least 8 characters.'));
  if (ownerPhone && ownerPhone.length < 10) return bad(res, new Error('Enter a valid shop owner phone number or leave it blank.'));
  if (Object.values(db.tenants).some(s => s.email === em)) return bad(res, new Error('That email already has a shop.'));
  let account = null;
  if (req.body.account?.accountNo || req.body.account?.accountName) {
    try { account = await payoutAccount(req.body.account); }
    catch (e) { return bad(res, e); }
  }
  const shopName = String(name).trim().slice(0, config.limits.shopName);
  const id = shopName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) + '-' + crypto.randomBytes(2).toString('hex');
  db.tenants[id] = { id, name: shopName, email: em, ...(ownerPhone ? { phone: ownerPhone } : {}), pass: hash(String(password)) };
  if (account) db.accounts['tenant:' + id] = account;
  if (demo) for (const p of Object.values(db.products)) if (p.tenantId === '*seed*') p.tenantId = id;
  save(); res.json({ id });
});
app.get('/api/owner/settings', auth, adminOnly, (_q, res) => res.json(db.settings));
app.put('/api/owner/settings', auth, adminOnly, (req, res) => {
  try {
    const d = {};
    for (const [k, v] of Object.entries(req.body.delivery || {})) {
      if (!/^\w+$/.test(k) || !String(v.label || '').trim() || !(Number(v.fee) >= 0)) throw new Error('Each delivery option needs a name and a fee.');
      d[k] = {
        label: String(v.label).trim().slice(0, config.limits.deliveryText),
        fee: money(Number(v.fee)),
        note: String(v.note || '').trim().slice(0, config.limits.deliveryText)
      };
    }
    if (!Object.keys(d).length || !(Number(req.body.freeOver) >= 0)) throw new Error('Check the delivery settings.');
    db.settings = { delivery: d, freeOver: money(Number(req.body.freeOver)) }; save(); res.json(db.settings);
  } catch (e) { bad(res, e); }
});
app.post('/api/owner/payout', auth, async (req, res) => {
  try {
    if (req.who.t !== '*') {
      if (!db.tenants[req.who.t]) return res.sendStatus(404);
      const owner = 'tenant:' + req.who.t;
      const ledger = shopLedger(req.who.t);
      const allocations = ledger.entries
        .filter(entry => entry.paymentStatus === 'SUCCESSFUL' && entry.available > 0)
        .sort((a, b) => a.at - b.at)
        .map(entry => ({ orderId: entry.orderId, amount: entry.available }));
      const amount = money(allocations.reduce((sum, allocation) => sum + allocation.amount, 0));
      if (!(amount > 0)) throw new Error('There is no available balance to settle.');
      const payoutId = await payTo(owner, amount, 'Shop settlement', allocations);
      return res.json({ payoutId, amount, status: db.records[payoutId].status });
    }
    const amt = money(Number(req.body.amount)); if (!(amt > 0)) throw new Error('Enter an amount above 0.');
    const payoutId = await payTo('platform', amt, 'Platform settlement');
    res.json({ payoutId, status: db.records[payoutId].status });
  }
  catch (e) {
    if (e instanceof EganowError && e.uncertain) return res.status(202).json({ payoutId: e.transactionId || null, status: 'SUBMISSION_UNKNOWN', error: e.message });
    res.status(e instanceof EganowError ? 502 : 400).json({ error: e.message });
  }
});
app.get('/api/owner/payout/:id', auth, async (req, res) => {
  const rec = db.records[req.params.id];
  const owner = req.who.t === '*' ? 'platform' : 'tenant:' + req.who.t;
  if (!rec || rec.type !== 'payout' || rec.owner !== owner) return res.sendStatus(404);
  if (!FINAL.includes(rec.status)) await reconcile(rec).catch(() => {});
  res.json({ payoutId: rec.id, amount: rec.amount, status: rec.status, stage: rec.stage, reason: rec.reason || null });
});

app.listen(config.port, () => console.log(`Store running on port ${config.port}`));
