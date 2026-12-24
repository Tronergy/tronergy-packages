// Reads the public endpoints of the live API. No key, and nothing is ordered.
import { ServerError, Tronergy } from 'tronergy'
import { expect, test } from 'vitest'
import { RECIPIENT } from './mock.js'

const tronergy = new Tronergy()

test('live prices', async () => {
  const { prices } = tronergy
  const [rate, feed, history] = await Promise.all([
    prices.current(131_000),
    prices.feed(),
    prices.history({ hours: 24 }),
  ])
  expect(rate.billedEnergy).toBe(131_000)
  expect(Math.round(Number(rate.priceTrx) * 1e6)).toBe(Number(rate.priceSun))
  const { existingRecipient, newRecipient } = feed.usdtTransfer ?? {}
  expect(Number(newRecipient?.totalTrx)).toBeGreaterThan(Number(existingRecipient?.totalTrx))
  expect(history.points).toHaveLength(24)
})

test('live checkout offer and quote', async () => {
  const { checkout } = tronergy
  try {
    const offer = await checkout.offer()
    const quote = await checkout.quote({ recipient: RECIPIENT, energy: offer.minEnergy ?? 65_000 })
    expect(offer.payTo).toMatch(/^T/)
    expect(Number(quote.amountTrx)).toBeGreaterThan(0)
  } catch (error) {
    // The checkout can be paused. Then it has to say so in the described way.
    expect(error).toBeInstanceOf(ServerError)
    expect(['SHOP_DISABLED', 'SHOP_BUSY', 'PRICE_UNAVAILABLE']).toContain((error as ServerError).code)
  }
})
