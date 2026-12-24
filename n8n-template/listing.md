# Title

Send a Telegram alert when a USDT TRC-20 transfer gets cheaper

# Description

## Who it is for

Anyone who sends USDT on TRON with Tronergy and can wait a few hours for a lower price.

## How it works

1. Every hour the workflow reads Tronergy's price for sending USDT. The price is public and needs no API key.
2. It compares the price with the limit you set.
3. It sends one Telegram message when the price drops to your limit or below. The next message comes only after the price went above your limit and dropped again.
4. If the price can not be read after three tries, the run ends with an error that you see in the list of executions. If the message can not be sent, the next run tries again.

## How to set up

1. Open **Send Telegram alert**, add your Telegram bot and enter your chat ID.
2. Open **Set your limit** and enter your price in TRX. It starts at 1.9. To see today's price, run **Get the live price** once.
3. Publish the workflow.

## Limits

- The price is from one provider, Tronergy, and is for one gasless transfer to an address that already holds USDT. A transfer to an address that holds no USDT costs more.
- The workflow only reads a price. It does not send USDT and never asks for a wallet key.
- The memory of the last price works in published workflows only. A test run always starts empty.

Tronergy made this template. Tested with n8n 3.7.5.
