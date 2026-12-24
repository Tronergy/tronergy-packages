# Tronergy packages

The official Tronergy API file and everything built from it. Tronergy rents TRON energy and relays signed USDT (TRC-20) transfers from wallets that hold no TRX. Documentation: https://docs.tronergy.io

## Try it without a key

```sh
curl "https://apiv2.tronergy.io/api/relayer_tron/public/rate?energy=65000"
```

This is free and places no order. `priceTrx` is the price of renting 65,000 energy for one hour at `quotedAt`. Bandwidth and address activation are not included. With a key you can ask for the [full estimate](https://docs.tronergy.io/docs/api/estimate) before you add any TRX.

## Install

| For | Command |
| --- | --- |
| JavaScript, TypeScript | `npm install https://github.com/Tronergy/tronergy-packages/releases/download/js-v1.0.0/tronergy-1.0.0.tgz` |
| Python | `pip install https://github.com/Tronergy/tronergy-packages/releases/download/python-v1.0.0/tronergy-1.0.0-py3-none-any.whl` |
| PHP | `composer config repositories.tronergy composer https://github.com/Tronergy/tronergy-packages/releases/download/php-v1.0.0`<br>`composer require tronergy/tronergy-php:^1.0` |
| n8n you host yourself | See [its README](packages/n8n-nodes-tronergy#install). The node is not in n8n's list of community nodes yet |

**These packages are not on npm, PyPI or Packagist yet.** Install them only from the links above. A package called `tronergy` or `@tronergy/...` in one of those registries is not ours. The one exception is `tronergy-node-sdk` on npm, our old package. It calls an old API, so do not use it for new work.

## Guides

- [Add Tronergy as a second energy provider](https://docs.tronergy.io/docs/guides/second-provider): keep your current provider and never pay twice for the same energy.
- [Rent energy before each payout](https://docs.tronergy.io/docs/guides/payouts): for a server that already sends USDT.
- [Add USDT sends without TRX to your wallet](https://docs.tronergy.io/docs/guides/wallet-integration): what runs in the app, on your server and at Tronergy.
- [Test your code on your own computer](https://docs.tronergy.io/docs/guides/test-on-your-computer): uses the stand-in from this repository and spends no TRX.
- [Before you go live](https://docs.tronergy.io/docs/guides/before-you-go-live): live delivery results, a checklist and the limits.
- [Instructions for coding assistants](https://docs.tronergy.io/skill.md)

## What is here

| Folder | What it is |
| --- | --- |
| [openapi](openapi) | The customer API file. Edit `openapi.yaml`; `openapi.json` is built from it |
| [packages/js](packages/js) | TypeScript and JavaScript SDK |
| [packages/python](packages/python) | Python SDK, with a [payout recipe](packages/python/examples/payout/payout.py) |
| [packages/php](packages/php) | PHP SDK, with a [payout recipe](packages/php/examples/payout/payout.php) |
| [packages/n8n-nodes-tronergy](packages/n8n-nodes-tronergy) | n8n node |
| [n8n-template](n8n-template) | n8n workflow that sends a Telegram alert when the price drops, with its listing text |
| [examples/compare-energy-cost](examples/compare-energy-cost) | Offline comparison: rent energy, burn TRX or use another provider. No API key |
| [postman](postman) | Postman collection, to import as a file |

## Change the API file

1. Edit `openapi/openapi.yaml`.
2. Run `npm run generate`. It checks the file and rebuilds `openapi.json`, the generated clients and the Postman collection. Needs Docker.
3. Run `npm run check`.

Never edit `packages/js/src/generated`, `packages/python/src/tronergy/generated`, `packages/php/lib/Generated` or the Postman collection by hand.

## Tests

`npm ci && npm ci --prefix packages/js && npm run check` runs everything. It needs Node 22.13 or newer, Docker and [uv](https://docs.astral.sh/uv/), but no API key, and it never pays for anything:

- `fixtures` holds recorded API answers. Keys, secrets and customer data were replaced. Every answer must match `openapi.json`.
- `tests/mock-api.mjs` is a stand-in for the API that answers with the fixtures and refuses requests `openapi.json` does not allow. All SDKs run the same cases against it.
- `tests/no-broadcast-node.mjs` passes requests on to a TRON node but keeps every broadcast.
- `tests/install.test.mjs` builds the release files and runs the install commands of the READMEs in clean containers.
- The public price endpoints are read live.

## Release

See [PUBLISHING.md](PUBLISHING.md). Questions: tronergy.io@gmail.com. MIT licence.
