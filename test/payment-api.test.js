import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(new URL('..', import.meta.url).pathname);

test('shop payout registration and payment integration avoid duplicate transfer calls', async () => {
  let partnerSearch, collectionAttempts = 0, transferAttempts = 0;
  const provider = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : {};
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/auth/token') {
      res.end(JSON.stringify({ isSuccess: true, developerJwtToken: 'local-test-token' }));
    } else if (req.url === '/api/partners/search') {
      partnerSearch = body;
      res.end(JSON.stringify([
        { paypartnerCode: 'LOCAL_MOMO', transType: 'MOMO' },
        { paypartnerCode: 'LOCAL_BANK', transType: 'BANK' }
      ]));
    } else if (req.url === '/api/vas/kyc') {
      res.end(JSON.stringify({ isSuccess: true, accountName: 'Local Test Wallet' }));
    } else if (req.url === '/api/transactions/collection') {
      collectionAttempts++;
      res.statusCode = collectionAttempts === 1 ? 503 : 400;
      res.end(JSON.stringify(collectionAttempts === 1
        ? { message: 'Temporary provider error' }
        : { isSuccess: false, message: 'Payment rejected' }));
    } else if (req.url === '/api/transactions/collection-to-payout') {
      transferAttempts++;
      res.statusCode = 503;
      res.end(JSON.stringify({ message: 'Temporary provider error' }));
    } else {
      res.statusCode = 404;
      res.end(JSON.stringify({}));
    }
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));

  const temp = await mkdtemp(path.join(os.tmpdir(), 'adinkra-payment-test-'));
  const port = await new Promise(resolve => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const selected = probe.address().port;
      probe.close(() => resolve(selected));
    });
  });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: temp,
      PORT: String(port),
      DB_PATH: path.join(temp, 'db.json'),
      EGANOW_BASE_URL: `http://127.0.0.1:${provider.address().port}`,
      EGANOW_USERNAME: 'local-test-user',
      EGANOW_PASSWORD: 'local-test-password',
      EGANOW_X_AUTH: 'local-test-auth',
      COUNTRY_CODE: 'LOCAL_COUNTRY',
      CURRENCY: 'TST',
      LANGUAGE_ID: 'EN',
      PUBLIC_URL: 'https://store.example.invalid',
      ADMIN_API_KEY: 'local-test-admin-key',
      SESSION_SECRET: 'local-test-session-secret',
      PLATFORM_FEE_PERCENT: '0',
      AUTO_SETTLE: 'false'
    },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });

  try {
    let ready = false;
    for (let attempt = 0; attempt < 50 && !ready; attempt++) {
      if (child.exitCode !== null) throw new Error(`server exited early: ${stderr}`);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/dashboard.html`);
        ready = response.ok;
      } catch {}
      if (!ready) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, `server did not start: ${stderr}`);

    const base = `http://127.0.0.1:${port}`;
    const catalogResponse = await fetch(`${base}/api/catalog`);
    const catalog = await catalogResponse.json();
    assert.equal(catalogResponse.status, 200);
    assert.deepEqual(partnerSearch, { countryCode: 'LOCAL_COUNTRY', languageId: 'en' });
    const product = catalog.products.find(item => item.stock > 0);
    assert.ok(product, 'expected a seeded product with available stock');

    const checkout = await fetch(`${base}/api/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [{ id: product.id, qty: 1 }],
        ship: Object.keys(catalog.delivery)[0],
        customer: { name: 'Test Buyer', phone: '0000000000', address: 'Local test address' },
        pay: { type: 'MOMO', paypartnerCode: 'LOCAL_MOMO', msisdn: '0000000000' }
      })
    });
    const result = await checkout.json();
    assert.equal(checkout.status, 202);
    assert.equal(result.status, 'PENDING');

    const orderResponse = await fetch(`${base}/api/orders/${result.orderId}`);
    assert.equal((await orderResponse.json()).status, 'PENDING');
    const after = await (await fetch(`${base}/api/catalog`)).json();
    assert.equal(after.products.find(item => item.id === product.id).stock, product.stock - 1);

    const failedCheckout = await fetch(`${base}/api/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [{ id: product.id, qty: 1 }],
        ship: Object.keys(catalog.delivery)[0],
        customer: { name: 'Test Buyer', phone: '0000000000', address: 'Local test address' },
        pay: { type: 'MOMO', paypartnerCode: 'LOCAL_MOMO', msisdn: '0000000000' }
      })
    });
    assert.equal(failedCheckout.status, 402);
    const afterFailure = await (await fetch(`${base}/api/catalog`)).json();
    assert.equal(afterFailure.products.find(item => item.id === product.id).stock, product.stock - 1);

    const login = await fetch(`${base}/api/owner/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ adminKey: 'local-test-admin-key' })
    });
    const { token } = await login.json();
    const shopCreation = await fetch(`${base}/api/owner/shops`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Local Test Shop',
        email: 'owner@example.invalid',
        password: 'local-owner-password',
        account: { paypartnerCode: 'LOCAL_MOMO', accountNo: '0000000000' }
      })
    });
    assert.equal(shopCreation.status, 200);
    const shop = await shopCreation.json();
    const shops = await fetch(`${base}/api/owner/shops`, { headers: { authorization: `Bearer ${token}` } });
    const createdShop = (await shops.json()).find(item => item.id === shop.id);
    assert.equal(createdShop.account.accountName, 'Local Test Wallet');
    assert.equal(createdShop.account.accountNo, '****0000');

    const bankShopCreation = await fetch(`${base}/api/owner/shops`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Local Bank Shop',
        email: 'bank-owner@example.invalid',
        password: 'local-owner-password',
        account: { paypartnerCode: 'LOCAL_BANK', accountNo: '1234567890', accountName: 'Local Bank Owner' }
      })
    });
    assert.equal(bankShopCreation.status, 200);
    const bankShop = await bankShopCreation.json();
    const shopList = await (await fetch(`${base}/api/owner/shops`, { headers: { authorization: `Bearer ${token}` } })).json();
    assert.equal(shopList.find(item => item.id === bankShop.id).account.accountName, 'Local Bank Owner');
    assert.equal(shopList.find(item => item.id === bankShop.id).account.accountNo, '****7890');

    const ownerLogin = await fetch(`${base}/api/owner/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.invalid', password: 'local-owner-password' })
    });
    assert.equal(ownerLogin.status, 200);
    const { token: ownerToken } = await ownerLogin.json();
    const ownerMe = await fetch(`${base}/api/owner/me`, { headers: { authorization: `Bearer ${ownerToken}` } });
    assert.equal((await ownerMe.json()).account.accountName, 'Local Test Wallet');

    const account = await fetch(`${base}/api/owner/account`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ paypartnerCode: 'LOCAL_MOMO', accountNo: '0000000000' })
    });
    assert.equal(account.status, 200);

    const payout = await fetch(`${base}/api/owner/payout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 1 })
    });
    const payoutResult = await payout.json();
    assert.equal(payout.status, 202);
    assert.equal(payoutResult.status, 'SUBMISSION_UNKNOWN');

    const duplicate = await fetch(`${base}/api/owner/payout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 1 })
    });
    assert.equal(duplicate.status, 400);
    assert.match((await duplicate.json()).error, /still being confirmed/i);
    assert.equal(transferAttempts, 1);

    const payoutStatus = await fetch(`${base}/api/owner/payout/${payoutResult.payoutId}`, {
      headers: { authorization: `Bearer ${token}` }
    });
    assert.equal((await payoutStatus.json()).status, 'SUBMISSION_UNKNOWN');
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    await new Promise(resolve => provider.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
