# Adinkra & Co. storefront with Eganow payments and a no-code dashboard

Node 18+ web service. The existing storefront remains at `/`, the responsive owner/admin dashboard is at `/dashboard.html`, and the responsive React storefront is at `/app/`.

## Setup (once)
1. Copy `.env.example` to `.env` and set the required provider, country, currency, public URL and secret values. Set `EGANOW_BASE_URL` to the production API base Eganow provided for your account; this app does not supply a default API host or credentials. Do not use the documentation sandbox URL or sandbox credentials for live payments. Set `COUNTRY_CODE` and `LANGUAGE_ID` to the values required by your Eganow account; language codes are sent lowercase. Use a long random `SESSION_SECRET` and a private `ADMIN_API_KEY`.
2. `npm ci && npm run build && node --env-file=.env server.js`
3. Deploy on Render as a Web Service with a persistent disk; set `DB_PATH` (for example `/var/data/db.json`). Product photos are stored beside it.

For frontend development, run the API in one terminal with `node --env-file=.env server.js` and the Vite server in another with `npm run dev`. Open `http://localhost:5173/app/` for the storefront or `http://localhost:5173/app/dashboard.html` for the owner/admin dashboard. API and uploaded-image requests are proxied to Express using `API_PROXY_TARGET` (default: `http://127.0.0.1:${PORT}`). The React storefront includes localized catalog browsing, a variant-aware cart, delivery or pickup checkout, map pins, and Mobile Money/card payment states. The dashboard keeps the existing `/dashboard.html` URL and API, with responsive owner tools for products, orders, pickup and wallet details, plus admin tools for shops, delivery, and platform transfers.

Operational settings in `.env.example` have validated defaults and can be overridden without code changes. This includes the listening port, database path, settlement defaults, delivery threshold/options, request and session timeouts, order/cart and upload limits, and map provider, map view, country restriction and rate limits. Values that affect storefront behavior are returned by the catalog API; dashboard form limits use the authenticated profile API. Existing saved delivery settings in `data/db.json` remain authoritative until changed in the admin dashboard.

## SMS and email notifications

Set `NOTIFICATIONS_ENABLED=true` and configure Lettr and/or TextBee credentials to enable transactional order updates:

- Lettr uses `LETTR_API_KEY`, `LETTR_FROM_EMAIL`, `LETTR_FROM_NAME`, and `LETTR_API_URL`.
- TextBee uses `TEXTBEE_API_KEY` and `TEXTBEE_API_URL`.
- Customers can optionally provide an email at checkout and always supply a phone number for SMS.
- Shop owners can store an optional SMS phone number when their shop is created.
- A successful payment sends the customer confirmation and each affected shop a paid-order alert.
- Delivery/pickup stage changes send customer status updates.

Notification requests are best-effort and use the configured timeout. A notification-provider failure is logged and does not fail payment or fulfillment actions. Do not commit real API keys; keep them in the private `.env` or hosting provider environment variables.

## Running the platform (no code)
- **You (platform admin):** sign in at `/dashboard.html` with the admin key. Create a shop for each owner (name, email, temporary password), optionally add the owner's Eganow payout account during shop setup, set delivery fees and the free-delivery level, configure the platform Eganow wallet destination, and transfer platform funds through Eganow. Mobile Money accounts are verified during setup; owners can also configure their payout account later.
- **Shop owners:** sign in with email and password. Add, edit, hide and delete products, upload photos, change stock, see paid orders with delivery or pickup details and selected variants, move delivery orders through Packed, Dispatched and Delivered, and pickup orders through Ready for pickup and Collected. On **Wallet & ledger**, configure an Eganow payout destination, review gross sales, platform fees, net earnings, paid and pending settlements, download a CSV, and request a transfer of the available balance. The ledger records each successful order against the shop's share and the platform-fee rate captured when payment was created. Settlements follow Eganow's collection-to-payout flow: collection funds move to the internal transfer balance, then the separate payout step sends funds to the shop destination. Pending transfers reserve their allocated sales until Eganow confirms the result; failed transfers remain unpaid and can be requested again. If the collection-to-internal-transfer step has an unknown result, the balance stays reserved and must be verified with Eganow before retrying. Also, on the **Pickup location** tab, save the public address and map pin customers should visit. New products appear first in the public shop; the dashboard offers a preview link after saving. Use **Edit** on the Products tab to change existing products, including the emoji fallback shown when no photo is available. Add comma-separated sizes and colors to create selectable size/color combinations, each with its own stock; all combinations share the product price. Set a combination's stock to zero before removing its size/color options. Add an optional short description to show shoppers on the product card and detail view.
- Shop owners can copy a public shop link from the Products tab. It opens their shelf within the shared storefront; shoppers can search, filter, and sort products there.
- Customers can choose delivery or pickup at checkout. Pickup is available only when every item in the cart belongs to one shop with a configured pickup location; pickup orders have no delivery fee. Delivery requires an address and a map pin, while pickup shows the shop's public address and map. Map search/tile providers, country restriction, default map center, zoom levels, query limits, and rate limits are configurable through the `MAP_*` variables in `.env`; the defaults use Leaflet and OpenStreetMap, with visible attribution. The standard tile service is best-effort and has no SLA. Search terms are sent to the configured geocoder, so the UI asks users not to submit personal details. Searches are user-triggered and cached; keep a single app instance when using the public geocoder or use direct map pin placement if search is unavailable.
- On the Products tab, download the CSV template or upload a CSV/XLSX file to update existing products by ID or SKU. Product columns include `name`, `sku`, `category`, `description` (or `comment`), `price`, `stock`, `sizes`, `colors`, `badge`, `active`, and `emoji`. For variant inventory, use repeated product-ID/SKU rows with `size`, `color`, and `variantStock`; each combination may appear only once per upload. Use `stock` for products without variants. Blank cells are left unchanged, product photos are preserved, and PDF uploads are not supported. Upload row/file/photo limits and product field constraints are controlled by the `PRODUCT_*` and `PICKUP_ADDRESS_*` variables in `.env`.
- Stock is reserved for the selected size/color combination when a customer starts paying and released if the payment fails or expires. Existing products without variants continue using their current single stock value. Sold-out items and unavailable combinations cannot be purchased.
- All customer collections use the platform's configured Eganow merchant/API account; shop owners do not enter Eganow API credentials. The per-shop ledger reconciles each successful order's item sales, the platform fee, amount owed, and transfers to that shop's own saved Eganow payout destination. Delivery charges are excluded from shop sales. `PLATFORM_FEE_PERCENT` is recorded on new orders so later fee changes do not rewrite their ledger; older orders without a saved fee use the currently configured rate. Set `AUTO_SETTLE=true` to initiate the existing per-order shop settlement after payment; otherwise the owner can request the available accumulated balance from **Wallet & ledger**.

## Docker

Build the image:

```bash
docker build --build-arg NODE_VERSION=22 --build-arg PORT=3000 -t adinkra-store .
```

Run it locally with your environment values and persistent product data:

```bash
docker run --name adinkra-store \
  -p 3000:3000 \
  --env-file .env \
  -v adinkra-data:/app/data \
  adinkra-store
```

Open `http://127.0.0.1:3000/` for the existing storefront, `http://127.0.0.1:3000/dashboard.html` for the owner/admin dashboard, and `http://127.0.0.1:3000/app/` for the React storefront. If you change `PORT`, publish the matching container port when running Docker.

### Deploying on Railway

Deploy this repository as a Docker service so Railway builds the `Dockerfile`. Add a Railway Volume to the service with mount path `/app/data`, then set `DB_PATH=/app/data/db.json` in the service variables. The volume preserves the database and uploaded product photos across deployments.

Set the remaining required variables in Railway's service variables. Set `PUBLIC_URL` to the public HTTPS domain Railway assigns to the service, without a trailing slash. Checkout sends Eganow `${PUBLIC_URL}/api/callback/eganow` as its callback URL, so this endpoint must be publicly reachable. Do not put credentials in `.env.example` or commit a real `.env` file.

For payments, enter only the production Eganow base URL and credentials issued for your merchant account in Railway's private service variables. The API host and credentials are read from environment variables; never place them in source code or commit them.
