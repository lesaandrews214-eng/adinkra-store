import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { createNotifier } from '../notifications.js';

test('Lettr and TextBee receive transaction notifications', async () => {
  const lettrPayloads = [], textbeePayloads = [];
  const provider = createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    res.setHeader('content-type', 'application/json');
    if (req.url === '/email') {
      lettrPayloads.push(JSON.parse(text));
    } else if (req.url === '/sms') {
      textbeePayloads.push(JSON.parse(text));
    } else {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    res.end(JSON.stringify({ accepted: 1 }));
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${provider.address().port}`;
  const notifier = createNotifier({
    notifications: {
      enabled: true,
      lettrApiUrl: `${base}/email`,
      lettrApiKey: 'test-lettr',
      lettrFromEmail: 'orders@example.com',
      lettrFromName: 'Adinkra & Co.',
      textbeeApiUrl: `${base}/sms`,
      textbeeApiKey: 'test-textbee',
      countryCode: 'GH',
      requestTimeoutMs: 3000
    }
  });

  await notifier.notifyOrderPaid({
    currency: 'GHS',
    order: {
      id: '0123456789',
      total: 420,
      customer: { name: 'Ama Mensah', email: 'ama@example.com', phone: '0240000000' }
    },
    tenants: [{ id: 'shop-a', name: 'Shop A', email: 'shop@example.com', phone: '0200000000' }]
  });

  assert.ok(lettrPayloads.some(payload => payload.to[0] === 'ama@example.com'));
  assert.ok(lettrPayloads.some(payload => /01234567/.test(payload.subject)));
  assert.equal(lettrPayloads[0].options.transactional, true);
  assert.ok(textbeePayloads.some(payload => payload.recipients[0] === '+233240000000'));
  assert.ok(textbeePayloads.some(payload => /01234567/.test(payload.message)));
  provider.closeAllConnections();
  await new Promise(resolve => provider.close(resolve));
});

test('disabled notifications make no provider calls', async () => {
  let calls = 0;
  const provider = createServer((_req, res) => {
    calls++;
    res.end('{}');
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${provider.address().port}`;
  const notifier = createNotifier({
    notifications: {
      enabled: false,
      lettrApiUrl: `${base}/email`,
      lettrApiKey: '',
      lettrFromEmail: '',
      lettrFromName: 'Adinkra & Co.',
      textbeeApiUrl: `${base}/sms`,
      textbeeApiKey: '',
      countryCode: 'GH',
      requestTimeoutMs: 3000
    }
  });

  await notifier.notifyFulfillment({
    currency: 'GHS',
    stage: 'Packed',
    order: { id: '123', customer: { email: 'ama@example.com', phone: '0240000000' } }
  });
  assert.equal(calls, 0);
  provider.closeAllConnections();
  await new Promise(resolve => provider.close(resolve));
});
