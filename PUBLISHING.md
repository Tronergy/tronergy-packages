# Publishing

Every package is released twice: as files on GitHub and in the registry of its language. Only the registry is in the install commands.

| Package | Registry | 1. GitHub release | 2. Registry |
| --- | --- | --- | --- |
| JavaScript | npm, `tronergy` | `npm run release js` | `gh workflow run publish.yml --ref js-v2.1.1` |
| Python | PyPI, `tronergy` | `npm run release python` | `gh workflow run publish.yml --ref python-v1.0.2` |
| LangChain | PyPI, `langchain-tronergy` | `npm run release langchain` | `gh workflow run publish.yml --ref langchain-v0.1.1` |
| PHP | Packagist, `tronergy/tronergy-php` | `npm run release php` | `npm run release php-packagist` |
| n8n node | npm, `n8n-nodes-tronergy` | `npm run release n8n` | `gh workflow run publish.yml --ref n8n-v1.0.2`, but the first version by hand, see below |

`npm run release` refuses to run when there are uncommitted changes, the branch is not `main`, or the version differs between files. It pushes `main` and a version tag. `.github/workflows/release.yml` then builds the files and creates the GitHub release. It never publishes to a registry.

`.github/workflows/publish.yml` publishes to npm or PyPI. It runs only when a person starts it, for a version tag. `npm run release php-packagist` copies `packages/php` to https://github.com/Tronergy/tronergy-php, because Packagist needs `composer.json` in the root of a repository.

## A new version

1. Change the version in the places listed in `scripts/release.mjs` and add it to the `CHANGELOG.md` of the package. For the two npm packages use `npm version <version> --no-git-tag-version` in the folder of the package. For PHP also change `tests/php/composer.json` and `scripts/check.sh`.
2. Run `npm run check`. It fails if a version differs, and it installs local builds with the commands of the READMEs.
3. Run the two commands from the table above.
4. Run `INSTALL_FROM=registry node --test tests/install.test.mjs`. It runs the exact commands of the READMEs and fails if a registry still gives another version. `INSTALL_FROM=github` does the same with the files on GitHub. Add `--test-name-pattern=Python` for one package.

A version can not be replaced: npm, PyPI and the lock files of customers keep its checksum. Publish a new version instead.

## The plugin

Claude Code, Codex and Cursor install the plugin from the `main` branch. After a change to `skills/tronergy` or `mcp.json`, raise the same `version` in `plugin.json` and `.claude-plugin/plugin.json`, or installed copies stay old.

## State on 24 December 2026

- npm: `tronergy` 2.0.0 is live. It was published by hand, so it has no provenance. No package uses a scope: the npm user has no organisation.
- PyPI: the company account exists. A pending publisher is registered for `tronergy`. The one for `langchain-tronergy` still has to be registered.
- Packagist: the company account exists. The repository `Tronergy/tronergy-php` does not exist yet.
- `n8n-nodes-tronergy` is not on npm yet. Version 1.0.0, with the name `@tronergy/n8n-nodes-tronergy`, was only a file on GitHub.

## One-time setup

### PyPI

Under **Publishing**, add a pending publisher for each project: owner `Tronergy`, repository `tronergy-packages`, workflow `publish.yml`. The environment is `pypi` for `tronergy` and `pypi-langchain` for `langchain-tronergy`, because PyPI refuses the same settings for a second project. No token is needed. A pending publisher does not reserve the name.

### Packagist

1. Create the empty public repository `Tronergy/tronergy-php`, without a README or licence file.
2. Run `npm run release php-packagist`.
3. Submit `https://github.com/Tronergy/tronergy-php` at https://packagist.org/packages/submit and allow the GitHub hook, so later releases appear on their own.

Do not change files in that repository. Every release is made from `packages/php`, and the push is refused if the two differ.

### npm

Trusted publishing is set up in the settings of an existing package, so the first version of `n8n-nodes-tronergy` is published by hand:

```sh
node scripts/build-release.mjs n8n
npm publish ./build/release/n8n/n8n-nodes-tronergy-1.0.2.tgz --access public
```

Give npm the file, not the folder: in the folder, n8n's own check stops `npm publish`.

Then, in the settings of `tronergy` and of `n8n-nodes-tronergy`, add a trusted publisher: GitHub Actions, organisation `Tronergy`, repository `tronergy-packages`, workflow `publish.yml`, no environment. After that `publish.yml` needs no token and adds provenance. As long as a package has no trusted publisher, the workflow needs the repository secret `NPM_TOKEN`.

### n8n verification

n8n verifies only versions that GitHub Actions published with provenance. The version published by hand does not count, so release a new one, 1.0.2, with `publish.yml` first.

1. Check that `npm view n8n-nodes-tronergy dist.attestations` shows an attestation.
2. Run `npx @n8n/scan-community-package@1.9.0 n8n-nodes-tronergy`. It checks the published package, its provenance and the source on GitHub. Before publishing, give it the unpacked `.tgz` as a folder instead: that runs only the code checks.
3. Submit the node in the n8n Creator Portal with a tronergy.io address and tick "I am an official representative of this integration". A review can take up to four weeks. n8n writes to the author address in `packages/n8n-nodes-tronergy/package.json`, so watch that mailbox.
4. When the node is verified, change the install section of its README: it can then be installed from the node panel, also in n8n Cloud.

### n8n template

1. Import `n8n-template/usdt-price-alert.json`, add a real Telegram bot and chat ID, and set the limit above today's price once to see a real message.
2. Remove the credential and chat ID again, then submit the file in the Creator Portal with the text in `n8n-template/listing.md`.

### Postman

1. Sign in with a company account and import `postman/tronergy.postman_collection.json`.
2. Use the description of the collection as the workspace overview, then make the workspace public.
3. Add the "Run in Postman" button to the quickstart and the SDK READMEs.

### The old npm package

`tronergy-node-sdk` calls an old API. When nobody uses it any more, run:

```sh
npm deprecate tronergy-node-sdk 'This package calls an old Tronergy API and is no longer updated. Use the package "tronergy" instead: npm install tronergy. Docs: https://docs.tronergy.io'
```
