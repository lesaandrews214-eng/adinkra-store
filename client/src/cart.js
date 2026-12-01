const DEFAULT_ORDER_QUANTITY = 50;

export function cartItemKey(id, size = '', color = '') {
  return JSON.stringify([String(id), String(size || ''), String(color || '')]);
}

export function parseCartKey(key) {
  try {
    const parsed = JSON.parse(key);
    if (Array.isArray(parsed) && parsed.length === 3) {
      return parsed.map(value => String(value || ''));
    }
  } catch {}
  return [String(key), '', ''];
}

export function findVariant(product, size = '', color = '') {
  return (product?.variants || []).find(variant => variant.size === size && variant.color === color);
}

export function normalizeCart(cart, products, maxOrderQuantity = DEFAULT_ORDER_QUANTITY) {
  const productById = new Map(products.map(product => [product.id, product]));
  const normalized = {};
  const productQuantities = new Map();
  const orderLimit = Math.max(0, Math.floor(Number(maxOrderQuantity)) || 0);

  for (const [storedKey, rawQuantity] of Object.entries(cart || {})) {
    const [id, size, color] = parseCartKey(storedKey);
    const product = productById.get(id);
    const quantity = Math.floor(Number(rawQuantity));
    if (!product || !Number.isFinite(quantity) || quantity < 1) continue;
    if (product.variants?.length ? !findVariant(product, size, color) : Boolean(size || color)) continue;
    const remaining = orderLimit - (productQuantities.get(id) || 0);
    if (remaining <= 0) continue;
    const acceptedQuantity = Math.min(quantity, remaining);
    const key = cartItemKey(id, size, color);
    normalized[key] = (normalized[key] || 0) + acceptedQuantity;
    productQuantities.set(id, (productQuantities.get(id) || 0) + acceptedQuantity);
  }

  return normalized;
}

export function getCartLines(cart, products) {
  const productById = new Map(products.map(product => [product.id, product]));
  return Object.entries(cart || {}).map(([key, quantity]) => {
    const [id, size, color] = parseCartKey(key);
    const product = productById.get(id);
    const variant = product?.variants?.length ? findVariant(product, size, color) : null;
    return {
      key,
      product,
      quantity: Number(quantity),
      size,
      color,
      stock: variant ? variant.stock : product?.stock
    };
  }).filter(line => line.product && line.quantity > 0);
}

export function getProductCartQuantity(cart, productId) {
  return Object.entries(cart || {}).reduce((total, [key, quantity]) => {
    const [id] = parseCartKey(key);
    return id === productId ? total + Number(quantity || 0) : total;
  }, 0);
}

export function getRemainingForSelection(cart, product, size = '', color = '', maxOrderQuantity = DEFAULT_ORDER_QUANTITY) {
  if (!product) return 0;
  const hasVariants = Array.isArray(product.variants) && product.variants.length > 0;
  const variant = hasVariants ? findVariant(product, size, color) : null;
  if (hasVariants && !variant) return 0;
  if (!hasVariants && (size || color)) return 0;

  const stock = variant ? variant.stock : product.stock;
  const availableStock = Number(stock);
  if (!Number.isFinite(availableStock) || availableStock < 0) return 0;
  const inCart = Number(cart?.[cartItemKey(product.id, size, color)] || 0);
  const productLimit = Math.max(0, Number(maxOrderQuantity) - getProductCartQuantity(cart, product.id));
  return Math.max(0, Math.min(availableStock - inCart, productLimit));
}

function validCoordinatePair(location) {
  if (!location || location.lat === null || location.lat === undefined || location.lon === null || location.lon === undefined) {
    return false;
  }
  if (
    typeof location.lat === 'boolean' ||
    typeof location.lon === 'boolean' ||
    (typeof location.lat === 'string' && !location.lat.trim()) ||
    (typeof location.lon === 'string' && !location.lon.trim())
  ) return false;
  const lat = Number(location.lat);
  const lon = Number(location.lon);
  return Number.isFinite(lat) && lat >= -90 && lat <= 90 && Number.isFinite(lon) && lon >= -180 && lon <= 180;
}

export function pickupLocationForCart(lines) {
  if (!lines.length) return null;
  const shopId = lines[0].product.shopId;
  if (!shopId || lines.some(line => line.product.shopId !== shopId)) return null;
  const location = lines[0].product.pickupLocation;
  if (!validCoordinatePair(location)) return null;
  const address = String(location.address || '').trim();
  if (!address) return null;
  return { address, lat: Number(location.lat), lon: Number(location.lon) };
}
