import { existsSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** True when Node was started with this file, also through a symlink or from a folder with a space. */
export function isMain(url) {
  const [, started] = process.argv
  return Boolean(started) && existsSync(started) && realpathSync(started) === realpathSync(fileURLToPath(url))
}
