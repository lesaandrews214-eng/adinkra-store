export const DEFAULT_PORT = 3000;

const defaults = {
  PORT: String(DEFAULT_PORT),
  TRUST_PROXY_HOPS: '1',
  DB_PATH: './data/db.json',
  PLATFORM_FEE_PERCENT: '0',
  AUTO_SETTLE: 'false',
  FREE_DELIVERY_THRESHOLD: '800',
  DELIVERY_OPTIONS_JSON: '{"accra":{"label":"Accra same day","fee":25},"region":{"label":"Other regions","fee":45,"note":"2 to 4 days"}}',
  NOTIFICATIONS_ENABLED: 'false',
  LETTR_API_URL: 'https://app.lettr.com/api/emails',
  LETTR_FROM_EMAIL: '',
  LETTR_FROM_NAME: 'Adinkra & Co.',
  TEXTBEE_API_URL: 'https://api.textbee.dev/api/v1/gateway/send-sms',
  NOTIFICATION_REQUEST_TIMEOUT_MS: '10000',
  SEED_PRODUCT_STOCK: '20',
  EGANOW_REQUEST_TIMEOUT_MS: '20000',
  EGANOW_TOKEN_CACHE_MS: '3300000',
  EGANOW_PARTNER_CACHE_MS: '600000',
  ORDER_MAX_QUANTITY: '50',
  ORDER_STATUS_REFRESH_MS: '4000',
  ORDER_HISTORY_LIMIT: '200',
  PAYMENT_POLL_QUICK_ATTEMPTS: '100',
  PAYMENT_POLL_QUICK_INTERVAL_MS: '3000',
  PAYMENT_POLL_SLOW_INTERVAL_MS: '15000',
  SESSION_TTL_MS: '28800000',
  LOGIN_MAX_ATTEMPTS: '10',
  LOGIN_WINDOW_MS: '900000',
  JSON_BODY_LIMIT_BYTES: '20480',
  PRODUCT_MAX_OPTIONS: '20',
  PRODUCT_MAX_VARIANTS: '100',
  PRODUCT_MAX_IMAGES: '8',
  PRODUCT_MAX_IMAGE_SIZE_BYTES: '2097152',
  PRODUCT_IMAGE_MAX_DIMENSION: '900',
  PRODUCT_IMAGE_JPEG_QUALITY: '0.82',
  PRODUCT_IMPORT_MAX_FILE_SIZE_BYTES: '5242880',
  PRODUCT_IMPORT_MAX_ROWS: '2000',
  PRODUCT_NAME_MAX_LENGTH: '80',
  PRODUCT_SKU_MAX_LENGTH: '40',
  PRODUCT_CATEGORY_MAX_LENGTH: '40',
  PRODUCT_DESCRIPTION_MAX_LENGTH: '280',
  PRODUCT_TAG_MAX_LENGTH: '20',
  PRODUCT_EMOJI_MAX_LENGTH: '8',
  PRODUCT_OPTIONS_INPUT_MAX_LENGTH: '240',
  PICKUP_ADDRESS_MAX_LENGTH: '200',
  SHOP_NAME_MAX_LENGTH: '80',
  DELIVERY_TEXT_MAX_LENGTH: '40',
  MAP_SEARCH_URL: 'https://nominatim.openstreetmap.org/search',
  MAP_TILE_URL: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
  MAP_TILE_ATTRIBUTION: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  MAP_VIEW_URL_TEMPLATE: 'https://www.openstreetmap.org/?mlat={lat}&mlon={lon}#map={zoom}/{lat}/{lon}',
  MAP_SEARCH_COUNTRY: 'gh',
  MAP_DEFAULT_LATITUDE: '5.6037',
  MAP_DEFAULT_LONGITUDE: '-0.187',
  MAP_MAX_ZOOM: '19',
  MAP_DEFAULT_ZOOM: '12',
  MAP_DETAIL_ZOOM: '16',
  MAP_SEARCH_MIN_LENGTH: '2',
  MAP_SEARCH_MAX_LENGTH: '100',
  MAP_SEARCH_REQUESTS_PER_WINDOW: '10',
  MAP_SEARCH_WINDOW_MS: '60000',
  MAP_SEARCH_MIN_INTERVAL_MS: '1100',
  MAP_SEARCH_CACHE_MAX_ENTRIES: '500',
  MAP_SEARCH_MAX_TRACKED_IPS: '5000',
  MAP_SEARCH_EVICT_IPS: '1000',
  MAP_SEARCH_TIMEOUT_MS: '20000'
};

function integer(env, key, min = 1, max = Number.MAX_SAFE_INTEGER) {
  const raw = String(env[key] ?? defaults[key]);
  if (!/^\d+$/.test(raw)) throw new Error(`${key} must be a whole number.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be between ${min} and ${max}.`);
  }
  return value;
}

function decimal(env, key, min, max) {
  const raw = String(env[key] ?? defaults[key]);
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${key} must be a number between ${min} and ${max}.`);
  }
  return value;
}

function bool(env, key) {
  const value = String(env[key] ?? defaults[key]).toLowerCase();
  if (value !== 'true' && value !== 'false') throw new Error(`${key} must be true or false.`);
  return value === 'true';
}

function serviceUrl(env, key, template = false) {
  const value = String(env[key] ?? defaults[key]).trim();
  const candidate = template
    ? value.replaceAll('{s}', 'a').replaceAll('{z}', '1').replaceAll('{x}', '1').replaceAll('{y}', '1')
      .replaceAll('{lat}', '0').replaceAll('{lon}', '0')
    : value;
  let url;
  try { url = new URL(candidate); } catch { throw new Error(`${key} must be a valid HTTP(S) URL.`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`${key} must be a valid HTTP(S) URL.`);
  return value;
}

export function loadConfig(env = process.env) {
  const productImageCount = integer(env, 'PRODUCT_MAX_IMAGES', 1, 16);
  const productImageBytes = integer(env, 'PRODUCT_MAX_IMAGE_SIZE_BYTES', 1, 10 * 1024 * 1024);
  const mapSearchMinLength = integer(env, 'MAP_SEARCH_MIN_LENGTH', 1, 10_000);
  const mapSearchMaxLength = integer(env, 'MAP_SEARCH_MAX_LENGTH', 1, 10_000);
  if (mapSearchMinLength > mapSearchMaxLength) {
    throw new Error('MAP_SEARCH_MIN_LENGTH cannot exceed MAP_SEARCH_MAX_LENGTH.');
  }
  const mapLatitude = decimal(env, 'MAP_DEFAULT_LATITUDE', -90, 90);
  const mapLongitude = decimal(env, 'MAP_DEFAULT_LONGITUDE', -180, 180);
  const maxZoom = integer(env, 'MAP_MAX_ZOOM', 0, 24);
  const defaultZoom = integer(env, 'MAP_DEFAULT_ZOOM', 0, 24);
  const detailZoom = integer(env, 'MAP_DETAIL_ZOOM', 0, 24);
  if (defaultZoom > maxZoom || detailZoom > maxZoom) {
    throw new Error('MAP_DEFAULT_ZOOM and MAP_DETAIL_ZOOM must not exceed MAP_MAX_ZOOM.');
  }
  const searchCountry = String(env.MAP_SEARCH_COUNTRY ?? defaults.MAP_SEARCH_COUNTRY).trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(searchCountry)) throw new Error('MAP_SEARCH_COUNTRY must be a two-letter country code.');
  const tileAttribution = String(env.MAP_TILE_ATTRIBUTION ?? defaults.MAP_TILE_ATTRIBUTION).trim();
  if (!tileAttribution) throw new Error('MAP_TILE_ATTRIBUTION cannot be empty.');
  const deliveryTextMaxLength = integer(env, 'DELIVERY_TEXT_MAX_LENGTH');
  let deliveryOptions;
  try { deliveryOptions = JSON.parse(String(env.DELIVERY_OPTIONS_JSON ?? defaults.DELIVERY_OPTIONS_JSON)); }
  catch { throw new Error('DELIVERY_OPTIONS_JSON must be valid JSON.'); }
  if (!deliveryOptions || typeof deliveryOptions !== 'object' || Array.isArray(deliveryOptions) ||
      !Object.keys(deliveryOptions).length || Object.keys(deliveryOptions).length > 20) {
    throw new Error('DELIVERY_OPTIONS_JSON must be an object with 1 to 20 delivery options.');
  }
  for (const [key, option] of Object.entries(deliveryOptions)) {
    if (!/^[a-z0-9_-]+$/i.test(key) || !option || typeof option !== 'object' || Array.isArray(option) ||
        typeof option.label !== 'string' || !option.label.trim() || option.label.length > deliveryTextMaxLength ||
        typeof option.fee !== 'number' || !Number.isFinite(option.fee) || option.fee < 0 ||
        option.note !== undefined && (typeof option.note !== 'string' || option.note.length > deliveryTextMaxLength)) {
      throw new Error(`DELIVERY_OPTIONS_JSON contains an invalid delivery option: ${key}.`);
    }
  }
  const tileUrl = serviceUrl(env, 'MAP_TILE_URL', true);
  if (!['{z}', '{x}', '{y}'].every(token => tileUrl.includes(token))) {
    throw new Error('MAP_TILE_URL must include {z}, {x}, and {y}.');
  }
  const viewUrlTemplate = serviceUrl(env, 'MAP_VIEW_URL_TEMPLATE', true);
  if (!['{lat}', '{lon}', '{zoom}'].every(token => viewUrlTemplate.includes(token))) {
    throw new Error('MAP_VIEW_URL_TEMPLATE must include {lat}, {lon}, and {zoom}.');
  }
  const searchMaxTrackedIps = integer(env, 'MAP_SEARCH_MAX_TRACKED_IPS', 1, 1_000_000);
  const searchEvictIps = integer(env, 'MAP_SEARCH_EVICT_IPS', 1, 1_000_000);
  if (searchEvictIps > searchMaxTrackedIps) {
    throw new Error('MAP_SEARCH_EVICT_IPS cannot exceed MAP_SEARCH_MAX_TRACKED_IPS.');
  }
  const notificationsEnabled = bool(env, 'NOTIFICATIONS_ENABLED');
  const lettrApiKey = String(env.LETTR_API_KEY || '').trim();
  const lettrFromEmail = String(env.LETTR_FROM_EMAIL || '').trim();
  const textbeeApiKey = String(env.TEXTBEE_API_KEY || '').trim();
  if (notificationsEnabled && !lettrApiKey && !textbeeApiKey) {
    throw new Error('NOTIFICATIONS_ENABLED=true requires LETTR_API_KEY or TEXTBEE_API_KEY.');
  }
  if (notificationsEnabled && lettrApiKey && !lettrFromEmail) {
    throw new Error('LETTR_FROM_EMAIL is required when LETTR_API_KEY is configured.');
  }

  return {
    port: integer(env, 'PORT', 1, 65535),
    trustProxyHops: integer(env, 'TRUST_PROXY_HOPS', 0, 10),
    notifications: {
      enabled: bool(env, 'NOTIFICATIONS_ENABLED'),
      lettrApiUrl: serviceUrl(env, 'LETTR_API_URL'),
      lettrApiKey: String(env.LETTR_API_KEY || '').trim(),
      lettrFromEmail: String(env.LETTR_FROM_EMAIL || '').trim(),
      lettrFromName: String(env.LETTR_FROM_NAME || defaults.LETTR_FROM_NAME).trim(),
      textbeeApiUrl: serviceUrl(env, 'TEXTBEE_API_URL'),
      textbeeApiKey: String(env.TEXTBEE_API_KEY || '').trim(),
      countryCode: String(env.COUNTRY_CODE || '').trim().toUpperCase(),
      requestTimeoutMs: integer(env, 'NOTIFICATION_REQUEST_TIMEOUT_MS', 1, 300_000)
    },
    dbPath: String(env.DB_PATH || defaults.DB_PATH),
    platformFeePercent: decimal(env, 'PLATFORM_FEE_PERCENT', 0, 100),
    autoSettle: bool(env, 'AUTO_SETTLE'),
    freeDeliveryThreshold: decimal(env, 'FREE_DELIVERY_THRESHOLD', 0, Number.MAX_SAFE_INTEGER),
    deliveryOptions,
    seedProductStock: integer(env, 'SEED_PRODUCT_STOCK', 0),
    eganow: {
      requestTimeoutMs: integer(env, 'EGANOW_REQUEST_TIMEOUT_MS', 1, 300_000),
      tokenCacheMs: integer(env, 'EGANOW_TOKEN_CACHE_MS', 1, 3_300_000),
      partnerCacheMs: integer(env, 'EGANOW_PARTNER_CACHE_MS', 1, 86_400_000)
    },
    sessionTtlMs: integer(env, 'SESSION_TTL_MS', 1, 2_592_000_000),
    login: {
      maxAttempts: integer(env, 'LOGIN_MAX_ATTEMPTS', 1, 1000),
      windowMs: integer(env, 'LOGIN_WINDOW_MS', 1, 2_592_000_000)
    },
    jsonBodyLimitBytes: integer(env, 'JSON_BODY_LIMIT_BYTES', 1, 52_428_800),
    orderStatusRefreshMs: integer(env, 'ORDER_STATUS_REFRESH_MS', 1, 300_000),
    orderHistoryLimit: integer(env, 'ORDER_HISTORY_LIMIT', 1, 10_000),
    paymentPolling: {
      quickAttempts: integer(env, 'PAYMENT_POLL_QUICK_ATTEMPTS', 1, 10_000),
      quickIntervalMs: integer(env, 'PAYMENT_POLL_QUICK_INTERVAL_MS', 1, 3_600_000),
      slowIntervalMs: integer(env, 'PAYMENT_POLL_SLOW_INTERVAL_MS', 1, 3_600_000)
    },
    limits: {
      orderQuantity: integer(env, 'ORDER_MAX_QUANTITY', 1, 1_000_000),
      productOptions: integer(env, 'PRODUCT_MAX_OPTIONS', 1, 100),
      productVariants: integer(env, 'PRODUCT_MAX_VARIANTS', 1, 10_000),
      productImages: productImageCount,
      productImageBytes,
      productImageRequestBytes: Math.ceil(productImageCount * productImageBytes * 4 / 3) + 1_048_576,
      productImageDimension: integer(env, 'PRODUCT_IMAGE_MAX_DIMENSION', 1, 10_000),
      productImageJpegQuality: decimal(env, 'PRODUCT_IMAGE_JPEG_QUALITY', 0.1, 1),
      productImportBytes: integer(env, 'PRODUCT_IMPORT_MAX_FILE_SIZE_BYTES', 1, 104_857_600),
      productImportRows: integer(env, 'PRODUCT_IMPORT_MAX_ROWS', 1, 100_000),
      productName: integer(env, 'PRODUCT_NAME_MAX_LENGTH', 1, 10_000),
      productSku: integer(env, 'PRODUCT_SKU_MAX_LENGTH', 1, 10_000),
      productCategory: integer(env, 'PRODUCT_CATEGORY_MAX_LENGTH', 1, 10_000),
      productDescription: integer(env, 'PRODUCT_DESCRIPTION_MAX_LENGTH', 1, 10_000),
      productTag: integer(env, 'PRODUCT_TAG_MAX_LENGTH', 1, 10_000),
      productEmoji: integer(env, 'PRODUCT_EMOJI_MAX_LENGTH', 1, 100),
      productOptionsInput: integer(env, 'PRODUCT_OPTIONS_INPUT_MAX_LENGTH', 1, 10_000),
      pickupAddress: integer(env, 'PICKUP_ADDRESS_MAX_LENGTH', 1, 10_000),
      shopName: integer(env, 'SHOP_NAME_MAX_LENGTH', 1, 10_000),
      deliveryText: deliveryTextMaxLength
    },
    map: {
      searchUrl: serviceUrl(env, 'MAP_SEARCH_URL'),
      tileUrl,
      tileAttribution,
      viewUrlTemplate,
      searchCountry,
      defaultCenter: { latitude: mapLatitude, longitude: mapLongitude },
      maxZoom,
      defaultZoom,
      detailZoom,
      searchMinLength: mapSearchMinLength,
      searchMaxLength: mapSearchMaxLength,
      searchRequestsPerWindow: integer(env, 'MAP_SEARCH_REQUESTS_PER_WINDOW', 1, 100_000),
      searchWindowMs: integer(env, 'MAP_SEARCH_WINDOW_MS', 1, 2_592_000_000),
      searchMinIntervalMs: integer(env, 'MAP_SEARCH_MIN_INTERVAL_MS', 1_000, 3_600_000),
      searchCacheMaxEntries: integer(env, 'MAP_SEARCH_CACHE_MAX_ENTRIES', 1, 100_000),
      searchMaxTrackedIps,
      searchEvictIps,
      searchTimeoutMs: integer(env, 'MAP_SEARCH_TIMEOUT_MS', 1, 300_000)
    }
  };
}
