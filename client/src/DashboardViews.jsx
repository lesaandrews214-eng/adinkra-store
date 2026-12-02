import React, { useCallback, useEffect, useMemo, useState } from 'react';
import MapPicker from './MapPicker.jsx';
import ProductImage from './ProductImage.jsx';

const I = window.I18N;
const finalPayoutStates = new Set(['SUCCESSFUL', 'FAILED', 'EXPIRED', 'CANCELLED']);
const payoutStorageKey = 'dashboard-payout-unknown';
const stockKey = (size, color) => JSON.stringify([size || '', color || '']);

function uniqueOptions(value) {
  const found = new Set();
  return String(value || '').split(',').map(option => option.trim()).filter(option => {
    const key = option.toLocaleLowerCase();
    if (!key || found.has(key)) return false;
    found.add(key);
    return true;
  });
}

function optionCombinations(sizes, colors) {
  const sizeOptions = uniqueOptions(sizes);
  const colorOptions = uniqueOptions(colors);
  return (sizeOptions.length ? sizeOptions : ['']).flatMap(size =>
    (colorOptions.length ? colorOptions : ['']).map(color => ({ size, color }))
  );
}

function Notice({ error, children }) {
  if (!children) return null;
  return <p className={`dash-alert ${error ? 'dash-alert-error' : 'dash-alert-success'}`} role={error ? 'alert' : 'status'}>{children}</p>;
}

function LoadState({ error, onRetry }) {
  if (error) {
    return (
      <div className="dash-empty-state dash-empty-error" role="alert">
        <h2>This section could not be loaded</h2>
        <p>{error}</p>
        <button className="dash-button dash-button-secondary" onClick={onRetry}>Try again</button>
      </div>
    );
  }
  return (
    <div className="dash-skeleton-list" aria-label="Loading">
      <div /><div /><div />
    </div>
  );
}

function SectionActions({ children }) {
  return <div className="dash-section-actions">{children}</div>;
}

function QuietLink({ href, children }) {
  return <a className="dash-button dash-button-secondary" href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

function money(amount, currency) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(Number(amount) || 0);
  } catch {
    return `${currency || ''} ${Number(amount || 0).toFixed(2)}`.trim();
  }
}

function megabytes(bytes) {
  return String(Number((bytes / 1024 / 1024).toFixed(2)));
}

function mapLink(location, mapConfig) {
  if (!location || !Number.isFinite(Number(location.lat)) || !Number.isFinite(Number(location.lon))) return '';
  return mapConfig.viewUrlTemplate
    .replaceAll('{lat}', encodeURIComponent(location.lat))
    .replaceAll('{lon}', encodeURIComponent(location.lon))
    .replaceAll('{zoom}', encodeURIComponent(mapConfig.detailZoom));
}

function ProductEditor({ product, products, currency, limits, api, onCancel, onSaved }) {
  const [values, setValues] = useState(() => ({
    name: product?.name || '',
    sku: product?.sku || '',
    emoji: product?.emoji || '🛍️',
    cat: product?.cat || '',
    price: product?.price ?? '',
    stock: product?.stock ?? 1,
    sizes: (product?.sizes || []).join(', '),
    colors: (product?.colors || []).join(', '),
    tag: product?.tag || '',
    description: product?.description || '',
    active: product?.active !== false
  }));
  const [variantStocks, setVariantStocks] = useState(() => Object.fromEntries(
    (product?.variants || []).map(variant => [
      stockKey(variant.size, variant.color),
      String(variant.stock)
    ])
  ));
  const [photos, setPhotos] = useState([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const sizes = useMemo(() => uniqueOptions(values.sizes), [values.sizes]);
  const colors = useMemo(() => uniqueOptions(values.colors), [values.colors]);
  const combinations = useMemo(() => optionCombinations(values.sizes, values.colors), [values.sizes, values.colors]);
  const categories = [...new Set(products.map(item => item.cat).filter(Boolean))];
  const legacyStock = !sizes.length && !colors.length;

  function change(field, value) {
    setValues(current => ({ ...current, [field]: value }));
  }

  function changeOptions(field, value) {
    const next = { ...values, [field]: value };
    const nextCombinations = optionCombinations(next.sizes, next.colors);
    setVariantStocks(current => {
      const updated = { ...current };
      nextCombinations.forEach((combination, index) => {
        const key = stockKey(combination.size, combination.color);
        if (updated[key] === undefined) {
          updated[key] = !product?.variants?.length && index === 0 ? String(values.stock || 0) : '0';
        }
      });
      return updated;
    });
    setValues(next);
  }

  async function submit(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    let savedProduct;
    try {
      if (sizes.length > limits.productOptions || colors.length > limits.productOptions) {
        throw new Error(`Use no more than ${limits.productOptions} sizes or colors.`);
      }
      if (!legacyStock && combinations.length > limits.productVariants) {
        throw new Error(`Use no more than ${limits.productVariants} size/color combinations.`);
      }
      if (photos.length > limits.productImages) throw new Error(`Choose up to ${limits.productImages} product photos.`);
      const variants = legacyStock ? [] : combinations.map(({ size, color }) => {
        const stock = Number(variantStocks[stockKey(size, color)]);
        if (!Number.isInteger(stock) || stock < 0) throw new Error('Enter whole-number stock for every size/color combination.');
        return { size, color, stock };
      });
      const uploads = await Promise.all(photos.map(file => compressPhoto(file, limits)));
      if (uploads.some(dataUrl => (dataUrl.split(',')[1]?.length || 0) * 0.75 > limits.productImageBytes)) {
        throw new Error(`Each compressed photo must be ${megabytes(limits.productImageBytes)} MB or smaller. Choose a smaller image.`);
      }
      savedProduct = await api(product ? `/products/${encodeURIComponent(product.id)}` : '/products', {
        method: product ? 'PUT' : 'POST',
        body: {
          ...values,
          price: Number(values.price),
          stock: Number(values.stock),
          sizes,
          colors,
          variants,
          active: values.active
        }
      });
      if (uploads.length) {
        try {
          await api(`/products/${encodeURIComponent(savedProduct.id)}/image`, {
            method: 'POST',
            body: { dataUrls: uploads }
          });
        } catch (cause) {
          onSaved(savedProduct, `Product saved, but photos could not be uploaded: ${cause.message} Edit this product to try again.`);
          return;
        }
      }
      onSaved(savedProduct, product ? 'Product updated.' : 'Product added.');
    } catch (cause) {
      setError(cause.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="dash-editor" aria-labelledby="product-editor-title">
      <div className="dash-editor-heading">
        <div>
          <h2 id="product-editor-title">{product ? 'Edit product' : 'Add a product'}</h2>
          <p>Keep the listing details, inventory and availability up to date.</p>
        </div>
        <button className="dash-icon-button" type="button" aria-label="Close product editor" onClick={onCancel}>×</button>
      </div>
      <form className="dash-form" onSubmit={submit}>
        <div className="dash-form-grid">
          <label>
            Product name
            <input maxLength={limits.productName} required value={values.name} onChange={event => change('name', event.target.value)} />
          </label>
          <label>
            SKU <span className="dash-optional">Optional</span>
            <input maxLength={limits.productSku} value={values.sku} onChange={event => change('sku', event.target.value)} />
          </label>
          <label>
            Category
            <input list="dashboard-categories" maxLength={limits.productCategory} value={values.cat} onChange={event => change('cat', event.target.value)} />
            <datalist id="dashboard-categories">{categories.map(category => <option value={category} key={category} />)}</datalist>
          </label>
          <label>
            Price
            <span className="dash-input-with-prefix"><span>{currency}</span><input type="number" min="0.01" step="0.01" required value={values.price} onChange={event => change('price', event.target.value)} /></span>
          </label>
          {legacyStock && (
            <label>
              Stock
              <input type="number" min="0" step="1" required value={values.stock} onChange={event => change('stock', event.target.value)} />
            </label>
          )}
          <label>
            Sizes <span className="dash-optional">Comma-separated</span>
            <input maxLength={limits.productOptionsInput} placeholder="S, M, L" value={values.sizes} onChange={event => changeOptions('sizes', event.target.value)} />
          </label>
          <label>
            Colors <span className="dash-optional">Comma-separated</span>
            <input maxLength={limits.productOptionsInput} placeholder="Black, Blue" value={values.colors} onChange={event => changeOptions('colors', event.target.value)} />
          </label>
          <label>
            Badge <span className="dash-optional">Optional</span>
            <input maxLength={limits.productTag} placeholder="New, Best seller" value={values.tag} onChange={event => change('tag', event.target.value)} />
          </label>
          <label>
            Product photos
            <input type="file" accept="image/png,image/jpeg,image/webp" multiple onChange={event => setPhotos([...event.target.files])} />
            <small className="dash-help">Up to {limits.productImages} PNG, JPG or WebP photos. Selecting photos replaces current photos.</small>
          </label>
          <label>
            Emoji fallback
            <input maxLength={limits.productEmoji} value={values.emoji} onChange={event => change('emoji', event.target.value)} />
            <small className="dash-help">Shown when a product has no photo.</small>
          </label>
        </div>
        <label>
          Short description
          <textarea maxLength={limits.productDescription} rows={3} value={values.description} onChange={event => change('description', event.target.value)} />
        </label>
        {!legacyStock && (
          <div className="dash-variant-editor">
            <div className="dash-subsection-heading"><h3>Stock by size and color</h3><span>{combinations.length} combinations</span></div>
            <p className="dash-help">Each combination has separate stock; all combinations use this product price.</p>
            {combinations.length > limits.productVariants ? (
              <p className="dash-alert dash-alert-error" role="alert">Use no more than {limits.productVariants} size/color combinations.</p>
            ) : (
              <div className="dash-variant-list">
                {combinations.map(({ size, color }, index) => {
                  const key = stockKey(size, color);
                  const label = [size && `Size ${size}`, color && `Color ${color}`].filter(Boolean).join(' · ') || `Option ${index + 1}`;
                  return (
                    <label className="dash-variant-row" key={key}>
                      <span>{label}</span>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        required
                        aria-label={`Stock for ${label}`}
                        value={variantStocks[key] ?? '0'}
                        onChange={event => setVariantStocks(current => ({ ...current, [key]: event.target.value }))}
                      />
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <label className="dash-checkbox">
          <input type="checkbox" checked={values.active} onChange={event => change('active', event.target.checked)} />
          Show in the shop
        </label>
        <Notice error>{error}</Notice>
        <div className="dash-form-actions">
          <button className="dash-button dash-button-primary" type="submit" disabled={saving}>
            {saving ? 'Saving…' : product ? 'Save changes' : 'Add product'}
          </button>
          <button className="dash-button dash-button-secondary" type="button" onClick={onCancel} disabled={saving}>Cancel</button>
        </div>
      </form>
    </section>
  );
}

function compressPhoto(file, limits) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const objectUrl = URL.createObjectURL(file);
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const scale = Math.min(1, limits.productImageDimension / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      const context = canvas.getContext('2d');
      if (!context) {
        reject(new Error('Could not prepare that photo. Try a different image.'));
        return;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      try {
        resolve(canvas.toDataURL('image/jpeg', limits.productImageJpegQuality));
      } catch {
        reject(new Error('Could not prepare that photo. Try a different image.'));
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not read that photo.'));
    };
    image.src = objectUrl;
  });
}

function ProductRow({ product, currency, api, onEdit, onChanged, setNotice }) {
  const [stock, setStock] = useState(String(product.stock ?? 0));
  const [saving, setSaving] = useState(false);
  const hasVariants = Array.isArray(product.variants) && product.variants.length > 0;
  useEffect(() => setStock(String(product.stock ?? 0)), [product.stock]);

  async function updateStock(event) {
    event.preventDefault();
    setSaving(true);
    setNotice('');
    try {
      await api(`/products/${encodeURIComponent(product.id)}`, { method: 'PUT', body: { stock: Number(stock) } });
      setNotice('Stock updated.');
      await onChanged();
    } catch (cause) {
      setNotice(cause.message, true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <article className="dash-product-row">
      <ProductImage product={product} className="dash-product-image" alt="" />
      <div className="dash-product-info">
        <div className="dash-product-name-line">
          <h3>{product.name}</h3>
          <span className={`dash-status ${product.active ? 'is-active' : 'is-muted'}`}>{product.active ? 'Visible' : 'Hidden'}</span>
        </div>
        <p>{product.cat} · {money(product.price, currency)}{product.sku ? ` · SKU ${product.sku}` : ''}</p>
        {(product.sizes?.length > 0 || product.colors?.length > 0) && (
          <small>{[product.sizes?.length && `${product.sizes.length} sizes`, product.colors?.length && `${product.colors.length} colors`].filter(Boolean).join(' · ')}</small>
        )}
      </div>
      <form className="dash-stock-form" onSubmit={updateStock}>
        <label>
          <span>Stock</span>
          {hasVariants ? (
            <strong>{product.stock} total <small>{product.variants.length} combinations</small></strong>
          ) : (
            <span className="dash-stock-input">
              <input aria-label={`Stock for ${product.name}`} type="number" min="0" step="1" required value={stock} onChange={event => setStock(event.target.value)} />
              {stock !== String(product.stock ?? 0) && <button className="dash-button dash-button-small" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>}
            </span>
          )}
        </label>
      </form>
      <div className="dash-product-actions">
        <button className="dash-button dash-button-secondary" onClick={() => onEdit(product)}>Edit</button>
        <button
          className="dash-button dash-button-secondary"
          onClick={async () => {
            setNotice('');
            try {
              await api(`/products/${encodeURIComponent(product.id)}`, { method: 'PUT', body: { active: !product.active } });
              setNotice(product.active ? 'Product hidden from the shop.' : 'Product is visible in the shop.');
              await onChanged();
            } catch (cause) { setNotice(cause.message, true); }
          }}
        >{product.active ? 'Hide' : 'Show'}</button>
        <button
          className="dash-button dash-button-danger"
          onClick={async () => {
            if (!window.confirm(`Delete “${product.name}”? This cannot be undone.`)) return;
            setNotice('');
            try {
              await api(`/products/${encodeURIComponent(product.id)}`, { method: 'DELETE' });
              setNotice('Product deleted.');
              await onChanged();
            } catch (cause) { setNotice(cause.message, true); }
          }}
        >Delete</button>
      </div>
    </article>
  );
}

function BulkImport({ api, limits, onComplete, setNotice }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function downloadTemplate(event) {
    event.preventDefault();
    const blob = new Blob(
      ['id,sku,name,category,description,price,stock,sizes,colors,badge,active,emoji,size,color,variantStock'],
      { type: 'text/csv;charset=utf-8' }
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'product-updates-template.csv';
    link.click();
    URL.revokeObjectURL(url);
  }

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = form.elements.file.files[0];
    if (!file) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (file.size > limits.productImportBytes) {
        throw new Error(`Upload files must be ${megabytes(limits.productImportBytes)} MB or smaller.`);
      }
      const body = new FormData();
      body.append('file', file);
      const result = await api('/products/import', { method: 'POST', body });
      setNotice(`Updated ${result.updated} products.`);
      form.reset();
      await onComplete();
    } catch (cause) {
      setError(cause.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="dash-collapsible">
      <summary><span>Bulk update products</span><small>Import a CSV or XLSX file</small></summary>
      <form className="dash-collapsible-content" onSubmit={submit}>
        <p>Update existing products only. Match rows by product ID or SKU; blank fields stay unchanged and existing photos are preserved. For variant stock, use one row per size/color with the <code>variantStock</code> column.</p>
        <a className="dash-inline-link" href="#" onClick={downloadTemplate}>Download CSV template</a>
        <label>
          CSV or XLSX file
          <input name="file" type="file" accept=".csv,.xlsx" required />
          <small className="dash-help">Up to {limits.productImportRows.toLocaleString()} rows and {megabytes(limits.productImportBytes)} MB.</small>
        </label>
        <Notice error>{error}</Notice>
        <button className="dash-button dash-button-secondary" type="submit" disabled={busy}>{busy ? 'Uploading…' : 'Upload updates'}</button>
      </form>
    </details>
  );
}

export function ProductsPage({ api, profile }) {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(undefined);
  const [editorId, setEditorId] = useState(0);
  const [previewId, setPreviewId] = useState('');
  const [notice, setNotice] = useState('');
  const [noticeError, setNoticeError] = useState(false);
  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try { setProducts(await api('/products')); }
    catch (cause) { setLoadError(cause.message); }
    finally { setLoading(false); }
  }, [api]);
  useEffect(() => { refresh(); }, [refresh]);

  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return products.filter(product => !term || [product.name, product.cat, product.sku].filter(Boolean).join(' ').toLocaleLowerCase().includes(term));
  }, [products, query]);
  function setMessage(message, isError = false) {
    setPreviewId('');
    setNotice(message);
    setNoticeError(isError);
  }

  async function saved(product, message) {
    if (message.startsWith('Product saved, but photos')) setEditing(product);
    else setEditing(undefined);
    setMessage(message, message.startsWith('Product saved, but photos'));
    setPreviewId(product.active ? product.id : '');
    await refresh();
  }

  const shopUrl = profile.shopId
    ? new URL(`/?shop=${encodeURIComponent(profile.shopId)}`, window.location.origin).href
    : '';
  async function copyShopLink() {
    try {
      await navigator.clipboard.writeText(shopUrl);
      setMessage('Shop link copied.');
    } catch {
      setMessage('Copy is unavailable here. Select the shop link and copy it manually.', true);
    }
  }

  return (
    <div className="dash-stack">
      {profile.shopId && (
        <section className="dash-share-panel">
          <div><h2>Share your shop</h2><p>One link opens your shelf in the shared storefront.</p></div>
          <div className="dash-share-controls">
            <label className="sr-only" htmlFor="shop-link">Shop link</label>
            <input id="shop-link" readOnly value={shopUrl} onFocus={event => event.target.select()} />
            <button className="dash-button dash-button-secondary" onClick={copyShopLink}>Copy link</button>
          </div>
        </section>
      )}
      <div className="dash-toolbar">
        <div className="dash-toolbar-copy"><strong>{products.length} products</strong><span>Manage product visibility and inventory.</span></div>
        <SectionActions>
          <QuietLink href="/">Preview shop</QuietLink>
          <button className="dash-button dash-button-primary" onClick={() => { setEditing(null); setEditorId(value => value + 1); setMessage(''); }}>
            Add product
          </button>
        </SectionActions>
      </div>
      {notice && <Notice error={noticeError}>{notice}</Notice>}
      {previewId && (
        <a className="dash-button dash-button-secondary dash-preview-link" href={`/?preview=${encodeURIComponent(previewId)}`} target="_blank" rel="noopener noreferrer">
          Preview in shop
        </a>
      )}
      {editing !== undefined && (
        <ProductEditor
          key={`${editing?.id || 'new'}-${editorId}`}
          product={editing}
          products={products}
          currency={profile.currency}
          limits={profile.limits}
          api={api}
          onCancel={() => setEditing(undefined)}
          onSaved={saved}
        />
      )}
      <BulkImport api={api} limits={profile.limits} onComplete={refresh} setNotice={setMessage} />
      <div className="dash-list-heading">
        <div><h2>Catalog</h2><p>{loading ? 'Loading products…' : `${visible.length} of ${products.length} products`}</p></div>
        <label className="dash-search">
          <span className="sr-only">Search products by name, category or SKU</span>
          <input type="search" placeholder="Search products" value={query} onChange={event => setQuery(event.target.value)} />
        </label>
      </div>
      {loading || loadError ? (
        <LoadState error={loadError} onRetry={refresh} />
      ) : visible.length ? (
        <div className="dash-product-list">
          {visible.map(product => (
            <ProductRow
              key={product.id}
              product={product}
              currency={profile.currency}
              api={api}
              onEdit={item => { setEditing(item); setEditorId(value => value + 1); setMessage(''); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
              onChanged={refresh}
              setNotice={setMessage}
            />
          ))}
        </div>
      ) : products.length ? (
        <div className="dash-empty-state"><h2>No matching products</h2><p>Try a different product name, category or SKU.</p></div>
      ) : (
        <div className="dash-empty-state"><h2>Your catalog is ready for its first product</h2><p>Add a listing to start managing stock and showing items in your shop.</p><button className="dash-button dash-button-primary" onClick={() => { setEditing(null); setEditorId(value => value + 1); }}>Add your first product</button></div>
      )}
    </div>
  );
}

export function OrdersPage({ api, profile }) {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [savingId, setSavingId] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try { setOrders(await api('/orders')); }
    catch (cause) { setError(cause.message); }
    finally { setLoading(false); }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  async function updateStage(order, fulfil) {
    setSavingId(order.id);
    setNotice('');
    try {
      await api(`/orders/${encodeURIComponent(order.id)}`, { method: 'PUT', body: { fulfil } });
      setNotice(`Order ${order.short} updated.`);
      await load();
    } catch (cause) {
      setError(cause.message);
    } finally {
      setSavingId('');
    }
  }

  if (loading || error) return <LoadState error={error} onRetry={load} />;
  return (
    <div className="dash-stack">
      <div className="dash-list-heading">
        <div><h2>Paid orders</h2><p>Showing the latest {orders.length} paid orders.</p></div>
        <button className="dash-button dash-button-secondary" onClick={load}>Refresh</button>
      </div>
      {notice && <Notice>{notice}</Notice>}
      {orders.length ? (
        <div className="dash-order-list">
          {orders.map(order => {
            const location = order.fulfillment === 'pickup' ? order.pickupLocation : order.customer.location;
            const address = order.fulfillment === 'pickup' ? order.pickupLocation?.address : order.customer.address;
            const mapUrl = mapLink(location, profile.map);
            return (
              <article className="dash-order" key={order.id}>
                <div className="dash-order-header">
                  <div><span className="dash-eyebrow">{order.fulfillment === 'pickup' ? 'Pickup order' : 'Delivery order'}</span><h3>Order {order.short}</h3></div>
                  <label className="dash-stage-select">
                    <span className="sr-only">Fulfillment status for order {order.short}</span>
                    <select value={order.fulfil} disabled={savingId === order.id} onChange={event => updateStage(order, event.target.value)}>
                      {order.stages.map(stage => <option key={stage} value={stage}>{stage}</option>)}
                    </select>
                    {savingId === order.id && <small>Saving…</small>}
                  </label>
                </div>
                <div className="dash-order-detail-grid">
                  <div>
                    <span className="dash-detail-label">Customer</span>
                    <strong>{order.customer.name}</strong>
                    <a href={`tel:${order.customer.phone}`}>{order.customer.phone}</a>
                  </div>
                  <div>
                    <span className="dash-detail-label">{order.fulfillment === 'pickup' ? 'Pickup at' : 'Delivery address'}</span>
                    <strong>{address || 'Address not provided'}</strong>
                    {mapUrl && <a href={mapUrl} target="_blank" rel="noopener noreferrer">View map</a>}
                  </div>
                  <div>
                    <span className="dash-detail-label">Paid</span>
                    <strong>{money(order.total, profile.currency)}</strong>
                    <small>{new Date(order.at).toLocaleString()}</small>
                  </div>
                </div>
                <div className="dash-order-lines">
                  <span className="dash-detail-label">Items</span>
                  <ul>
                    {order.lines.map((line, index) => (
                      <li key={`${line.id || line.name}-${index}`}>
                        <span>{line.qty} × {line.name}{line.size || line.color ? ` — ${[line.size && `Size ${line.size}`, line.color && `Color ${line.color}`].filter(Boolean).join(' · ')}` : ''}</span>
                        <strong>{money(Number(line.price || 0) * Number(line.qty || 0), profile.currency)}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="dash-empty-state"><h2>No paid orders yet</h2><p>Paid orders will appear here with their delivery or pickup details.</p></div>
      )}
    </div>
  );
}

export function PickupPage({ api, profile }) {
  const [saved, setSaved] = useState(null);
  const [address, setAddress] = useState('');
  const [location, setLocation] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await api('/pickup-location');
      setSaved(result);
      setAddress(result?.address || '');
      setLocation(result ? { lat: Number(result.lat), lon: Number(result.lon) } : null);
    } catch (cause) { setError(cause.message); }
    finally { setLoading(false); }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    if (!location) {
      setError('Choose the pickup position on the map before saving.');
      setSaving(false);
      return;
    }
    try {
      const result = await api('/pickup-location', { method: 'PUT', body: { address, lat: location.lat, lon: location.lon } });
      setSaved(result);
      setAddress(result.address);
      setLocation({ lat: Number(result.lat), lon: Number(result.lon) });
      setNotice('Pickup location saved and visible to customers.');
    } catch (cause) { setError(cause.message); }
    finally { setSaving(false); }
  }

  async function remove() {
    if (!window.confirm('Remove the public pickup location? Customers will no longer be able to choose pickup.')) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await api('/pickup-location', { method: 'DELETE' });
      setSaved(null);
      setLocation(null);
      setAddress('');
      setNotice('Pickup location removed.');
    } catch (cause) { setError(cause.message); }
    finally { setSaving(false); }
  }

  if (loading || error && !saved) return <LoadState error={error} onRetry={load} />;
  return (
    <div className="dash-stack">
      <Notice>{notice}</Notice>
      <form className="dash-editor dash-pickup-form" onSubmit={save}>
        <div className="dash-editor-heading">
          <div><h2>Public pickup address</h2><p>Customers see this when they choose pickup. Set the exact address and confirm its position on the map.</p></div>
        </div>
        <label>
          Address customers should visit
          <input maxLength={profile.limits.pickupAddress} required value={address} onChange={event => setAddress(event.target.value)} placeholder="Shop name, street, community" />
        </label>
        <MapPicker
          location={location}
          onChange={setLocation}
          label="Pickup location map"
          mapConfig={profile.map}
          t={(key, variables) => ({
            findPlace: 'Find the pickup area',
            mapPrivacy: 'The map uses OpenStreetMap. Search only for a community or landmark; your query is sent there. Do not enter a house number, name, or phone. Add the exact public pickup address above.',
            pinSelected: 'Pickup pin selected.',
            pinPrompt: 'Click the map to place the pickup pin.'
          })[key] || I.t(key, variables)}
        />
        <Notice error>{error}</Notice>
        <div className="dash-form-actions">
          <button className="dash-button dash-button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save pickup location'}</button>
          {saved && <button className="dash-button dash-button-danger" type="button" onClick={remove} disabled={saving}>{saving ? 'Working…' : 'Remove location'}</button>}
        </div>
      </form>
    </div>
  );
}

export function AccountPage({ api, profile, onProfileChange }) {
  const [partners, setPartners] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [ledger, setLedger] = useState(null);
  const [ledgerLoading, setLedgerLoading] = useState(true);
  const [ledgerError, setLedgerError] = useState('');
  const [settlementBusy, setSettlementBusy] = useState(false);
  const [settlementError, setSettlementError] = useState('');
  const [settlementNotice, setSettlementNotice] = useState('');
  const [checkingPayout, setCheckingPayout] = useState('');
  const [paypartnerCode, setPaypartnerCode] = useState(profile.account?.paypartnerCode || '');
  const [accountNo, setAccountNo] = useState('');
  const [accountName, setAccountName] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await api('/partners');
      setPartners(result);
      setPaypartnerCode(current => current || profile.account?.paypartnerCode || result[0]?.paypartnerCode || '');
    } catch (cause) { setError(cause.message); }
    finally { setLoading(false); }
  }, [api, profile.account?.paypartnerCode]);
  const loadLedger = useCallback(async () => {
    setLedgerLoading(true);
    setLedgerError('');
    try { setLedger(await api('/ledger')); }
    catch (cause) { setLedgerError(cause.message); }
    finally { setLedgerLoading(false); }
  }, [api]);
  useEffect(() => { load(); loadLedger(); }, [load, loadLedger]);
  const partner = partners.find(item => item.paypartnerCode === paypartnerCode);
  const activeTransfer = ledger?.transfers.some(transfer => !finalPayoutStates.has(transfer.status));

  async function submit(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const account = await api('/account', {
        method: 'PUT',
        body: { paypartnerCode, accountNo: accountNo.replace(/\s/g, ''), accountName: partner?.transType === 'BANK' ? accountName : undefined }
      });
      onProfileChange(current => ({ ...current, account }));
      setAccountNo('');
      setAccountName('');
      setNotice('Eganow wallet details saved.');
    } catch (cause) { setError(cause.message); }
    finally { setSaving(false); }
  }

  async function requestSettlement() {
    setSettlementBusy(true);
    setSettlementError('');
    setSettlementNotice('');
    try {
      const result = await api('/payout', { method: 'POST', body: {} });
      setSettlementNotice(`Eganow settlement ${result.status || 'submitted'}${result.payoutId ? ` · Reference ${result.payoutId}` : ''}.`);
      await loadLedger();
    } catch (cause) { setSettlementError(cause.message); }
    finally { setSettlementBusy(false); }
  }

  async function checkSettlement(payoutId) {
    setCheckingPayout(payoutId);
    setSettlementError('');
    try {
      const result = await api(`/payout/${encodeURIComponent(payoutId)}`);
      setSettlementNotice(`Eganow settlement ${result.status}.${result.reason ? ` ${result.reason}` : ''}`);
      await loadLedger();
    } catch (cause) { setSettlementError(cause.message); }
    finally { setCheckingPayout(''); }
  }

  function exportLedger() {
    if (!ledger) return;
    const csvCell = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const rows = [
      ['Type', 'Date', 'Reference', 'Status', 'Gross sales', 'Platform fee', 'Net earnings', 'Paid out', 'Pending payout', 'Available'],
      ...ledger.entries.map(entry => [
        'Sale', new Date(entry.at).toISOString(), entry.orderId, entry.paymentStatus,
        entry.gross, entry.platformFee, entry.net, entry.paidOut, entry.reserved, entry.available
      ]),
      ...ledger.transfers.map(transfer => [
        'Settlement', new Date(transfer.at).toISOString(), transfer.id, transfer.status,
        '', '', '', transfer.status === 'SUCCESSFUL' ? transfer.amount : 0,
        finalPayoutStates.has(transfer.status) ? 0 : transfer.amount, ''
      ])
    ];
    const blob = new Blob([rows.map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${String(ledger.shop || 'shop').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-settlement-ledger.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  if (loading || error && !partners.length) return <LoadState error={error} onRetry={load} />;
  return (
    <div className="dash-stack">
      {profile.account ? (
        <section className="dash-account-summary">
          <span className="dash-account-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 7h18v13H3zM3 7l2-4h14l2 4M16 13h2" /></svg></span>
          <div><span className="dash-detail-label">Current payout account</span><strong>{profile.account.accountName}</strong><p>{profile.account.paypartnerCode} · {profile.account.accountNo}</p></div>
          <span className="dash-status is-active">On file</span>
        </section>
      ) : (
        <div className="dash-empty-state dash-inline-empty"><h2>No payout account on file</h2><p>Add the account that should receive transfers through Eganow.</p></div>
      )}
      <section className="dash-editor">
        <div className="dash-editor-heading"><div><h2>{profile.account ? 'Update payout account' : 'Add payout account'}</h2><p>Mobile Money names are verified. Bank names must match the account record.</p></div></div>
        {error && <Notice error>{error}</Notice>}
        {notice && <Notice>{notice}</Notice>}
        <form className="dash-form dash-account-form" onSubmit={submit}>
          <label>
            Eganow network or bank
            <select required value={paypartnerCode} onChange={event => { setPaypartnerCode(event.target.value); setAccountName(''); }}>
              {partners.map(item => <option key={item.paypartnerCode} value={item.paypartnerCode}>{item.paypartnerCode} · {item.transType === 'MOMO' ? 'Mobile Money' : 'Bank'}</option>)}
            </select>
          </label>
          <label>
            Wallet or account number
            <input required inputMode="numeric" autoComplete="off" value={accountNo} onChange={event => setAccountNo(event.target.value)} />
          </label>
          {partner?.transType === 'BANK' && (
            <label>
              Account name
              <input required value={accountName} onChange={event => setAccountName(event.target.value)} />
            </label>
          )}
          <Notice error>{error}</Notice>
          <div className="dash-form-actions">
            <button className="dash-button dash-button-primary" type="submit" disabled={saving || !partners.length}>{saving ? 'Verifying…' : 'Save wallet details'}</button>
          </div>
        </form>
      </section>
      <section className="dash-editor">
        <div className="dash-editor-heading">
          <div><h2>Shop settlement ledger</h2><p>Sales are recorded after successful payment. Platform fees are fixed to the order’s original rate.</p></div>
          <div className="dash-ledger-actions">
            <button className="dash-button dash-button-secondary" type="button" onClick={exportLedger} disabled={!ledger}>Download CSV</button>
            <button className="dash-button dash-button-secondary" type="button" onClick={loadLedger} disabled={ledgerLoading}>{ledgerLoading ? 'Refreshing…' : 'Refresh ledger'}</button>
          </div>
        </div>
        <Notice error>{ledgerError || settlementError}</Notice>
        {settlementNotice && <Notice>{settlementNotice}</Notice>}
        {ledgerLoading && !ledger ? <LoadState /> : ledger && (
          <>
            <div className="dash-ledger-summary">
              {[
                ['Gross sales', ledger.summary.grossSales],
                ['Platform fees', ledger.summary.platformFees],
                ['Shop earnings', ledger.summary.netEarnings],
                ['Paid out', ledger.summary.paidOut],
                ['Pending payout', ledger.summary.pendingPayouts],
                ['Available to settle', ledger.summary.available]
              ].map(([label, amount]) => (
                <article className="dash-ledger-metric" key={label}>
                  <span>{label}</span>
                  <strong>{money(amount, ledger.currency)}</strong>
                </article>
              ))}
            </div>
            {(ledger.summary.pendingCollections > 0 || ledger.summary.failedPayouts > 0) && (
              <p className="dash-help dash-ledger-note">
                {ledger.summary.pendingCollections > 0 && `${money(ledger.summary.pendingCollections, ledger.currency)} in customer payments is still pending confirmation. `}
                {ledger.summary.failedPayouts > 0 && `${money(ledger.summary.failedPayouts, ledger.currency)} in failed settlements remains unpaid and available for a new request.`}
              </p>
            )}
            <div className="dash-ledger-settlement">
              <div><strong>Request settlement</strong><p>Transfer your available balance to the payout account above. An unconfirmed transfer is reserved until its status is checked.</p></div>
              <button className="dash-button dash-button-primary" type="button" onClick={requestSettlement} disabled={settlementBusy || !profile.account || activeTransfer || ledger.summary.available <= 0}>
                {settlementBusy ? 'Requesting…' : `Settle ${money(ledger.summary.available, ledger.currency)}`}
              </button>
            </div>
            <div className="dash-ledger-table-wrap">
              <table className="dash-ledger-table">
                <thead><tr><th>Sale</th><th>Payment</th><th>Gross</th><th>Fee</th><th>Net</th><th>Paid out</th><th>Available</th><th>Settlement</th></tr></thead>
                <tbody>
                  {ledger.entries.map(entry => (
                    <tr key={entry.orderId}>
                      <td><strong>{entry.short}</strong><small>{new Date(entry.at).toLocaleString()}</small></td>
                      <td>{entry.paymentStatus}</td>
                      <td>{money(entry.gross, ledger.currency)}</td>
                      <td>{money(entry.platformFee, ledger.currency)}</td>
                      <td>{money(entry.net, ledger.currency)}</td>
                      <td>{money(entry.paidOut, ledger.currency)}</td>
                      <td>{money(entry.available, ledger.currency)}</td>
                      <td>{entry.payouts.length ? entry.payouts.map(payout => `${payout.status} · ${money(payout.amount, ledger.currency)}`).join('; ') : entry.paymentStatus === 'SUCCESSFUL' ? 'Not settled' : '—'}</td>
                    </tr>
                  ))}
                  {!ledger.entries.length && <tr><td colSpan="8">No sales recorded yet.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="dash-ledger-transfers">
              <h3>Settlement history</h3>
              {ledger.transfers.length ? ledger.transfers.map(transfer => (
                <article className="dash-ledger-transfer" key={transfer.id}>
                  <div><strong>{money(transfer.amount, ledger.currency)}</strong><small>{new Date(transfer.at).toLocaleString()} · {transfer.orderIds.length} order{transfer.orderIds.length === 1 ? '' : 's'}</small></div>
                  <span className={`dash-status ${transfer.status === 'SUCCESSFUL' ? 'is-active' : transfer.status === 'FAILED' ? 'is-error' : 'is-pending'}`}>{transfer.status}</span>
                  <small>{transfer.reference || transfer.id}</small>
                  {!finalPayoutStates.has(transfer.status) && ['COLLECTION_TO_PAYOUT', 'INTERNAL_TRANSFER'].includes(transfer.stage) ? (
                    <small>Collection-to-internal-transfer is awaiting confirmation. The amount stays reserved; verify this step with Eganow before retrying.</small>
                  ) : !finalPayoutStates.has(transfer.status) && (
                    <button className="dash-button dash-button-secondary" type="button" onClick={() => checkSettlement(transfer.id)} disabled={checkingPayout === transfer.id}>
                      {checkingPayout === transfer.id ? 'Checking…' : 'Check status'}
                    </button>
                  )}
                  {transfer.stage === 'PAYOUT' && !finalPayoutStates.has(transfer.status) && <small>Internal transfer complete · payout pending</small>}
                </article>
              )) : <p className="dash-help">No settlement transfers yet.</p>}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

export function ShopsPage({ api, profile }) {
  const [shops, setShops] = useState([]);
  const [partners, setPartners] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [partnerError, setPartnerError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [addingAccount, setAddingAccount] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [account, setAccount] = useState({ paypartnerCode: '', accountNo: '', accountName: '' });
  const [demo, setDemo] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try { setShops(await api('/shops')); }
    catch (cause) { setLoadError(cause.message); }
    finally { setLoading(false); }
  }, [api]);
  useEffect(() => {
    load();
    api('/partners').then(result => {
      setPartners(result);
      setAccount(current => ({ ...current, paypartnerCode: current.paypartnerCode || result[0]?.paypartnerCode || '' }));
    }).catch(cause => setPartnerError(cause.message));
  }, [api, load]);
  const selectedPartner = partners.find(item => item.paypartnerCode === account.paypartnerCode);

  async function submit(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await api('/shops', {
        method: 'POST',
        body: {
          name,
          email,
          phone,
          password,
          demo,
          account: addingAccount ? {
            paypartnerCode: account.paypartnerCode,
            accountNo: account.accountNo.replace(/\s/g, ''),
            accountName: selectedPartner?.transType === 'BANK' ? account.accountName : undefined
          } : null
        }
      });
      setName('');
      setEmail('');
      setPhone('');
      setPassword('');
      setDemo(false);
      setAddingAccount(false);
      setAccount(current => ({ ...current, accountNo: '', accountName: '' }));
      setNotice('Shop created. Share the owner sign-in details securely.');
      await load();
    } catch (cause) { setError(cause.message); }
    finally { setSaving(false); }
  }

  return (
    <div className="dash-stack">
      <section className="dash-editor">
        <div className="dash-editor-heading"><div><h2>Create a shop</h2><p>Each owner receives a separate sign-in and only manages their own shop.</p></div></div>
        {notice && <Notice>{notice}</Notice>}
        {error && <Notice error>{error}</Notice>}
        <form className="dash-form" onSubmit={submit}>
          <div className="dash-form-grid">
            <label>Shop name<input maxLength={profile.limits.shopName} required value={name} onChange={event => setName(event.target.value)} /></label>
            <label>Owner email<input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} /></label>
            <label>Owner phone <span className="dash-optional">Optional</span><input type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={event => setPhone(event.target.value)} placeholder="024 000 0000" /><small className="dash-help">Used for paid-order TextBee SMS alerts.</small></label>
            <label>Temporary password<input type="password" autoComplete="new-password" minLength={8} required value={password} onChange={event => setPassword(event.target.value)} /><small className="dash-help">At least 8 characters. Send it to the owner privately.</small></label>
          </div>
          <label className="dash-checkbox"><input type="checkbox" checked={addingAccount} onChange={event => setAddingAccount(event.target.checked)} />Add an Eganow payout account now</label>
          {addingAccount && (
            <div className="dash-form-grid dash-nested-form">
              {partnerError && <Notice error>{`Eganow networks could not be loaded: ${partnerError}. Create the shop without a wallet, then add it later.`}</Notice>}
              <label>
                Eganow network or bank
                <select required value={account.paypartnerCode} onChange={event => setAccount(current => ({ ...current, paypartnerCode: event.target.value, accountName: '' }))}>
                  {partners.map(item => <option key={item.paypartnerCode} value={item.paypartnerCode}>{item.paypartnerCode} · {item.transType === 'MOMO' ? 'Mobile Money' : 'Bank'}</option>)}
                </select>
              </label>
              <label>Wallet or account number<input required inputMode="numeric" value={account.accountNo} onChange={event => setAccount(current => ({ ...current, accountNo: event.target.value }))} /></label>
              {selectedPartner?.transType === 'BANK' && <label>Bank account name<input required value={account.accountName} onChange={event => setAccount(current => ({ ...current, accountName: event.target.value }))} /></label>}
              <p className="dash-help">Mobile Money numbers are checked automatically. Owners can also add or update this later.</p>
            </div>
          )}
          <label className="dash-checkbox"><input type="checkbox" checked={demo} onChange={event => setDemo(event.target.checked)} />Assign the starter demo products to this shop</label>
          <p className="dash-help">Optional. This moves the existing demo inventory to the new shop.</p>
          <div className="dash-form-actions"><button className="dash-button dash-button-primary" type="submit" disabled={saving}>{saving ? 'Creating…' : 'Create shop'}</button></div>
        </form>
      </section>
      <section className="dash-list-section">
        <div className="dash-list-heading"><div><h2>Shops on the platform</h2><p>{loading ? 'Loading shops…' : `${shops.length} shops`}</p></div><button className="dash-button dash-button-secondary" onClick={load}>Refresh</button></div>
        {loading || loadError ? <LoadState error={loadError} onRetry={load} /> : shops.length ? (
          <div className="dash-shop-list">
            {shops.map(shop => (
              <article className="dash-shop-row" key={shop.id}>
                <span className="dash-shop-avatar" aria-hidden="true">{shop.name.trim().slice(0, 1).toUpperCase()}</span>
                <div><h3>{shop.name}</h3><p>{shop.email}</p>{shop.phone && <p>SMS: {shop.phone}</p>}</div>
                <div className="dash-shop-account">
                  <span className="dash-detail-label">Eganow account</span>
                  <strong>{shop.account ? `${shop.account.accountName} · ${shop.account.accountNo}` : 'Not set'}</strong>
                  <span className="dash-detail-label">Available · {money(shop.settlement?.available, profile.currency)}</span>
                  <small className="dash-help">Earned {money(shop.settlement?.netEarnings, profile.currency)} · Paid out {money(shop.settlement?.paidOut, profile.currency)}</small>
                </div>
              </article>
            ))}
          </div>
        ) : <div className="dash-empty-state"><h2>No shops yet</h2><p>Create the first shop above. Its owner can then sign in and add products.</p></div>}
      </section>
    </div>
  );
}

export function DeliverySettingsPage({ api, profile, sessionToken }) {
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await api('/settings');
      setSettings({
        rows: Object.entries(result.delivery).map(([key, value]) => ({ key, ...value })),
        freeOver: String(result.freeOver)
      });
    } catch (cause) { setError(cause.message); }
    finally { setLoading(false); }
  }, [api]);
  useEffect(() => { load(); }, [load]);

  function updateRow(index, key, value) {
    setSettings(current => ({ ...current, rows: current.rows.map((row, i) => i === index ? { ...row, [key]: value } : row) }));
  }

  function addDelivery() {
    let index = 1;
    let key = `option${index}`;
    while (settings.rows.some(row => row.key === key)) key = `option${++index}`;
    setSettings(current => ({ ...current, rows: [...current.rows, { key, label: '', fee: '0', note: '' }] }));
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const delivery = Object.fromEntries(settings.rows.map(row => [
        row.key,
        { label: row.label, fee: Number(row.fee), note: row.note }
      ]));
      await api('/settings', { method: 'PUT', body: { delivery, freeOver: Number(settings.freeOver) } });
      setNotice('Delivery settings saved.');
    } catch (cause) { setError(cause.message); }
    finally { setSaving(false); }
  }

  if (loading || error && !settings) return <LoadState error={error} onRetry={load} />;
  return (
    <div className="dash-stack">
      <section className="dash-editor">
        <div className="dash-editor-heading"><div><h2>Delivery options</h2><p>Set the names, fees and notes shown to customers during checkout.</p></div><button className="dash-button dash-button-secondary" type="button" onClick={addDelivery}>Add option</button></div>
        <Notice error>{error}</Notice>
        {notice && <Notice>{notice}</Notice>}
        <form className="dash-form" onSubmit={save}>
          <div className="dash-delivery-list">
            {settings.rows.map((row, index) => (
              <fieldset className="dash-delivery-row" key={row.key}>
                <legend>Delivery option {index + 1}</legend>
                <label>Name<input maxLength={profile.limits.deliveryText} required value={row.label} onChange={event => updateRow(index, 'label', event.target.value)} /></label>
                <label>Fee ({profile.currency})<input type="number" min="0" step="0.01" required value={row.fee} onChange={event => updateRow(index, 'fee', event.target.value)} /></label>
                <label>Note <span className="dash-optional">Optional</span><input maxLength={profile.limits.deliveryText} value={row.note} onChange={event => updateRow(index, 'note', event.target.value)} /></label>
                <button className="dash-button dash-button-danger" type="button" disabled={settings.rows.length <= 1} onClick={() => setSettings(current => ({ ...current, rows: current.rows.filter((_, i) => i !== index) }))}>Remove</button>
              </fieldset>
            ))}
          </div>
          <label className="dash-threshold">
            Free delivery from ({profile.currency})
            <input type="number" min="0" step="0.01" required value={settings.freeOver} onChange={event => setSettings(current => ({ ...current, freeOver: event.target.value }))} />
          </label>
          <div className="dash-form-actions"><button className="dash-button dash-button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save delivery settings'}</button></div>
        </form>
      </section>
      <PlatformPayout api={api} profile={profile} sessionToken={sessionToken} />
    </div>
  );
}

function PlatformPayout({ api, profile, sessionToken }) {
  const [amount, setAmount] = useState('');
  const scopedPayoutStorageKey = `${payoutStorageKey}:${sessionToken}`;
  const [payout, setPayout] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(scopedPayoutStorageKey) || 'null'); }
    catch { return null; }
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const active = payout && !finalPayoutStates.has(payout.status);

  useEffect(() => {
    if (payout?.status === 'SUBMISSION_UNKNOWN') sessionStorage.setItem(scopedPayoutStorageKey, JSON.stringify(payout));
    else if (payout && finalPayoutStates.has(payout.status)) sessionStorage.removeItem(scopedPayoutStorageKey);
  }, [payout, scopedPayoutStorageKey]);

  async function requestTransfer(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api('/payout', { method: 'POST', body: { amount: Number(amount) } });
      setPayout({ payoutId: result.payoutId || '', status: result.status, reason: result.error || '' });
      if (result.status === 'SUBMISSION_UNKNOWN') setNotice('Eganow has not confirmed whether this transfer was accepted. Do not request it again while its status is unknown.');
      else setNotice(`Eganow transfer status: ${result.status || 'PENDING'}.`);
    } catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  }

  async function checkStatus() {
    if (!payout?.payoutId) return;
    setBusy(true);
    setError('');
    try {
      const result = await api(`/payout/${encodeURIComponent(payout.payoutId)}`);
      setPayout({ payoutId: result.payoutId, status: result.status, reason: result.reason || '' });
      setNotice(`Eganow transfer status: ${result.status}.${result.reason ? ` ${result.reason}` : ''}`);
    } catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  }

  function resetUnknown() {
    if (!window.confirm('Only continue if you have confirmed this transfer was not accepted. Clear the warning and allow another request?')) return;
    sessionStorage.removeItem(scopedPayoutStorageKey);
    setPayout(null);
    setNotice('Transfer warning cleared. Confirm the previous request status before starting another transfer.');
  }

  return (
    <section className="dash-editor">
      <div className="dash-editor-heading"><div><h2>Platform transfer</h2><p>Request a transfer through Eganow. Check the result before creating another request.</p></div></div>
      <Notice error>{error}</Notice>
      {notice && <Notice error={payout?.status === 'SUBMISSION_UNKNOWN'}>{notice}</Notice>}
      {payout && (
        <div className={`dash-payout-state ${payout.status === 'SUCCESSFUL' ? 'is-success' : payout.status === 'FAILED' ? 'is-error' : 'is-pending'}`}>
          <span className="dash-detail-label">Transfer status</span>
          <strong>{payout.status}</strong>
          {payout.payoutId && <small>Reference: {payout.payoutId}</small>}
          {payout.reason && <p>{payout.reason}</p>}
          {payout.status === 'SUBMISSION_UNKNOWN' && !payout.payoutId && (
            <button className="dash-text-button" type="button" onClick={resetUnknown}>I confirmed this request was not accepted</button>
          )}
          {payout.payoutId && active && <button className="dash-button dash-button-secondary" type="button" onClick={checkStatus} disabled={busy}>{busy ? 'Checking…' : 'Check Eganow status'}</button>}
          {payout && !active && <button className="dash-text-button" type="button" onClick={() => { setPayout(null); setNotice(''); }}>Start another transfer</button>}
        </div>
      )}
      <form className="dash-form dash-transfer-form" onSubmit={requestTransfer}>
        <label>Amount ({profile.currency})<input type="number" min="0.01" step="0.01" required value={amount} onChange={event => setAmount(event.target.value)} /></label>
        <button className="dash-button dash-button-primary" type="submit" disabled={busy || Boolean(active)}>{busy ? 'Requesting…' : 'Request Eganow transfer'}</button>
      </form>
    </section>
  );
}
