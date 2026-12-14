import { build } from 'esbuild'
await build({
  entryPoints: ['src/main/index.ts'],
  outfile: 'dist/main.cjs',
  // The UMD build uses a dynamic require that cannot be resolved from a single-file Electron bundle.
  alias: { 'jsonc-parser': 'jsonc-parser/lib/esm/main.js' },
  bundle: true,
  minify: false,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron', '@napi-rs/canvas', 'unpdf'],
  legalComments: 'eof',
})
await build({
  entryPoints: ['src/main/preload.ts'],
  outfile: 'dist/preload.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
})
