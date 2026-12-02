import React, { useEffect, useMemo, useRef, useState } from 'react';
import MapPicker from './MapPicker.jsx';
import ProductImage from './ProductImage.jsx';
import {
  cartItemKey,
  getCartLines,
  getProductCartQuantity,
  pickupLocationForCart
} from './cart.js';

const terminalStatuses = new Set(['FAILED', 'EXPIRED', 'CANCELLED']);

function cardVerification(value) {
  const raw = String(value || '').trim();
  if (/^https:\/\//i.test(raw)) return { src: raw };

  let html = raw;
  if (!/<[a-z][\s\S]*>/i.test(html)) {
    try {
      const bytes = Uint8Array.from(atob(raw.replace(/\s/g, '')), character => character.charCodeAt(0));
      const decoded = new TextDecoder().decode(bytes);
      if (/<[a-z][\s\S]*>/i.test(decoded)) html = decoded;
    } catch {}
  }
  if (!/<[a-z][\s\S]*>/i.test(html)) throw new Error('Unsupported card verification response.');
  return { srcDoc: html };
}

function formatExpiry(value) {
  const digits = value.replace(/\D/g, '').slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
}

export default function CartDialog({
  open,
  onOpenChange,
  catalog,
  products,
  cart,
  setCart,
  t,
  formatPrice,
  localeName,
  localeDeliveryLabel,
  persistenceError
}) {
  const dialogRef = useRef(null);
  const pollTimerRef = useRef(null);
  const [view, setView] = useState('cart');
  const [fulfillment, setFulfillment] = useState('delivery');
  const [deliveryMethod, setDeliveryMethod] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('MOMO');
  const [partnerCode, setPartnerCode] = useState('');
  const [form, setForm] = useState({
    name: '',
    phone: '',
    email: '',
    address: '',
    momoNumber: '',
    cardName: '',
    cardNumber: '',
    expiry: '',
    cvc: ''
  });
  const [deliveryPoint, setDeliveryPoint] = useState(null);
  const [error, setError] = useState('');
  const [statusKey, setStatusKey] = useState('confirming');
  const [cardFrame, setCardFrame] = useState(null);
  const [order, setOrder] = useState(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => () => clearTimeout(pollTimerRef.current), []);

  const lines = useMemo(() => getCartLines(cart, products), [cart, products]);
  const pickupLocation = useMemo(() => pickupLocationForCart(lines), [lines]);
  const deliveryOptions = useMemo(() => Object.entries(catalog?.delivery || {}), [catalog?.delivery]);
  const maxOrderQuantity = catalog?.limits?.orderQuantity ?? 0;
  const paymentPolling = catalog?.paymentPolling;
  const subtotal = lines.reduce((sum, line) => sum + line.product.price * line.quantity, 0);
  const freeOver = Number(catalog?.freeOver) || 0;
  const deliveryFee = fulfillment === 'pickup' || subtotal >= freeOver
    ? 0
    : Number(catalog?.delivery?.[deliveryMethod]?.fee) || 0;
  const total = subtotal + deliveryFee;
  const partners = Array.isArray(catalog?.partners) ? catalog.partners : [];
  const momoPartners = useMemo(() => partners.filter(partner => partner.transType === 'MOMO'), [partners]);
  const cardPartners = useMemo(() => partners.filter(partner => partner.transType === 'CARD'), [partners]);
  const methodPartners = paymentMethod === 'CARD' ? cardPartners : momoPartners;
  const selectedPartner = methodPartners.find(partner => partner.paypartnerCode === partnerCode) || methodPartners[0];
  const paymentUnavailable = catalog?.paymentProviderAvailable === false || partners.length === 0;
  const paymentSupported = methodPartners.length > 0;

  useEffect(() => {
    if (!deliveryMethod && deliveryOptions.length) setDeliveryMethod(deliveryOptions[0][0]);
  }, [deliveryMethod, deliveryOptions]);

  useEffect(() => {
    if (!momoPartners.length && cardPartners.length) setPaymentMethod('CARD');
    else if (!cardPartners.length && momoPartners.length) setPaymentMethod('MOMO');
  }, [momoPartners.length, cardPartners.length]);

  useEffect(() => {
    if (!methodPartners.some(partner => partner.paypartnerCode === partnerCode)) {
      setPartnerCode(methodPartners[0]?.paypartnerCode || '');
    }
  }, [methodPartners, partnerCode]);

  useEffect(() => {
    if (fulfillment === 'pickup' && !pickupLocation) setFulfillment('delivery');
  }, [fulfillment, pickupLocation]);

  function closeDialog() {
    if (view === 'done') setView('cart');
    if (dialogRef.current?.open) dialogRef.current.close();
    onOpenChange(false);
  }

  function updateForm(name, value) {
    setForm(previous => ({ ...previous, [name]: value }));
  }

  function changeQuantity(line, amount) {
    setCart(previous => {
      const current = Number(previous[line.key] || 0);
      if (amount > 0) {
        const productQuantity = getProductCartQuantity(previous, line.product.id);
        if (current >= line.stock || productQuantity >= maxOrderQuantity) return previous;
        return { ...previous, [line.key]: current + 1 };
      }

      const next = current - 1;
      if (next < 1) {
        const updated = { ...previous };
        delete updated[line.key];
        return updated;
      }
      return { ...previous, [line.key]: next };
    });
  }

  function beginCheckout() {
    setError('');
    setView('checkout');
  }

  function schedulePoll(orderId, attempt) {
    const delay = attempt < paymentPolling.quickAttempts ? paymentPolling.quickIntervalMs : paymentPolling.slowIntervalMs;
    if (attempt >= paymentPolling.quickAttempts) setStatusKey('paymentWaitNote');
    pollTimerRef.current = setTimeout(() => pollOrder(orderId, attempt + 1), delay);
  }

  async function pollOrder(orderId, attempt = 0) {
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}`);
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error || `Payment status could not be checked (HTTP ${response.status}).`);

      if (result?.status === 'SUCCESSFUL') {
        setCart({});
        setView('done');
        return;
      }
      if (terminalStatuses.has(result?.status)) {
        setError(result.reason || t('paymentFailed'));
        setView('failed');
        return;
      }
    } catch {
      setStatusKey(attempt >= paymentPolling.quickAttempts ? 'paymentWaitNote' : 'confirming');
    }
    schedulePoll(orderId, attempt);
  }

  async function submitPayment(event) {
    event.preventDefault();
    setError('');

    const phoneDigits = form.phone.replace(/\D/g, '');
    if (!form.name.trim() || !phoneDigits || (fulfillment === 'delivery' && (!form.address.trim() || !deliveryPoint))) {
      setError(t('enterCheckoutDetails'));
      return;
    }
    if (phoneDigits.length < 10) {
      setError(t('invalidPhone'));
      return;
    }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      setError('Enter a valid email address or leave it blank.');
      return;
    }
    if (!selectedPartner?.paypartnerCode) {
      setError(t('paymentUnavailable'));
      return;
    }

    let payment;
    if (paymentMethod === 'MOMO') {
      const momoDigits = form.momoNumber.replace(/\D/g, '');
      if (momoDigits.length < 10) {
        setError(t('invalidMoMo'));
        return;
      }
      payment = {
        type: 'MOMO',
        paypartnerCode: selectedPartner.paypartnerCode,
        msisdn: form.momoNumber.replace(/\s/g, '')
      };
    } else {
      const cardDigits = form.cardNumber.replace(/\D/g, '');
      const [monthText, yearText] = form.expiry.split('/');
      const month = Number(monthText);
      if (
        !form.cardName.trim() ||
        cardDigits.length < 13 ||
        cardDigits.length > 19 ||
        !/^\d{2}\/\d{2}$/.test(form.expiry) ||
        month < 1 ||
        month > 12 ||
        !/^\d{3,4}$/.test(form.cvc)
      ) {
        setError(t('invalidCard'));
        return;
      }
      payment = {
        type: 'CARD',
        paypartnerCode: selectedPartner.paypartnerCode,
        cardNumber: cardDigits,
        cardName: form.cardName.trim(),
        expMonth: monthText,
        expYear: yearText,
        cvv: form.cvc
      };
    }

    const payload = {
      items: lines.map(line => ({
        id: line.product.id,
        size: line.size,
        color: line.color,
        qty: line.quantity
      })),
      ship: deliveryMethod,
      fulfillment,
      customer: {
        name: form.name.trim(),
        phone: form.phone.trim(),
        ...(form.email.trim() ? { email: form.email.trim().toLowerCase() } : {}),
        address: fulfillment === 'delivery' ? form.address.trim() : '',
        ...(fulfillment === 'delivery' ? { location: deliveryPoint } : {})
      },
      pay: payment
    };

    setView('processing');
    setStatusKey(paymentMethod === 'MOMO' ? 'approvePhone' : 'checkingBank');
    setCardFrame(null);
    setOrder({ firstName: form.name.trim().split(/\s+/)[0], fulfillment });
    setForm(previous => ({
      ...previous,
      momoNumber: '',
      cardName: '',
      cardNumber: '',
      expiry: '',
      cvc: ''
    }));

    let response;
    try {
      response = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch {
      setError(t('uncertainPayment'));
      setView('uncertain');
      return;
    }

    const result = await response.json().catch(() => null);
    if (!response.ok) {
      setError(result?.error || t('paymentFailed'));
      setView('failed');
      return;
    }
    if (typeof result?.orderId !== 'string' || !result.orderId) {
      setError(t('uncertainPayment'));
      setView('uncertain');
      return;
    }

    setOrder(previous => ({
      ...previous,
      id: result.orderId,
      shortId: result.orderId.slice(0, 8).toUpperCase()
    }));
    if (result.redirectHtml) {
      try {
        setCardFrame(cardVerification(result.redirectHtml));
        setView('auth');
      } catch {
        setStatusKey('checkingBank');
        setView('processing');
      }
    }
    void pollOrder(result.orderId);
  }

  const title = view === 'cart' ? t('yourCart')
    : view === 'checkout' ? t('checkout')
      : view === 'auth' ? t('verifyCard')
        : view === 'uncertain' ? t('paymentStatusUnknown')
        : view === 'failed' ? t('paymentFailedTitle')
          : view === 'done' ? t('orderPlaced')
            : t('processing');

  return (
    <dialog
      ref={dialogRef}
      className="cart-dialog"
      aria-label={title}
      onClose={() => onOpenChange(false)}
      onClick={event => {
        if (event.target === event.currentTarget) closeDialog();
      }}
    >
      <div className="cart-panel">
        <div className="cart-heading">
          <h2>{title}</h2>
          <button type="button" className="cart-close" onClick={closeDialog} aria-label={t('closeCart')}>×</button>
        </div>

        {view === 'cart' && (
          <>
            <div className="cart-body">
              {persistenceError && <p className="cart-error" role="alert">{persistenceError}</p>}
              {lines.length ? lines.map(line => (
                <article className="cart-line" key={line.key}>
                  <ProductImage product={line.product} className="cart-thumbnail" />
                  <div className="cart-line-details">
                    <h3>{localeName(line.product)}</h3>
                    {(line.size || line.color) && (
                      <p className="cart-variant">
                        {[line.size && `${t('size')}: ${line.size}`, line.color && `${t('color')}: ${line.color}`]
                          .filter(Boolean).join(' · ')}
                      </p>
                    )}
                    <div className="quantity-controls">
                      <button type="button" onClick={() => changeQuantity(line, -1)} aria-label={t('removeOne')}>−</button>
                      <output aria-live="polite">{line.quantity}</output>
                      <button
                        type="button"
                        onClick={() => changeQuantity(line, 1)}
                        disabled={line.quantity >= line.stock || getProductCartQuantity(cart, line.product.id) >= maxOrderQuantity}
                        aria-label={t('addOne')}
                      >
                        +
                      </button>
                    </div>
                    {line.quantity > line.stock && <p className="cart-error">{t('soldOut')}</p>}
                  </div>
                  <strong className="cart-line-price">{formatPrice(line.product.price * line.quantity, catalog.currency)}</strong>
                </article>
              )) : <p className="cart-empty">{t('emptyCart')}</p>}
            </div>
            <div className="cart-footer">
              {lines.length > 0 ? (
                <>
                  <div className="summary-row">
                    <span>{t('subtotal')}</span><strong>{formatPrice(subtotal, catalog.currency)}</strong>
                  </div>
                  <div className="summary-row">
                    <span>{t('deliveryFee')}</span>
                    <span>{fulfillment === 'pickup' || subtotal >= freeOver ? t('free') : t('addedAtCheckout')}</span>
                  </div>
                  <button type="button" className="button-gold full-width" onClick={beginCheckout}>{t('checkout')}</button>
                </>
              ) : (
                <button type="button" className="button-dark full-width" onClick={closeDialog}>{t('continueShopping')}</button>
              )}
            </div>
          </>
        )}

        {view === 'checkout' && (
          paymentUnavailable || !paymentSupported ? (
            <>
              <div className="cart-body">
                <p className="cart-error" role="alert">{t('paymentUnavailable')}</p>
              </div>
              <div className="cart-footer">
                <button type="button" className="button-dark full-width" onClick={() => setView('cart')}>{t('backToCart')}</button>
              </div>
            </>
          ) : (
            <form className="checkout-form" onSubmit={submitPayment}>
              <div className="cart-body checkout-body">
                <p id="fulfillment-label" className="form-group-label">{t('fulfillment')}</p>
                <div className="option-grid" role="group" aria-labelledby="fulfillment-label">
                  <button
                    type="button"
                    className="option-button"
                    aria-pressed={fulfillment === 'delivery'}
                    onClick={() => setFulfillment('delivery')}
                  >
                    {t('deliveryMode')}
                  </button>
                  <button
                    type="button"
                    className="option-button"
                    aria-pressed={fulfillment === 'pickup'}
                    disabled={!pickupLocation}
                    onClick={() => setFulfillment('pickup')}
                  >
                    {t('pickupMode')}
                  </button>
                </div>
                {!pickupLocation && <p className="field-note">{t('pickupUnavailable')}</p>}

                <label htmlFor="checkout-name">{t('fullName')}</label>
                <input
                  id="checkout-name"
                  autoComplete="name"
                  value={form.name}
                  onChange={event => updateForm('name', event.target.value)}
                  required
                />
                <label htmlFor="checkout-phone">{t('phone')}</label>
                <input
                  id="checkout-phone"
                  type="tel"
                  autoComplete="tel"
                  placeholder="024 000 0000"
                  value={form.phone}
                  onChange={event => updateForm('phone', event.target.value)}
                  required
                />
                <label htmlFor="checkout-email">Email <span className="dash-optional">Optional</span></label>
                <input
                  id="checkout-email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={form.email}
                  onChange={event => updateForm('email', event.target.value)}
                />

                {fulfillment === 'delivery' ? (
                  <>
                    <label htmlFor="checkout-address">{t('address')}</label>
                    <input
                      id="checkout-address"
                      autoComplete="street-address"
                      value={form.address}
                      onChange={event => updateForm('address', event.target.value)}
                      required
                    />
                    <MapPicker
                      location={deliveryPoint}
                      onChange={setDeliveryPoint}
                      label={t('deliveryPinMap')}
                      t={t}
                      mapConfig={catalog.map}
                    />
                    <p id="delivery-method-label" className="form-group-label">{t('deliveryFee')}</p>
                    <div className="option-grid delivery-options" role="group" aria-labelledby="delivery-method-label">
                      {deliveryOptions.map(([key, option]) => (
                        <button
                          type="button"
                          className="option-button"
                          key={key}
                          aria-pressed={deliveryMethod === key}
                          onClick={() => setDeliveryMethod(key)}
                        >
                          {localeDeliveryLabel(key)}
                          <small>
                            {subtotal >= freeOver ? t('free') : formatPrice(option.fee, catalog.currency)}
                            {option.note ? ` · ${option.note}` : ''}
                          </small>
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <p className="pickup-address">{t('pickupAt')} <strong>{pickupLocation.address}</strong></p>
                    <MapPicker location={pickupLocation} readOnly label={t('pickupLocationMap')} t={t} mapConfig={catalog.map} />
                  </>
                )}

                <p id="payment-method-label" className="form-group-label">{t('paymentTrust')}</p>
                <div className="option-grid" role="group" aria-labelledby="payment-method-label">
                  {momoPartners.length > 0 && (
                    <button
                      type="button"
                      className="option-button"
                      aria-pressed={paymentMethod === 'MOMO'}
                      onClick={() => setPaymentMethod('MOMO')}
                    >
                      {t('mobileMoney')}
                    </button>
                  )}
                  {cardPartners.length > 0 && (
                    <button
                      type="button"
                      className="option-button"
                      aria-pressed={paymentMethod === 'CARD'}
                      onClick={() => setPaymentMethod('CARD')}
                    >
                      {t('card')}
                    </button>
                  )}
                </div>

                {methodPartners.length > 1 && (
                  <>
                    <label htmlFor="payment-partner">{paymentMethod === 'MOMO' ? t('network') : t('cardType')}</label>
                    <select
                      id="payment-partner"
                      value={selectedPartner?.paypartnerCode || ''}
                      onChange={event => setPartnerCode(event.target.value)}
                    >
                      {methodPartners.map(partner => (
                        <option key={partner.paypartnerCode} value={partner.paypartnerCode}>{partner.paypartnerCode}</option>
                      ))}
                    </select>
                  </>
                )}

                {paymentMethod === 'MOMO' ? (
                  <>
                    <label htmlFor="momo-number">{t('momoNumber')}</label>
                    <input
                      id="momo-number"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      placeholder="024 000 0000"
                      value={form.momoNumber}
                      onChange={event => updateForm('momoNumber', event.target.value)}
                      required
                    />
                  </>
                ) : (
                  <>
                    <label htmlFor="card-name">{t('cardName')}</label>
                    <input
                      id="card-name"
                      autoComplete="cc-name"
                      value={form.cardName}
                      onChange={event => updateForm('cardName', event.target.value)}
                      required
                    />
                    <label htmlFor="card-number">{t('cardNumber')}</label>
                    <input
                      id="card-number"
                      type="text"
                      inputMode="numeric"
                      autoComplete="cc-number"
                      maxLength={23}
                      value={form.cardNumber.replace(/(\d{4})(?=\d)/g, '$1 ')}
                      onChange={event => updateForm('cardNumber', event.target.value.replace(/\D/g, '').slice(0, 19))}
                      required
                    />
                    <div className="card-expiry-row">
                      <div>
                        <label htmlFor="card-expiry">{t('expiry')}</label>
                        <input
                          id="card-expiry"
                          autoComplete="cc-exp"
                          inputMode="numeric"
                          placeholder="MM/YY"
                          maxLength={5}
                          value={form.expiry}
                          onChange={event => updateForm('expiry', formatExpiry(event.target.value))}
                          required
                        />
                      </div>
                      <div>
                        <label htmlFor="card-cvc">{t('cvc')}</label>
                        <input
                          id="card-cvc"
                          autoComplete="cc-csc"
                          inputMode="numeric"
                          maxLength={4}
                          value={form.cvc}
                          onChange={event => updateForm('cvc', event.target.value.replace(/\D/g, '').slice(0, 4))}
                          required
                        />
                      </div>
                    </div>
                  </>
                )}

                {error && <p className="checkout-error" role="alert">{error}</p>}
              </div>
              <div className="cart-footer">
                <div className="summary-row">
                  <span>{t('subtotal')}</span><strong>{formatPrice(subtotal, catalog.currency)}</strong>
                </div>
                <div className="summary-row">
                  <span>{t('deliveryFee')}</span><strong>{deliveryFee ? formatPrice(deliveryFee, catalog.currency) : t('free')}</strong>
                </div>
                <div className="summary-row summary-total">
                  <span>{t('total')}</span><strong>{formatPrice(total, catalog.currency)}</strong>
                </div>
                <button type="submit" className="button-gold full-width" disabled={lines.length === 0}>
                  {t('pay')} {formatPrice(total, catalog.currency)}
                </button>
                <button type="button" className="button-quiet full-width" onClick={() => setView('cart')}>
                  {t('backToCart')}
                </button>
              </div>
            </form>
          )
        )}

        {(view === 'processing' || view === 'auth') && (
          <>
            <div className="cart-body payment-state" role="status" aria-live="polite">
              <div className="payment-spinner" aria-hidden="true" />
              <h3>{view === 'auth' ? t('verifyCard') : t('confirming')}</h3>
              <p>{t(statusKey)}</p>
              {order?.shortId && <p>{t('orderPlaced')} <strong>{order.shortId}</strong></p>}
              {view === 'auth' && cardFrame && (
                <iframe
                  className="card-verification-frame"
                  title={t('verifyCard')}
                  sandbox="allow-forms allow-scripts allow-popups"
                  src={cardFrame.src}
                  srcDoc={cardFrame.srcDoc}
                />
              )}
            </div>
          </>
        )}

        {view === 'failed' && (
          <>
            <div className="cart-body payment-state">
              <h3>{t('paymentFailed')}</h3>
              <p className="checkout-error" role="alert">{error || t('pleaseTryAgain')}</p>
            </div>
            <div className="cart-footer">
              <button
                type="button"
                className="button-gold full-width"
                onClick={() => {
                  setError('');
                  setView('checkout');
                }}
              >
                {t('tryAgain')}
              </button>
              <button type="button" className="button-quiet full-width" onClick={() => setView('cart')}>
                {t('backToCart')}
              </button>
            </div>
          </>
        )}

        {view === 'uncertain' && (
          <>
            <div className="cart-body payment-state">
              <h3>{t('paymentStatusUnknown')}</h3>
              <p className="checkout-error" role="alert">{error}</p>
            </div>
            <div className="cart-footer">
              <button type="button" className="button-dark full-width" onClick={closeDialog}>
                {t('keepShopping')}
              </button>
            </div>
          </>
        )}

        {view === 'done' && (
          <>
            <div className="cart-body payment-state success-state">
              <div className="success-mark" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="m5 12 4.5 4.5L19 7" /></svg>
              </div>
              <h3>{t('thankYou')} {order?.firstName || ''}</h3>
              <p>
                {t('orderPlaced')} <strong>{order?.shortId}</strong> {t('paidPacked')}
              </p>
              <div className="order-track">
                {(order?.fulfillment === 'pickup'
                  ? [t('paid'), t('readyForPickup'), t('collected')]
                  : [t('paid'), t('packed'), t('onWay'), t('delivered')]
                ).map((stage, index) => <span key={stage} className={index === 0 ? 'complete' : ''}>{stage}</span>)}
              </div>
              <p>{order?.fulfillment === 'pickup' ? t('pickupOrderNote') : t('riderCall')}</p>
            </div>
            <div className="cart-footer">
              <button
                type="button"
                className="button-dark full-width"
                onClick={() => {
                  setView('cart');
                  closeDialog();
                }}
              >
                {t('keepShopping')}
              </button>
            </div>
          </>
        )}
      </div>
    </dialog>
  );
}
