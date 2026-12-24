// @ts-check
// A Telegram bot that answers /price with the live price. It only reads, so it needs no Tronergy API key.
//   TELEGRAM_BOT_TOKEN=... node telegram-bot.mjs
import { setTimeout as sleep } from 'node:timers/promises'
import { Tronergy } from 'tronergy'

const { TELEGRAM_BOT_TOKEN, TELEGRAM_API = 'https://api.telegram.org', TRONERGY_API_URL } = process.env
if (!TELEGRAM_BOT_TOKEN) throw new Error('Set TELEGRAM_BOT_TOKEN. You get one from @BotFather')

const PRICE_AGE_MS = 30_000
const tronergy = new Tronergy({ baseUrl: TRONERGY_API_URL })
let saved = { text: '', readAt: 0 }

/** @param {string} method @param {object} body */
async function telegram(method, body) {
  const response = await fetch(`${TELEGRAM_API}/bot${TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  })
  const answer = await response.json()
  if (!answer.ok) throw new Error(`Telegram ${method}: ${answer.description}`)
  return answer.result
}

async function priceText() {
  if (Date.now() - saved.readAt < PRICE_AGE_MS) return saved.text
  const { usdtTransfer } = await tronergy.prices.feed()
  const text = [
    'One USDT transfer from a wallet without TRX:',
    `${usdtTransfer?.existingRecipient.totalTrx} TRX to an address that holds USDT`,
    `${usdtTransfer?.newRecipient.totalTrx} TRX to an address that holds no USDT`,
    `If the sending wallet was never used on TRON, add ${usdtTransfer?.inactiveSenderActivationTrx} TRX once`,
  ].join('\n')
  saved = { text, readAt: Date.now() }
  return text
}

/** @param {{ message?: { text?: string, chat: { id: number } } }} update */
async function answer({ message }) {
  if (!message?.text?.startsWith('/')) return
  const isPrice = /^\/price(@\w+)?$/.test(message.text.trim())
  const text = isPrice
    ? await priceText().catch(() => 'The price can not be read right now. Try again in a minute.')
    : 'Send /price for the live price.'
  await telegram('sendMessage', { chat_id: message.chat.id, text })
}

let offset = 0
for (;;) {
  try {
    for (const update of await telegram('getUpdates', { offset, timeout: 30, allowed_updates: ['message'] })) {
      offset = update.update_id + 1
      await answer(update)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    await sleep(5_000)
  }
}
