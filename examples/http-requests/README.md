# Requests for your editor

Open these files in VS Code with [REST Client](https://marketplace.visualstudio.com/items?itemName=humao.rest-client) or httpYac, or in a JetBrains IDE, and press send. You need no account.

1. [pricing.http](pricing.http) reads live prices: two rental sizes, the full cost of a USDT relay, and the last 48 hours.
2. [mock-order.http](mock-order.http) places an order against a stand-in on your computer. Start it first:

```sh
npm ci
node tests/mock-api.mjs
```

`priceTrx` is a text in TRX, except in the price history, where it is a number. `priceSun` is the same price in sun: 1 TRX is 1,000,000 sun. You pay for `billedEnergy`, which can be more than you asked for. All fields: [Pricing](https://docs.tronergy.io/docs/api/pricing).

If you prefer Postman, import [the collection](../../postman/tronergy.postman_collection.json).
