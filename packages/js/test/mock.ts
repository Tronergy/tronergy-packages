import type { AddressInfo } from 'node:net'
import { Tronergy, type TronergyOptions } from 'tronergy'
import { afterAll, beforeAll, beforeEach } from 'vitest'
import { startMockApi, TEST_KEY } from '../../../tests/mock-api.mjs'

export { FAILING_ADDRESS, REVERTING_ADDRESS, TEST_KEY, TEST_WALLET } from '../../../tests/mock-api.mjs'

export const RECIPIENT = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'

export interface LoggedRequest {
  method: string
  path: string
  // biome-ignore lint/suspicious/noExplicitAny: tests read whatever was sent
  body: any
  userAgent: string
  withKey: boolean
}

interface Failure {
  times: number
  status?: number
  retryAfter?: number | string
  body?: unknown
  lost?: 'request' | 'answer'
  delayMs?: number
}

/** The stand-in for the API, started for one test file and reset before each test. */
export function useMockApi() {
  let api: Awaited<ReturnType<typeof startMockApi>>
  const post = (path: string, body: object) => fetch(api.url + path, { method: 'POST', body: JSON.stringify(body) })
  const mock = {
    url: () => api.url,
    port: () => (api.server.address() as AddressInfo).port,
    client: (options: TronergyOptions = {}) => new Tronergy({ apiKey: TEST_KEY, baseUrl: api.url, ...options }),
    fail: (failure: Failure) => post('/__fail', failure),
    operations: (list: { count: number; newPerRead?: number }) => post('/__operations', list),
    checkout: (steps: { status: string; payment?: string; creditReason?: string }[]) => post('/__checkout', { steps }),
    log: async (): Promise<LoggedRequest[]> => (await fetch(`${api.url}/__log`)).json(),
  }
  beforeAll(async () => {
    api = await startMockApi()
  })
  beforeEach(async () => {
    await Promise.all([mock.fail({ times: 0 }), post('/__operations', {}), post('/__checkout', {})])
    await mock.log()
  })
  afterAll(() => {
    api.server.closeAllConnections()
    api.server.close()
  })
  return mock
}

/** Resolves with the error, so that a test can look at it. */
export async function errorOf<Expected extends Error>(
  promise: PromiseLike<unknown>,
  type: abstract new (...args: never[]) => Expected,
): Promise<Expected> {
  try {
    await promise
  } catch (error) {
    if (error instanceof type) return error
    throw error
  }
  throw new Error(`Expected ${type.name}, but it worked`)
}
