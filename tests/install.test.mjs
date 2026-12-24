// Runs the install commands of the READMEs in clean containers, then reads one live public price with each package.
// By default the packages are built here, PHP from the last commit, and each registry name in a command is replaced by
// the built file. INSTALL_FROM=github does the same with the files of the published GitHub releases.
// INSTALL_FROM=registry runs the exact commands against npm, PyPI and Packagist. Needs Docker.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { buildRelease } from '../scripts/build-release.mjs'
import { versions } from '../scripts/release.mjs'

const GITHUB = 'https://github.com/Tronergy/tronergy-packages/releases/download'
const source = process.env.INSTALL_FROM ?? 'local'
assert.ok(['local', 'github', 'registry'].includes(source), `INSTALL_FROM=${source}`)
const PACKAGES = {
  js: { folder: 'js', name: 'tronergy', file: (version) => `tronergy-${version}.tgz` },
  python: { folder: 'python', name: 'tronergy', file: (version) => `tronergy-${version}-py3-none-any.whl` },
  langchain: { folder: 'langchain-tronergy', name: 'langchain-tronergy', file: (version) => `langchain_tronergy-${version}-py3-none-any.whl` },
  php: { folder: 'php', name: 'tronergy/tronergy-php' },
  n8n: { folder: 'n8n-nodes-tronergy', name: 'n8n-nodes-tronergy', file: (version) => `n8n-nodes-tronergy-${version}.tgz` },
}
let releases = GITHUB
let server

before(async () => {
  if (source !== 'local') return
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
  for (const name of Object.keys(PACKAGES)) buildRelease(name, releases)
})
after(() => server?.close())

function installCommand(name) {
  const { folder, name: registryName, file } = PACKAGES[name]
  const readme = readFileSync(new URL(`../packages/${folder}/README.md`, import.meta.url), 'utf8')
  const command = /## Install\n[\s\S]*?```sh\n([\s\S]*?)```/.exec(readme)[1]
  assert.ok(command.endsWith(` ${registryName}\n`), command)
  if (source === 'registry') return command
  const release = `${releases}/${name}-v${versions[name]()[0]}`
  if (!file) return `composer config repositories.tronergy composer ${release}\n${command}`
  return command.replace(` ${registryName}\n`, ` ${release}/${file(versions[name]()[0])}\n`)
}
/** A registry could still have an older version, so every test prints the one it installed. */
const assertVersion = (name, output) => assert.equal(/^VERSION v?(\S+)$/m.exec(output)?.[1], versions[name]()[0])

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
    echo "VERSION $(node -p 'require("./node_modules/tronergy/package.json").version')"
    echo "const { Tronergy } = require('tronergy'); new Tronergy().prices.current().then((rate) => console.log('REQUIRED', rate.priceTrx))" > price.cjs
    node price.cjs
    npx --no-install tronergy price`)
  assert.match(output, PRICE)
  assertVersion('js', output)
  assert.match(output, /^REQUIRED \d+\.\d+$/m)
  assert.match(output, /^65,000 energy for 1 hour: \d+\.\d+ TRX$/m)
})

test('Python', async () => {
  const output = await inContainer('python:3.9-slim', `
    ${installCommand('python')}
    python -c "from tronergy import Tronergy; print('PRICE', Tronergy().price(65_000).price_trx)"
    python -c "from importlib.metadata import version; print('VERSION', version('tronergy'))"`)
  assert.match(output, PRICE)
  assertVersion('python', output)
})

test('LangChain', async () => {
  const output = await inContainer('python:3.10-slim', `
    ${installCommand('langchain')}
    python -c "from langchain_tronergy import get_tools; print('PRICE', get_tools()[0].invoke({'energy': 65_000})['price_trx'])"
    python -c "from importlib.metadata import version; print('VERSION', version('langchain-tronergy'))"`)
  assert.match(output, PRICE)
  assertVersion('langchain', output)
})

test('PHP', async () => {
  const output = await inContainer('composer:2.8.12', `
    mkdir /tmp/app && cd /tmp/app && echo '{}' > composer.json
    ${source === 'local' ? 'composer config secure-http false' : ''}
    ${installCommand('php')}
    php -r 'require "vendor/autoload.php"; echo "PRICE ", (new Tronergy\\Tronergy())->price(65_000)->getPriceTrx(), "\\nVERSION ", Composer\\InstalledVersions::getPrettyVersion("tronergy/tronergy-php"), "\\n";'`)
  assert.match(output, PRICE)
  assertVersion('php', output)
})

test('n8n', async () => {
  const workflow = {
    id: 'price', name: 'price', active: false, settings: {},
    nodes: [
      { id: '1', name: 'Start', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0], parameters: {} },
      { id: '2', name: 'Price', type: 'n8n-nodes-tronergy.tronergy', typeVersion: 1, position: [200, 0], parameters: { operation: 'getPrice', energy: 65000 } },
    ],
    connections: { Start: { main: [[{ node: 'Price', type: 'main', index: 0 }]] } },
  }
  const output = await inContainer('docker.n8n.io/n8nio/n8n:3.7.5', `
    export N8N_DIAGNOSTICS_ENABLED=false
    ${installCommand('n8n')}
    echo "VERSION $(node -p 'require("./node_modules/n8n-nodes-tronergy/package.json").version')"
    echo '${JSON.stringify(workflow)}' > /tmp/price.json
    n8n import:workflow --input=/tmp/price.json
    n8n execute --id=price --rawOutput`)
  assertVersion('n8n', output)
  assert.match(output, /"priceTrx": "\d+\.\d+"/)
})
