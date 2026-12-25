// npm run release js|python|php|n8n|langchain
// Pushes a version tag, and .github/workflows/release.yml builds the files and puts them in a GitHub release.
// It never publishes to npm, PyPI or Packagist.
//
// npm run release php-packagist
// Publishes the PHP package: copies packages/php to its own repository, because Packagist reads composer.json from the
// root of a repository. See PUBLISHING.md.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isMain } from './is-main.mjs'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const PHP_REPOSITORY = 'git@github.com:Tronergy/tronergy-php.git'

/** Every place a version is written down, per package. */
export const versions = {
  js: () => [
    JSON.parse(read('packages/js/package.json')).version,
    JSON.parse(read('packages/js/package-lock.json')).version,
    /^## (\S+)/m.exec(read('packages/js/CHANGELOG.md'))?.[1],
  ],
  python: () => [
    /^version = "([^"]+)"/m.exec(read('packages/python/pyproject.toml'))?.[1],
    /tronergy-python\/([\d.]+)/.exec(read('packages/python/src/tronergy/client.py'))?.[1],
    /^__version__ = "([^"]+)"/m.exec(read('packages/python/src/tronergy/__init__.py'))?.[1],
    /^## (\S+)/m.exec(read('packages/python/CHANGELOG.md'))?.[1],
  ],
  langchain: () => [
    /^version = "([^"]+)"/m.exec(read('packages/langchain-tronergy/pyproject.toml'))?.[1],
    /langchain-tronergy\/([\d.]+)/.exec(read('packages/langchain-tronergy/src/langchain_tronergy/__init__.py'))?.[1],
    /^## (\S+)/m.exec(read('packages/langchain-tronergy/CHANGELOG.md'))?.[1],
  ],
  n8n: () => [
    JSON.parse(read('packages/n8n-nodes-tronergy/package.json')).version,
    JSON.parse(read('packages/n8n-nodes-tronergy/package-lock.json')).version,
  ],
  php: () => [
    /tronergy-php\/([\d.]+)/.exec(read('packages/php/src/Tronergy.php'))?.[1],
    /^## (\S+)/m.exec(read('packages/php/CHANGELOG.md'))?.[1],
  ],
}

function release(target) {
  const name = target === 'php-packagist' ? 'php' : target
  if (!versions[name]) throw new Error(`Choose one of: ${Object.keys(versions).join(', ')}`)
  const [version, ...others] = versions[name]()
  if (others.some((other) => other !== version)) throw new Error(`The versions differ: ${[version, ...others].join(', ')}`)

  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', cwd: new URL('..', import.meta.url) }).trim()
  if (git('status', '--porcelain')) throw new Error('Commit your changes first')
  if (git('branch', '--show-current') !== 'main') throw new Error('Releases are made from main')

  if (target === 'php-packagist') {
    const commit = git('subtree', 'split', '--prefix=packages/php')
    git('push', PHP_REPOSITORY, `${commit}:refs/heads/main`, `${commit}:refs/tags/v${version}`)
    return `Pushed v${version} to ${PHP_REPOSITORY}. Packagist picks it up.`
  }
  const tag = `${name}-v${version}`
  git('tag', tag)
  git('push', 'origin', 'main', tag)
  return `Pushed ${tag}. GitHub Actions builds the release.`
}

if (isMain(import.meta.url)) console.log(release(process.argv[2]))
