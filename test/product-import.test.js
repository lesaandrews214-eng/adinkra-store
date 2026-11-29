import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(new URL('..', import.meta.url).pathname);

test('shop owners can bulk-update products by id or SKU without replacing images', async () => {
  const provider = createServer(async (req, res) => {
    for await (const _chunk of req) {}
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/auth/token') res.end(JSON.stringify({ isSuccess: true, developerJwtToken: 'test-token' }));
    else if (req.url === '/api/partners/search') res.end(JSON.stringify([]));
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

    const importCsv = async csv => {
      const form = new FormData();
      form.append('file', new Blob([csv], { type: 'text/csv' }), 'updates.csv');
      return fetch(`${base}/api/owner/products/import`, { method: 'POST', headers, body: form });
    };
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
