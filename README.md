# Tronergy: TRON energy API and SDKs for USDT (TRC-20) transfers

Rent TRON energy before a USDT payout, or send USDT from a wallet that holds no TRX. Official SDKs for JavaScript, Python and PHP, an n8n node, LangChain tools, the [OpenAPI file](openapi/openapi.json) and a [Postman collection](postman/tronergy.postman_collection.json). Website: https://tronergy.io. Documentation: https://docs.tronergy.io

A USDT transfer burns about 6.4 TRX when the recipient holds USDT and about 13 TRX when it holds none. If your wallet already has 65,000 or 131,000 free energy, it burns nothing and you do not need us.

## Try it without a key

```sh
curl "https://apiv2.tronergy.io/api/relayer_tron/public/rate?energy=65000"
```

This is free and places no order. `priceTrx` is the price of renting 65,000 energy for one hour at `quotedAt`. Bandwidth and address activation are not included. To compare two sizes, the relay price and the last 48 hours in your editor, open [pricing.http](examples/http-requests/pricing.http), then [place a test order](examples/http-requests) on your own computer. With a key you can ask for the [full estimate](https://docs.tronergy.io/docs/api/estimate) before you add any TRX.

## Use it from an AI assistant

Give Claude, ChatGPT, Cursor, VS Code or another MCP client one of two addresses:

| Address | What the assistant can do |
| --- | --- |
| `https://docs.tronergy.io/mcp/account` | You sign in to Tronergy in the browser and press Allow, so you need no API key. It reads live prices, your balance and your orders. If you allow spending, it can also rent energy, prepare USDT transfers for you to sign and relay them, up to your limit for 24 hours |
| `https://docs.tronergy.io/mcp` | No account. It reads live prices and prepares an energy order that you pay from your own wallet |

```sh
claude mcp add --transport http tronergy https://docs.tronergy.io/mcp/account
claude mcp login tronergy
```

The two tools that spend your prepaid balance need a maximum price from you, and no tool accepts a private key. Servers and scripts send an API key in the header `x-api-key` to the second address. Setup and all tools: [MCP guide](https://docs.tronergy.io/docs/guides/mcp).

### Install as a plugin

The plugin adds the [skill](skills/tronergy/SKILL.md) for our API and the address without an account, `https://docs.tronergy.io/mcp`. It needs no API key.

Claude Code, version 2.1.275 or newer:

```sh
claude plugin install tronergy --marketplace Tronergy/tronergy-packages
```

Codex:

```sh
codex plugin marketplace add Tronergy/tronergy-packages
codex plugin add tronergy@tronergy
```

Cursor, only the skill. Run it in your project; it writes to `.agents/skills`, which Cursor reads:

```sh
npx skills add Tronergy/tronergy-packages --skill tronergy --agent cursor -y
```

## Install

| For | Command |
| --- | --- |
| JavaScript, TypeScript | `npm install tronergy` |
| Python | `pip install tronergy` |
| PHP | `composer require tronergy/tronergy-php` |
| LangChain | `pip install langchain-tronergy` |
| n8n you host yourself | `npm install --omit=peer --ignore-scripts n8n-nodes-tronergy` in `~/.n8n/nodes`, see [its README](packages/n8n-nodes-tronergy#install) |

`tronergy-node-sdk` on npm is our old package. It calls an old API, so do not use it for new work.

## Guides

- [Add Tronergy as a second energy provider](https://docs.tronergy.io/docs/guides/second-provider): keep your current provider and never pay twice for the same energy.
- [Rent energy before each payout](https://docs.tronergy.io/docs/guides/payouts): for a server that already sends USDT.
- [Add USDT sends without TRX to your wallet](https://docs.tronergy.io/docs/guides/wallet-integration): what runs in the app, on your server and at Tronergy.
- [Let an AI agent buy TRON energy](https://docs.tronergy.io/docs/guides/ai-agent-energy): the agent pays with one TRX transfer from its own wallet, inside spending limits in your code. The code is in [examples/agent-energy](examples/agent-energy).
- [Test your code on your own computer](https://docs.tronergy.io/docs/guides/test-on-your-computer): uses the stand-in from this repository and spends no TRX.
- [Before you go live](https://docs.tronergy.io/docs/guides/before-you-go-live): live delivery results, a checklist and the limits.
- [Instructions for coding assistants](https://docs.tronergy.io/skill.md)

## What is here

| Folder | What it is |
| --- | --- |
| [openapi](openapi) | The customer API file. Edit `openapi.yaml`; `openapi.json` is built from it |
| [packages/js](packages/js) | JavaScript and TypeScript SDK with a command line tool, `npx tronergy price` |
| [packages/python](packages/python) | Python SDK, with a [payout recipe](packages/python/examples/payout/payout.py) |
| [packages/php](packages/php) | PHP SDK, with a [payout recipe](packages/php/examples/payout/payout.php) |
| [packages/langchain-tronergy](packages/langchain-tronergy) | LangChain tools that compare burning TRX with renting energy. They only read prices |
| [packages/n8n-nodes-tronergy](packages/n8n-nodes-tronergy) | n8n node |
| [n8n-template](n8n-template) | Two n8n workflows with their listing texts: a Telegram alert when the price drops, and a check if a USDT deposit is worth moving |
| [examples/compare-energy-cost](examples/compare-energy-cost) | Offline comparison: rent energy, burn TRX or use another provider. No API key |
| [examples/agent-fee-cases](examples/agent-fee-cases) | Ten scored cases for a wallet agent: use its own energy, burn, rent, relay, or buy nothing. Offline |
| [examples/renewal-replay](examples/renewal-replay) | Offline replay of failed renewals: when a backup quote is safe, and when it could pay twice. No API key |
| [examples/order-size-check](examples/order-size-check) | Which energy order sizes your present route covers, and where another one costs less. No API key |
| [examples/go-energy-provider](examples/go-energy-provider) | Read-only contract test of our API against the provider interface of an open Go payment gateway |
| [examples/http-requests](examples/http-requests) | Price requests and a test order for VS Code, httpYac and JetBrains IDEs |
| [examples/fee-budget](examples/fee-budget) | Offline check for pull requests: finds payouts sent twice, extra rentals and bigger billed sizes |
| [examples/agent-energy](examples/agent-energy) | An AI agent with its own TRON wallet buys energy inside spending limits. No API key. Its demo pays nothing |
| [postman](postman) | Postman collection, to import as a file. Its first folder works without a key |

## Related tools

Small open tools that work without a Tronergy account:

- [tron-usdt-fee](https://github.com/Tronergy/tron-usdt-fee): what one USDT transfer will cost. `npx tron-usdt-fee RECIPIENT`
- [tron-tx-verdict](https://github.com/Tronergy/tron-tx-verdict): is a sent transaction final, and is it safe to pay again
- [tron-error-explainer](https://github.com/Tronergy/tron-error-explainer): what a TRON error means and what to do next
- [tron-mock-node](https://github.com/Tronergy/tron-mock-node): a mock TRON node for tests of timeouts, lost and failed payments
- [tron-permissions](https://github.com/Tronergy/tron-permissions): read, build and check multisig permissions

## Change the API file

1. Edit `openapi/openapi.yaml`.
2. Run `npm run generate`. It checks the file and rebuilds `openapi.json`, the generated clients and the Postman collection. Needs Docker. The checkout endpoints are in beta and only in the JavaScript package: `scripts/spec-without-stream.mjs` keeps them out of the Python and PHP clients.
3. Run `npm run check`.

Never edit `packages/js/src/generated`, `packages/python/src/tronergy/generated`, `packages/php/lib/Generated` or the Postman collection by hand.

## Tests

`npm ci && npm ci --prefix packages/js && npm run check` runs everything. It needs Node 22.18 or newer, Docker and [uv](https://docs.astral.sh/uv/), but no API key, and it never pays for anything:

- `fixtures` holds recorded API answers. Keys, secrets and customer data were replaced. Every answer must match `openapi.json`.
- `tests/mock-api.mjs` is a stand-in for the API that answers with the fixtures and refuses requests `openapi.json` does not allow. All SDKs are tested against it.
- `tests/mock-energy-shop.mjs` adds the [energy orders without an account](https://docs.tronergy.io/docs/guides/energy-without-account) to that stand-in, with fixed example prices. `examples/agent-energy/keyless-energy.ts` is the code from that guide, and the other `.ts` files there are the code from the guide for AI agents, all unchanged. Copy them again when a guide changes.
- `tests/no-broadcast-node.mjs` passes requests on to a TRON node but keeps every broadcast.
- `packages/js/test` holds the tests of the JavaScript package. `tests/js-package.test.mjs` packs it and uses it with `import`, `require`, TypeScript and `npx`.
- `tests/install.test.mjs` builds the release files and runs the install commands of the READMEs with them in clean containers. With `INSTALL_FROM=registry` it runs the exact commands.
- The public price endpoints are read live.

## Release

See [PUBLISHING.md](PUBLISHING.md). Questions: tronergy.io@gmail.com. MIT licence.
