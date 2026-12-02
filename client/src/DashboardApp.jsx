import React, { useCallback, useEffect, useState } from 'react';
import {
  AccountPage,
  DeliverySettingsPage,
  OrdersPage,
  PickupPage,
  ProductsPage,
  ShopsPage
} from './DashboardViews.jsx';

const I = window.I18N;
const pageDetails = {
  products: ['Products', 'Manage listings, stock and the details shoppers see.'],
  orders: ['Orders', 'Review paid orders and update delivery or pickup progress.'],
  pickup: ['Pickup location', 'Set the public address and map pin customers visit.'],
  account: ['Wallet & ledger', 'Review shop earnings and manage Eganow settlements.'],
  shops: ['Shops', 'Create owner accounts and manage the shops on the platform.'],
  settings: ['Delivery & Eganow', 'Set delivery options and review platform transfers.']
};
const ownerPages = [
  ['products', 'Products', 'products'],
  ['orders', 'Orders', 'orders'],
  ['pickup', 'Pickup location', 'map'],
  ['account', 'Eganow wallet', 'wallet']
];
const adminPages = [
  ['shops', 'Shops', 'shop'],
  ['settings', 'Delivery & Eganow', 'settings'],
  ['account', 'Platform wallet', 'wallet']
];

export async function dashboardRequest(path, token, options = {}, onUnauthorized) {
  const multipart = options.body instanceof FormData;
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.body && !multipart ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers || {})
  };
  const response = await fetch(`/api/owner${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body ? (multipart ? options.body : JSON.stringify(options.body)) : undefined
  });
  const result = await response.json().catch(() => ({}));
  if (response.status === 401 && token) {
    onUnauthorized?.();
    const error = new Error('Your session expired. Sign in again to continue.');
    error.status = 401;
    throw error;
  }
  if (!response.ok && response.status !== 202) {
    const error = new Error(result.error || 'Something went wrong. Please try again.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function Icon({ name }) {
  const paths = {
    products: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 8h10M7 12h10M7 16h6" /></>,
    orders: <><path d="M5 4h14v16H5z" /><path d="M8 8h8M8 12h8M8 16h5" /></>,
    map: <><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3z" /><path d="M9 3v15m6-12v15" /></>,
    shop: <><path d="M3 9h18l-2-5H5L3 9Z" /><path d="M5 9v11h14V9M9 20v-6h6v6" /></>,
    wallet: <><rect x="3" y="5" width="18" height="15" rx="2" /><path d="M3 8h18M16 14h2" /><path d="M6 5V3h12v2" /></>,
    settings: <><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8 8 0 0 1-1.6.9l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.6-.9l-1.7.7-1.4-2.4 1.4-1.1a7 7 0 0 1 0-1.9l-1.4-1.1 1.4-2.4 1.7.7a8 8 0 0 1 1.6-.9l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.6.9l1.7-.7 1.4 2.4-1.4 1.1a7 7 0 0 1-.1 1.8Z" /></>,
    exit: <><path d="M10 17l5-5-5-5" /><path d="M15 12H3" /><path d="M12 3h7a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-7" /></>,
    arrow: <><path d="M7 17 17 7M7 7h10v10" /></>
  };
  return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">{paths[name] || paths.products}</svg>;
}

function LanguageSelect({ locale }) {
  return (
    <label className="dash-language">
      <span className="sr-only">{I.t('language')}</span>
      <select value={locale} onChange={event => I.setLocale(event.target.value)} aria-label={I.t('language')}>
        {Object.entries(I.locales).map(([code, details]) => (
          <option value={code} key={code}>{details.name}</option>
        ))}
      </select>
    </label>
  );
}

function LoginPage({ locale, onLogin }) {
  const [adminMode, setAdminMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    const data = new FormData(event.currentTarget);
    const credentials = adminMode
      ? { adminKey: data.get('adminKey') }
      : { email: data.get('email'), password: data.get('password') };
    try {
      await onLogin(credentials);
    } catch (cause) {
      setError(cause.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="dash-login">
      <a className="dash-brand dash-login-brand" href="/" aria-label="Adinkra & Co. storefront">
        ADINKRA<span>&amp;CO.</span>
      </a>
      <section className="dash-login-card" aria-labelledby="login-title">
        <div className="dash-login-heading">
          <span className="dash-kente-mark" aria-hidden="true"><i /><i /><i /><i /></span>
          <div>
            <p className="dash-eyebrow">{adminMode ? 'Platform access' : 'Shop access'}</p>
            <h1 id="login-title">{adminMode ? 'Platform admin' : 'Welcome back'}</h1>
          </div>
        </div>
        <p className="dash-login-copy">{adminMode ? 'Manage shops, delivery and platform transfers.' : 'Sign in to manage your products, orders and pickup details.'}</p>
        <form className="dash-form" onSubmit={submit}>
          {adminMode ? (
            <label>
              Admin key
              <input name="adminKey" type="password" autoComplete="current-password" required autoFocus />
            </label>
          ) : (
            <>
              <label>
                Email
                <input name="email" type="email" autoComplete="username" required autoFocus />
              </label>
              <label>
                Password
                <input name="password" type="password" autoComplete="current-password" required />
              </label>
            </>
          )}
          {error && <p className="dash-alert dash-alert-error" role="alert">{error}</p>}
          <button className="dash-button dash-button-primary dash-login-submit" type="submit" disabled={submitting}>
            {submitting ? 'Signing in…' : I.t('signIn')}
          </button>
        </form>
        <button className="dash-text-button" type="button" onClick={() => { setAdminMode(value => !value); setError(''); }}>
          {adminMode ? 'Sign in as a shop owner' : 'Platform admin sign in'}
        </button>
        <LanguageSelect locale={locale} />
      </section>
      <a className="dash-back-link" href="/app/">Return to the storefront <Icon name="arrow" /></a>
    </main>
  );
}

function LoadingShell() {
  return (
    <main className="dash-loading" aria-label="Loading dashboard">
      <div className="dash-loading-bar" />
      <div className="dash-loading-panel" />
      <div className="dash-loading-panel" />
    </main>
  );
}

export default function DashboardApp() {
  const [token, setToken] = useState(() => sessionStorage.getItem('t') || '');
  const [profile, setProfile] = useState(null);
  const [view, setView] = useState('');
  const [booting, setBooting] = useState(Boolean(sessionStorage.getItem('t')));
  const [bootError, setBootError] = useState('');
  const [bootAttempt, setBootAttempt] = useState(0);
  const [locale, setLocale] = useState(() => I.locale());
  const clearSession = useCallback(() => {
    sessionStorage.removeItem('t');
    setToken('');
    setProfile(null);
    setView('');
  }, []);
  const api = useCallback((path, options) => dashboardRequest(path, token, options, clearSession), [token, clearSession]);

  useEffect(() => {
    const updateLocale = () => {
      setLocale(I.locale());
      document.documentElement.lang = I.locale();
    };
    document.documentElement.lang = I.locale();
    window.addEventListener('localechange', updateLocale);
    return () => window.removeEventListener('localechange', updateLocale);
  }, []);

  useEffect(() => {
    if (!token) {
      setProfile(null);
      setBooting(false);
      return undefined;
    }
    let active = true;
    setBooting(true);
    setBootError('');
    api('/me')
      .then(result => {
        if (active) {
          setProfile(result);
          setView(result.admin ? 'shops' : 'products');
        }
      })
      .catch(cause => {
        if (active && cause.status !== 401) setBootError(cause.message);
      })
      .finally(() => {
        if (active) setBooting(false);
      });
    return () => { active = false; };
  }, [api, bootAttempt, token]);

  async function login(credentials) {
    const result = await dashboardRequest('/login', '', { method: 'POST', body: credentials });
    sessionStorage.setItem('t', result.token);
    setToken(result.token);
  }

  function signOut() {
    clearSession();
  }

  if (booting) return <LoadingShell />;
  if (!token) return <LoginPage locale={locale} onLogin={login} />;
  if (bootError && !profile) {
    return (
      <main className="dash-login">
        <section className="dash-login-card" role="alert">
          <h1>Dashboard unavailable</h1>
          <p>{bootError}</p>
          <button className="dash-button dash-button-primary" onClick={() => { setBootError(''); setBootAttempt(value => value + 1); }}>
            Try again
          </button>
          <button className="dash-text-button" onClick={signOut}>Sign out</button>
        </section>
      </main>
    );
  }
  if (!profile) return <LoadingShell />;

  const pages = profile.admin ? adminPages : ownerPages;
  const activePage = pages.find(([key]) => key === view) || pages[0];
  const [title, description] = pageDetails[activePage[0]];
  return (
    <div className="dashboard-app">
      <header className="dash-topbar">
        <a className="dash-brand" href="/app/" aria-label="Adinkra & Co. storefront">
          ADINKRA<span>&amp;CO.</span>
        </a>
        <div className="dash-topbar-shop">
          <span className="dash-role-dot" aria-hidden="true" />
          <div><strong>{profile.shop}</strong><small>{profile.admin ? 'Platform administrator' : 'Owner workspace'}</small></div>
        </div>
        <div className="dash-topbar-actions">
          <a className="dash-store-link" href="/app/" target="_blank" rel="noopener noreferrer">
            View storefront <Icon name="arrow" />
          </a>
          <LanguageSelect locale={locale} />
          <button className="dash-button dash-button-quiet dash-signout" onClick={signOut}>
            <Icon name="exit" /><span>{I.t('signOut')}</span>
          </button>
        </div>
      </header>
      <div className="dash-layout">
        <aside className="dash-sidebar">
          <p className="dash-sidebar-label">{profile.admin ? 'Platform' : 'Shop management'}</p>
          <nav className="dash-navigation" aria-label="Dashboard sections">
            {pages.map(([key, label, icon]) => (
              <button
                type="button"
                key={key}
                className="dash-nav-item"
                aria-current={view === key ? 'page' : undefined}
                onClick={() => setView(key)}
              >
                <Icon name={icon} /><span>{label}</span>
              </button>
            ))}
          </nav>
          <div className="dash-sidebar-footer">
            <span className="dash-sidebar-avatar" aria-hidden="true">{String(profile.shop || 'A').trim().slice(0, 1).toUpperCase()}</span>
            <div><strong>{profile.shop}</strong><small>{profile.admin ? 'Administrator' : 'Shop owner'}</small></div>
          </div>
        </aside>
        <main className="dash-main" id="main-content">
          <div className="dash-page-heading">
            <div><h1>{title}</h1><p>{description}</p></div>
          </div>
          <div className="dash-page-content">
            {view === 'products' && <ProductsPage api={api} profile={profile} />}
            {view === 'orders' && <OrdersPage api={api} profile={profile} />}
            {view === 'pickup' && <PickupPage api={api} profile={profile} />}
            {view === 'account' && <AccountPage api={api} profile={profile} onProfileChange={setProfile} />}
            {view === 'shops' && <ShopsPage api={api} profile={profile} />}
            {view === 'settings' && <DeliverySettingsPage api={api} profile={profile} sessionToken={token} />}
          </div>
          <footer className="dash-footer">
            <span>Adinkra &amp; Co.</span>
            <a href="/app/">Open the storefront <Icon name="arrow" /></a>
          </footer>
        </main>
      </div>
    </div>
  );
}
