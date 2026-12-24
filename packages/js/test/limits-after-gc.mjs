// Started by limits.test.ts with --expose-gc. Asks a server that never answers and counts the calls that ended.
import { createServer } from 'node:http'
import { Tronergy } from 'tronergy'

const CALLS = 20
const LIMIT_MS = 400
const server = createServer((request, response) => {
  if (!request.url.includes('/begins')) return
  response.writeHead(200, { 'content-type': 'application/json' })
  response.write('{"ok":')
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const { port } = server.address()
const silent = new Tronergy({ apiKey: 'omk_test0000.local', baseUrl: `http://127.0.0.1:${port}`, maxRetries: 0 })
const cut = new Tronergy({ apiKey: 'omk_test0000.local', baseUrl: `http://127.0.0.1:${port}/begins`, maxRetries: 0 })

const own = new Tronergy({
  apiKey: 'omk_test0000.local',
  baseUrl: `http://127.0.0.1:${port}`,
  maxRetries: 0,
  fetch: (request) => fetch(request),
})

const abortLater = () => {
  const controller = new AbortController()
  setTimeout(() => controller.abort(), LIMIT_MS)
  return controller.signal
}
const cases = {
  timeout: () => silent.balance.get({ timeoutMs: LIMIT_MS }),
  timeoutInBody: () => cut.balance.get({ timeoutMs: LIMIT_MS }),
  abort: () => silent.balance.get({ signal: abortLater() }),
  abortWithTimeoutSignal: () => silent.balance.get({ signal: AbortSignal.timeout(LIMIT_MS) }),
  timeoutWithOwnFetch: () => own.balance.get({ timeoutMs: LIMIT_MS }),
  streamTimeout: () => silent.operations.stream('x', { timeoutMs: LIMIT_MS }).next(),
  streamAbort: () => silent.operations.stream('x', { signal: abortLater() }).next(),
}
const ended = Object.fromEntries(Object.keys(cases).map((name) => [name, {}]))
for (const [name, call] of Object.entries(cases)) {
  for (let index = 0; index < CALLS; index += 1) {
    call().catch(({ code }) => {
      ended[name][code] = (ended[name][code] ?? 0) + 1
    })
  }
}
const collecting = setInterval(globalThis.gc, 20)
setTimeout(() => {
  clearInterval(collecting)
  console.log(JSON.stringify(ended))
  process.exit()
}, LIMIT_MS * 5)
