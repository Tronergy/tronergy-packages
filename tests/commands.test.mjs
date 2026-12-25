// Each command must do its work, or fail, from any folder. A command that does nothing and ends with 0 looks like a pass.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { makePlaces } from './places.mjs'

const { places, remove } = makePlaces()
after(remove)

for (const [place, root] of Object.entries(places)) {
  const run = (file, ...args) => spawnSync(process.execPath, [join(root, file), ...args], { encoding: 'utf8' })

  test(`the examples answer from ${place}`, () => {
    const compared = run('examples/compare-energy-cost/compare.mjs')
    assert.equal(compared.status, 0, compared.stderr)
    assert.match(compared.stdout, /RENT/)
    const scored = run('examples/agent-fee-cases/score.mjs')
    assert.equal(scored.status, 0, scored.stderr)
    assert.match(scored.stdout, /\d+ of 20/)
    assert.equal(run('examples/agent-fee-cases/score.mjs', 'no-such-file.json').status, 2)
    for (const [file, answer] of [['order-size-check/check.mjs', /Missing 65000: lowest/], ['renewal-replay/replay.mjs', /renewals, \d+ backup quotes/]]) {
      const { status, stdout, stderr } = run(`examples/${file}`)
      assert.equal(status, 0, stderr)
      assert.match(stdout, answer)
    }
  })

  test(`the release commands refuse an unknown package from ${place}`, () => {
    for (const file of ['scripts/release.mjs', 'scripts/build-release.mjs']) {
      const { status, stderr } = run(file, 'no-such-package')
      assert.equal(status, 1, file)
      assert.match(stderr, /Choose one of/)
    }
  })

  test(`the stand-in for the API starts from ${place}`, async () => {
    const child = spawn(process.execPath, [join(root, 'tests/mock-api.mjs')], { env: { ...process.env, PORT: '0' } })
    const first = await new Promise((done) => {
      child.stdout.once('data', (chunk) => done(String(chunk)))
      child.once('close', () => done('ended without a server'))
    })
    child.kill()
    assert.match(first, /^http:\/\/127\.0\.0\.1:\d+\/api/)
  })
}

test('the modules can be imported by a program without a file', () => {
  const code = "await import('./scripts/build-release.mjs'); await import('./tests/mock-api.mjs'); await import('./examples/agent-fee-cases/score.mjs'); await import('./examples/compare-energy-cost/compare.mjs')"
  const { status, stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', code, 'js'], { cwd: places['a symlinked folder'], encoding: 'utf8' })
  assert.deepEqual([status, stdout], [0, ''], stderr)
})

test('no other file compares the started program by hand', () => {
  const { stdout } = spawnSync('git', ['grep', '--untracked', '-lF', 'process.argv[1]'], { cwd: places['a symlinked folder'], encoding: 'utf8' })
  assert.deepEqual(stdout.split('\n').filter((file) => file && file !== 'tests/commands.test.mjs'), [])
})
