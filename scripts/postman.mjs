// Turns openapi.json into a small Postman collection, ordered the way a new customer needs it.
import { readFileSync, writeFileSync } from 'node:fs'
import converter from 'openapi-to-postmanv2'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const spec = JSON.parse(read('../openapi/openapi.json'))
const pretty = (value) => JSON.stringify(value, null, 2)

const SPENDS_TRX = 'WARNING: this runs on TRON mainnet and spends real TRX from your prepaid balance. There is no test network.'
const NEW_KEY_EACH_TIME =
  'Postman makes a new `idempotencyKey` for every Send, so every Send is a new paid order. In your own code, save the key with the order and reuse it to retry.'
const SAVE_OPERATION_ID = [
  'const answer = pm.response.json()',
  "if (answer.operationId) pm.collectionVariables.set('operationId', answer.operationId)",
]

const FOLDERS = [
  {
    name: '1. Try it without a key',
    description: 'Live prices. No account and no API key needed.',
    requests: [{ use: 'getRate' }, { use: 'getPriceFeed' }, { use: 'getPriceHistory' }],
  },
  {
    name: '2. Rent energy',
    description:
      'Set the `apiKey` and `address` variables first. `address` is the wallet you send USDT from. Run Estimate before Execute. A rental lasts 1 hour and covers energy only, not bandwidth.',
    requests: [
      {
        use: 'estimateRelay',
        name: 'Estimate a rental',
        body: { chain: 'tron', mode: 'delegate_energy', payload: { target_address: '{{address}}', energy_amount: 65000, duration_seconds: 3600 } },
      },
      {
        use: 'executeRelay',
        name: 'Execute: rent energy (spends TRX)',
        note: `${SPENDS_TRX}\n\n${NEW_KEY_EACH_TIME}`,
        body: {
          chain: 'tron',
          mode: 'delegate_energy',
          idempotencyKey: '{{$guid}}',
          payload: { target_address: '{{address}}', energy_amount: 65000, duration_seconds: 3600 },
        },
        script: SAVE_OPERATION_ID,
      },
      { use: 'getOperation', name: 'Get the rental', note: 'The energy is on the address when `status` is `completed`.' },
    ],
  },
  {
    name: '3. Send USDT without TRX',
    description: [
      'Postman can not sign a TRON transaction. Do that step yourself, outside Postman:',
      '',
      '1. Run **Build the transfer**.',
      '2. Copy `unsignedTxs[0].tx` and sign it in your own code, for example with TronWeb. Never paste a private key into Postman.',
      '3. Put the signed transaction, as JSON, in the `signedTransaction` variable. It expires a few minutes after step 1.',
      '4. Run **Execute**.',
    ].join('\n'),
    requests: [
      {
        use: 'constructTransaction',
        name: 'Build the transfer',
        body: {
          chain: 'tron',
          mode: 'sponsored_broadcast',
          senderAddress: '{{address}}',
          contractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
          functionSelector: 'transfer(address,uint256)',
          parameter: [
            { type: 'address', value: '{{recipient}}' },
            { type: 'uint256', value: '1000000' },
          ],
        },
      },
      {
        use: 'executeRelay',
        name: 'Execute: relay the signed transfer (spends TRX, moves USDT)',
        note: `${SPENDS_TRX} It also moves the USDT.\n\n${NEW_KEY_EACH_TIME}`,
        rawBody: pretty({ chain: 'tron', mode: 'sponsored_broadcast', idempotencyKey: '{{$guid}}', payload: { signed_tx: 'SIGNED' } })
          .replace('"SIGNED"', '{{signedTransaction}}'),
        script: SAVE_OPERATION_ID,
      },
      { use: 'getOperation', name: 'Get the transfer', note: 'The transfer is on the blockchain when `status` is `completed`.' },
    ],
  },
  {
    name: '4. Balance',
    description: 'Relays and rentals are paid from a prepaid TRX balance.',
    requests: [
      { use: 'getBalance' },
      { use: 'getDepositAddress' },
      { use: 'listTransactions' },
      { use: 'listOperations', name: 'List everything you ordered' },
    ],
  },
]

const VARIABLES = [
  { key: 'baseUrl', value: spec.servers[0].url },
  { key: 'apiKey', value: '', description: 'Your key from https://dash.tronergy.io. Never save a key in a public fork. To use Postman Vault instead, see the collection description.' },
  { key: 'address', value: '', description: 'Your TRON wallet address' },
  { key: 'recipient', value: '', description: 'The TRON address that gets the USDT' },
  { key: 'signedTransaction', value: '{}', description: 'The signed transaction as JSON, see folder 3' },
  { key: 'operationId', value: '', description: 'Filled in by Execute' },
]

const OVERVIEW = `Tronergy API: rent TRON energy and send USDT (TRC-20) from wallets that hold no TRX.

Start with "Current energy price". It needs no account and returns a live price.

For the other requests:
1. Create an API key at https://dash.tronergy.io
2. Put it in the apiKey variable of a private fork, never of a public one. To use Postman Vault instead, save the key there as tronergy-api-key, open the Authorization tab of this collection and replace {{apiKey}} with {{vault:tronergy-api-key}}
3. Run Estimate before Execute

Execute runs on TRON mainnet and spends real TRX from your prepaid balance. There is no test network.

Docs: https://docs.tronergy.io`

const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods)
    .filter(([, operation]) => operation.operationId)
    .map(([method, operation]) => ({ ...operation, method: method.toUpperCase(), path })),
)

const convert = () =>
  new Promise((done, fail) => {
    const options = { folderStrategy: 'Tags', requestParametersResolution: 'Example', exampleParametersResolution: 'Example' }
    converter.convertV2({ type: 'string', data: read('../openapi/openapi.json') }, options, (error, result) => {
      if (error || !result.result) return fail(error ?? new Error(result.reason))
      return done(result.output[0].data)
    })
  })

const converted = (await convert()).item.flatMap((folder) => folder.item)

function savedAnswer(operation, request) {
  const [status, response] = Object.entries(operation.responses).filter(([code]) => code.startsWith('2')).at(-1)
  const { example } = response.content['application/json']
  if (!example) throw new Error(`${operation.operationId} has no example answer`)
  return {
    name: 'Example answer',
    originalRequest: request,
    code: Number(status),
    status: { 200: 'OK', 202: 'Accepted' }[status],
    header: [{ key: 'Content-Type', value: 'application/json' }],
    _postman_previewlanguage: 'json',
    body: pretty(example),
  }
}

function item({ use, name, note, body, rawBody, script }) {
  const operation = operations.find(({ operationId }) => operationId === use)
  const { request } = converted.find((candidate) => candidate.name === operation.summary)
  const isPublic = operation.security?.length === 0
  const description = [note, request.description?.content, isPublic && 'No API key needed.'].filter(Boolean).join('\n\n')
  const raw = rawBody ?? (body && pretty(body))
  const variable = request.url.variable.map(({ key }) => ({ key, value: '{{operationId}}' }))
  const query = request.url.query.map(({ key, value, description: text }) => ({
    key,
    value,
    description: text?.content.replace(/^\(Required\) | ?\(This can only be one of [^)]*\)/g, ''),
    ...(!isPublic && !text?.content.startsWith('(Required)') && { disabled: true }),
  }))
  const sentQuery = query.filter(({ disabled }) => !disabled).map(({ key, value }) => `${key}=${value}`).join('&')
  const cleanRequest = {
    method: request.method,
    header: raw ? [{ key: 'Content-Type', value: 'application/json' }] : [],
    url: {
      raw: `{{baseUrl}}/${request.url.path.join('/')}${sentQuery && `?${sentQuery}`}`,
      host: request.url.host,
      path: request.url.path,
      ...(query.length > 0 && { query }),
      ...(variable.length > 0 && { variable }),
    },
    description,
    ...(isPublic && { auth: { type: 'noauth' } }),
    ...(raw && { body: { mode: 'raw', raw, options: { raw: { language: 'json' } } } }),
  }
  return {
    name: name ?? operation.summary,
    ...(script && { event: [{ listen: 'test', script: { type: 'text/javascript', exec: script } }] }),
    request: cleanRequest,
    response: [savedAnswer(operation, cleanRequest)],
  }
}

const collection = {
  info: {
    _postman_id: '6f0d4b1e-52c7-4f0c-9a53-1d2f6e8c7a10',
    name: 'Tronergy API',
    description: OVERVIEW,
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  auth: {
    type: 'apikey',
    apikey: [
      { key: 'key', value: 'x-api-key', type: 'string' },
      { key: 'value', value: '{{apiKey}}', type: 'string' },
      { key: 'in', value: 'header', type: 'string' },
    ],
  },
  variable: VARIABLES,
  item: FOLDERS.map(({ name, description, requests }) => ({ name, description, item: requests.map(item) })),
}

writeFileSync(new URL('../postman/tronergy.postman_collection.json', import.meta.url), `${pretty(collection)}\n`)
