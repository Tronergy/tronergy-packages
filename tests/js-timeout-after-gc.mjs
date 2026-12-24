// Started by js.test.mjs with --expose-gc. Asks a server that never answers and counts the calls that ended.
import { createServer } from 'node:http'
import { Tronergy } from '../packages/js/dist/index.js'

const CALLS = 20
const TIMEOUT_MS = 400
const server = createServer(() => {})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const tronergy = new Tronergy({ baseUrl: `http://127.0.0.1:${server.address().port}`, timeoutMs: TIMEOUT_MS, maxRetries: 0 })
let ended = 0
for (let index = 0; index < CALLS; index += 1) tronergy.price().catch(() => (ended += 1))
setInterval(globalThis.gc, 20)
setTimeout(() => {
  console.log(JSON.stringify({ calls: CALLS, ended }))
  process.exit()
}, TIMEOUT_MS * 5)
