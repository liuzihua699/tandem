import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import { mkdir, realpath, readFile, unlink, lstat } from 'node:fs/promises'
import {
  issueBranch,
  projectURL,
  type IssueProject,
  type ProjectDiff,
  type Viewer,
  publicText,
} from '../shared/issues.ts'
import { gitBinary, gitPathOptions } from './changes.ts'

const devNull = process.platform === 'win32' ? 'NUL' : '/dev/null'
const exec = promisify(execFile)
const upstream = projectURL + '.git'
const hash = (value: string) => {
  const id = value.trim()
  if (!/^[a-f0-9]{40}$/.test(id)) throw Error('Git 返回了无效版本。')
  return id
}

// Never run a shell command from an Issue, Bot answer, branch title or repository hook.
async function git(cwd: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
  if (!gitBinary) throw Error('请先安装 Git，然后重启 Tandem。')
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const k of Object.keys(env))
    if (/^(GIT_|ELECTRON_|TANDEM_|SSH_ASKPASS|NODE_OPTIONS)/i.test(k)) delete env[k]
  Object.assign(env, {
    GIT_TERMINAL_PROMPT: '0',
    GH_PROMPT_DISABLED: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_PAGER: 'cat',
    LC_ALL: 'C',
    ...extra,
  })
  try {
    const { stdout } = await exec(
      gitBinary,
      [
        '--no-pager',
        '--literal-pathspecs',
        ...gitPathOptions,
        '-c',
        'core.hooksPath=' + devNull,
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.quotepath=false',
        '-c',
        'credential.helper=',
        '-c',
        'protocol.allow=never',
        '-c',
        'protocol.https.allow=always',
        '-c',
        'protocol.file.allow=always',
        ...args,
      ],
      {
        cwd,
        env,
        encoding: 'buffer',
        timeout: 150000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        shell: false,
      },
    )
    const text = stdout.toString('utf8')
    if (!Buffer.from(text).equals(stdout)) throw Error('encoding')
    return text
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Error('变更过大，请先拆分。')
    if ((e as Error).message === 'encoding') throw Error('变更包含非 UTF-8 文本，请先在副本中检查。')
    throw Error('Git 操作未完成，请检查网络、仓库权限、磁盘和副本状态后重试。')
  }
}
export class IssueProjects {
  private home: string
  private remote: string
  constructor(home: string, remote = upstream) {
    if (remote !== upstream && !isAbsolute(remote)) throw Error('仅支持 Tandem 仓库。')
    this.home = home
    this.remote = remote
  }
  async prepare(number: number): Promise<IssueProject> {
    const branch = issueBranch(number)
    const key = 'issue-' + number + '-' + crypto.randomUUID().slice(0, 12)
    await mkdir(this.home, { recursive: true })
    const dir = join(await realpath(this.home), key)
    await mkdir(dir)
    // The checkout may be modified by the developer. Keep the base and PR snapshot index outside it.
    await git(dir, [
      'clone',
      '--bare',
      '--depth=1',
      '--no-local',
      '--branch',
      'main',
      '--single-branch',
      '--no-tags',
      '--',
      this.remote,
      'base.git',
    ])
    const base = hash(await git(dir, ['--git-dir=base.git', 'rev-parse', 'refs/heads/main']))
    await git(dir, [
      'clone',
      '--no-local',
      '--branch',
      'main',
      '--single-branch',
      '--no-tags',
      '--',
      'base.git',
      'tandem',
    ])
    const root = join(dir, 'tandem')
    // The working copy is for reading, editing and testing. Only the separate
    // reviewed index in base.git has a publishing path.
    await git(root, ['config', 'protocol.tandem-disabled.allow', 'never'])
    await git(root, ['remote', 'set-url', '--push', 'origin', 'tandem-disabled://push'])
    await git(root, ['config', 'push.default', 'nothing'])
    await git(root, ['remote', 'set-url', 'origin', this.remote])
    await git(root, ['switch', '-c', branch])
    return { root, key, number, base }
  }

  private async check(w: IssueProject) {
    const branch = issueBranch(w.number)
    if (!/^issue-\d+-[0-9a-f]{8}-[0-9a-f]{3}$/.test(w.key) || !w.key.startsWith('issue-' + w.number + '-'))
      throw Error('工程标识无效。')
    const dir = join(await realpath(this.home), w.key)
    const root = join(dir, 'tandem')
    if (root !== w.root) throw Error('Issue 未绑定此工程。')
    try {
      for (const folder of [dir, root, join(root, '.git'), join(dir, 'base.git')]) {
        if (!(await lstat(folder)).isDirectory() || (await realpath(folder)) !== folder) throw Error()
      }
      if ((await readFile(join(root, '.git', 'HEAD'), 'utf8')).trim() !== 'ref: refs/heads/' + branch)
        throw Error()
      if (hash(await git(dir, ['--git-dir=base.git', 'rev-parse', 'refs/heads/main'])) !== w.base)
        throw Error()
    } catch {
      throw Error('Issue 的独立工程或分支有变，请检查 ' + branch + ' 和初始版本。')
    }
    return dir
  }
  private async snapshot(w: IssueProject, base = w.base) {
    const dir = await this.check(w)
    if (base !== w.base)
      await git(dir, ['--git-dir=base.git', 'merge-base', '--is-ancestor', w.base, hash(base)])
    const index = join(dir, 'review-' + crypto.randomUUID() + '.index')
    const run = (...args: string[]) =>
      git(
        w.root,
        ['--git-dir=' + join(dir, 'base.git'), '--work-tree=' + w.root, '-c', 'core.bare=false', ...args],
        { GIT_INDEX_FILE: index },
      )
    try {
      await run('read-tree', base)
      await run('add', '--all', '--', '.')
      const tree = hash(await run('write-tree'))
      const changes = (...opts: string[]) =>
        run('diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', ...opts, base, tree, '--')
      const files = (await changes('--name-only', '-z')).split('\0').filter(Boolean)
      if (files.length > 240) throw Error('PR 超过 240 个文件，请拆小改动。')
      for (const path of files) {
        if (
          /[\x00-\x1f]|(^|\/)(?:\.env(?:\..*)?|\.git|\.npmrc|\.pypirc|\.local|\.ssh|\.aws|\.codex|\.claude|\.config|node_modules|id_rsa|id_ed25519|auth\.json|credentials(?:\.json)?)(?:\/|$)|\.(?:pem|p12|pfx|key|db|sqlite3?|log)$/i.test(
            path,
          )
        )
          throw Error('变更包含敏感文件或异常路径。请先将本机配置和私密文件移出变更。')
      }
      const diff = await changes('--patch', '--full-index')
      if (diff.length > 1200000) throw Error('变更过大，无法完整预览。请拆小改动。')
      if (
        diff.includes('\0') ||
        /^(?:Binary files |GIT binary patch|(?:new file|deleted file|old|new) mode (?:120000|160000)|\+<{7} )/m.test(
          diff,
        )
      )
        throw Error('变更含二进制文件、链接、子模块或冲突标记，请先在副本中处理。')
      publicText(
        diff
          .split('\n')
          .filter(line => line.startsWith('+'))
          .join('\n'),
      )
      const digest = createHash('sha256')
        .update(JSON.stringify([w.number, base, tree, diff]))
        .digest('hex')
      const preview: ProjectDiff = { tree, files, diff, branch: issueBranch(w.number), base, digest }
      return { preview, tree, dir }
    } finally {
      await unlink(index).catch(() => {})
    }
  }
  async preview(w: IssueProject, base = w.base) {
    return (await this.snapshot(w, base)).preview
  }
  async commit(w: IssueProject, digest: string, viewer: Viewer, title: string, base = w.base) {
    const { tree, preview, dir } = await this.snapshot(w, base)
    if (!preview.files.length) throw Error('独立工程没有可提交的变更。')
    if (digest !== preview.digest) throw Error('代码已变化，请重新核对差异。')
    if (
      !/^[a-z0-9-]+$/i.test(viewer.login) ||
      !Number.isSafeInteger(viewer.id) ||
      !viewer.write ||
      viewer.base !== 'main'
    )
      throw Error('请检查提交账号。')
    if (!title.trim() || title.length > 180 || /[\r\n\0]/.test(title)) throw Error('请检查 PR 标题。')
    const email = viewer.id + '+' + viewer.login + '@users.noreply.github.com'
    const oid = hash(
      await git(dir, ['--git-dir=base.git', 'commit-tree', tree, '-p', base, '-m', title], {
        GIT_AUTHOR_NAME: viewer.login,
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_NAME: viewer.login,
        GIT_COMMITTER_EMAIL: email,
      }),
    )
    // Preserve the reviewed object for retries and future incremental previews across git gc.
    await git(dir, ['--git-dir=base.git', 'update-ref', 'refs/tandem/approved/' + oid, oid])
    return oid
  }
  async push(w: IssueProject, commit: string, previous?: string) {
    const dir = await this.check(w)
    const oid = hash(commit)
    const ref = 'refs/heads/' + issueBranch(w.number)
    const parent = previous ? hash(previous) : w.base
    if (hash(await git(dir, ['--git-dir=base.git', 'rev-parse', 'refs/tandem/approved/' + oid])) !== oid)
      throw Error('找不到已确认的提交。')
    if (
      (await git(dir, ['--git-dir=base.git', 'rev-list', '--parents', '-1', oid])).trim() !==
      oid + ' ' + parent
    )
      throw Error('待推送版本与当前需求不匹配。')
    const head = async () => (await git(dir, ['ls-remote', '--refs', this.remote, ref])).trim().split(/\s/)[0]
    const before = await head()
    if (before === oid) return
    if (previous ? before !== parent : !!before)
      throw Error(
        before
          ? '同名远端分支已有其他提交，未覆盖。请到 GitHub 核对。'
          : '远端分支已删除，请在 GitHub 核对。',
      )
    const auth = this.remote === upstream ? ['-c', 'credential.helper=!gh auth git-credential'] : []
    await git(dir, ['--git-dir=base.git', ...auth, 'push', '--porcelain', this.remote, oid + ':' + ref])
    if ((await head()) !== oid) throw Error('分支状态待核对，可用同一版本重试。')
  }
}
