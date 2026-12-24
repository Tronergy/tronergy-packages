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

test('install commands name the current versions, and a registry name only where it is ours', () => {
  const links = texts.flatMap(([file, text]) => [...text.matchAll(/releases\/download\/(\w+)-v([\d.]+\d)(?:\/\S*?-(\d+\.\d+\.\d+)[-.])?/g)].map((link) => [file, ...link]))
  assert.ok(links.length >= 5)
  for (const [file, , name, tag, inFile] of links) {
    const [version] = versions[name]()
    assert.deepEqual([tag, inFile ?? version], [version, version], file)
  }
  for (const [file, text] of texts) {
    const withoutNpm = text.replaceAll(/npm install tronergy(?![\w@/-])/g, '')
    assert.doesNotMatch(withoutNpm, /(npm (i|install|add)|yarn add|pnpm add|pip3? install|uv (add|pip install)) (@tronergy|tronergy)/, file)
  }
})

test('no generated push script or environment file is committed', () => {
  assert.doesNotMatch(files, /git_push\.sh|(^|\/)\.env/m)
})
