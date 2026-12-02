import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../config.js';

test('loads backward-compatible operational defaults', () => {
  const config = loadConfig({});

  assert.equal(config.port, 3000);
  assert.equal(config.trustProxyHops, 1);
  assert.equal(config.seedProductStock, 20);
  assert.equal(config.freeDeliveryThreshold, 800);
  assert.equal(config.deliveryOptions.accra.fee, 25);
  assert.equal(config.limits.orderQuantity, 50);
  assert.equal(config.limits.productImageRequestBytes, Math.ceil(8 * 2_097_152 * 4 / 3) + 1_048_576);
  assert.deepEqual(config.map.defaultCenter, { latitude: 5.6037, longitude: -0.187 });
  assert.equal(config.map.searchCountry, 'gh');
  assert.equal(config.autoSettle, false);
  assert.equal(config.notifications.enabled, false);
  assert.equal(config.notifications.lettrApiUrl, 'https://app.lettr.com/api/emails');
  assert.equal(config.notifications.textbeeApiUrl, 'https://api.textbee.dev/api/v1/gateway/send-sms');
});

test('parses configured operational values for runtime use', () => {
  const config = loadConfig({
    PORT: '4567',
    TRUST_PROXY_HOPS: '0',
    PLATFORM_FEE_PERCENT: '2.5',
    AUTO_SETTLE: 'true',
    FREE_DELIVERY_THRESHOLD: '1200',
    DELIVERY_OPTIONS_JSON: '{"local":{"label":"Local delivery","fee":10}}',
    SEED_PRODUCT_STOCK: '12',
    ORDER_MAX_QUANTITY: '8',
    MAP_DEFAULT_LATITUDE: '6.5',
    MAP_DEFAULT_LONGITUDE: '-1.2',
    MAP_SEARCH_COUNTRY: 'CI',
    MAP_SEARCH_MIN_LENGTH: '3',
    MAP_SEARCH_MAX_LENGTH: '25',
    NOTIFICATIONS_ENABLED: 'true',
    LETTR_API_KEY: 'test-lettr-key',
    LETTR_FROM_EMAIL: 'orders@example.com',
    LETTR_FROM_NAME: 'Test Store',
    TEXTBEE_API_KEY: 'test-textbee-key',
    COUNTRY_CODE: 'GH',
    MAP_VIEW_URL_TEMPLATE: 'https://maps.example.invalid/?lat={lat}&lon={lon}&zoom={zoom}'
  });

  assert.equal(config.port, 4567);
  assert.equal(config.trustProxyHops, 0);
  assert.equal(config.platformFeePercent, 2.5);
  assert.equal(config.autoSettle, true);
  assert.equal(config.freeDeliveryThreshold, 1200);
  assert.deepEqual(config.deliveryOptions, { local: { label: 'Local delivery', fee: 10 } });
  assert.equal(config.seedProductStock, 12);
  assert.equal(config.limits.orderQuantity, 8);
  assert.deepEqual(config.map.defaultCenter, { latitude: 6.5, longitude: -1.2 });
  assert.equal(config.map.searchCountry, 'ci');
  assert.equal(config.map.searchMaxLength, 25);
  assert.equal(config.map.viewUrlTemplate, 'https://maps.example.invalid/?lat={lat}&lon={lon}&zoom={zoom}');
  assert.equal(config.notifications.enabled, true);
  assert.equal(config.notifications.lettrFromEmail, 'orders@example.com');
  assert.equal(config.notifications.textbeeApiKey, 'test-textbee-key');
});

test('rejects malformed, out-of-range, and inconsistent configuration', () => {
  assert.throws(() => loadConfig({ PORT: '70000' }), /PORT must be between/);
  assert.throws(() => loadConfig({ TRUST_PROXY_HOPS: '11' }), /TRUST_PROXY_HOPS must be between/);
  assert.throws(() => loadConfig({ AUTO_SETTLE: 'yes' }), /AUTO_SETTLE must be true or false/);
  assert.throws(() => loadConfig({ PLATFORM_FEE_PERCENT: '101' }), /PLATFORM_FEE_PERCENT must be a number/);
  assert.throws(() => loadConfig({ DELIVERY_OPTIONS_JSON: '{invalid' }), /must be valid JSON/);
  assert.throws(() => loadConfig({ DELIVERY_OPTIONS_JSON: '{"local":{"label":"","fee":-1}}' }), /invalid delivery option/);
  assert.throws(() => loadConfig({ MAP_DEFAULT_LATITUDE: '91' }), /MAP_DEFAULT_LATITUDE must be a number/);
  assert.throws(() => loadConfig({ MAP_SEARCH_MIN_LENGTH: '20', MAP_SEARCH_MAX_LENGTH: '10' }), /cannot exceed/);
  assert.throws(() => loadConfig({ MAP_DEFAULT_ZOOM: '20' }), /must not exceed MAP_MAX_ZOOM/);
  assert.throws(() => loadConfig({ MAP_SEARCH_COUNTRY: 'GHA' }), /two-letter country code/);
  assert.throws(() => loadConfig({ MAP_SEARCH_MAX_TRACKED_IPS: '5', MAP_SEARCH_EVICT_IPS: '6' }), /cannot exceed/);
  assert.throws(() => loadConfig({ MAP_SEARCH_MIN_INTERVAL_MS: '999' }), /must be between 1000 and/);
  assert.throws(() => loadConfig({ MAP_VIEW_URL_TEMPLATE: 'https://maps.example.invalid/' }), /must include/);
  assert.throws(() => loadConfig({ MAP_TILE_URL: 'https://maps.example.invalid/tiles.png' }), /must include/);
  assert.throws(() => loadConfig({ NOTIFICATIONS_ENABLED: 'true' }), /NOTIFICATIONS_ENABLED=true requires/);
  assert.throws(() => loadConfig({ NOTIFICATIONS_ENABLED: 'true', LETTR_API_KEY: 'key' }), /LETTR_FROM_EMAIL is required/);
  assert.throws(() => loadConfig({ MAP_TILE_URL: 'javascript:alert(1)' }), /valid HTTP\(S\) URL/);
});
