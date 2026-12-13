import { build } from 'esbuild'
await build({
  entryPoints: ['src/main/index.ts'],
  outfile: 'dist/main.cjs',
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
