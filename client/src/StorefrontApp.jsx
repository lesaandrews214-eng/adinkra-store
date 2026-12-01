import React, { useEffect, useMemo, useRef, useState } from 'react';
import CartDialog from './CartDialog.jsx';
import ProductImage, { getProductImages } from './ProductImage.jsx';
import {
  cartItemKey,
  findVariant,
  getRemainingForSelection,
  normalizeCart
} from './cart.js';

function readStoredCart() {
  try {
    const stored = JSON.parse(localStorage.getItem('cart') || '{}');
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
}

function priceText(amount, currency, locale) {
  const formattingLocale = locale === 'tw' ? 'en-GH' : locale;
  const value = Number(amount);
  return `${currency || ''} ${Number.isFinite(value) ? value.toLocaleString(formattingLocale, { maximumFractionDigits: 2 }) : '0'}`.trim();
}

function variantChoices(product) {
  const variants = product?.variants || [];
  return {
    sizes: product?.sizes?.length ? product.sizes : [...new Set(variants.map(variant => variant.size).filter(Boolean))],
    colors: product?.colors?.length ? product.colors : [...new Set(variants.map(variant => variant.color).filter(Boolean))]
  };
}

export default function StorefrontApp() {
  const [locale, setLocale] = useState(() => window.I18N?.locale() || 'en');
  const [catalog, setCatalog] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [cart, setCart] = useState(readStoredCart);
  const [cartStorageError, setCartStorageError] = useState('');
  const [cartOpen, setCartOpen] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [searchText, setSearchText] = useState('');
  const [category, setCategory] = useState('all');
  const [shopFilter, setShopFilter] = useState(() => new URLSearchParams(window.location.search).get('shop') || '');
  const [sortOrder, setSortOrder] = useState('featured');
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [detailSize, setDetailSize] = useState('');
  const [detailColor, setDetailColor] = useState('');
  const [detailQuantity, setDetailQuantity] = useState(1);
  const [detailMessage, setDetailMessage] = useState('');
  const [galleryIndex, setGalleryIndex] = useState(0);
  const [galleryFailed, setGalleryFailed] = useState(false);
  const detailsDialogRef = useRef(null);
  const localeData = window.I18N?.locales?.[locale] || {};

  function t(key, vars) {
    return window.I18N?.t(key, vars) || key;
  }

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    fetch('/api/catalog', { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const result = await response.json().catch(() => null);
        if (!response.ok) throw new Error(result?.error || `The shop could not load (HTTP ${response.status}).`);
        if (!Array.isArray(result?.products)) throw new Error('The shop returned an invalid product catalog.');
        return result;
      })
      .then(result => setCatalog(result))
      .catch(cause => {
        if (cause.name !== 'AbortError') setLoadError(cause instanceof Error ? cause.message : t('loadError'));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const onLocaleChange = event => setLocale(event.detail?.locale || window.I18N?.locale() || 'en');
    window.addEventListener('localechange', onLocaleChange);
    return () => window.removeEventListener('localechange', onLocaleChange);
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === 'tw' ? 'tw' : locale;
  }, [locale]);

  useEffect(() => {
    if (!catalog) return;
    setCart(current => normalizeCart(current, catalog.products, catalog.limits.orderQuantity));
  }, [catalog]);

  useEffect(() => {
    if (!catalog) return;
    try {
      localStorage.setItem('cart', JSON.stringify(cart));
      setCartStorageError('');
    } catch {
      setCartStorageError(t('cartSaveError'));
    }
  }, [cart, catalog, locale]);

  useEffect(() => {
    const dialog = detailsDialogRef.current;
    if (!dialog) return;
    if (selectedProduct && !dialog.open) dialog.showModal();
    else if (!selectedProduct && dialog.open) dialog.close();
  }, [selectedProduct]);

  useEffect(() => {
    setGalleryIndex(0);
    setGalleryFailed(false);
    setDetailMessage('');
  }, [selectedProduct?.id]);

  const products = catalog?.products || [];
  const shops = catalog?.shops || [];
  const shop = shops.find(item => item.id === shopFilter);
  const filteredProducts = useMemo(() => {
    const query = searchText.trim().toLocaleLowerCase(locale === 'tw' ? 'en' : locale);
    const matching = products.filter(product => {
      if (shopFilter && product.shopId !== shopFilter) return false;
      if (category !== 'all' && product.cat !== category) return false;
      if (!query) return true;
      const localizedName = localeData.products?.[product.id] || product.name;
      return [
        localizedName,
        product.name,
        product.cat,
        product.tag,
        product.description,
        product.shopName
      ].filter(Boolean).join(' ').toLocaleLowerCase(locale === 'tw' ? 'en' : locale).includes(query);
    });

    if (sortOrder === 'price-low') matching.sort((a, b) => a.price - b.price);
    else if (sortOrder === 'price-high') matching.sort((a, b) => b.price - a.price);
    else if (sortOrder === 'name') {
      matching.sort((a, b) => (localeData.products?.[a.id] || a.name).localeCompare(localeData.products?.[b.id] || b.name, locale));
    }
    return matching;
  }, [products, searchText, category, shopFilter, sortOrder, locale, localeData.products]);
  const categories = useMemo(() => [...new Set(products.map(product => product.cat).filter(Boolean))], [products]);
  const cartCount = Object.values(cart).reduce((sum, quantity) => sum + (Number(quantity) || 0), 0);
  const deliveryLabel = key => localeData.deliveryLabels?.[key] || key;
  const localizedName = product => localeData.products?.[product.id] || product.name;
  const localizedCategory = value => localeData.categories?.[value] || value;
  const localizedTag = value => localeData.tags?.[value] || value;
  const formatPrice = (amount, currency) => priceText(amount, currency || catalog?.currency, locale);
  const selectedImages = selectedProduct ? getProductImages(selectedProduct) : [];
  const selectedImage = selectedImages[galleryIndex];
  const selectedChoices = variantChoices(selectedProduct);
  const selectedHasVariants = Boolean(selectedProduct?.variants?.length);
  const detailRemaining = selectedHasVariants
    ? getRemainingForSelection(cart, selectedProduct, detailSize, detailColor, catalog?.limits?.orderQuantity)
    : getRemainingForSelection(cart, selectedProduct, '', '', catalog?.limits?.orderQuantity);

  function setShop(value) {
    setShopFilter(value);
    const url = new URL(window.location.href);
    if (value) url.searchParams.set('shop', value);
    else url.searchParams.delete('shop');
    window.history.replaceState({}, '', url);
  }

  function openDetails(product) {
    const firstAvailable = product.variants?.find(variant =>
      getRemainingForSelection(cart, product, variant.size, variant.color, catalog?.limits?.orderQuantity) > 0
    ) || product.variants?.[0];
    setDetailSize(firstAvailable?.size || '');
    setDetailColor(firstAvailable?.color || '');
    setDetailQuantity(1);
    setDetailMessage('');
    setSelectedProduct(product);
  }

  function openCart() {
    setSelectedProduct(null);
    setCartOpen(true);
  }

  function addProduct(product, size = '', color = '', quantity = 1) {
    const remaining = getRemainingForSelection(cart, product, size, color, catalog?.limits?.orderQuantity);
    if (quantity > remaining) return false;
    const key = cartItemKey(product.id, size, color);
    setCart(current => ({ ...current, [key]: Number(current[key] || 0) + quantity }));
    setAnnouncement(`${localizedName(product)} ${t('cartAdded')}`);
    return true;
  }

  function changeDetailSize(value) {
    const matchingVariants = (selectedProduct?.variants || []).filter(variant => variant.size === value);
    const currentColorAvailable = matchingVariants.some(variant =>
      variant.color === detailColor && getRemainingForSelection(cart, selectedProduct, value, detailColor, catalog?.limits?.orderQuantity) > 0
    );
    const nextColor = currentColorAvailable
      ? detailColor
      : matchingVariants.find(variant => getRemainingForSelection(cart, selectedProduct, value, variant.color, catalog?.limits?.orderQuantity) > 0)?.color || '';
    setDetailSize(value);
    setDetailColor(nextColor);
    setDetailQuantity(1);
    setDetailMessage('');
  }

  function changeDetailColor(value) {
    setDetailColor(value);
    setDetailQuantity(1);
    setDetailMessage('');
  }

  function addDetailToCart() {
    if (!addProduct(selectedProduct, detailSize, detailColor, detailQuantity)) {
      setDetailMessage(t('soldOut'));
      return;
    }
    setDetailMessage(t('cartAdded'));
  }

  const shopHeading = shopFilter && !shop ? t('shopNotFound') : shop ? shop.name : t('shopCollection');
  const shopDescription = shopFilter && !shop ? t('shopNotFoundText')
    : shop ? t('shopShelfIntro', { shop: shop.name }) : '';

  return (
    <div className="app-shell">
      <div className="kente-rule" aria-hidden="true" />
      <header className="site-header">
        <a className="wordmark" href="/" aria-label="Adinkra & Co. home">ADINKRA<span>&amp;CO.</span></a>
        <nav className="site-nav" aria-label={t('openMenu')}>
          <a className="active" href="#catalog">{t('shop')}</a>
          <a href="#delivery">{t('delivery')}</a>
          <a href="/dashboard.html">{t('dashboard')}</a>
        </nav>
        <div className="header-actions">
          <label className="sr-only" htmlFor="locale-select">{t('language')}</label>
          <select
            id="locale-select"
            className="locale-select"
            value={locale}
            onChange={event => window.I18N?.setLocale(event.target.value)}
          >
            {Object.entries(window.I18N?.locales || { en: { name: 'English' } }).map(([code, details]) => (
              <option key={code} value={code}>{details.name}</option>
            ))}
          </select>
          <button
            type="button"
            className="cart-button"
            onClick={openCart}
            disabled={!catalog}
            aria-label={`${t('cart')} (${cartCount})`}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 4h2l2.2 11.1a2 2 0 0 0 2 1.6h8.5a2 2 0 0 0 1.9-1.4L21 8H6" />
              <circle cx="10" cy="20" r="1" /><circle cx="18" cy="20" r="1" />
            </svg>
            <span>{t('cart')}</span>
            <b aria-hidden="true">{cartCount}</b>
          </button>
        </div>
      </header>

      <main>
        <section className="hero">
          <div className="hero-copy">
            <h1>{t('heroTitle')}</h1>
            <p className="hero-description">{t('heroText')}</p>
            <a className="hero-link" href="#catalog">
              {t('shopCollection')}
              <span aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M5 12h14M13 5l7 7-7 7" /></svg>
              </span>
            </a>
          </div>
          <div className="hero-art" aria-label={t('newEdit')}>
            <div className="woven-panel" aria-hidden="true">
              <span className="woven-stripe" /><span className="woven-stripe" />
              <span className="woven-stripe" /><span className="woven-stripe" />
            </div>
            <p>{t('newEdit')}</p>
          </div>
        </section>

        <section className="trust-strip" aria-label={t('paymentTrust')}>
          <div><strong>{t('paymentTrust')}</strong><span>{t('paymentTrustNote')}</span></div>
          <div><strong>{t('accraTrust')}</strong><span>{t('accraTrustNote')}</span></div>
          <div><strong>{t('returnsTrust')}</strong><span>{t('returnsTrustNote')}</span></div>
          <div><strong>{t('freeDeliveryTrust')} {catalog ? formatPrice(catalog.freeOver, catalog.currency) : '…'}</strong><span>{t('freeDeliveryNote')}</span></div>
        </section>

        <section className="catalog" id="catalog">
          <div className="catalog-heading">
            <div>
              <h2>{shopHeading}</h2>
              {shopDescription && <p>{shopDescription}</p>}
            </div>
            <div className="catalog-tools">
              <label className="sr-only" htmlFor="product-search">{t('searchProducts')}</label>
              <input
                id="product-search"
                type="search"
                placeholder={t('searchProducts')}
                value={searchText}
                onChange={event => setSearchText(event.target.value)}
              />
              {shops.length > 1 && (
                <>
                  <label className="sr-only" htmlFor="shop-filter">{t('allShops')}</label>
                  <select id="shop-filter" value={shopFilter} onChange={event => setShop(event.target.value)}>
                    <option value="">{t('allShops')}</option>
                    {shops.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </>
              )}
              <label className="sr-only" htmlFor="sort-products">{t('sortProducts')}</label>
              <select id="sort-products" value={sortOrder} onChange={event => setSortOrder(event.target.value)}>
                <option value="featured">{t('sortFeatured')}</option>
                <option value="price-low">{t('sortPriceLow')}</option>
                <option value="price-high">{t('sortPriceHigh')}</option>
                <option value="name">{t('sortName')}</option>
              </select>
            </div>
          </div>

          <div className="category-list" role="group" aria-label={t('all')}>
            <button type="button" className="category-chip" aria-pressed={category === 'all'} onClick={() => setCategory('all')}>
              {t('all')}
            </button>
            {categories.map(value => (
              <button
                type="button"
                className="category-chip"
                key={value}
                aria-pressed={category === value}
                onClick={() => setCategory(value)}
              >
                {localizedCategory(value)}
              </button>
            ))}
          </div>

          <p className="result-count" aria-live="polite">
            {loading ? t('loadingCatalog') : t('catalogCount', { shown: filteredProducts.length, total: products.length })}
          </p>

          {loading && <div className="state-message" role="status">{t('loadingCatalog')}</div>}
          {!loading && loadError && (
            <div className="state-message error-state" role="alert">
              <p>{loadError || t('loadError')}</p>
              <button type="button" className="button-dark" onClick={() => window.location.reload()}>{t('tryAgain')}</button>
            </div>
          )}
          {!loading && !loadError && shopFilter && !shop && (
            <div className="empty-state"><p>{t('shopNotFoundText')}</p></div>
          )}
          {!loading && !loadError && filteredProducts.length === 0 && !(shopFilter && !shop) && (
            <div className="empty-state">
              <h3>{t('emptyResults')}</h3>
              <button
                type="button"
                className="button-dark"
                onClick={() => {
                  setSearchText('');
                  setCategory('all');
                  setShop('');
                }}
              >
                {t('resetFilters')}
              </button>
            </div>
          )}
          {!loading && !loadError && filteredProducts.length > 0 && (
            <div className="product-grid">
              {filteredProducts.map(product => {
                const hasVariants = Boolean(product.variants?.length);
                const remaining = getRemainingForSelection(cart, product, '', '', catalog?.limits?.orderQuantity);
                return (
                  <article className="product-card" key={product.id}>
                    <button
                      type="button"
                      className="product-open"
                      aria-label={`${t('viewDetails')} ${localizedName(product)}`}
                      onClick={() => openDetails(product)}
                    >
                      <ProductImage product={product} alt="" />
                      {product.tag && <span className="product-tag">{localizedTag(product.tag)}</span>}
                    </button>
                    <div className="product-info">
                      <p className="product-category">{localizedCategory(product.cat)}</p>
                      <h3>
                        <button type="button" className="product-name" onClick={() => openDetails(product)}>
                          {localizedName(product)}
                        </button>
                      </h3>
                      <p className="product-shop">{product.shopName}</p>
                      <div className="product-row">
                        <strong className="product-price">{formatPrice(product.price, catalog.currency)}</strong>
                        <button
                          type="button"
                          className="details-link"
                          disabled={!hasVariants && remaining < 1}
                          onClick={() => hasVariants ? openDetails(product) : addProduct(product)}
                        >
                          {hasVariants ? t('chooseOptions') : remaining > 0 ? t('addToCart') : t('soldOut')}
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <section className="delivery-story" id="delivery">
          <div className="story-heading">
            <h2>{t('storyTitle')}</h2>
            <p>{t('storyText')}</p>
          </div>
          <div className="story-steps">
            {[1, 2, 3, 4].map(number => (
              <div className="story-step" key={number}>
                <h3>{t(`step${number}`)}</h3>
                <p>{t(`step${number}Text`)}</p>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <a className="wordmark" href="/" aria-label="Adinkra & Co. home">ADINKRA<span>&amp;CO.</span></a>
        <p>{t('footer')}</p>
        <a href="/dashboard.html">{t('dashboard')}</a>
      </footer>

      <p className="sr-only" role="status" aria-live="polite">{announcement}</p>

      <dialog
        ref={detailsDialogRef}
        className="product-dialog"
        aria-labelledby="detail-title"
        onClose={() => setSelectedProduct(null)}
        onClick={event => {
          if (event.target === event.currentTarget) detailsDialogRef.current?.close();
        }}
      >
        {selectedProduct && (
          <>
            <div className="dialog-heading">
              <span>{t('productDetails')}</span>
              <button
                type="button"
                className="dialog-close"
                aria-label={t('closeDetails')}
                onClick={() => detailsDialogRef.current?.close()}
              >
                ×
              </button>
            </div>
            <div className="dialog-content">
              <div className="detail-gallery">
                {selectedImage && !galleryFailed ? (
                  <img
                    className="product-art detail-art"
                    src={selectedImage}
                    alt={`${localizedName(selectedProduct)} ${t('photoLabel')} ${galleryIndex + 1}`}
                    onError={() => setGalleryFailed(true)}
                  />
                ) : (
                  <ProductImage product={selectedProduct} className="detail-art" alt={localizedName(selectedProduct)} />
                )}
                {selectedImages.length > 1 && (
                  <div className="gallery-controls">
                    <button
                      type="button"
                      className="gallery-control"
                      aria-label={t('previousPhoto')}
                      onClick={() => {
                        setGalleryIndex(current => (current - 1 + selectedImages.length) % selectedImages.length);
                        setGalleryFailed(false);
                      }}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
                    </button>
                    <span>{galleryIndex + 1} / {selectedImages.length}</span>
                    <button
                      type="button"
                      className="gallery-control"
                      aria-label={t('nextPhoto')}
                      onClick={() => {
                        setGalleryIndex(current => (current + 1) % selectedImages.length);
                        setGalleryFailed(false);
                      }}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
                    </button>
                  </div>
                )}
              </div>
              <div className="detail-copy">
                <p className="product-category">{localizedCategory(selectedProduct.cat)}</p>
                <h2 id="detail-title">{localizedName(selectedProduct)}</h2>
                <p className="detail-shop">{t('soldBy')} {selectedProduct.shopName}</p>
                {selectedProduct.description && <p className="detail-description">{selectedProduct.description}</p>}

                {selectedHasVariants && selectedChoices.sizes.length > 0 && (
                  <>
                    <label htmlFor="detail-size">{t('size')}</label>
                    <select id="detail-size" value={detailSize} onChange={event => changeDetailSize(event.target.value)}>
                      {selectedChoices.sizes.map(size => (
                        <option
                          key={size}
                          value={size}
                          disabled={!selectedChoices.colors.length && getRemainingForSelection(cart, selectedProduct, size, '', catalog?.limits?.orderQuantity) < 1}
                        >
                          {size}
                        </option>
                      ))}
                    </select>
                  </>
                )}
                {selectedHasVariants && selectedChoices.colors.length > 0 && (
                  <>
                    <label htmlFor="detail-color">{t('color')}</label>
                    <select id="detail-color" value={detailColor} onChange={event => changeDetailColor(event.target.value)}>
                      {selectedChoices.colors.map(color => (
                        <option
                          key={color}
                          value={color}
                          disabled={getRemainingForSelection(cart, selectedProduct, detailSize, color, catalog?.limits?.orderQuantity) < 1}
                        >
                          {color}
                        </option>
                      ))}
                    </select>
                  </>
                )}
                <p className="detail-price">{formatPrice(selectedProduct.price, catalog.currency)}</p>
                <p className="detail-stock">
                  {detailRemaining > 0 ? `${detailRemaining} ${t('available')}` : t('soldOut')}
                </p>
                <div className="detail-purchase">
                  <div className="quantity-controls">
                    <button
                      type="button"
                      onClick={() => setDetailQuantity(value => Math.max(1, value - 1))}
                      disabled={detailQuantity <= 1}
                      aria-label={t('removeOne')}
                    >
                      −
                    </button>
                    <output aria-live="polite">{detailQuantity}</output>
                    <button
                      type="button"
                      onClick={() => setDetailQuantity(value => Math.min(detailRemaining, value + 1))}
                      disabled={detailQuantity >= detailRemaining}
                      aria-label={t('addOne')}
                    >
                      +
                    </button>
                  </div>
                  <button
                    type="button"
                    className="button-gold"
                    disabled={detailRemaining < 1 || detailQuantity > detailRemaining}
                    onClick={addDetailToCart}
                  >
                    {t('addToCart')}
                  </button>
                </div>
                {detailMessage && <p className="detail-status" role="status">{detailMessage}</p>}
              </div>
            </div>
          </>
        )}
      </dialog>

      {catalog && (
        <CartDialog
          open={cartOpen}
          onOpenChange={setCartOpen}
          catalog={catalog}
          products={products}
          cart={cart}
          setCart={setCart}
          t={t}
          formatPrice={formatPrice}
          localeName={localizedName}
          localeDeliveryLabel={deliveryLabel}
          persistenceError={cartStorageError}
        />
      )}
    </div>
  );
}
