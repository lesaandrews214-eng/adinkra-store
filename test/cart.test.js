import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cartItemKey,
  getCartLines,
  getRemainingForSelection,
  normalizeCart,
  pickupLocationForCart
} from '../client/src/cart.js';

const products = [
  {
    id: 'plain',
    shopId: 'shop-a',
    name: 'Plain shirt',
    stock: 5,
    pickupLocation: { address: 'Market Road', lat: 5.6, lon: -0.2 }
  },
  {
    id: 'variant',
    shopId: 'shop-a',
    name: 'Variant shirt',
    stock: 62,
    pickupLocation: { address: 'Market Road', lat: 5.6, lon: -0.2 },
    variants: [
      { size: 'M', color: 'Black', stock: 2 },
      { size: 'L', color: 'Black', stock: 60 }
    ]
  },
  {
    id: 'other-shop',
    shopId: 'shop-b',
    name: 'Other shop item',
    stock: 3,
    pickupLocation: { address: 'High Street', lat: 6, lon: -1 }
  }
];

test('normalizes tuple and legacy cart keys while dropping unavailable variants', () => {
  const normalized = normalizeCart({
    plain: 2,
    [cartItemKey('variant', 'M', 'Black')]: 1,
    [cartItemKey('variant', 'S', 'Black')]: 3,
    unknown: 1,
    [cartItemKey('plain', 'M', '')]: 1,
    [cartItemKey('plain', '', '')]: 0
  }, products);

  assert.deepEqual(normalized, {
    [cartItemKey('plain')]: 2,
    [cartItemKey('variant', 'M', 'Black')]: 1
  });
});

test('limits additions by selected variant stock and the per-product cap', () => {
  const cart = {
    [cartItemKey('variant', 'M', 'Black')]: 1,
    [cartItemKey('variant', 'L', 'Black')]: 48
  };
  const product = products.find(item => item.id === 'variant');

  assert.equal(getRemainingForSelection(cart, product, 'M', 'Black'), 1);
  assert.equal(getRemainingForSelection(cart, product, 'L', 'Black'), 1);
  assert.equal(getRemainingForSelection(cart, product, 'S', 'Black'), 0);
  assert.equal(getRemainingForSelection({
    ...cart,
    [cartItemKey('variant', 'M', 'Black')]: 2
  }, product, 'M', 'Black'), 0);
  assert.equal(getRemainingForSelection(cart, product, 'M', 'Black', 2), 0);
  assert.deepEqual(normalizeCart({
    [cartItemKey('variant', 'M', 'Black')]: 2,
    [cartItemKey('variant', 'L', 'Black')]: 5
  }, products, 3), {
    [cartItemKey('variant', 'M', 'Black')]: 2,
    [cartItemKey('variant', 'L', 'Black')]: 1
  });
});

test('returns cart lines with inventory from the selected variant', () => {
  const cart = { [cartItemKey('variant', 'M', 'Black')]: 2 };
  const [line] = getCartLines(cart, products);

  assert.equal(line.product.id, 'variant');
  assert.equal(line.stock, 2);
  assert.equal(line.quantity, 2);
});

test('allows pickup only for one shop with valid configured coordinates', () => {
  const sameShopLines = [{ product: products[0] }, { product: products[1] }];
  assert.deepEqual(pickupLocationForCart(sameShopLines), {
    address: 'Market Road',
    lat: 5.6,
    lon: -0.2
  });
  assert.equal(pickupLocationForCart([{ product: products[0] }, { product: products[2] }]), null);
  assert.equal(pickupLocationForCart([{ product: { ...products[0], pickupLocation: { address: 'Unknown', lat: '', lon: '' } } }]), null);
  assert.equal(pickupLocationForCart([{ product: { ...products[0], pickupLocation: { address: '', lat: 5.6, lon: -0.2 } } }]), null);
});
