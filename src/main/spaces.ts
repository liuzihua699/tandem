import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, writeFile, rename } from 'node:fs/promises'
import { resolve, join, dirname, isAbsolute, relative, sep } from 'node:path'
import { gitBinary, gitEnv, gitPathOptions } from './changes.ts'
import type { MergePreview } from '../shared/types.ts'

type Snapshot = { root: string; tree: string; hashes: [string, string][] }
const cap = 16 * 1024 * 1024
const compare = (a: string, b: string) => relative(a, b) === ''
function inside(root: string, path: string) {
  const r = relative(root, path)
  return r !== '' && !isAbsolute(r) && r !== '..' && !r.startsWith('..' + sep)
}
function fileAt(root: string, file: string) {
  const path = resolve(root, file)
  if (!inside(root, path) || isAbsolute(file) || /[\x00-\x1f]|(^|[\\/])(\.git|\.\.)([\\/]|$)/i.test(file))
    throw Error('任务包含不支持的文件路径')
  return path
}
async function stat(path: string) {
  try {
    return await lstat(path)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}
async function checkParents(root: string, dest: string) {
  let dir = dirname(dest)
  while (!compare(dir, root)) {
    if (!inside(root, dir)) throw Error('目标不在项目范围内')
    const info = await stat(dir)
    if (info && (!info.isDirectory() || info.isSymbolicLink() || !compare(await realpath(dir), dir)))
      throw Error('目标上层路径已变更或含有链接，请人工检查 ' + dir)
    dir = dirname(dir)
  }
}
async function contentHash(path: string) {
  const data = createReadStream(path)
  const hash = createHash('sha256')
  for await (const part of data) hash.update(part)
  return hash.digest('hex')
}
async function git(root: string, args: string[], input?: string, index?: string): Promise<string> {
  if (!gitBinary) throw Error('隔离开发需要安装 Git')
  const bin = gitBinary
  return new Promise((ok, fail) => {
    const child = spawn(
      bin,
      [
        '--no-pager',
        '--literal-pathspecs',
        ...gitPathOptions,
        '-c',
        'core.hooksPath=NUL',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.quotepath=false',
        '-c',
        'protocol.allow=never',
        '-c',
        'protocol.file.allow=always',
        ...args,
      ],
      {
        shell: false,
        windowsHide: true,
        cwd: root,
        timeout: 120000,
        env: { ...gitEnv, ...(index ? { GIT_INDEX_FILE: index } : {}) },
      },
    )
    const stdout: Buffer[] = [],
      stderr: Buffer[] = []
    let total = 0
    const collect = (into: Buffer[]) => (data: Buffer) => {
      total += data.length
      if (total > cap) {
        child.kill()
        return
      }
      into.push(data)
    }
    child.stdout.on('data', collect(stdout))
    child.stderr.on('data', collect(stderr))
    child.on('error', fail)
    child.stdin.on('error', () => {})
    child.on('close', code => {
      if (total > cap) return fail(Error('变更输出超过 16 MB，请拆成更小的任务'))
      if (code !== 0)
        return fail(
          Error(Buffer.concat(stderr).toString('utf8').trim().slice(-1000) || '本地 Git 操作失败或超时'),
        )
      const body = Buffer.concat(stdout)
      const string = body.toString('utf8')
      if (!Buffer.from(string).equals(body)) return fail(Error('变更含非 UTF-8 文本，请在副本中人工处理'))
      ok(string)
    })
    child.stdin.end(input)
  })
}
// Each generated task gets its own checkout, index and working files. No commits are created.
// The source index is never staged. Only the exact patch reviewed by the operator can be applied.
export class Spaces {
  base: string
  constructor(base: string) {
    this.base = resolve(base)
  }
  private dir(id: string) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('无效的隔离区标识')
    return join(this.base, id)
  }
  path(id: string) {
    return join(this.dir(id), 'work')
  }
  private async metadata(root: string, id: string): Promise<Snapshot> {
    const path = this.path(id)
    if (!compare(await realpath(root), root)) throw Error('主工程路径已变更，请重新核对项目')
    if (!compare(await realpath(path), path) || !compare(await realpath(this.dir(id)), this.dir(id)))
      throw Error('隔离目录已移动，请检查路径')
    const data = JSON.parse(await readFile(join(this.dir(id), 'snapshot.json'), 'utf8')) as Snapshot
    if (!compare(data.root, root) || !/^[a-f0-9]{40,64}$/i.test(data.tree)) throw Error('副本与项目不匹配')
    if (!compare((await git(path, ['rev-parse', '--show-toplevel'])).trim(), path))
      throw Error('隔离副本已损坏')
    return data
  }
  async prepare(root: string, id: string) {
    const dir = this.dir(id),
      target = this.path(id)
    if (await stat(join(dir, 'snapshot.json'))) {
      await this.metadata(root, id)
      return target
    }
    if (inside(root, dir) || compare(root, dir))
      throw Error('隔离副本需要放在工程外，请选择更具体的项目根目录')
    if ((await git(root, ['rev-parse', '--show-prefix'])).trim())
      throw Error('隔离开发需要选择 Git 仓库根目录')
    await git(root, ['rev-parse', '--verify', 'HEAD']).catch(() => {
      throw Error('隔离开发需要至少一次 Git 提交')
    })
    if ((await git(root, ['ls-files', '--unmerged'])).trim()) throw Error('请先解决仓库中未合并的文件')
    await mkdir(dir, { recursive: true })
    if (!compare(await realpath(dir), dir)) throw Error('隔离目录路径无效')
    // Label incomplete preparations with a fresh child directory on retry, never erase partial work.
    if (await stat(target)) throw Error('副本元数据缺失，请检查 ' + dir)
    const path = join(dir, 'preparing-' + randomUUID())
    const head = (await git(root, ['rev-parse', 'HEAD'])).trim()
    await git(root, ['clone', '--quiet', '--no-checkout', '--shared', '--template=', '--', root, path])
    await git(path, ['remote', 'remove', 'origin'])
    await git(path, ['read-tree', head])
    const files = Array.from(
      new Set(
        (await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']))
          .split('\0')
          .filter(Boolean),
      ),
    )
    const hashes: Snapshot['hashes'] = []
    for (let i = 0; i < files.length; i += 12)
      await Promise.all(
        files.slice(i, i + 12).map(async f => {
          const src = fileAt(root, f),
            dest = fileAt(path, f)
          const info = await stat(src)
          if (!info) return
          if (!info.isFile() || info.isSymbolicLink() || !inside(root, await realpath(src)))
            throw Error('隔离区只支持普通文件，请检查子模块或链接 ' + f)
          await mkdir(dirname(dest), { recursive: true })
          await copyFile(src, dest, constants.COPYFILE_EXCL)
          hashes.push([f, await contentHash(dest)])
        }),
      )
    await git(path, ['add', '-A', '--', '.'])
    const tree = (await git(path, ['write-tree'])).trim()
    await rename(path, target)
    await writeFile(join(dir, 'snapshot.json'), JSON.stringify({ root, tree, hashes }), { flag: 'wx' })
    return target
  }
  private async diff(root: string, id: string) {
    const path = this.path(id)
    const { tree, hashes } = await this.metadata(root, id)
    const index = join(this.dir(id), 'review.index')
    await git(path, ['read-tree', tree], undefined, index)
    await git(path, ['add', '-A', '--', '.'], undefined, index)
    const after = (await git(path, ['write-tree'], undefined, index)).trim()
    const compareArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color']
    const raw = await git(path, [...compareArgs, '--name-only', '-z', tree, after, '--'])
    const files = raw.split('\0').filter(Boolean)
    const old = new Map(hashes)
    let conflict: string | undefined
    for (const f of files) {
      const dest = fileAt(root, f)
      await checkParents(root, dest)
      const info = await stat(dest)
      const updated = await stat(fileAt(path, f))
      if (updated && (!updated.isFile() || updated.isSymbolicLink())) throw Error('无法合入链接或目录 ' + f)
      if (info && (!info.isFile() || info.isSymbolicLink() || !inside(root, await realpath(dest))))
        throw Error('请先人工检查目标路径 ' + f)
      if ((info ? await contentHash(dest) : undefined) !== old.get(f))
        conflict = '文件冲突 · 主工程的 ' + f + ' 已变更，未覆盖。请核对两边差异或重做此项。'
    }
    const content = await git(path, [...compareArgs, '--binary', '--full-index', tree, after, '--'])
    if (/^((new file |old |new )mode (120000|160000)|.*GIT binary patch)$/m.test(content))
      throw Error('包含链接、子模块或二进制改动，请在副本中人工核对')
    if (content.length > 900000) throw Error('差异较大，请先在副本中人工核对，或拆小任务')
    const digest = createHash('sha256').update(content).digest('hex')
    if (content && !conflict)
      try {
        await git(root, ['apply', '--check', '--whitespace=nowarn', '-'], content)
      } catch (err) {
        conflict = '无法无冲突合入 · ' + (err as Error).message
      }
    return { digest, content, root: path, files, conflict }
  }
  async preview(root: string, id: string): Promise<MergePreview> {
    return this.diff(root, id)
  }
  async apply(root: string, id: string, digest: string) {
    const patch = await this.diff(root, id)
    if (patch.digest !== digest) throw Error('预览后副本已变更，请重新核对')
    if (patch.conflict) throw Error(patch.conflict)
    if (patch.content) await git(root, ['apply', '--whitespace=nowarn', '-'], patch.content)
    return patch.files
  }
}
