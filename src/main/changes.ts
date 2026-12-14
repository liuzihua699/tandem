import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, realpath, readFile } from 'node:fs/promises'
import { resolve, join, isAbsolute, delimiter, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import type { ChangedFile, Preview } from '../shared/types.ts'

const exec = promisify(execFile)
const win = process.platform === 'win32'
// Isolated copies add multiple directories to each path. Keep this option local to Git processes we launch.
export const gitPathOptions = win ? ['-c', 'core.longpaths=true'] : []
const binary = (process.env.PATH || '')
  .split(delimiter)
  .map(p => p.replace(/^"|"$/g, ''))
  .filter(isAbsolute)
  .map(p => join(p, win ? 'git.exe' : 'git'))
  .find(existsSync)
type Stamp = { status: string; stamp: string }
type Snapshot = Map<string, Stamp>
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat' }
export { binary as gitBinary, env as gitEnv }
for (const key of [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_EXTERNAL_DIFF',
  'GIT_OBJECT_DIRECTORY',
])
  delete (env as NodeJS.ProcessEnv)[key]
async function git(cwd: string, args: string[]) {
  if (!binary) throw Error('未发现 Git')
  const result = await exec(
    binary,
    [
      '--no-pager',
      '--literal-pathspecs',
      ...gitPathOptions,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.quotepath=false',
      ...args,
    ],
    { cwd, env, timeout: 8000, windowsHide: true, maxBuffer: 3 * 1024 * 1024, encoding: 'utf8' },
  )
  return result.stdout
}
function within(root: string, path: string) {
  const local = relative(root, path)
  if (!local || isAbsolute(local) || local === '..' || local.startsWith('..' + sep))
    throw Error('文件超出工作目录')
}
async function checked(root: string, name: string) {
  if (isAbsolute(name) || name.includes('\0') || /(^|[\\/])(?:\.git|\.\.)(?:[\\/]|$)/i.test(name))
    throw Error('无效的目录')
  const path = resolve(root, name)
  within(root, path)
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink()) throw Error('仅支持普通文件')
  within(await realpath(root), await realpath(path))
  return { path, info }
}
async function fingerprint(root: string, name: string) {
  const { path, info } = await checked(root, name)
  if (info.size > 2 * 1024 * 1024) return info.size + '-' + info.mtimeMs
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
}
export async function snapshot(root: string): Promise<Snapshot> {
  const prefix = (await git(root, ['rev-parse', '--show-prefix'])).replace(/[\r\n]+$/, '')
  const raw = await git(root, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--ignore-submodules=all',
    '--no-renames',
    '--',
    '.',
  ])
  const result: Snapshot = new Map()
  const entries = raw.split('\0').filter(Boolean)
  if (entries.length > 2500) throw Error('当前工作区改动超过 2500 个文件')
  for (let offset = 0; offset < entries.length; offset += 12) {
    await Promise.all(
      entries.slice(offset, offset + 12).map(async row => {
        const key = row.slice(3)
        if (!key.startsWith(prefix)) return
        const name = key.slice(prefix.length)
        result.set(name, { status: row.slice(0, 2), stamp: await fingerprint(root, name).catch(() => '') })
      }),
    )
  }
  return result
}
export function changes(before: Snapshot, after: Snapshot): ChangedFile[] {
  const names = new Set([...before.keys(), ...after.keys()])
  const list: ChangedFile[] = []
  for (const path of names) {
    const a = before.get(path),
      b = after.get(path)
    if (a?.status === b?.status && a?.stamp === b?.stamp) continue
    list.push({ path, before: a?.status || '', after: b?.status || '', stamp: b?.stamp })
  }
  return list.sort((a, b) => a.path.localeCompare(b.path))
}
const cap = 400000
export async function preview(root: string, file: ChangedFile): Promise<Preview> {
  const name = file.path
  within(root, resolve(root, name))
  const status = (await snapshot(root)).get(name)
  const changedAgain = (status?.status || '') !== file.after || status?.stamp !== file.stamp
  if (!status)
    return { title: '当前无差异', content: '文件当前在 Git 中未标记为改动。', changedAgain, diff: false }
  if (status.status === '??') {
    const { path, info } = await checked(root, name)
    if (info.size > cap) throw Error('文件大于 400 KB，请在本地编辑器中查看')
    const bytes = await readFile(path)
    if (bytes.includes(0)) throw Error('二进制文件不支持文本预览')
    return {
      title: '未跟踪文件 · 当前内容',
      content: new TextDecoder('utf-8').decode(bytes),
      changedAgain,
      diff: false,
    }
  }
  const head = await git(root, ['rev-parse', '--verify', 'HEAD']).then(
    () => true,
    () => false,
  )
  const diff = (args: string[]) =>
    git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3', ...args, '--', name])
  const content = head
    ? await diff(['HEAD'])
    : [await diff(['--cached']), await diff([])].filter(Boolean).join('\n')
  return {
    title: head ? '当前工作区与 HEAD 的差异' : '当前暂存区及工作区差异',
    content:
      content.length > cap
        ? content.slice(0, cap) + '\n…过长，已截断预览'
        : content || '没有可显示的文本差异。',
    changedAgain,
    diff: true,
  }
}
