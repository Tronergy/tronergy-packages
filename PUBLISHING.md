# Publishing

All packages are released as files on GitHub. The JavaScript package is also on npm as `tronergy`, since 24 December 2026. The others are not in a registry yet.

## Release on GitHub

| Package | Command | Release |
| --- | --- | --- |
| JavaScript | `npm run release js` | `js-v2.0.0` |
| Python | `npm run release python` | `python-v1.0.0` |
| PHP | `npm run release php` | `php-v1.0.0` |
| n8n node | `npm run release n8n` | `n8n-v1.0.0` |

The command refuses to run when there are uncommitted changes, the branch is not `main`, or the version differs between files. It pushes a version tag. `.github/workflows/release.yml` then builds the files and creates the release. It never publishes to a registry.

Before every release: `npm run check`. For a new version, change it in the places listed in `scripts/release.mjs` and in the install commands of the READMEs. For the JavaScript package run `npm version <version> --no-git-tag-version` in `packages/js` and add the version to its `CHANGELOG.md`. `npm run check` fails if one is missed. After the release, `INSTALL_FROM=github node --test tests/install.test.mjs` tries the published files. Never replace the files of a release: the lock files of customers hold their checksums.

## Later: publish to the registries

Until this is done for a package, texts for customers use only the links to our GitHub releases, never a package name on its own. First do the one-time setup below, then release on GitHub, then:

| Registry | Command |
| --- | --- |
| npm, `tronergy` | `gh workflow run publish.yml --ref js-v2.0.0` |
| PyPI, `tronergy` | `gh workflow run publish.yml --ref python-v1.0.0` |
| npm, `@tronergy/n8n-nodes-tronergy` | `gh workflow run publish.yml --ref n8n-v1.0.0` |
| Packagist, `tronergy/tronergy-php` | `npm run release php-packagist` |

`.github/workflows/publish.yml` runs only when a person starts it, for a version tag. n8n accepts a node for verification only with the npm provenance this gives. For Packagist the command copies `packages/php` to its own repository, because Packagist needs `composer.json` in the root.

Check first that the names are free. Afterwards change the install commands in the READMEs.

### One-time setup

Provenance works only while this repository is public.

#### npm, for `tronergy` and the n8n node

1. Sign in with a company account and create the free organisation `tronergy`. It owns the `@tronergy` scope.
2. Trusted publishing is set up in the settings of an existing package, so the first release needs a token: create a granular access token that can publish, and store it as the repository secret `NPM_TOKEN`.
3. Run the two npm commands from the table above.
4. In the settings of both packages, add a trusted publisher: organisation `Tronergy`, repository `tronergy-packages`, workflow `publish.yml`.
5. Delete the `NPM_TOKEN` secret and revoke the token.

#### PyPI

1. Sign in with a company account.
2. Under **Publishing**, add a pending publisher: project `tronergy`, owner `Tronergy`, repository `tronergy-packages`, workflow `publish.yml`, environment `pypi`. No token is needed, also not for the first release.
3. Run the PyPI command from the table above.

#### Packagist

1. Create the empty public repository `Tronergy/tronergy-php`.
2. Run `npm run release php-packagist`.
3. Submit `https://github.com/Tronergy/tronergy-php` at https://packagist.org/packages/submit and allow the GitHub hook, so later releases appear on their own.

#### n8n node

1. n8n writes to the author address in `packages/n8n-nodes-tronergy/package.json`, which is the support address from the documentation. Watch that mailbox during the review.
2. After the release, run `npx @n8n/scan-community-package@1.8.1 @tronergy/n8n-nodes-tronergy`. It can only scan a published package.
3. Submit the node in the n8n Creator Portal with a tronergy.io address and tick "I am an official representative of this integration". A review can take up to four weeks.

#### n8n template

1. Import `n8n-template/usdt-price-alert.json`, add a real Telegram bot and chat ID, and set the limit above today's price once to see a real message.
2. Remove the credential and chat ID again, then submit the file in the Creator Portal with the text in `n8n-template/listing.md`.

#### Postman

1. Sign in with a company account and import `postman/tronergy.postman_collection.json`.
2. Use the description of the collection as the workspace overview, then make the workspace public.
3. Add the "Run in Postman" button to the quickstart and the SDK READMEs.

### After the new npm package is live

The old package `tronergy-node-sdk` calls an old API. When nobody uses it any more, run:

```sh
npm deprecate tronergy-node-sdk 'This package calls an old Tronergy API and is no longer updated. Use the package "tronergy" instead: npm install tronergy. Docs: https://docs.tronergy.io'
```
