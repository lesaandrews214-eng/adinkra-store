import express from 'express';
import multer from 'multer';
import { parse as parseCsv } from 'csv-parse/sync';
import { readSheet } from 'read-excel-file/node';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const E = process.env, dir = path.dirname(fileURLToPath(import.meta.url));
const need = ['EGANOW_BASE_URL','EGANOW_USERNAME','EGANOW_PASSWORD','EGANOW_X_AUTH','COUNTRY_CODE','CURRENCY','LANGUAGE_ID','PUBLIC_URL','ADMIN_API_KEY', 'SESSION_SECRET'];
const missing = need.filter(k => !String(E[k] || '').trim());
if (missing.length) { console.error('Missing environment variables: ' + missing.join(', ')); process.exit(1); }
const base = E.EGANOW_BASE_URL.trim().replace(/\/+$/, ''), pub = E.PUBLIC_URL.trim().replace(/\/+$/, ''), fee = Number(E.PLATFORM_FEE_PERCENT || 0);
try {
  const providerUrl = new URL(base);
  if (!['http:', 'https:'].includes(providerUrl.protocol)) throw new Error();
} catch {
  console.error('EGANOW_BASE_URL must be a valid HTTP(S) API base URL configured for your account.');
  process.exit(1);
}
const countryCode = E.COUNTRY_CODE.trim(), languageId = E.LANGUAGE_ID.trim().toLowerCase();
const cat = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8'));
const seedProductIds = new Set(cat.products.map(p => p.id));
const DB = E.DB_PATH || './data/db.json', FINAL = ['SUCCESSFUL', 'FAILED', 'EXPIRED', 'CANCELLED'];
let db = { records: {}, accounts: {} };
try { db = JSON.parse(fs.readFileSync(DB, 'utf8')); } catch {}
const save = () => { fs.mkdirSync(path.dirname(DB), { recursive: true }); fs.writeFileSync(DB, JSON.stringify(db)); };
const money = n => Math.round(n * 100) / 100;
const UP = path.join(path.dirname(DB), 'uploads');
db.tenants ||= {}; db.products ||= {}; db.settings ||= { freeOver: cat.freeOver, delivery: cat.delivery };
if (!Object.keys(db.products).length && !Object.keys(db.tenants).length) { // first start only: demo products, claimed by the first shop created with "demo products" ticked
  for (const p of cat.products) db.products[p.id] = { ...p, tenantId: '*seed*', stock: 20, active: true, image: '' };
  save();
}
function restock(rec) { for (const l of rec.lines || []) if (db.products[l.id]) db.products[l.id].stock += l.qty; rec.restocked = true; }

// ---- Eganow client: token (cached, 1h expiry) + Bearer + x-Auth on every call
class EganowError extends Error {
  constructor(message, { status, uncertain = false } = {}) {
    super(message);
    this.name = 'EganowError';
    this.status = status;
    this.uncertain = uncertain;
  }
}
const requestTimeout = 20000;
async function providerFetch(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), requestTimeout);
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
    tok = { v: j.developerJwtToken, exp: Date.now() + 55 * 60e3 };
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
  pc = { v: r.data, exp: Date.now() + 6e5 };
  return pc.v;
}

// ---- Pricing is always computed on the server from catalog.json
function price(items, ship) {
  if (!Array.isArray(items) || !items.length) throw new Error('Cart is empty');
  const want = {}; for (const { id, qty } of items) want[id] = (want[id] || 0) + Math.floor(qty);
  let sub = 0; const byTenant = {}, lines = [];
  for (const [id, q] of Object.entries(want)) {
    const p = db.products[id];
    if (!p || !p.active || !(q >= 1 && q <= 50)) throw new Error('An item in your cart is no longer available.');
    if (p.stock < q) throw new Error(p.name + (p.stock ? ' has only ' + p.stock + ' left.' : ' is sold out.'));
    sub += p.price * q; byTenant[p.tenantId] = (byTenant[p.tenantId] || 0) + p.price * q;
    lines.push({ id, name: p.name, qty: q, price: p.price, tenantId: p.tenantId });
  }
  const d = db.settings.delivery[ship]; if (!d) throw new Error('Invalid delivery option');
  const delivery = sub >= db.settings.freeOver ? 0 : d.fee;
  return { sub, delivery, total: money(sub + delivery), byTenant, lines };
}

// ---- Status reconciliation: never trust a callback body, always re-check with the status API
async function reconcile(rec) {
  if (FINAL.includes(rec.status)) return;
  if (rec.type === 'payout' && rec.stage === 'COLLECTION_TO_PAYOUT') return;
  rec.last = Date.now();
  const r = await eg('/api/transactions/status', { transactionId: rec.id, languageId });
  const s = txStatus(r.data);
  if (r.ok && s) { rec.status = s; rec.reason = r.data.reason || r.data.explanation || rec.reason; save(); }
  if (rec.type === 'payout' && rec.orderId && FINAL.includes(rec.status)) {
    const order = db.records[rec.orderId];
    if (order) { refreshSettlement(order); save(); }
  }
  if (rec.type === 'order' && ['FAILED', 'EXPIRED', 'CANCELLED'].includes(rec.status) && !rec.restocked) { restock(rec); save(); }
  if (rec.type === 'order' && rec.status === 'SUCCESSFUL' && E.AUTO_SETTLE === 'true' && !rec.settled) await settle(rec);
}

// ---- Settlement: collection balance -> payout balance -> tenant / platform account
function refreshSettlement(rec) {
  const statuses = Object.values(rec.payouts || {}).map(id => db.records[id]?.status || 'SUBMISSION_UNKNOWN');
  rec.settled = !statuses.length || statuses.every(s => s === 'SUCCESSFUL') ? 'DONE'
    : statuses.some(s => s === 'FAILED') ? 'FAILED' : 'PENDING';
}
async function payTo(owner, amount, narration, order) {
  const a = db.accounts[owner]; if (!a) throw new Error('No Eganow wallet destination set for ' + owner);
  const outstanding = Object.values(db.records).find(r => r.type === 'payout' && r.owner === owner && !FINAL.includes(r.status));
  if (outstanding) throw new Error('A previous Eganow wallet transfer is still being confirmed. Check its status before requesting another.');
  const id = crypto.randomUUID();
  db.records[id] = { type: 'payout', id, owner, amount, status: 'PENDING', stage: 'COLLECTION_TO_PAYOUT', orderId: order?.id || null, createdAt: Date.now() };
  const payoutKey = owner.startsWith('tenant:') ? owner.slice('tenant:'.length) : owner;
  if (order) order.payouts[payoutKey] = id;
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
    const e = new EganowError('Eganow could not confirm the collection-to-payout transfer status.', { status: t.status, uncertain: true });
    e.transactionId = id;
    throw e;
  }
  if (!t.ok || t.data.isSuccess !== true || transferStatus !== 'SUCCESSFUL') {
    db.records[id].status = 'FAILED'; save();
    throw new EganowError('Eganow collection-to-payout transfer failed (HTTP ' + t.status + ')', { status: t.status });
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
  if (order) refreshSettlement(order);
  return id;
}
async function settle(rec) {
  rec.settled = 'IN_PROGRESS'; rec.payouts = rec.payouts || {};
  try {
    for (const [t, amt] of Object.entries(rec.byTenant)) {
      const share = money(amt * (100 - fee) / 100);
      if (!rec.payouts[t] && share > 0) await payTo('tenant:' + t, share, 'Order ' + rec.id.slice(0, 8), rec);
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
const app = express(); app.set('trust proxy', 1); app.use((req, res, next) => req.path.endsWith('/image') ? next() : express.json({ limit: '20kb' })(req, res, next));
app.use('/uploads', express.static(UP));
app.use(express.static(path.join(dir, 'public')));

app.get('/api/catalog', async (_q, res) => {
  res.set('Cache-Control', 'no-store');
  const products = Object.values(db.products).filter(p => p.active).sort((a, b) => {
    const seedOrder = Number(seedProductIds.has(a.id)) - Number(seedProductIds.has(b.id));
    return seedOrder || (b.createdAt || 0) - (a.createdAt || 0);
  }).map(({ id, name, cat, price, stock, emoji, color, tag, image, images }) => ({ id, name, cat, price, stock, emoji, color, tag, image, images: Array.isArray(images) && images.length ? images : image ? [image] : [] }));
  let availablePartners = [];
  let paymentProviderAvailable = true;
  try {
    availablePartners = (await partners()).filter(p => ['MOMO', 'CARD'].includes(p.transType));
  } catch (e) {
    paymentProviderAvailable = false;
  }
  res.json({ ...db.settings, products, currency: E.CURRENCY, partners: availablePartners, paymentProviderAvailable });
});

app.post('/api/checkout', async (req, res) => {
  let rec;
  try {
    const { items, ship, customer = {}, pay = {} } = req.body, isCard = pay.type === 'CARD';
    if (!customer.name || !customer.phone || !customer.address) return res.status(400).json({ error: 'Enter your name, phone and delivery address.' });
    if (!(await partners()).some(p => p.paypartnerCode === pay.paypartnerCode && p.transType === (isCard ? 'CARD' : 'MOMO'))) return res.status(400).json({ error: 'Unsupported payment method.' });
    const pr = price(items, ship), id = crypto.randomUUID();
    for (const l of pr.lines) db.products[l.id].stock -= l.qty; // reserve stock
    rec = db.records[id] = { type: 'order', id, status: 'PENDING', ...pr, ship, customer, createdAt: Date.now() }; save();
    const r = await eg(isCard ? '/api/transactions/card/collect' : '/api/transactions/collection', {
      paypartnerCode: pay.paypartnerCode, amount: pr.total, accountNoOrCardNoOrMSISDN: isCard ? pay.cardNumber : pay.msisdn,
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
  if (!FINAL.includes(rec.status) && Date.now() - (rec.last || 0) > 4000) await reconcile(rec).catch(() => {});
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
  const a = tries[req.ip] = (tries[req.ip] || []).filter(t => t > Date.now() - 9e5);
  if (a.length >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const { email, password, adminKey } = req.body; let t;
  if (adminKey) { const x = Buffer.from(String(adminKey)), y = Buffer.from(E.ADMIN_API_KEY); if (x.length === y.length && crypto.timingSafeEqual(x, y)) t = '*'; }
  else { const s = Object.values(db.tenants).find(s => s.email === String(email || '').trim().toLowerCase()); if (s && check(String(password || ''), s.pass)) t = s.id; }
  if (!t) { a.push(Date.now()); return res.status(401).json({ error: 'Wrong login details.' }); }
  res.json({ token: sign({ t, e: Date.now() + 8 * 36e5 }) });
});
app.get('/api/owner/me', auth, (req, res) => res.json({ admin: req.who.t === '*', shop: req.who.t === '*' ? 'Platform admin' : db.tenants[req.who.t]?.name, currency: E.CURRENCY, account: mask(ownerKey(req)) }));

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
const fields = b => {
  const name = String(b.name || '').trim().slice(0, 80), price = money(Number(b.price)), stock = Math.floor(Number(b.stock));
  if (!name || !(price > 0) || !(stock >= 0)) throw new Error('Enter a name, a price above 0 and a stock number.');
  return { name, sku: String(b.sku || '').trim().slice(0, 40), cat: String(b.cat || 'General').trim().slice(0, 40) || 'General', price, stock, tag: String(b.tag || '').trim().slice(0, 20), emoji: String(b.emoji || '🛍️').slice(0, 8), active: b.active !== false };
};
const skuKey = sku => String(sku || '').trim().toLocaleLowerCase('en');
function assertUniqueSku(tenantId, sku, excludeId) {
  const key = skuKey(sku);
  if (key && Object.values(db.products).some(p => p.tenantId === tenantId && p.id !== excludeId && skuKey(p.sku) === key)) {
    throw new Error('That SKU is already used by another product in your shop.');
  }
}
const productUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } }).single('file');
const receiveProductUpload = (req, res, next) => productUpload(req, res, e => {
  if (!e) return next();
  const error = e instanceof multer.MulterError && e.code === 'LIMIT_FILE_SIZE'
    ? 'Upload files must be 5 MB or smaller.'
    : 'Upload one CSV or XLSX file.';
  res.status(400).json({ error });
});
app.get('/api/owner/products', auth, own, (req, res) => res.json(Object.values(db.products).filter(p => p.tenantId === req.who.t)));
app.post('/api/owner/products', auth, own, (req, res) => {
  try { const data = fields(req.body); assertUniqueSku(req.who.t, data.sku); const id = 'p' + crypto.randomBytes(4).toString('hex'); db.products[id] = { id, tenantId: req.who.t, createdAt: Date.now(), color: palette[Math.floor(Math.random() * palette.length)], image: '', images: [], ...data }; save(); res.json(db.products[id]); } catch (e) { bad(res, e); }
});
app.put('/api/owner/products/:id', auth, own, (req, res) => {
  const p = db.products[req.params.id]; if (!p || p.tenantId !== req.who.t) return res.sendStatus(404);
  try { const data = fields({ ...p, ...req.body }); assertUniqueSku(req.who.t, data.sku, p.id); Object.assign(p, data); save(); res.json(p); } catch (e) { bad(res, e); }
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
    if (rows.length > 2001) throw new Error('Upload no more than 2,000 product rows at a time.');
    const columns = new Map([
      ['id', 'id'], ['productid', 'id'], ['sku', 'sku'], ['name', 'name'],
      ['category', 'cat'], ['cat', 'cat'], ['price', 'price'], ['stock', 'stock'],
      ['badge', 'tag'], ['tag', 'tag'], ['active', 'active'], ['emoji', 'emoji']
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
    const updates = new Map();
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
      if (updates.has(product.id)) throw new Error(`Row ${index + 1}: this product appears more than once in the upload.`);

      const patch = {};
      for (const key of ['name', 'sku', 'cat', 'tag', 'emoji']) {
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
      updates.set(product.id, fields({ ...product, ...patch }));
    }
    if (!updates.size) throw new Error('No product rows were found to update.');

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
  for (const image of [...new Set([...(Array.isArray(p.images) ? p.images : []), p.image].filter(Boolean))]) fs.rm(path.join(UP, path.basename(image)), () => {});
  delete db.products[p.id]; save(); res.json({ ok: true });
});
app.post('/api/owner/products/:id/image', auth, own, express.json({ limit: '24mb' }), (req, res) => {
  const p = db.products[req.params.id]; if (!p || p.tenantId !== req.who.t) return res.sendStatus(404);
  const dataUrls = Array.isArray(req.body.dataUrls) ? req.body.dataUrls : [req.body.dataUrl];
  if (!dataUrls.length || dataUrls.length > 8) return res.status(400).json({ error: 'Choose between 1 and 8 product photos.' });
  const uploads = [];
  for (const dataUrl of dataUrls) {
    const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!m) return res.status(400).json({ error: 'Use PNG, JPG or WebP photos.' });
    const buf = Buffer.from(m[2], 'base64'); if (buf.length > 2e6) return res.status(400).json({ error: 'Each photo must be 2 MB or smaller.' });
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
const stake = (req, r) => req.who.t === '*' || r.byTenant[req.who.t] !== undefined;
app.get('/api/owner/orders', auth, (req, res) => res.json(Object.values(db.records).filter(r => r.type === 'order' && r.status === 'SUCCESSFUL' && stake(req, r)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 200)
  .map(r => ({ id: r.id, short: r.id.slice(0, 8).toUpperCase(), at: r.createdAt, customer: r.customer, total: r.total, fulfil: r.fulfil || 'Paid', stages: STAGES, lines: r.lines.filter(l => req.who.t === '*' || l.tenantId === req.who.t) }))));
app.put('/api/owner/orders/:id', auth, (req, res) => {
  const r = db.records[req.params.id]; if (!r || r.type !== 'order' || !stake(req, r) || !STAGES.includes(req.body.fulfil)) return res.sendStatus(400);
  r.fulfil = req.body.fulfil; save(); res.json({ ok: true });
});

// platform admin: shops, delivery rules, platform payout
app.get('/api/owner/shops', auth, adminOnly, (_q, res) => res.json(Object.values(db.tenants).map(({ id, name, email }) => ({ id, name, email, account: mask('tenant:' + id) }))));
app.post('/api/owner/shops', auth, adminOnly, async (req, res) => {
  const { name, email, password, demo } = req.body, em = String(email || '').trim().toLowerCase();
  if (!String(name || '').trim() || !em.includes('@') || String(password || '').length < 8) return bad(res, new Error('Enter a shop name, an email and a password of at least 8 characters.'));
  if (Object.values(db.tenants).some(s => s.email === em)) return bad(res, new Error('That email already has a shop.'));
  let account = null;
  if (req.body.account?.accountNo || req.body.account?.accountName) {
    try { account = await payoutAccount(req.body.account); }
    catch (e) { return bad(res, e); }
  }
  const id = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) + '-' + crypto.randomBytes(2).toString('hex');
  db.tenants[id] = { id, name: String(name).trim(), email: em, pass: hash(String(password)) };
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
      d[k] = { label: String(v.label).trim().slice(0, 40), fee: money(Number(v.fee)), note: String(v.note || '').trim().slice(0, 40) };
    }
    if (!Object.keys(d).length || !(Number(req.body.freeOver) >= 0)) throw new Error('Check the delivery settings.');
    db.settings = { delivery: d, freeOver: money(Number(req.body.freeOver)) }; save(); res.json(db.settings);
  } catch (e) { bad(res, e); }
});
app.post('/api/owner/payout', auth, adminOnly, async (req, res) => {
  try {
    const amt = money(Number(req.body.amount)); if (!(amt > 0)) throw new Error('Enter an amount above 0.');
    const payoutId = await payTo('platform', amt, 'Platform settlement');
    res.json({ payoutId, status: db.records[payoutId].status });
  }
  catch (e) {
    if (e instanceof EganowError && e.uncertain) return res.status(202).json({ payoutId: e.transactionId || null, status: 'SUBMISSION_UNKNOWN', error: e.message });
    res.status(e instanceof EganowError ? 502 : 400).json({ error: e.message });
  }
});
app.get('/api/owner/payout/:id', auth, adminOnly, async (req, res) => {
  const rec = db.records[req.params.id];
  if (!rec || rec.type !== 'payout' || rec.owner !== 'platform') return res.sendStatus(404);
  if (!FINAL.includes(rec.status)) await reconcile(rec).catch(() => {});
  res.json({ payoutId: rec.id, status: rec.status, stage: rec.stage, reason: rec.reason || null });
});

app.listen(process.env.PORT || 3000, () => console.log('Store running'));
