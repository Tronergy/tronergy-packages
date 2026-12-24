import { defineConfig } from 'tsdown'

const shared = { target: 'node20.3', platform: 'neutral', clean: false, outputOptions: { comments: false } } as const

export default defineConfig([
  {
    ...shared,
    entry: { index: 'src/index.ts' },
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    fixedExtension: false,
  },
  {
    ...shared,
    entry: { cli: 'src/cli/main.ts' },
    // The tool uses the library next to it instead of a second copy.
    deps: { neverBundle: ['tronergy'] },
    platform: 'node',
    format: 'esm',
    dts: false,
    fixedExtension: false,
  },
])
