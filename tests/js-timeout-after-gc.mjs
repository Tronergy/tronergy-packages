// Started by js.test.mjs with --expose-gc. Asks a server that never answers, or stops in the middle, and counts the calls that ended.
import { createServer } from 'node:http'
import { Tronergy } from '../packages/js/dist/index.js'

const CALLS = 20
const TIMEOUT_MS = 400
const server = createServer((request, response) => {
  if (request.url.startsWith('/begins')) response.writeHead(200, { 'content-type': 'application/json' }).write('{"ok":')
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const client = (path) =>
  new Tronergy({
    baseUrl: `http://127.0.0.1:${server.address().port}${path}`,
    timeoutMs: TIMEOUT_MS,
    maxRetries: 0,
    ...(process.argv[2] && { fetch: (request) => fetch(request) }),
  })
const ended = { silent: 0, cutOff: 0 }
for (let index = 0; index < CALLS; index += 1) {
  client('').price().catch(() => (ended.silent += 1))
  client('/begins').price().catch(() => (ended.cutOff += 1))
}
setInterval(globalThis.gc, 20)
setTimeout(() => {
  console.log(JSON.stringify(ended))
  process.exit()
}, TIMEOUT_MS * 5)
