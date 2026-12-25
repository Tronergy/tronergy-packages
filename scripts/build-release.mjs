// node scripts/build-release.mjs js|python|php|n8n|langchain
// Builds the files of one GitHub release into build/release/<name>.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isMain } from './is-main.mjs'
import { versions } from './release.mjs'

const RELEASES = 'https://github.com/Tronergy/tronergy-packages/releases/download'
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const run = (command, args) => execFileSync(command, args, { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] })

const builders = {
  js: (out) => {
    run('npm', ['--prefix', 'packages/js', 'run', 'build'])
    run('npm', ['pack', './packages/js', '--ignore-scripts', '--pack-destination', out])
  },
  n8n: (out) => {
    run('npm', ['--prefix', 'packages/n8n-nodes-tronergy', 'run', 'build'])
    run('npm', ['pack', './packages/n8n-nodes-tronergy', '--ignore-scripts', '--pack-destination', out])
  },
  python: (out) => run('uv', ['build', '-q', '--wheel', 'packages/python', '--out-dir', out, '--no-create-gitignore']),
  langchain: (out) => run('uv', ['build', '-q', '--wheel', 'packages/langchain-tronergy', '--out-dir', out, '--no-create-gitignore']),
  // Composer reads packages.json as a package repository with this one package in it.
  php: (out, version, releases) => {
    const file = `tronergy-php-${version}.zip`
    run('git', ['archive', '--format=zip', `--output=${out}/${file}`, 'HEAD:packages/php'])
    const shasum = createHash('sha1').update(readFileSync(`${out}/${file}`)).digest('hex')
    const { config, ...manifest } = JSON.parse(readFileSync(`${ROOT}/packages/php/composer.json`, 'utf8'))
    const dist = { type: 'zip', url: `${releases}/php-v${version}/${file}`, shasum }
    const packages = { [manifest.name]: { [version]: { ...manifest, version, dist } } }
    writeFileSync(`${out}/packages.json`, `${JSON.stringify({ packages }, null, 2)}\n`)
  },
}

export function buildRelease(name, releases = RELEASES) {
  if (!builders[name]) throw new Error(`Choose one of: ${Object.keys(builders).join(', ')}`)
  const out = `${ROOT}build/release/${name}`
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  builders[name](out, versions[name]()[0], releases)
  return out
}

if (isMain(import.meta.url)) console.log(buildRelease(process.argv[2]))
