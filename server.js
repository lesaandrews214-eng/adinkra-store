import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const E = process.env, dir = path.dirname(fileURLToPath(import.meta.url));
const need = ['EGANOW_BASE_URL','EGANOW_USERNAME','EGANOW_PASSWORD','EGANOW_X_AUTH','COUNTRY_CODE','CURRENCY','LANGUAGE_ID','PUBLIC_URL','ADMIN_API_KEY', 'SESSION_SECRET'];
const missing = need.filter(k => !E[k]);
if (missing.length) { console.error('Missing environment variables: ' + missing.join(', ')); process.exit(1); }
const base = E.EGANOW_BASE_URL.replace(/\/$/, ''), pub = E.PUBLIC_URL.replace(/\/$/, ''), fee = Number(E.PLATFORM_FEE_PERCENT || 0);
const cat = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8'));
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
let tok = { v: null, exp: 0 };
async function token(force) {
  if (!force && tok.v && Date.now() < tok.exp) return tok.v;
  const basic = Buffer.from(E.EGANOW_USERNAME + ':' + E.EGANOW_PASSWORD).toString('base64');
  const r = await fetch(base + '/api/auth/token', { headers: { 'x-Auth': E.EGANOW_X_AUTH, Authorization: 'Basic ' + basic } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.isSuccess) throw new Error('Payment provider authentication failed (' + r.status + ')');
  tok = { v: j.developerJwtToken, exp: Date.now() + 55 * 60e3 };
  return tok.v;
}
async function eg(p, body, method = 'POST', retry = true) {
  const r = await fetch(base + p, { method, body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json', 'x-Auth': E.EGANOW_X_AUTH, Authorization: 'Bearer ' + await token() } });
  if (r.status === 401 && retry) { await token(true); return eg(p, body, method, false); }
  return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
}
let pc = { v: null, exp: 0 };
async function partners() {
  if (pc.v && Date.now() < pc.exp) return pc.v;
  const r = await eg('/api/partners/search', { countryCode: E.COUNTRY_CODE, languageId: E.LANGUAGE_ID });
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
  rec.last = Date.now();
  const r = await eg('/api/transactions/status', { transactionId: rec.id, languageId: E.LANGUAGE_ID });
  const s = String(r.data.transactionstatus || '').toUpperCase();
  if (r.ok && s) { rec.status = s; rec.reason = r.data.reason || r.data.explanation || rec.reason; save(); }
  if (rec.type === 'order' && ['FAILED', 'EXPIRED', 'CANCELLED'].includes(rec.status) && !rec.restocked) { restock(rec); save(); }
  if (rec.type === 'order' && rec.status === 'SUCCESSFUL' && E.AUTO_SETTLE === 'true' && !rec.settled) await settle(rec);
}

// ---- Settlement: collection balance -> payout balance -> tenant / platform account
async function payTo(owner, amount, narration) {
  const a = db.accounts[owner]; if (!a) throw new Error('No Eganow wallet destination set for ' + owner);
  const t = await eg('/api/transactions/collection-to-payout', { narration, TransactionAmount: amount, countryCode: E.COUNTRY_CODE, languageId: E.LANGUAGE_ID });
  if (!t.ok || !t.data.isSuccess) throw new Error('Eganow wallet transfer failed');
  const id = crypto.randomUUID();
  db.records[id] = { type: 'payout', id, owner, amount, status: 'PENDING', createdAt: Date.now() }; save();
  const p = await eg('/api/transactions/payout', { paypartnerCode: a.paypartnerCode, amount, accountNoOrCardNoOrMSISDN: a.accountNo, accountName: a.accountName,
    transactionId: id, narration, transCurrencyIso: E.CURRENCY, expiryDateMonth: 0, expiryDateYear: 0, cvv: '', languageId: E.LANGUAGE_ID, callback: pub + '/api/callback/eganow' });
  if (!p.ok) { db.records[id].status = 'FAILED'; save(); throw new Error('Eganow transfer request rejected'); }
  return id;
}
async function settle(rec) {
  rec.settled = 'IN_PROGRESS'; rec.payouts = rec.payouts || {};
  try {
    for (const [t, amt] of Object.entries(rec.byTenant)) {
      const share = money(amt * (100 - fee) / 100);
      if (!rec.payouts[t] && share > 0) rec.payouts[t] = await payTo('tenant:' + t, share, 'Order ' + rec.id.slice(0, 8));
    }
    rec.settled = 'DONE';
  } catch (e) { rec.settled = 'FAILED'; rec.settleError = e.message; }
  save();
}

// ---- Routes
const app = express(); app.set('trust proxy', 1); app.use((req, res, next) => req.path.endsWith('/image') ? next() : express.json({ limit: '20kb' })(req, res, next));
app.use('/uploads', express.static(UP));
app.use(express.static(path.join(dir, 'public')));

app.get('/api/catalog', async (_q, res) => {
  const products = Object.values(db.products).filter(p => p.active).map(({ id, name, cat, price, stock, emoji, color, tag, image }) => ({ id, name, cat, price, stock, emoji, color, tag, image }));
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
      languageId: E.LANGUAGE_ID, callback: pub + '/api/callback/eganow' });
    if (!r.ok) { rec.status = 'FAILED'; restock(rec); save(); return res.status(402).json({ error: 'The payment provider rejected this payment. Check your details and try again.' }); }
    rec.status = String(r.data.transactionStatus || 'PENDING').toUpperCase(); rec.ref = r.data.eganowReferenceNo; save();
    res.json({ orderId: id, status: rec.status, redirectHtml: r.data.redirectHtml });
  } catch (e) {
    if (rec && !rec.ref && !rec.restocked) { rec.status = 'FAILED'; restock(rec); save(); }
    res.status(400).json({ error: e.message });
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
  delete rec.settled; await settle(rec); res.json({ settled: rec.settled, error: rec.settleError || null });
});
app.post('/api/admin/payout/platform', admin, async (req, res) => {
  try { const amt = money(Number(req.body.amount)); if (!(amt > 0)) throw new Error('Invalid amount'); res.json({ payoutId: await payTo('platform', amt, 'Platform settlement') }); }
  catch (e) { res.status(400).json({ error: e.message }); }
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
    const { paypartnerCode, accountNo, accountName } = req.body;
    const p = (await partners()).find(x => x.paypartnerCode === paypartnerCode && ['MOMO', 'BANK'].includes(x.transType));
    if (!p || !accountNo) throw new Error('Choose an Eganow network and enter the wallet or bank account number.');
    let name = accountName;
    if (p.transType === 'MOMO') {
      const k = await eg('/api/vas/kyc', { paypartnerCode, accountNoOrCardNoOrMSISDN: accountNo, languageId: E.LANGUAGE_ID, countryCode: E.COUNTRY_CODE });
      if (!k.ok || !k.data.isSuccess) throw new Error('We could not verify that wallet number.');
      name = k.data.accountName;
    }
    if (!name) throw new Error('Enter the account name exactly as the bank has it.');
    db.accounts[ownerKey(req)] = { paypartnerCode, accountNo: String(accountNo), accountName: name, type: p.transType }; save();
    res.json(mask(ownerKey(req)));
  } catch (e) { bad(res, e); }
});

// products and stock
const fields = b => {
  const name = String(b.name || '').trim().slice(0, 80), price = money(Number(b.price)), stock = Math.floor(Number(b.stock));
  if (!name || !(price > 0) || !(stock >= 0)) throw new Error('Enter a name, a price above 0 and a stock number.');
  return { name, cat: String(b.cat || 'General').trim().slice(0, 40) || 'General', price, stock, tag: String(b.tag || '').trim().slice(0, 20), emoji: String(b.emoji || '🛍️').slice(0, 8), active: b.active !== false };
};
app.get('/api/owner/products', auth, own, (req, res) => res.json(Object.values(db.products).filter(p => p.tenantId === req.who.t)));
app.post('/api/owner/products', auth, own, (req, res) => {
  try { const id = 'p' + crypto.randomBytes(4).toString('hex'); db.products[id] = { id, tenantId: req.who.t, color: palette[Math.floor(Math.random() * palette.length)], image: '', ...fields(req.body) }; save(); res.json(db.products[id]); } catch (e) { bad(res, e); }
});
app.put('/api/owner/products/:id', auth, own, (req, res) => {
  const p = db.products[req.params.id]; if (!p || p.tenantId !== req.who.t) return res.sendStatus(404);
  try { Object.assign(p, fields({ ...p, ...req.body })); save(); res.json(p); } catch (e) { bad(res, e); }
});
app.delete('/api/owner/products/:id', auth, own, (req, res) => {
  const p = db.products[req.params.id]; if (!p || p.tenantId !== req.who.t) return res.sendStatus(404);
  if (p.image) fs.rm(path.join(UP, path.basename(p.image)), () => {});
  delete db.products[p.id]; save(); res.json({ ok: true });
});
app.post('/api/owner/products/:id/image', auth, own, express.json({ limit: '3mb' }), (req, res) => {
  const p = db.products[req.params.id]; if (!p || p.tenantId !== req.who.t) return res.sendStatus(404);
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.dataUrl || ''));
  if (!m) return res.status(400).json({ error: 'Use a PNG, JPG or WebP photo.' });
  const buf = Buffer.from(m[2], 'base64'); if (buf.length > 2e6) return res.status(400).json({ error: 'Photo is too large (max 2 MB).' });
  fs.mkdirSync(UP, { recursive: true });
  const f = `${p.id}-${Date.now()}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`; fs.writeFileSync(path.join(UP, f), buf);
  if (p.image) fs.rm(path.join(UP, path.basename(p.image)), () => {});
  p.image = '/uploads/' + f; save(); res.json(p);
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
app.post('/api/owner/shops', auth, adminOnly, (req, res) => {
  const { name, email, password, demo } = req.body, em = String(email || '').trim().toLowerCase();
  if (!String(name || '').trim() || !em.includes('@') || String(password || '').length < 8) return bad(res, new Error('Enter a shop name, an email and a password of at least 8 characters.'));
  if (Object.values(db.tenants).some(s => s.email === em)) return bad(res, new Error('That email already has a shop.'));
  const id = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) + '-' + crypto.randomBytes(2).toString('hex');
  db.tenants[id] = { id, name: String(name).trim(), email: em, pass: hash(String(password)) };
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
  try { const amt = money(Number(req.body.amount)); if (!(amt > 0)) throw new Error('Enter an amount above 0.'); await payTo('platform', amt, 'Platform settlement'); res.json({ ok: true }); } catch (e) { bad(res, e); }
});

app.listen(process.env.PORT || 3000, () => console.log('Store running'));
