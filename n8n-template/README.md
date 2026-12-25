# n8n workflows

Two ready workflows. Both only read a public price: they need no Tronergy account, hold no wallet key and never send USDT. In n8n, create a workflow and choose **Import from file** in its menu.

| File | What it does |
|---|---|
| [usdt-price-alert.json](usdt-price-alert.json) | Sends one Telegram message when a USDT transfer gets as cheap as your limit. [Setup](listing.md) |
| [deposit-sweep-decision.json](deposit-sweep-decision.json) | Takes USDT deposits from your tracker and sorts them: worth moving, review by hand, or not final. [Setup and limits](deposit-sweep-decision.listing.md) |

Tested with n8n 3.7.5. `node --no-warnings --test tests/n8n-deposits.test.mjs` runs the second workflow in a real n8n in Docker, with invented transfers and a price from your own computer.
