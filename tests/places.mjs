// The same repository in folders where a program can look for itself in the wrong place.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

function copyTo(root) {
  mkdirSync(root)
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n')
  for (const file of files) if (/^(examples|scripts|tests|openapi|fixtures|packages\/[^/]+\/[^/]+\.(json|toml|md)|package\.json)/.test(file)) cpSync(join(ROOT, file), join(root, file))
  symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'))
  return root
}

/** On macOS /tmp is itself a symlink. Call remove() at the end. */
export function makePlaces() {
  const folder = mkdtempSync('/tmp/tronergy-places-')
  symlinkSync(ROOT, join(folder, 'link'))
  return {
    places: {
      'a symlinked folder': join(folder, 'link'),
      '/tmp': copyTo(join(folder, 'plain')),
      'a folder with a space': copyTo(join(realpathSync(folder), 'with a space')),
    },
    remove: () => rmSync(folder, { recursive: true, force: true }),
  }
}
