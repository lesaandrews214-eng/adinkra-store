import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

test('shop payout registration and payment integration avoid duplicate transfer calls', async () => {
  let partnerSearch, collectionPayload, collectionAttempts = 0, transferAttempts = 0, pickupAmount, payoutTransactionId;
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
      collectionPayload = body;
      res.statusCode = collectionAttempts === 1 ? 503 : [3, 4].includes(collectionAttempts) ? 200 : 400;
      if (collectionAttempts === 3) pickupAmount = body.amount;
      res.end(JSON.stringify(collectionAttempts === 1
        ? { message: 'Temporary provider error' }
        : [3, 4].includes(collectionAttempts)
          ? { isSuccess: true, transactionStatus: 'SUCCESSFUL' }
          : { isSuccess: false, message: 'Payment rejected' }));
    } else if (req.url === '/api/transactions/collection-to-payout') {
      transferAttempts++;
      if (transferAttempts === 1) {
        res.end(JSON.stringify({ isSuccess: true, messageSuccessfulOrFailed: 'SUCCESSFUL' }));
      } else {
        res.statusCode = 503;
        res.end(JSON.stringify({ message: 'Temporary provider error' }));
      }
    } else if (req.url === '/api/transactions/payout') {
      payoutTransactionId = body.transactionId;
      res.end(JSON.stringify({ isSuccess: true, transactionStatus: 'PENDING', eganowReferenceNo: 'LOCAL-PAYOUT' }));
    } else if (req.url === '/api/transactions/status') {
      res.end(JSON.stringify(body.transactionId === payoutTransactionId
        ? { transactionStatus: 'SUCCESSFUL' }
        : {}));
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
      PLATFORM_FEE_PERCENT: '10',
      AUTO_SETTLE: 'false',
      ORDER_MAX_QUANTITY: '7',
      MAP_DEFAULT_LATITUDE: '6.5',
      MAP_DEFAULT_LONGITUDE: '-1.2',
      MAP_SEARCH_COUNTRY: 'CI',
      MAP_SEARCH_MIN_LENGTH: '3'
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
    const dashboardResponse = await fetch(`${base}/dashboard.html`);
    assert.equal(dashboardResponse.status, 200);
    const dashboardHtml = await dashboardResponse.text();
    if (existsSync(path.join(root, 'dist', 'dashboard.html'))) {
      assert.match(dashboardHtml, /<title>Adinkra &amp; Co\. \| Dashboard<\/title>/);
      const dashboardScript = dashboardHtml.match(/src="([^"]+dashboard-[^"]+\.js)"/)?.[1];
      assert.ok(dashboardScript, 'expected the built React dashboard entry');
      assert.equal((await fetch(new URL(dashboardScript, base))).status, 200);
    }
    const catalogResponse = await fetch(`${base}/api/catalog`);
    const catalog = await catalogResponse.json();
    assert.equal(catalogResponse.status, 200);
    assert.equal(catalog.limits.orderQuantity, 7);
    assert.deepEqual(catalog.map.defaultCenter, { latitude: 6.5, longitude: -1.2 });
    assert.equal(catalog.map.searchCountry, 'ci');
    assert.deepEqual(partnerSearch, { countryCode: 'LOCAL_COUNTRY', languageId: 'en' });
    const product = catalog.products.find(item => item.stock > 0);
    assert.ok(product, 'expected a seeded product with available stock');
    assert.equal((await fetch(`${base}/vendor/leaflet/leaflet.js`)).status, 200);
    const invalidMapSearch = await fetch(`${base}/api/maps/search?q=x`);
    assert.equal(invalidMapSearch.status, 400);
    const belowConfiguredMapSearchMinimum = await fetch(`${base}/api/maps/search?q=xx`);
    assert.equal(belowConfiguredMapSearchMinimum.status, 400);
    assert.match((await belowConfiguredMapSearchMinimum.json()).error, /3 to 100 characters/);

    const missingDeliveryPin = await fetch(`${base}/api/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [{ id: product.id, qty: 1 }],
        ship: Object.keys(catalog.delivery)[0],
        fulfillment: 'delivery',
        customer: { name: 'Test Buyer', phone: '0000000000', address: 'Local test address' },
        pay: { type: 'MOMO', paypartnerCode: 'LOCAL_MOMO', msisdn: '0000000000' }
      })
    });
    assert.equal(missingDeliveryPin.status, 400);
    assert.match((await missingDeliveryPin.json()).error, /map/i);

    const checkout = await fetch(`${base}/api/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [{ id: product.id, qty: 1 }],
        ship: Object.keys(catalog.delivery)[0],
        customer: { name: 'Test Buyer', phone: '0000000000', email: 'buyer@example.com', address: 'Local test address' },
        pay: { type: 'MOMO', paypartnerCode: 'LOCAL_MOMO', msisdn: '0000000000' }
      })
    });
    const result = await checkout.json();
    assert.equal(checkout.status, 202);
    assert.equal(result.status, 'PENDING');
    assert.equal(typeof collectionPayload.amount, 'string');
    assert.equal(collectionPayload.callback, 'https://store.example.invalid/api/callback/eganow');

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
        phone: '0240000000',
        password: 'local-owner-password',
        demo: true,
        account: { paypartnerCode: 'LOCAL_MOMO', accountNo: '0000000000' }
      })
    });
    assert.equal(shopCreation.status, 200);
    const shop = await shopCreation.json();
    const shops = await fetch(`${base}/api/owner/shops`, { headers: { authorization: `Bearer ${token}` } });
    const createdShop = (await shops.json()).find(item => item.id === shop.id);
    assert.equal(createdShop.account.accountName, 'Local Test Wallet');
    assert.equal(createdShop.account.accountNo, '****0000');
    assert.equal(createdShop.phone, '****0000');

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
    const pickupHeaders = { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' };
    const emptyPickup = await fetch(`${base}/api/owner/pickup-location`, { headers: pickupHeaders });
    assert.equal(await emptyPickup.json(), null);
    const adminPickupUpdate = await fetch(`${base}/api/owner/pickup-location`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ address: 'Local pickup point', lat: 5.6037, lon: -0.187 })
    });
    assert.equal(adminPickupUpdate.status, 403);
    const invalidPickupSave = await fetch(`${base}/api/owner/pickup-location`, {
      method: 'PUT', headers: pickupHeaders,
      body: JSON.stringify({ address: 'Bad pin', lat: 100, lon: -0.187 })
    });
    assert.equal(invalidPickupSave.status, 400);
    const pickupSave = await fetch(`${base}/api/owner/pickup-location`, {
      method: 'PUT', headers: pickupHeaders,
      body: JSON.stringify({ address: 'Local pickup point, Accra', lat: 5.6037, lon: -0.187 })
    });
    assert.equal(pickupSave.status, 200);
    assert.deepEqual(await pickupSave.json(), { address: 'Local pickup point, Accra', lat: 5.6037, lon: -0.187 });

    const shopCatalog = await (await fetch(`${base}/api/catalog`)).json();
    const shopProduct = shopCatalog.products.find(item => item.id === product.id);
    assert.equal(shopProduct.shopId, shop.id);
    assert.deepEqual(shopProduct.pickupLocation, { address: 'Local pickup point, Accra', lat: 5.6037, lon: -0.187 });
    const pickupCheckout = await fetch(`${base}/api/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [{ id: shopProduct.id, qty: 1 }],
        fulfillment: 'pickup',
        customer: { name: 'Pickup Buyer', phone: '0000000000' },
        pay: { type: 'MOMO', paypartnerCode: 'LOCAL_MOMO', msisdn: '0000000000' }
      })
    });
    const pickupOrder = await pickupCheckout.json();
    assert.equal(pickupCheckout.status, 200);
    assert.equal(pickupOrder.status, 'SUCCESSFUL');
    assert.equal(pickupAmount, String(shopProduct.price));
    const ownerOrders = await (await fetch(`${base}/api/owner/orders`, { headers: { authorization: `Bearer ${ownerToken}` } })).json();
    const savedPickupOrder = ownerOrders.find(order => order.id === pickupOrder.orderId);
    assert.ok(savedPickupOrder);
    assert.equal(savedPickupOrder.fulfillment, 'pickup');
    assert.deepEqual(savedPickupOrder.pickupLocation, shopProduct.pickupLocation);
    assert.deepEqual(savedPickupOrder.stages, ['Paid', 'Ready for pickup', 'Collected']);
    const collected = await fetch(`${base}/api/owner/orders/${pickupOrder.orderId}`, {
      method: 'PUT', headers: pickupHeaders, body: JSON.stringify({ fulfil: 'Collected' })
    });
    assert.equal(collected.status, 200);

    const deliveryCheckout = await fetch(`${base}/api/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [{ id: shopProduct.id, qty: 1 }],
        ship: Object.keys(shopCatalog.delivery)[0],
        fulfillment: 'delivery',
        customer: { name: 'Delivery Buyer', phone: '0000000000', address: 'Local delivery address', location: { lat: 5.61, lon: -0.19 } },
        pay: { type: 'MOMO', paypartnerCode: 'LOCAL_MOMO', msisdn: '0000000000' }
      })
    });
    const deliveryOrder = await deliveryCheckout.json();
    assert.equal(deliveryCheckout.status, 200);
    assert.equal(deliveryOrder.status, 'SUCCESSFUL');
    const ordersAfterDelivery = await (await fetch(`${base}/api/owner/orders`, { headers: { authorization: `Bearer ${ownerToken}` } })).json();
    const savedDeliveryOrder = ordersAfterDelivery.find(order => order.id === deliveryOrder.orderId);
    assert.deepEqual(savedDeliveryOrder.customer.location, { lat: 5.61, lon: -0.19 });

    const secondShopResponse = await fetch(`${base}/api/owner/shops`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Second Test Shop', email: 'second-owner@example.invalid', password: 'local-owner-password' })
    });
    assert.equal(secondShopResponse.status, 200);
    const secondShop = await secondShopResponse.json();
    const secondOwnerLogin = await fetch(`${base}/api/owner/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'second-owner@example.invalid', password: 'local-owner-password' })
    });
    const { token: secondOwnerToken } = await secondOwnerLogin.json();
    const secondProductResponse = await fetch(`${base}/api/owner/products`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secondOwnerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Second Shop Item', price: 1, stock: 2 })
    });
    assert.equal(secondProductResponse.status, 200);
    const secondProduct = await secondProductResponse.json();
    assert.equal(secondProduct.tenantId, secondShop.id);
    const mixedShopPickup = await fetch(`${base}/api/checkout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [{ id: shopProduct.id, qty: 1 }, { id: secondProduct.id, qty: 1 }],
        fulfillment: 'pickup',
        customer: { name: 'Pickup Buyer', phone: '0000000000' },
        pay: { type: 'MOMO', paypartnerCode: 'LOCAL_MOMO', msisdn: '0000000000' }
      })
    });
    assert.equal(mixedShopPickup.status, 400);
    assert.match((await mixedShopPickup.json()).error, /same shop/i);
    const ownerMe = await fetch(`${base}/api/owner/me`, { headers: { authorization: `Bearer ${ownerToken}` } });
    assert.equal((await ownerMe.json()).account.accountName, 'Local Test Wallet');

    const ownerLedgerResponse = await fetch(`${base}/api/owner/ledger`, { headers: { authorization: `Bearer ${ownerToken}` } });
    const ownerLedger = await ownerLedgerResponse.json();
    assert.equal(ownerLedgerResponse.status, 200);
    assert.equal(ownerLedger.summary.grossSales, shopProduct.price * 2);
    const expectedPlatformFee = Math.round(shopProduct.price * 2 * 10) / 100;
    const expectedShopEarnings = shopProduct.price * 2 - expectedPlatformFee;
    assert.equal(ownerLedger.summary.platformFees, expectedPlatformFee);
    assert.equal(ownerLedger.summary.netEarnings, expectedShopEarnings);
    assert.equal(ownerLedger.summary.available, expectedShopEarnings);
    assert.equal(ownerLedger.entries.length, 2);
    const isolatedLedger = await fetch(`${base}/api/owner/ledger`, { headers: { authorization: `Bearer ${secondOwnerToken}` } });
    assert.equal((await isolatedLedger.json()).summary.available, 0);

    const ownerPayout = await fetch(`${base}/api/owner/payout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(ownerPayout.status, 200);
    const ownerPayoutResult = await ownerPayout.json();
    assert.equal(ownerPayoutResult.status, 'PENDING');
    assert.equal(ownerPayoutResult.amount, expectedShopEarnings);
    const reservedLedger = await (await fetch(`${base}/api/owner/ledger`, {
      headers: { authorization: `Bearer ${ownerToken}` }
    })).json();
    assert.equal(reservedLedger.summary.available, 0);
    assert.equal(reservedLedger.summary.pendingPayouts, expectedShopEarnings);
    assert.equal(reservedLedger.transfers[0].stage, 'PAYOUT');
    const ownerPayoutStatus = await fetch(`${base}/api/owner/payout/${ownerPayoutResult.payoutId}`, {
      headers: { authorization: `Bearer ${ownerToken}` }
    });
    assert.equal((await ownerPayoutStatus.json()).status, 'SUCCESSFUL');
    const paidLedger = await (await fetch(`${base}/api/owner/ledger`, {
      headers: { authorization: `Bearer ${ownerToken}` }
    })).json();
    assert.equal(paidLedger.summary.available, 0);
    assert.equal(paidLedger.summary.pendingPayouts, 0);
    assert.equal(paidLedger.summary.paidOut, expectedShopEarnings);
    assert.equal(paidLedger.transfers[0].status, 'SUCCESSFUL');
    const crossShopPayout = await fetch(`${base}/api/owner/payout/${ownerPayoutResult.payoutId}`, {
      headers: { authorization: `Bearer ${secondOwnerToken}` }
    });
    assert.equal(crossShopPayout.status, 404);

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
    assert.equal(transferAttempts, 2);

    const payoutStatus = await fetch(`${base}/api/owner/payout/${payoutResult.payoutId}`, {
      headers: { authorization: `Bearer ${token}` }
    });
    const payoutStatusResult = await payoutStatus.json();
    assert.equal(payoutStatusResult.status, 'SUBMISSION_UNKNOWN');
    assert.equal(payoutStatusResult.stage, 'INTERNAL_TRANSFER');
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    await new Promise(resolve => provider.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
