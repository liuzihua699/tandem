// Resume large downloads on networks that truncate long connections. Verify before extraction.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
const require = createRequire(import.meta.url)
const dir = dirname(require.resolve('electron/package.json'))
const { version } = require('electron/package.json')
const file = 'electron-v' + version + '-win32-x64.zip'
const expected = require('electron/checksums.json')[file]
const url = 'https://github.com/electron/electron/releases/download/v' + version + '/' + file
const cache = resolve('.cache', file + '-parts')
if (!expected || process.platform !== 'win32' || process.arch !== 'x64')
  throw Error('Requires Windows x64 and a known Electron checksum')
if (
  existsSync(join(dir, 'dist', 'electron.exe')) &&
  existsSync(join(dir, 'path.txt')) &&
  readFileSync(join(dir, 'dist', 'version'), 'utf8')
    .trim()
    .replace(/^v/, '') === version
)
  process.exit(0)
mkdirSync(cache, { recursive: true })
const first = await fetch(url, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(30000) })
const size = Number(first.headers.get('content-range')?.split('/').pop())
if (first.status !== 206 || !(size > 0)) throw Error('Unable to identify official Electron archive')
await first.arrayBuffer()
const block = 4 * 1024 * 1024
let index = 0
async function worker() {
  while (index * block < size) {
    const start = index++ * block,
      end = Math.min(start + block, size) - 1,
      name = join(cache, String(start))
    if (existsSync(name) && readFileSync(name).length === end - start + 1) continue
    for (let attempt = 1; attempt <= 6; attempt++) {
      try {
        const response = await fetch(first.url, {
          headers: { Range: 'bytes=' + start + '-' + end },
          signal: AbortSignal.timeout(80000),
        })
        if (
          response.status !== 206 ||
          response.headers.get('content-range') !== 'bytes ' + start + '-' + end + '/' + size
        )
          throw Error('Mismatched range ' + response.status)
        const data = Buffer.from(await response.arrayBuffer())
        if (data.length !== end - start + 1) throw Error('Incomplete response')
        writeFileSync(name, data)
        console.log('Verified range', start, end)
        break
      } catch (e) {
        if (attempt === 6) throw e
        await new Promise(done => setTimeout(done, attempt * 1200))
      }
    }
  }
}
await Promise.all(Array.from({ length: 4 }, worker))
const bytes = Buffer.concat(
  Array.from({ length: Math.ceil(size / block) }, (_, i) => readFileSync(join(cache, String(i * block)))),
)
if (createHash('sha256').update(bytes).digest('hex') !== expected) throw Error('Unexpected binary hash')
const target = resolve('.cache', file)
writeFileSync(target, bytes)
const { extract } = require('@electron-internal/extract-zip')
await extract(target, { dir: join(dir, 'dist') })
writeFileSync(join(dir, 'path.txt'), 'electron.exe')
console.log('Electron ready', version, expected)
