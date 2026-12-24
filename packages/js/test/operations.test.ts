import {
  AuthenticationError,
  ConflictError,
  ConnectionError,
  NotFoundError,
  type Operation,
  OperationFailedError,
  RequestAbortedError,
  WaitTimeoutError,
} from 'tronergy'
import { describe, expect, test } from 'vitest'
import { errorOf, FAILING_ADDRESS, RECIPIENT, useMockApi } from './mock.js'

const mock = useMockApi()
const rent = async (address = RECIPIENT) => (await mock.client().energy.rent({ address, energy: 65_000 })).operationId
const fast = { intervalMs: 5 }

describe('wait', () => {
  test('returns the completed operation', async () => {
    const id = await rent()
    expect(await mock.client().operations.wait(id, fast)).toMatchObject({ id, status: 'completed' })
    expect((await mock.log()).filter(({ method }) => method === 'GET')).toHaveLength(2)
  })

  test('throws when the operation failed, with the operation on the error', async () => {
    const id = await rent(FAILING_ADDRESS)
    const error = await errorOf(mock.client().operations.wait(id, fast), OperationFailedError)
    expect(error.code).toBe('ENERGY_NOT_DELIVERED')
    expect(error.operation).toMatchObject({ id, status: 'failed' })
  })

  test.each(['voided', 'expired'])('%s is final and throws too', async (status) => {
    const answer = async () => Response.json({ ok: true, operation: { id: 'x', mode: 'm', createdAt: '', status } })
    const error = await errorOf(mock.client({ fetch: answer }).operations.wait('x', fast), OperationFailedError)
    expect(error.code).toBe(status.toUpperCase())
  })

  test('gives up after its time with what it read last', async () => {
    const id = await rent()
    const error = await errorOf(
      mock.client().operations.wait(id, { timeoutMs: 40, intervalMs: 1_000 }),
      WaitTimeoutError<Operation>,
    )
    expect(error.code).toBe('WAIT_TIMEOUT')
    expect(error.last?.status).toBe('pending')
  })

  test('goes on when a read fails for a moment', async () => {
    const id = await rent()
    await mock.fail({ times: 4, status: 502 })
    expect((await mock.client().operations.wait(id, fast)).status).toBe('completed')
    await mock.fail({ times: 2, lost: 'request' })
    expect((await mock.client().operations.wait(id, fast)).status).toBe('completed')
  })

  test('stops at once for an unknown ID or an abort', async () => {
    await errorOf(mock.client().operations.wait(crypto.randomUUID(), fast), NotFoundError)
    const id = await rent()
    const wait = mock.client().operations.wait(id, { intervalMs: 5_000, signal: AbortSignal.timeout(50) })
    await errorOf(wait, RequestAbortedError)
  })
})

describe('list', () => {
  test('one page, with the filters in the request', async () => {
    await mock.operations({ count: 5 })
    const page = await mock.client().operations.list({ status: ['failed', 'expired'], pageSize: 2 })
    expect(page.items.map(({ id }) => id)).toEqual(['operation-5', 'operation-4'])
    expect([page.total, page.page, page.pageSize, page.hasNextPage()]).toEqual([5, 1, 2, true])
    const [{ path } = { path: '' }] = await mock.log()
    expect(Object.fromEntries(new URLSearchParams(path.split('?')[1]))).toEqual({
      status: 'failed,expired',
      pageSize: '2',
    })
  })

  test('nextPage keeps the filters and ends after the last page', async () => {
    await mock.operations({ count: 3 })
    const first = await mock.client().operations.list({ mode: 'delegate_energy', pageSize: 2 })
    const second = await first.nextPage()
    expect(second?.items.map(({ id }) => id)).toEqual(['operation-1'])
    expect(await second?.nextPage()).toBeUndefined()
    expect((await mock.log()).at(-1)?.path).toContain('mode=delegate_energy')
  })

  test('for await reads every page and asks for no page after the last', async () => {
    await mock.operations({ count: 5 })
    const seen: string[] = []
    for await (const { id } of mock.client().operations.list({ pageSize: 2 })) seen.push(id)
    expect(seen).toEqual([5, 4, 3, 2, 1].map((number) => `operation-${number}`))
    expect(await mock.log()).toHaveLength(3)
  })

  test('for await reads only the pages it needs', async () => {
    await mock.operations({ count: 50 })
    for await (const { id } of mock.client().operations.list({ pageSize: 10 })) if (id === 'operation-45') break
    expect(await mock.log()).toHaveLength(1)
  })

  test('an entry that moved to the next page does not come twice', async () => {
    await mock.operations({ count: 6, newPerRead: 1 })
    const seen: string[] = []
    for await (const { id } of mock.client().operations.list({ pageSize: 3 })) seen.push(id)
    expect(seen).toEqual([6, 5, 4, 3, 2, 1].map((number) => `operation-${number}`))
  })

  test('an error on a later page reaches the loop', async () => {
    await mock.operations({ count: 4 })
    const loop = async () => {
      for await (const _ of mock.client({ maxRetries: 0 }).operations.list({ pageSize: 2 })) {
        await mock.fail({ times: 1, status: 401 })
      }
    }
    await errorOf(loop(), AuthenticationError)
  })
})

describe('cancel', () => {
  const id = '00000000-0000-4000-8000-000000000010'

  test('returns the new status, or a conflict when it is too late', async () => {
    expect((await mock.client().operations.cancel(id)).status).toBe('voided')
    await mock.fail({ times: 1, status: 409 })
    await errorOf(mock.client().operations.cancel(id), ConflictError)
  })

  test('is not repeated after a lost answer', async () => {
    await mock.fail({ times: 1, lost: 'answer' })
    await errorOf(mock.client().operations.cancel(id), ConnectionError)
    expect(await mock.log()).toHaveLength(1)
  })
})

describe('stream', () => {
  const id = '00000000-0000-4000-8000-000000000003'
  const sse = (text: string, close: boolean) => async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text))
        if (close) controller.close()
      },
    })
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }
  const event = (status: string) => `data: ${JSON.stringify({ id: 'x', payload: { operationId: id, status } })}\n\n`
  const statuses = async (stream: AsyncIterable<{ payload: { status?: string } }>) => {
    const seen: (string | undefined)[] = []
    for await (const { payload } of stream) seen.push(payload.status)
    return seen
  }

  test('yields the changes and ends after the final one, although the server keeps it open', async () => {
    expect(await statuses(mock.client().operations.stream(id))).toEqual(['executing', 'completed'])
    const open = sse(event('executing') + event('failed'), false)
    expect(await statuses(mock.client({ fetch: open }).operations.stream(id))).toEqual(['executing', 'failed'])
  })

  test('a stream that breaks off is an error, not an end', async () => {
    const cut = sse(event('executing'), true)
    await errorOf(statuses(mock.client({ fetch: cut }).operations.stream(id)), ConnectionError)
  })

  test('a refused or aborted stream throws at once', async () => {
    await errorOf(statuses(mock.client({ apiKey: 'wrong' }).operations.stream(id)), AuthenticationError)
    expect(await mock.log()).toHaveLength(1)
    const silent = mock.client({ fetch: sse(':heartbeat\n\n', false) })
    await errorOf(statuses(silent.operations.stream(id, { signal: AbortSignal.timeout(50) })), RequestAbortedError)
  })
})
