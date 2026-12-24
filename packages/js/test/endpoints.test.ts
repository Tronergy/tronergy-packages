import { TronergyError } from 'tronergy'
import { expect, test } from 'vitest'
import { operationFor, spec } from '../../../scripts/spec.mjs'
import { RECIPIENT, useMockApi } from './mock.js'

const mock = useMockApi()
const id = '00000000-0000-4000-8000-000000000003'

test('every endpoint of the API file is reachable through a method', async () => {
  const { prices, energy, relays, operations, batches, balance, webhooks, keys, checkout } = mock.client()
  const batch = { mode: 'delegate_energy' as const, items: [{ payload: {} }] }
  const transfer = { recipient: RECIPIENT, energy: 65_000 }
  const calls: PromiseLike<unknown>[] = [
    prices.current(),
    prices.feed(),
    prices.history({ hours: 24 }),
    energy.estimate({ address: RECIPIENT, energy: 65_000 }),
    energy.rent({ address: RECIPIENT, energy: 65_000 }),
    relays.build({ mode: 'sponsored_broadcast', functionSelector: 'approve(address,uint256)' }),
    relays.modes(),
    operations.get(id),
    operations.list(),
    operations.stats(),
    operations.cancel(id),
    operations.stream(id).next(),
    batches.submit(batch),
    batches.get(id),
    batches.retry(id),
    balance.get(),
    balance.depositAddress(),
    balance.accounts(),
    balance.stats(),
    balance.transactions(),
    balance.usage({ period: 'week' }),
    balance.alerts(id),
    webhooks.list(),
    webhooks.create({ url: 'https://example.com' }),
    webhooks.update(id, { isActive: false }),
    webhooks.delete(id),
    webhooks.rotateSecret(id),
    webhooks.test(id),
    webhooks.deliveries({ endpointId: id }),
    webhooks.redeliver(id),
    keys.list(),
    keys.revoke(id),
    checkout.offer(),
    checkout.price(65_000),
    checkout.quote(transfer),
    checkout.createOrder(transfer),
    checkout.getOrder(id, 'token'),
    checkout.reportPayment({ id, accessToken: 'token', txHash: 'ab'.repeat(32) }),
    checkout.payment('ab'.repeat(32)),
  ]
  for (const outcome of await Promise.allSettled(calls)) {
    if (outcome.status === 'rejected') expect(outcome.reason).toBeInstanceOf(TronergyError)
  }
  const reached = (await mock.log()).map(({ method, path }) => operationFor(method, path)?.operationId)
  const described = Object.values(spec.paths as Record<string, Record<string, { operationId?: string }>>)
    .flatMap((methods) => Object.values(methods))
    .flatMap(({ operationId }) => operationId ?? [])
  expect(new Set(reached)).toEqual(new Set(described))
})

test('answers come without their wrapping', async () => {
  const { balance, webhooks, keys, relays } = mock.client()
  expect((await balance.depositAddress()).depositAddress).toMatch(/^T/)
  expect((await balance.accounts())[0]).toHaveProperty('balance')
  expect(await balance.alerts(id)).toHaveProperty('lowBalanceEnabled')
  expect((await webhooks.list())[0]).toHaveProperty('url')
  expect(await webhooks.update(id, { description: null })).toHaveProperty('isActive')
  expect(await webhooks.test(id)).toHaveProperty('eventType')
  expect(await webhooks.delete(id)).toBeUndefined()
  expect((await relays.modes())[0]).toHaveProperty('modes')
  const transactions = await balance.transactions()
  expect(transactions.items[0]).toHaveProperty('direction')
  expect(transactions.body).toHaveProperty('ok', true)
  for await (const key of keys.list()) expect(key).toHaveProperty('keyPrefix')
})
