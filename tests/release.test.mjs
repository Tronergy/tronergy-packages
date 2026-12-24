import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { versions } from '../scripts/release.mjs'

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' })

for (const [name, read] of Object.entries(versions)) {
  test(`${name}: the version is the same everywhere`, () => {
    const found = read()
    assert.match(found[0] ?? '', /^\d+\.\d+\.\d+$/)
    assert.deepEqual(new Set(found).size, 1, found.join(', '))
  })
}

const texts = files.split('\n').filter((file) => /\.(md|py|php|ts|mjs|json|yaml)$/.test(file) && !/lock\.json$|^tests\/|^PUBLISHING\.md$/.test(file))
  .map((file) => [file, readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')])

/** The registry command of each package, as customers type it. */
const COMMANDS = {
  js: 'npm install tronergy',
  python: 'pip install tronergy',
  langchain: 'pip install langchain-tronergy',
  php: 'composer require tronergy/tronergy-php',
  n8n: 'npm install --omit=peer --ignore-scripts n8n-nodes-tronergy',
}
const FOLDERS = { js: 'js', python: 'python', langchain: 'langchain-tronergy', php: 'php', n8n: 'n8n-nodes-tronergy' }

test('the README of each package and the main README have the same install command', () => {
  assert.deepEqual(Object.keys(COMMANDS).sort(), Object.keys(versions).sort())
  const text = (file) => texts.find(([name]) => name === file)[1]
  for (const [name, command] of Object.entries(COMMANDS)) {
    assert.ok(text(`packages/${FOLDERS[name]}/README.md`).split('\n').includes(command), name)
    assert.ok(text('README.md').includes(`\`${command}\``), name)
  }
})

test('texts install only packages that are ours, and links name the current version', () => {
  const ours = new Set(Object.values(COMMANDS).map((command) => command.split(' ').at(-1)))
  for (const [file, text] of texts) {
    for (const [, name] of text.matchAll(/(?:npm (?:i|install|add)|yarn add|pnpm add|pip3? install|uv (?:add|pip install)|composer require)(?: -\S+)* (@?[\w./-]*tronergy[\w/-]*)/g)) {
      assert.ok(ours.has(name), `${file}: ${name}`)
    }
    for (const [, name, version] of text.matchAll(/releases\/download\/(\w+)-v([\d.]+\d)/g)) assert.equal(version, versions[name]()[0], file)
    assert.doesNotMatch(text, /not on (npm|PyPI|Packagist)|it is not ours/, file)
  }
})

test('no generated push script or environment file is committed', () => {
  assert.doesNotMatch(files, /git_push\.sh|(^|\/)\.env/m)
})
