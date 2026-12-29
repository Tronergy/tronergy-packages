// Passes requests on to a real TRON node, except the broadcast: that one is logged and answered here.
// The state that depends on a broadcast or a rental is played here too, because neither reaches the network.
//   GET  /__broadcasts   what would have been sent since the last read
//   POST /__state {energy, outcome, aheadMs, broadcastAnswer, swap}
//        energy: what every address has. outcome: SUCCESS or FAILED once broadcast transfers are final, else null.
//        aheadMs: how far the clock of the final blocks runs ahead
//        broadcastAnswer: "lost" closes the connection after the broadcast arrived, "slowEnd" ends the answer 50 ms late
//        swap: [recipient, other], two addresses in hex. The node builds each transfer for the other one, so its bytes
//        and its hash are a real transfer that nobody asked for
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'

const UPSTREAM = process.env.TRON_UPSTREAM ?? 'https://api.trongrid.io'
const START = { energy: 65_000, outcome: null, aheadMs: 0, broadcastAnswer: null, swap: null }
let broadcasts = []
let state = START
const sent = new Set()

createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request) body += chunk
  const reply = (value, status = 200) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(typeof value === 'string' ? value : JSON.stringify(value))
  }
  if (request.url === '/__broadcasts') {
    reply(broadcasts)
    broadcasts = []
    return
  }
  if (request.url === '/__state') {
    state = { ...START, ...JSON.parse(body) }
    return reply(state)
  }
  if (request.url.endsWith('/getaccountresource')) return reply({ EnergyLimit: state.energy + 1_000, EnergyUsed: 1_000 })
  if (request.url.endsWith('/walletsolidity/gettransactioninfobyid')) {
    const id = JSON.parse(body).value
    if (!state.outcome || !sent.has(id)) return reply({})
    const failed = state.outcome === 'FAILED'
    return reply({
      id, blockNumber: 1, blockTimeStamp: Date.now(), receipt: { result: failed ? 'OUT_OF_ENERGY' : 'SUCCESS' }, ...(failed && { result: 'FAILED' }),
    })
  }
  if (request.url.endsWith('/broadcasttransaction')) {
    const transaction = JSON.parse(body)
    sent.add(transaction.txID)
    broadcasts.push(transaction)
    if (state.broadcastAnswer === 'lost') return request.socket.destroy()
    if (state.broadcastAnswer === 'slowEnd') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.write(JSON.stringify({ result: true, txid: transaction.txID }))
      await sleep(50)
      return response.end()
    }
    return reply({ result: true, txid: transaction.txID })
  }
  if (state.swap) body = body.replaceAll(...state.swap)
  const ask = () =>
    fetch(UPSTREAM + request.url, {
      method: request.method,
      headers: { 'content-type': 'application/json' },
      body: request.method === 'GET' ? undefined : body,
    })
  let answer = await ask()
  // The public node blocks an address for 5 seconds after too many requests.
  for (let retries = 0; [403, 429].includes(answer.status) && retries < 4; retries += 1) {
    await sleep(6_000)
    answer = await ask()
  }
  const text = await answer.text()
  if (request.url.split('?')[0].endsWith('/walletsolidity/getnowblock') && answer.ok) {
    const block = JSON.parse(text)
    block.block_header.raw_data.timestamp += state.aheadMs
    return reply(block)
  }
  reply(text, answer.status)
}).listen(Number(process.env.PORT ?? 4011))
