import { createPackage, listPackage } from '@electron/asar'
import * as ResEdit from 'resedit'
import { unzipSync } from 'fflate'
import {
  readFileSync,
  writeFileSync,
  copyFileSync,
  existsSync,
  readdirSync,
  mkdirSync,
  rmSync,
  mkdtempSync,
  statSync,
  lstatSync,
} from 'node:fs'
import { join, resolve, basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Build this target on Windows x64.')
const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(project)
const meta = JSON.parse(readFileSync('package.json', 'utf8'))
const source = resolve('node_modules/electron/dist')
// Newer Electron packages fetch their platform binary on the first import.
if (!existsSync(join(source, 'electron.exe'))) await import('electron')
const dir = 'Tandem-' + meta.version + '-win32-x64'
const release = resolve('release')
mkdirSync('.cache', { recursive: true })
mkdirSync(release, { recursive: true })
// Keep previous unpacked builds and local files out of the signed ZIP.
const packed = mkdtempSync(resolve('.cache', 'portable-'))
const target = join(packed, dir)
const resources = join(target, 'resources')
const stage = mkdtempSync(resolve('.cache', 'bundle-'))
function copyTree(src, dest) {
  const info = lstatSync(src)
  if (info.isSymbolicLink() || (existsSync(dest) && lstatSync(dest).isSymbolicLink()))
    throw Error('Unexpected symbolic link in build path')
  if (!info.isDirectory()) {
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(src, dest)
    return
  }
  mkdirSync(dest, { recursive: true })
  for (const entry of readdirSync(src)) copyTree(join(src, entry), join(dest, entry))
}
mkdirSync(resources, { recursive: true })
for (const name of readdirSync(source)) {
  if (name === 'electron.exe' || name === 'resources') continue
  copyTree(join(source, name), join(target, name))
}
function product() {
  const exe = ResEdit.NtExecutable.from(readFileSync(join(source, 'electron.exe')), { ignoreCert: true })
  const data = ResEdit.NtExecutableResource.from(exe)
  const ic = ResEdit.Data.IconFile.from(readFileSync('resources/icon.ico'))
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(data.entries)
  if (!groups.length || !ic.icons.length) throw Error('No icons')
  for (const group of groups)
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
      data.entries,
      group.id,
      group.lang,
      ic.icons.map(i => i.data),
    )
  for (const version of ResEdit.Resource.VersionInfo.fromEntries(data.entries)) {
    for (const table of version.getAllLanguagesForStringValues()) {
      version.setFileVersion(meta.version + '.0', table.lang)
      version.setProductVersion(meta.version + '.0', table.lang)
      version.setStringValues(table, {
        InternalName: 'Tandem',
        OriginalFilename: 'Tandem.exe',
        CompanyName: 'Tandem',
        FileDescription: 'Tandem 同频',
        ProductName: 'Tandem',
        LegalCopyright: 'Tandem · includes Electron and open source components. See accompanying notices.',
      })
    }
    version.outputToResourceEntries(data.entries)
  }
  data.outputResource(exe)
  return Buffer.from(exe.generate())
}
const exePath = join(target, 'Tandem.exe')
writeFileSync(exePath, product())
for (const folder of ['dist', 'resources', 'node_modules/unpdf']) copyTree(folder, join(stage, folder))
writeFileSync(
  join(stage, 'package.json'),
  JSON.stringify(
    {
      name: meta.name,
      productName: meta.productName,
      main: meta.main,
      version: meta.version,
      description: meta.description,
    },
    null,
    2,
  ),
)
const asar = join(resources, 'app.asar')
await createPackage(stage, asar)
const files = listPackage(asar).map(s => s.replaceAll('\\', '/'))
for (const key of [
  '/dist/main.cjs',
  '/dist/preload.cjs',
  '/dist/web/index.html',
  '/resources/matt/tdd/SKILL.md',
  '/node_modules/unpdf/dist/pdfjs.mjs',
]) {
  if (!files.includes(key)) throw Error('Missing ' + key)
}
const runGo = args => execFileSync('go', args, { windowsHide: true, encoding: 'utf8' })
runGo([
  'build',
  '-C',
  'tools/updater',
  '-trimpath',
  '-buildvcs=false',
  '-ldflags=-H=windowsgui -s -w',
  '-o',
  join(resources, 'TandemUpdate.exe'),
  '.',
])
const notices = [
  'Tandem ' + meta.version + ' · Third party notices',
  'The Tandem updater includes the Go runtime and standard library.\n' +
    readFileSync(join(runGo(['env', 'GOROOT']).trim(), 'LICENSE'), 'utf8'),
  'Electron is distributed under the license in LICENSE. Chromium licenses are in LICENSES.chromium.html.',
  'The unmodified ELK.js layout worker is distributed under EPL-2.0. Source: https://github.com/kieler/elkjs and https://github.com/eclipse-elk/elk',
  'The PDF extractor includes PDF.js (Apache-2.0). Source: https://github.com/mozilla/pdf.js',
  'Copyright Mozilla Foundation. Licensed under the Apache License, Version 2.0.\n\n' +
    readFileSync('node_modules/typescript/LICENSE.txt', 'utf8'),
  'Matt Pocock · https://github.com/mattpocock/skills\n\n' + readFileSync('resources/matt/LICENSE', 'utf8'),
]
for (const [key, pkg] of Object.entries(JSON.parse(readFileSync('package-lock.json', 'utf8')).packages)) {
  if (!key || pkg.dev || !existsSync(key)) continue
  const license = readdirSync(key).find(
    x => /^licen[cs]e(?:\.\w+)?$/i.test(x) && statSync(join(key, x)).isFile(),
  )
  const name = key.split('node_modules/').at(-1)
  notices.push(
    name +
      ' ' +
      pkg.version +
      ' · ' +
      pkg.license +
      '\n' +
      (license
        ? readFileSync(join(key, license), 'utf8')
        : 'https://www.npmjs.com/package/' + name + '/v/' + pkg.version),
  )
}
writeFileSync(join(target, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n' + '—'.repeat(50) + '\n\n'))
if (existsSync('README.md')) copyFileSync('README.md', join(target, 'README.md'))
if (existsSync('docs/快速开始.txt')) copyFileSync('docs/快速开始.txt', join(target, '快速开始.txt'))
if (existsSync('docs')) copyTree('docs', join(target, 'docs'))
const inventory = {}
for (const path of readdirSync(target, { recursive: true })) {
  const file = join(target, path)
  if (lstatSync(file).isFile())
    inventory[path.replaceAll('\\', '/')] = createHash('sha256').update(readFileSync(file)).digest('hex')
}
writeFileSync(
  join(target, 'tandem-install.json'),
  JSON.stringify({ product: 'Tandem', version: meta.version, files: inventory }),
)
copyTree(target, join(release, dir))
console.log(join(release, dir, 'Tandem.exe'), statSync(exePath).size, 'bytes')
console.log('Verified app.asar', files.length, 'entries')

function createArchive(suffix, cwd, paths, required) {
  const archive = join(release, 'Tandem-' + meta.version + '-' + suffix + '.zip')
  const tar = join(process.env.SystemRoot, 'System32', 'tar.exe')
  // Windows bsdtar otherwise writes names in the system code page. ZIP readers on
  // other machines need the UTF-8 flag and bytes, including for Chinese filenames.
  execFileSync(tar, ['-a', '--options', 'zip:hdrcharset=UTF-8', '-cf', archive, '-C', cwd, ...paths], {
    windowsHide: true,
  })
  const bytes = readFileSync(archive)
  const entries = new Set()
  unzipSync(bytes, {
    filter({ name }) {
      if (
        /^([\\/]|[a-z]:|(\.local|\.cache|node_modules|release|artifacts)\/)|(^|[\\/])\.\.([\\/]|$)/i.test(
          name,
        ) ||
        entries.has(name)
      )
        throw Error('Unexpected archive entry: ' + name)
      entries.add(name)
      return false
    },
  })
  for (const name of required) if (!entries.has(name)) throw Error('Missing archive entry: ' + name)
  const hash = createHash('sha256').update(bytes).digest('hex')
  writeFileSync(archive + '.sha256', hash + '  ' + basename(archive) + '\n')
  console.log(archive, statSync(archive).size, 'bytes', hash)
}
if (!process.argv.includes('--skip-zip')) {
  createArchive(
    'win-x64',
    packed,
    [dir],
    [
      dir + '/Tandem.exe',
      dir + '/resources/TandemUpdate.exe',
      dir + '/tandem-install.json',
      dir + '/resources/app.asar',
      dir + '/快速开始.txt',
      dir + '/docs/执行器.md',
      dir + '/docs/开发者工作台.md',
    ],
  )
  createArchive(
    'source',
    project,
    [
      '.github',
      'src',
      'tests',
      'tools',
      'resources',
      'docs',
      'README.md',
      'CONTEXT.md',
      'package.json',
      'package-lock.json',
      'tsconfig.json',
      'vite.config.ts',
      'index.html',
      '.gitignore',
      '.prettierrc.json',
    ],
    [
      '.github/workflows/release.yml',
      'tools/updater/main_windows.go',
      'src/main/index.ts',
      'resources/matt/tdd/SKILL.md',
      'docs/工作流.md',
      'docs/开发者工作台.md',
      'tools/e2e-issues.mjs',
      'src/main/issues.ts',
      'docs/执行器.md',
      'docs/角色与执行器.md',
      'docs/快速开始.txt',
      'docs/验证记录.md',
    ],
  )
}
// Remove only the fresh private build tree, never a release or a user installation.
if (dirname(packed) === resolve('.cache') && basename(packed).startsWith('portable-'))
  rmSync(packed, { recursive: true, force: true })
