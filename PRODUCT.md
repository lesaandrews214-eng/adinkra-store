# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- Shoppers browse fashion and accessories in a shared public storefront and purchase from individual shops.
- Shop owners manage their products, inventory, orders, pickup locations, and Eganow payout details.
- Shop owners reconcile sales, platform fees, available earnings, and payout transfers through a per-shop settlement ledger.
- A platform administrator configures shops, delivery options, and platform payment settings.

## Product Purpose

Connect shoppers with products from multiple shops through one public storefront while giving each shop owner the tools to operate their catalog and fulfill orders.

## Positioning

One public storefront can direct shoppers to a particular shop's shelf through a shareable shop-specific URL.

## Operating Context

- Shoppers browse products, choose size and color variants when available, and pay by Mobile Money or card.
- Orders support delivery or pickup at a shop's public address.
- Shop owners manage their catalogs, stock, paid orders, pickup location, and Eganow wallet destination in a web dashboard.
- The owner dashboard provides a shop-specific ledger of successful sales, platform fees, available balances, and settlement history.
- Platform administration includes shop management, delivery configuration, and platform Eganow wallet operations.

## Capabilities and Constraints

- The existing application is a static HTML/CSS/JavaScript storefront and dashboard served by Express.
- The catalog supports multiple shop owners, product variants, stock management, checkout, delivery, and pickup.
- Map tiles use Leaflet and OpenStreetMap; place searches use the public Nominatim geocoder.
- Payment configuration and currency are deployment settings; payment capabilities depend on the configured Eganow account.
- Customer collections use the platform Eganow account; shop-specific accounting is maintained in the ledger and payouts go to each shop's saved destination.
- Shop-specific share URLs open the relevant shop shelf within the shared storefront. Product preview URLs remain supported.
- Existing product, checkout, fulfillment, localization, and payment behaviors must remain functional through UI changes.

## Brand Commitments

- The product is named Adinkra & Co.

## Evidence on Hand

- The live product catalog and shop dashboard are implemented in `public/index.html` and `public/dashboard.html`.
- Product, payment, shop, and pickup behavior is implemented in `server.js` and covered by tests in `test/`.
- The storefront currently contains shipping, returns, and delivery-speed claims; no separate supporting evidence is documented in the repository. Do not invent additional commercial claims.

## Product Principles

- Keep the shared storefront easy to browse while making each shop's shelf easy to discover and share.
- Keep shopping, payment, and fulfillment information clear before a customer commits to an order.
- Make product, stock, and order operations practical for shop owners on both desktop and mobile.
- Preserve trustworthy product and payment behavior while improving interaction quality.

## Accessibility & Inclusion

- Support responsive web use on mobile and desktop.
- Retain keyboard access, visible focus, readable content, and reduced-motion preferences in interactive flows.
