import { closeSync, lstatSync, openSync, readSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Zip, ZipDeflate } from 'fflate'

// Windows runners ship different bsdtar builds and code pages. Stream one
// UTF-8 entry at a time without holding all of Electron in the JS heap.
export function writeZip(archive: string, root: string, paths: string[]) {
  const output = openSync(archive, 'w')
  const block = Buffer.alloc(256 * 1024)
  const zip = new Zip((error, chunk) => {
    if (error) throw error
    writeFileSync(output, chunk)
  })
  function add(name: string) {
    if (
      !name ||
      name === '.' ||
      name === '..' ||
      /[:\\]/.test(name) ||
      name.startsWith('/') ||
      name.split('/').includes('..')
    )
      throw Error('Invalid archive path')
    const path = join(root, name)
    const info = lstatSync(path)
    if (info.isDirectory()) {
      for (const entry of readdirSync(path).sort()) add(name + '/' + entry)
      return
    }
    if (!info.isFile()) throw Error('Unsupported archive entry: ' + name)
    const entry = new ZipDeflate(name, { level: 6 })
    zip.add(entry)
    const input = openSync(path, 'r')
    try {
      let n
      while ((n = readSync(input, block, 0, block.length, null))) entry.push(block.subarray(0, n))
      entry.push(new Uint8Array(), true)
    } finally {
      closeSync(input)
    }
  }
  try {
    for (const name of paths) add(name)
    zip.end()
  } finally {
    closeSync(output)
  }
}
