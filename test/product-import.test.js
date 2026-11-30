import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

test('shop owners can bulk-update products and check out size/color variants', async () => {
  const provider = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/auth/token') res.end(JSON.stringify({ isSuccess: true, developerJwtToken: 'test-token' }));
    else if (req.url === '/api/partners/search') res.end(JSON.stringify([{ paypartnerCode: 'LOCAL_MOMO', transType: 'MOMO' }]));
    else if (req.url === '/api/transactions/collection') { res.statusCode = 503; res.end(JSON.stringify({ message: 'Temporary provider error' })); }
    else if (req.url === '/api/transactions/status') res.end(JSON.stringify({ transactionStatus: 'FAILED' }));
    else { res.statusCode = 404; res.end('{}'); }
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));

  const temp = await mkdtemp(path.join(os.tmpdir(), 'adinkra-product-import-'));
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
      EGANOW_USERNAME: 'test-user',
      EGANOW_PASSWORD: 'test-password',
      EGANOW_X_AUTH: 'test-auth',
      COUNTRY_CODE: 'LOCAL',
      CURRENCY: 'TST',
      LANGUAGE_ID: 'EN',
      PUBLIC_URL: 'https://store.example.invalid',
      ADMIN_API_KEY: 'test-admin-key',
      SESSION_SECRET: 'test-session-secret'
    },
    stdio: 'ignore'
  });

  try {
    const base = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let attempt = 0; attempt < 50 && !ready; attempt++) {
      if (child.exitCode !== null) throw new Error('The server exited before starting.');
      try { ready = (await fetch(`${base}/dashboard.html`)).ok; } catch {}
      if (!ready) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, 'dashboard server starts');

    const jsonPost = (url, body, token) => fetch(`${base}${url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body)
    });
    const adminLogin = await jsonPost('/api/owner/login', { adminKey: 'test-admin-key' });
    const { token: adminToken } = await adminLogin.json();
    const shopResponse = await jsonPost('/api/owner/shops', {
      name: 'Import Test Shop',
      email: 'import-owner@example.invalid',
      password: 'owner-password',
      demo: true
    }, adminToken);
    assert.equal(shopResponse.status, 200);
    const ownerLogin = await jsonPost('/api/owner/login', {
      email: 'import-owner@example.invalid',
      password: 'owner-password'
    });
    const { token } = await ownerLogin.json();
    const headers = { authorization: `Bearer ${token}` };
    const ownerProfile = await fetch(`${base}/api/owner/me`, { headers });
    assert.equal((await ownerProfile.json()).shopId, (await shopResponse.clone().json()).id);
    const variantResponse = await jsonPost('/api/owner/products', {
      name: 'Variant Test Shirt',
      cat: 'Test',
      price: 18,
      stock: 10,
      sizes: ['S', 'M'],
      colors: ['Black', 'Blue'],
      description: 'A short product note.',
      variants: [
        { size: 'S', color: 'Black', stock: 2 },
        { size: 'S', color: 'Blue', stock: 3 },
        { size: 'M', color: 'Black', stock: 4 },
        { size: 'M', color: 'Blue', stock: 1 }
      ]
    }, token);
    assert.equal(variantResponse.status, 200);
    const variantProduct = await variantResponse.json();
    assert.equal(variantProduct.stock, 10);
    const variantCatalog = (await (await fetch(`${base}/api/catalog`)).json()).products.find(item => item.id === variantProduct.id);
    const publicCatalog = await (await fetch(`${base}/api/catalog`)).json();
    assert.equal(variantCatalog.description, 'A short product note.');
    assert.equal(variantCatalog.shopName, 'Import Test Shop');
    assert.ok(publicCatalog.shops.some(item => item.id === variantProduct.tenantId && item.name === 'Import Test Shop'));
    assert.deepEqual(variantCatalog.sizes, ['S', 'M']);
    assert.equal(variantCatalog.variants.length, 4);

    const importCsv = async csv => {
      const form = new FormData();
      form.append('file', new Blob([csv], { type: 'text/csv' }), 'updates.csv');
      return fetch(`${base}/api/owner/products/import`, { method: 'POST', headers, body: form });
    };
    const variantImport = await importCsv(`id,size,color,variantStock\n${variantProduct.id},S,Black,3\n${variantProduct.id},M,Blue,0\n`);
    assert.equal(variantImport.status, 200);
    assert.deepEqual(await variantImport.json(), { updated: 1 });
    const duplicateVariant = await importCsv(`id,size,color,variantStock\n${variantProduct.id},S,Black,1\n${variantProduct.id},S,Black,0\n`);
    assert.equal(duplicateVariant.status, 400);
    const afterDuplicate = (await (await fetch(`${base}/api/owner/products`, { headers })).json()).find(p => p.id === variantProduct.id);
    assert.equal(afterDuplicate.variants.find(v => v.size === 'S' && v.color === 'Black').stock, 3);
    const removeStockedSize = await importCsv(`id,sizes\n${variantProduct.id},M\n`);
    assert.equal(removeStockedSize.status, 400);
    const afterRejectedRemoval = (await (await fetch(`${base}/api/owner/products`, { headers })).json()).find(p => p.id === variantProduct.id);
    assert.deepEqual(afterRejectedRemoval.sizes, ['S', 'M']);

    const checkoutBody = {
      items: [{ id: variantProduct.id, size: 'S', color: 'Black', qty: 1 }],
      ship: Object.keys((await (await fetch(`${base}/api/catalog`)).json()).delivery)[0],
      customer: { name: 'Test Buyer', phone: '0000000000', address: 'Local test address' },
      pay: { type: 'MOMO', paypartnerCode: 'LOCAL_MOMO', msisdn: '0000000000' }
    };
    const invalidVariant = await fetch(`${base}/api/checkout`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...checkoutBody, items: [{ id: variantProduct.id, size: 'XL', color: 'Black', qty: 1 }] })
    });
    assert.equal(invalidVariant.status, 400);
    const checkout = await fetch(`${base}/api/checkout`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(checkoutBody)
    });
    assert.equal(checkout.status, 202);
    const pendingOrder = await checkout.json();
    let reserved = (await (await fetch(`${base}/api/catalog`)).json()).products.find(item => item.id === variantProduct.id);
    assert.equal(reserved.stock, 9);
    assert.equal(reserved.variants.find(v => v.size === 'S' && v.color === 'Black').stock, 2);
    const variantRemoval = await fetch(`${base}/api/owner/products/${variantProduct.id}`, {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ sizes: [], colors: [], variants: [], stock: 9 })
    });
    assert.equal(variantRemoval.status, 400);
    const failedOrder = await (await fetch(`${base}/api/orders/${pendingOrder.orderId}`)).json();
    assert.equal(failedOrder.status, 'FAILED');
    reserved = (await (await fetch(`${base}/api/catalog`)).json()).products.find(item => item.id === variantProduct.id);
    assert.equal(reserved.stock, 10);
    assert.equal(reserved.variants.find(v => v.size === 'S' && v.color === 'Black').stock, 3);
    const descriptionImport = await importCsv(`id,description,sizes,colors\n${variantProduct.id},Updated short note,"S, M","Black, Blue"\n`);
    assert.equal(descriptionImport.status, 200);
    const updatedVariant = (await (await fetch(`${base}/api/owner/products`, { headers })).json()).find(p => p.id === variantProduct.id);
    assert.equal(updatedVariant.description, 'Updated short note');
    assert.deepEqual(updatedVariant.sizes, ['S', 'M']);
    assert.equal(updatedVariant.stock, 10);

    const newProductResponse = await jsonPost('/api/owner/products', {
      name: 'Visible Test Product',
      cat: 'Test',
      price: 25,
      stock: 5,
      emoji: '🎁'
    }, token);
    assert.equal(newProductResponse.status, 200);
    const newProduct = await newProductResponse.json();
    const catalog = await (await fetch(`${base}/api/catalog`)).json();
    assert.equal(catalog.products[0].id, newProduct.id);
    assert.equal(catalog.products.find(item => item.id === newProduct.id).emoji, '🎁');

    const hideProduct = await fetch(`${base}/api/owner/products/${newProduct.id}`, {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ active: false })
    });
    assert.equal(hideProduct.status, 200);
    const hiddenCatalog = await (await fetch(`${base}/api/catalog`)).json();
    assert.equal(hiddenCatalog.products.some(item => item.id === newProduct.id), false);
    const restoreProduct = await fetch(`${base}/api/owner/products/${newProduct.id}`, {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ active: true })
    });
    assert.equal(restoreProduct.status, 200);

    const products = await (await fetch(`${base}/api/owner/products`, { headers })).json();
    const product = products.find(item => item.id !== newProduct.id);
    assert.ok(product, 'shop has a product to update');

    const image = await fetch(`${base}/api/owner/products/${product.id}/image`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ dataUrl: 'data:image/png;base64,dGVzdA==' })
    });
    assert.equal(image.status, 200);
    const imagePath = (await image.json()).image;

    const byId = await importCsv(`id,sku,name,price,stock,active\n${product.id},SKU-100,Updated item,18.5,12,false\n`);
    assert.equal(byId.status, 200);
    assert.deepEqual(await byId.json(), { updated: 1 });
    const bySku = await importCsv('sku,stock\nSKU-100,20\n');
    assert.equal(bySku.status, 200);

    const updated = (await (await fetch(`${base}/api/owner/products`, { headers })).json()).find(p => p.id === product.id);
    assert.equal(updated.name, 'Updated item');
    assert.equal(updated.stock, 20);
    assert.equal(updated.active, false);
    assert.equal(updated.image, imagePath);
    assert.equal(updated.sku, 'SKU-100');
    const duplicateSku = await jsonPost('/api/owner/products', {
      name: 'Duplicate SKU',
      sku: 'sku-100',
      price: 5,
      stock: 1
    }, token);
    assert.equal(duplicateSku.status, 400);

    const invalid = await importCsv(`id,name,stock\n${product.id},Should not save,5\nmissing-id,Invalid,4\n`);
    assert.equal(invalid.status, 400);
    const afterInvalid = (await (await fetch(`${base}/api/owner/products`, { headers })).json()).find(p => p.id === product.id);
    assert.equal(afterInvalid.name, 'Updated item');
    assert.equal(afterInvalid.stock, 20);

    const pdf = new FormData();
    pdf.append('file', new Blob(['not a PDF'], { type: 'application/pdf' }), 'catalog.pdf');
    const rejectedPdf = await fetch(`${base}/api/owner/products/import`, { method: 'POST', headers, body: pdf });
    assert.equal(rejectedPdf.status, 400);
    assert.match((await rejectedPdf.json()).error, /PDF files are not supported/i);
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    await new Promise(resolve => provider.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
