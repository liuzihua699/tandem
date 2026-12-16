import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { IssueProjects } from '../src/main/issue-project.ts'
import { gitBinary, gitEnv } from '../src/main/changes.ts'

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    gitBinary!,
    [
      '-c',
      'core.hooksPath=NUL',
      '-c',
      'commit.gpgSign=false',
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      ...args,
    ],
    { cwd, env: gitEnv, windowsHide: true, encoding: 'utf8' },
  ).trim()
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'tandem-issue-checkout-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  git(root, 'init', '-q', '-b', 'main')
  writeFileSync(join(root, 'feature.md'), '第一版\n')
  writeFileSync(join(root, '.gitignore'), 'ignored.txt\n')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'initial')
  const remote = join(root, '源.git')
  git(root, 'clone', '-q', '--bare', '.', remote)
  const projects = new IssueProjects(join(root, '副本'), remote)
  return { root, projects, remote }
}
test('每条 Issue 从远端 main 分配独立工程与分支，不带入工作台仓库的个人修改', async t => {
  const { root, projects, remote } = fixture(t)
  writeFileSync(join(root, 'feature.md'), '开发者正在编辑')
  const [a, b] = await Promise.all([projects.prepare(31), projects.prepare(37)])
  assert.notEqual(a.root, b.root)
  assert.equal(a.base, git(remote, 'rev-parse', 'refs/heads/main'))
  assert.equal(git(a.root, 'branch', '--show-current'), 'codex/issue-31')
  assert.equal(git(b.root, 'branch', '--show-current'), 'codex/issue-37')
  assert.equal(readFileSync(join(b.root, 'feature.md'), 'utf8'), '第一版\n')
  assert.equal(readFileSync(join(root, 'feature.md'), 'utf8'), '开发者正在编辑')
  assert.equal(git(root, 'branch', '--show-current'), 'main')
  assert.equal(git(remote, 'branch', '--list', 'codex/*'), '')
})

test('PR 的差异只覆盖用户核对的副本快照，忽略临时文件、拒绝过期预览、主分支和用户索引不变', async t => {
  const { projects, remote } = fixture(t)
  const project = await projects.prepare(18)
  const owner = { id: 27, login: 'alice', write: true, base: 'main' }
  assert.deepEqual((await projects.preview(project)).files, [])
  const file = join(project.root, 'feature.md')
  writeFileSync(file, '仅用于暂存\n')
  git(project.root, 'add', 'feature.md')
  writeFileSync(file, '变更会议\n')
  writeFileSync(join(project.root, '新增说明.md'), '可以跳过\n')
  writeFileSync(join(project.root, 'ignored.txt'), '不可见')
  const snapshot = await projects.preview(project)
  assert.deepEqual(snapshot.files.sort(), ['feature.md', '新增说明.md'])
  assert.match(snapshot.diff, /变更会议/)
  assert.ok(!snapshot.diff.includes('不可见'))
  writeFileSync(file, '最终改动\n')
  await assert.rejects(projects.commit(project, snapshot.digest, owner, '确认标题'), /重新核对/)
  const reviewed = await projects.preview(project)
  const oid = await projects.commit(project, reviewed.digest, owner, '确认标题')
  assert.equal(git(remote, 'branch', '--list', 'codex/*'), '')
  await projects.push(project, oid)
  await projects.push(project, oid)
  assert.equal(git(remote, 'rev-parse', 'refs/heads/main'), project.base)
  assert.equal(git(remote, 'show', 'codex/issue-18:feature.md'), '最终改动')
  assert.equal(git(remote, 'show', 'codex/issue-18:新增说明.md'), '可以跳过')
  assert.equal(git(project.root, 'show', ':feature.md'), '仅用于暂存')
  assert.equal(git(remote, 'log', '-1', '--format=%s', oid), '确认标题')
  assert.equal(git(remote, 'rev-parse', oid + '^'), project.base)
  writeFileSync(file, '新内容\n')
  const later = await projects.commit(project, (await projects.preview(project)).digest, owner, '第二稿')
  await assert.rejects(projects.push(project, later), /分支已有/)
})

test('PR 返修只展示上次确认后的改动，直线追加到原分支，拒绝覆盖外部提交', async t => {
  const { projects, remote } = fixture(t)
  const w = await projects.prepare(16)
  const owner = { id: 27, login: 'alice', write: true, base: 'main' }
  const file = join(w.root, 'feature.md')
  writeFileSync(file, '第一稿\n')
  const a = await projects.commit(w, (await projects.preview(w)).digest, owner, '第一稿')
  await projects.push(w, a)
  assert.deepEqual((await projects.preview(w, a)).files, [])
  writeFileSync(file, '第二稿\n')
  const delta = await projects.preview(w, a)
  assert.match(delta.diff, /-第一稿/)
  assert.match(delta.diff, /\+第二稿/)
  assert.equal(delta.base, a)
  const b = await projects.commit(w, delta.digest, owner, '改进边界', a)
  await projects.push(w, b, a)
  await projects.push(w, b, a)
  assert.equal(git(remote, 'rev-parse', b + '^'), a)
  assert.equal(git(remote, 'show', 'codex/issue-16:feature.md'), '第二稿')
  assert.equal(git(remote, 'rev-parse', 'main'), w.base)
  writeFileSync(file, '另一个版本\n')
  const c = await projects.commit(w, (await projects.preview(w, a)).digest, owner, '另一份', a)
  await assert.rejects(projects.push(w, c, a), /其他提交|变化/)
  assert.equal(git(remote, 'rev-parse', 'codex/issue-16'), b)
})

test('阻止预览越界目录、敏感文件、二进制、伪装的文本、冲突标记和被切换的分支', async t => {
  const { projects, remote } = fixture(t)
  const w = await projects.prepare(9)
  await assert.rejects(projects.preview({ ...w, root: remote }), /绑定/)
  await assert.rejects(projects.preview({ ...w, key: '../fake' }), /标识/)
  for (const [name, content] of [
    ['.env.local', 'not-a-real-secret'],
    ['notes.ts', 'const value="ghp_' + 'a'.repeat(36) + '"'],
    ['key.pem', 'not-a-real-key'],
    ['image.png', '\0PNG'],
    ['example.ts', '<<<<<<< HEAD\nA\n=======\nB\n>>>>>>> x'],
    ['forced.txt', '\0private'],
  ] as const) {
    if (name === 'forced.txt') writeFileSync(join(w.root, '.gitattributes'), 'forced.txt diff\n')
    writeFileSync(join(w.root, name), content)
    await assert.rejects(projects.preview(w), /敏感|密钥|二进制|冲突|异常/, name)
    rmSync(join(w.root, name))
  }
  git(w.root, 'switch', '-q', 'main')
  await assert.rejects(projects.preview(w), /分支/)
  assert.equal(git(remote, 'branch', '--list', 'codex/*'), '')
})

test('Bot 的独立副本可以读取来源，但普通 git push origin 不能创建远端分支', async t => {
  const { projects, remote } = fixture(t)
  const project = await projects.prepare(52)
  assert.equal(git(project.root, 'remote', 'get-url', 'origin'), remote)
  assert.throws(() => git(project.root, 'push', 'origin', 'HEAD:refs/heads/codex/issue-52'))
  assert.equal(git(remote, 'branch', '--list', 'codex/issue-52'), '')
  assert.equal(git(remote, 'rev-parse', 'main'), project.base)
})

test('存量工程的 Issue 子进程保留本地 Git 读取，屏蔽默认推送及工作台凭据，不影响普通 Git', async t => {
  const { root, remote } = fixture(t)
  git(root, 'remote', 'add', 'origin', remote)
  git(root, 'remote', 'add', 'github', 'https://github.com/liuzihua699/tandem.git')
  // Self-development may have already protected the parent process.
  const originalPushUrl = git(root, 'remote', 'get-url', '--push', 'origin')
  const { issueAgentEnv } = await import('../src/main/agents/process.ts')
  const env = issueAgentEnv(
    { ...gitEnv, GH_TOKEN: 'fixture', GITHUB_TOKEN: 'fixture', GIT_ASKPASS: 'should-not-run' },
    'codex',
    'native',
  )
  const run = (...args: string[]) =>
    execFileSync(gitBinary!, args, {
      cwd: root,
      windowsHide: true,
      encoding: 'utf8',
      env,
      stdio: 'pipe',
    }).trim()
  assert.equal(run('rev-parse', 'HEAD'), git(root, 'rev-parse', 'HEAD'))
  assert.equal(run('remote', 'get-url', 'github'), 'https://github.com/liuzihua699/tandem.git')
  assert.match(run('remote', 'get-url', '--push', 'github'), /^tandem-disabled:/)
  assert.throws(() => run('push', 'origin', 'HEAD:refs/heads/incorrect'))
  assert.equal(git(remote, 'branch', '--list', 'incorrect'), '')
  assert.equal(git(root, 'remote', 'get-url', '--push', 'origin'), originalPushUrl)
  assert.equal(git(root, 'config', '--local', 'remote.origin.url'), remote)
  assert.doesNotMatch(git(root, 'config', '--local', '--list'), /remote\.origin\.pushurl=/)
  assert.ok(!env.GH_TOKEN && !env.GITHUB_TOKEN && !env.GIT_ASKPASS)
  const wsl = issueAgentEnv({ WSLENV: 'TANDEM_PROVIDER_KEY/u' }, 'codex', 'wsl')
  assert.match(wsl.WSLENV!, /GIT_CONFIG_COUNT/)
  assert.match(wsl.WSLENV!, /TANDEM_PROVIDER_KEY/)
})
