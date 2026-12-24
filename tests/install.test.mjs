// Runs the install commands of the READMEs in clean containers, then reads one live public price with each package.
// By default the release files are built from the last commit and served from here. With INSTALL_FROM=github the
// commands run unchanged against the published GitHub releases. Needs Docker.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { buildRelease } from '../scripts/build-release.mjs'
import { versions } from '../scripts/release.mjs'

const GITHUB = 'https://github.com/Tronergy/tronergy-packages/releases/download'
const published = process.env.INSTALL_FROM === 'github'
const FOLDERS = { js: 'js', python: 'python', php: 'php', n8n: 'n8n-nodes-tronergy' }
let releases = GITHUB
let server

before(async () => {
  if (published) return
  server = createServer((request, response) => {
    const [, name, file] = /^\/(\w+)-v[\d.]+\/([\w.-]+)$/.exec(request.url) ?? []
    try {
      response.end(readFileSync(new URL(`../build/release/${name}/${file}`, import.meta.url)))
    } catch {
      response.writeHead(404).end()
    }
  })
  await new Promise((done) => server.listen(0, done))
  releases = `http://host.docker.internal:${server.address().port}`
  for (const name of Object.keys(FOLDERS)) buildRelease(name, releases)
})
after(() => server?.close())

function installCommand(name) {
  const readme = readFileSync(new URL(`../packages/${FOLDERS[name]}/README.md`, import.meta.url), 'utf8')
  const command = /## Install\n[\s\S]*?```sh\n([\s\S]*?)```/.exec(readme)[1]
  if (name === 'js' && command.trim() === 'npm install tronergy') {
    return published ? command : `npm install ${releases}/js-v${versions.js()[0]}/tronergy-${versions.js()[0]}.tgz`
  }
  assert.ok(command.includes(`${GITHUB}/${name}-v${versions[name]()[0]}`))
  return command.replaceAll(GITHUB, releases)
}

const inContainer = (image, script) =>
  new Promise((done, fail) => {
    const args = ['run', '--rm', '--add-host=host.docker.internal:host-gateway', '--entrypoint', 'sh', image, '-euc', script]
    execFile('docker', args, { maxBuffer: 1e8 }, (error, stdout, stderr) => (error ? fail(new Error(stdout + stderr)) : done(stdout)))
  })
const PRICE = /^PRICE \d+\.\d+$/m

test('JavaScript, on Node.js 20', async () => {
  const output = await inContainer('node:20-alpine', `
    mkdir /tmp/app && cd /tmp/app && npm init -y > /dev/null
    ${installCommand('js')}
    echo "import { Tronergy } from 'tronergy'; console.log('PRICE', (await new Tronergy().prices.current(65000)).priceTrx)" > price.mjs
    node price.mjs
    echo "const { Tronergy } = require('tronergy'); new Tronergy().prices.current().then((rate) => console.log('REQUIRED', rate.priceTrx))" > price.cjs
    node price.cjs
    npx --no-install tronergy price`)
  assert.match(output, PRICE)
  assert.match(output, /^REQUIRED \d+\.\d+$/m)
  assert.match(output, /^65,000 energy for 1 hour: \d+\.\d+ TRX$/m)
})

test('Python', async () => {
  const output = await inContainer('python:3.9-slim', `
    ${installCommand('python')}
    python -c "from tronergy import Tronergy; print('PRICE', Tronergy().price(65_000).price_trx)"`)
  assert.match(output, PRICE)
})

test('PHP', async () => {
  const output = await inContainer('composer:2.8.12', `
    mkdir /tmp/app && cd /tmp/app && echo '{}' > composer.json
    ${published ? '' : 'composer config secure-http false'}
    ${installCommand('php')}
    php -r 'require "vendor/autoload.php"; echo "PRICE ", (new Tronergy\\Tronergy())->price(65_000)->getPriceTrx(), "\\n";'`)
  assert.match(output, PRICE)
})

test('n8n', async () => {
  const workflow = {
    id: 'price', name: 'price', active: false, settings: {},
    nodes: [
      { id: '1', name: 'Start', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0], parameters: {} },
      { id: '2', name: 'Price', type: '@tronergy/n8n-nodes-tronergy.tronergy', typeVersion: 1, position: [200, 0], parameters: { operation: 'getPrice', energy: 65000 } },
    ],
    connections: { Start: { main: [[{ node: 'Price', type: 'main', index: 0 }]] } },
  }
  const output = await inContainer('docker.n8n.io/n8nio/n8n:3.7.5', `
    export N8N_DIAGNOSTICS_ENABLED=false
    ${installCommand('n8n')}
    echo '${JSON.stringify(workflow)}' > /tmp/price.json
    n8n import:workflow --input=/tmp/price.json
    n8n execute --id=price --rawOutput`)
  assert.match(output, /"priceTrx": "\d+\.\d+"/)
})
