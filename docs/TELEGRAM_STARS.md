# Telegram Stars in Karma

The application opens the author's public Telegram Stars invoice or payment bot in Telegram. It does not create invoices or store a Telegram bot token on users' computers.

Until a destination is configured, Telegram Stars is visible as the eighth tile, disabled with a “Soon” badge and a tooltip explaining that payments are not configured. Revolut is the ninth tile and remains disabled with the same badge until separately configured. Crypto wallets remain available.

To enable Stars, set the public build-time variable `VITE_TELEGRAM_STARS_URL` to either:

- An existing reusable invoice URL returned by Telegram's `createInvoiceLink` (`https://t.me/$…`).
- The author's working Stars payment bot URL (`https://t.me/YourBot?start=support`). The bot must implement checkout; an empty bot account alone cannot accept payments.

Set the variable in the frontend build environment and run `npm run build` from `frontend/`. For local development, restart Vite after changing the environment.

Only HTTPS links on `t.me` are accepted. A missing or invalid URL keeps the payment option disabled.

**Never put a bot token in `VITE_*` variables or frontend source.** Those values are public in the compiled bundle.

The payment bot needs a separate trusted runtime: create an XTR invoice, handle `pre_checkout_query`, process `successful_payment`, and retain the charge ID for support/refunds. Do not ship the author's private bot credentials inside the open-source desktop app.

Official documentation: https://core.telegram.org/bots/payments-stars

## Revolut icon

`frontend/public/brand/revolut.svg` is the unmodified Retail app icon from the official Revolut logo package: https://developer.revolut.com/docs/resources/open-banking-logo-guidelines
