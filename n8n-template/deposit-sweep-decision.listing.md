# Title

Decide if a USDT TRC-20 deposit is worth moving

# Description

## Who it is for

Shops and services that give each customer a deposit wallet on TRON and later move the USDT to one main wallet. Moving costs TRX, and for a small deposit the fee can eat the money.

## How it works

1. Your deposit tracker calls this workflow with its transfers, for example the free template [USDT and TRC20 wallet tracker](https://n8n.io/workflows/2053-usdt-and-trc20-wallet-tracker-api-workflow-for-n8n/).
2. Failed transfers, tokens that only call themselves USDT, and transfers that are not final yet are put aside.
3. The workflow reads a live price, compares the cost with your limit in percent, and sorts each deposit into **Worth moving** or **Review by hand**.
4. A deposit passes once, also when your tracker sends it again. A deposit that was not final passes when it is.

## How to set up

1. Click **Execute** to try it with invented deposits.
2. Open **Your rules** and enter your limit and today's TRX price.
3. Publish it. In your tracker, add **Execute Sub-workflow** and choose this workflow.
4. Put your own steps after **Worth moving** and **Review by hand**.

## Limits

- It never moves USDT, sends nothing and asks for no key. The request for the price holds no address and no amount.
- The price is from one provider, Tronergy, for one transfer to a wallet that already holds USDT. If you have staked TRX, or another provider is cheaper for you, your cost is lower.
- You enter the TRX price yourself. An old price gives a wrong percentage.
- TronGrid does not say if a transfer is final. Ask it with `only_confirmed=true` and add `confirmed: true` to each item.
- If one transaction pays the same wallet the same amount twice, it counts once.

Tronergy made this template. Tested with n8n 3.7.5.
