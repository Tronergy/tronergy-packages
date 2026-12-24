// Checks real API answers against openapi.json: the recorded ones in fixtures/, and with --live the public price endpoints.
import { readFileSync, readdirSync } from 'node:fs'
import { checkAnswer, spec } from './spec.mjs'

const answers = readdirSync('fixtures').map((file) => [file, JSON.parse(readFileSync(`fixtures/${file}`, 'utf8'))])

if (process.argv.includes('--live')) {
  const server = spec.servers[0].url
  for (const path of [
    '/relayer_tron/public/rate?energy=131000',
    '/relayer_tron/public/rate?energy=5',
    '/relayer_tron/public/price-feed',
    '/relayer_tron/public/price-history?hours=168',
    '/relayer_tron/public/price-history?hours=999',
    '/energy_shop/public/offer',
    '/gas_tank/portal/balance',
  ]) {
    const response = await fetch(server + path)
    answers.push([`live ${path}`, { request: { method: 'GET', path }, status: response.status, body: await response.json() }])
  }
}

let failed = 0
for (const [name, answer] of answers) {
  const problems = checkAnswer(answer)
  if (problems.length > 0) failed += 1
  for (const problem of problems) console.error(`${name}: ${problem}`)
}
console.log(`${answers.length - failed} of ${answers.length} answers match openapi.json`)
process.exit(failed > 0 ? 1 : 0)
