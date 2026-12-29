# n8n-nodes-tronergy

Rent TRON energy from [Tronergy](https://tronergy.io) in an n8n workflow, so USDT (TRC-20) payouts burn less TRX.

This node never asks for a private key. It rents energy to an address you choose, and you send the USDT with your own wallet or payout system.

**Renting runs on TRON mainnet and spends TRX from your prepaid Tronergy balance.** There is no test network.

## Install

The node works only in an n8n that you host yourself, not in n8n Cloud. n8n has not verified it yet, so with its default settings n8n does not install it from **Settings > Community nodes**.

Open a shell where n8n runs, for example with `docker exec -it n8n sh`, and run:

```sh
mkdir -p ~/.n8n/nodes
cd ~/.n8n/nodes
npm install --omit=peer --ignore-scripts n8n-nodes-tronergy
```

Then restart n8n and search for **Tronergy** in the node panel. In Docker, keep `/home/node/.n8n` on a volume, or the node is gone when the container is replaced.

Version 1.0.0, a file on GitHub, was called `@tronergy/n8n-nodes-tronergy`. n8n saves that name in your workflows. If you used it, run `npm uninstall @tronergy/n8n-nodes-tronergy` in the same folder and add the Tronergy nodes to your workflows again. Version 1.0.1 changed only the name and the way to install it.

## Operations

| Operation | What it does | Needs an API key |
| --- | --- | --- |
| Get Energy Price | Live price of an amount of energy | No |
| Estimate Rental | Price of a rental, without paying | Yes |
| Rent Energy | Rents energy for an address for 1 hour. Spends TRX | Yes |
| Get Operation | Status of a rental. The energy is there when it is `completed` | Yes |
| Get Balance | Your prepaid balance in TRX | Yes |

## Credentials

Create an API key at https://dash.tronergy.io and enter it in a **Tronergy API** credential. n8n tests the key by reading your balance.

## Rent energy before a payout

1. **Rent Energy** for the wallet that sends the USDT. 65,000 energy covers one transfer to an address that already holds USDT, 131,000 one to an address that does not.
2. **Wait** a few seconds, then **Get Operation** with the `operationId`. Repeat until `status` is `completed`.
3. Send the USDT with your own wallet or payout system within 50 minutes.

Decide what happens if the status is `failed`: stop the payout, or continue and burn TRX. Rented energy does not cover bandwidth, so keep a little TRX or free bandwidth on the sending address.

**Idempotency Key:** the same key always returns the first rental instead of paying again. If you leave the field empty, the node creates one per execution and item, so n8n's **Retry On Fail** does not pay twice. Running the whole workflow again, or using n8n's **Retry** on a past execution, starts a new execution and so pays for a new rental. To prevent that too, store a UUID with each payout and pass it here.

## Use as an AI agent tool

An agent that has **Rent Energy** as a tool can spend TRX from your balance without asking anyone. Require a person's approval for that tool with n8n's [human review for tools](https://docs.n8n.io/build/integrate-ai/ai-examples/human-in-the-loop-for-tools), or give the agent only the operations that do not spend: Get Energy Price, Estimate Rental, Get Operation and Get Balance.

## Compatibility

Tested with n8n 3.7.5.

## Links

- [Tronergy documentation](https://docs.tronergy.io)
- [n8n community nodes](https://docs.n8n.io/integrations/community-nodes/)

This is the official node, maintained by Tronergy. MIT licence.
