import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { snapshot } from '../src/main/changes.ts'
import { Spaces } from '../src/main/spaces.ts'
function setup() {
  const testRoot = resolve('.local')
  mkdirSync(testRoot, { recursive: true })
  const scratch = mkdtempSync(join(testRoot, 'isolated-'))
  const root = join(scratch, '演练 仓库')
  mkdirSync(root)
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true })
  git('init', '-q')
  // This fixture asserts exact LF bytes. Do not inherit a developer's or runner's checkout policy.
  git('config', 'core.autocrlf', 'false')
  writeFileSync(join(root, 'base.txt'), 'stable\n')
  writeFileSync(join(root, '.gitignore'), 'ignored.txt\n')
  git('add', '.')
  git(
    '-c',
    'user.name=Tandem tests',
    '-c',
    'user.email=local@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-q',
    '-m',
    'fixture',
  )
  writeFileSync(join(root, 'ignored.txt'), 'local')
  writeFileSync(join(root, 'before.txt'), 'unchanged\n')
  return { root, git, spaces: new Spaces(join(scratch, 'copies')) }
}
test('隔离副本可以并行改动，审核前不影响主区，合入不提交。新任务看到已合入的文件', async () => {
  const { root, spaces, git } = setup()
  const head = git('rev-parse', 'HEAD')
  const one = crypto.randomUUID(),
    two = crypto.randomUUID()
  const [a, b] = await Promise.all([spaces.prepare(root, one), spaces.prepare(root, two)])
  assert.notEqual(a, b)
  assert.equal(existsSync(join(a, 'ignored.txt')), false)
  assert.equal(readFileSync(join(b, 'before.txt'), 'utf8'), 'unchanged\n')
  writeFileSync(join(a, '接口.md'), '独立修改\n')
  writeFileSync(join(b, 'base.txt'), '另一项任务\n')
  assert.equal(existsSync(join(root, '接口.md')), false)
  assert.equal(readFileSync(join(root, 'base.txt'), 'utf8'), 'stable\n')
  const pa = await spaces.preview(root, one),
    pb = await spaces.preview(root, two)
  assert.deepEqual(pa.files, ['接口.md'])
  assert.equal(pa.conflict, undefined)
  assert.equal(pb.conflict, undefined)
  await spaces.apply(root, one, pa.digest)
  await spaces.apply(root, two, pb.digest)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('diff', '--cached', '--name-only'), '')
  assert.match(readFileSync(join(root, '接口.md'), 'utf8'), /独立修改/)
  const c = await spaces.prepare(root, crypto.randomUUID())
  assert.match(readFileSync(join(c, '接口.md'), 'utf8'), /独立修改/)
  assert.match(readFileSync(join(c, 'base.txt'), 'utf8'), /另一项任务/)
})
test('预览后副本被修改或主工作区有重叠更改，拒绝合入并保留原文件', async () => {
  const { root, spaces } = setup()
  const id = crypto.randomUUID(),
    a = await spaces.prepare(root, id)
  writeFileSync(join(a, 'base.txt'), 'version 1\n')
  const before = await spaces.preview(root, id)
  writeFileSync(join(a, 'base.txt'), 'version 2\n')
  await assert.rejects(spaces.apply(root, id, before.digest), /已变更|变化/)
  writeFileSync(join(root, 'base.txt'), 'manual\n')
  const after = await spaces.preview(root, id)
  assert.ok(after.conflict)
  await assert.rejects(spaces.apply(root, id, after.digest), /冲突|变更/)
  assert.equal(readFileSync(join(root, 'base.txt'), 'utf8'), 'manual\n')
  await assert.rejects(spaces.prepare(root, '../../other'), /标识/)
})

test('深层工程可以在隔离副本查看变更并合入，保留原仓库 Git 配置', async () => {
  const { root, spaces } = setup()
  const config = join(root, '.git', 'config')
  const before = readFileSync(config, 'utf8')
  const id = crypto.randomUUID()
  const work = await spaces.prepare(root, id)
  const segments = Array.from({ length: 12 }, (_, i) => 'subproject-package-' + i)
  const file = [...segments, 'feature.txt'].join('/')
  assert.ok(join(root, file).length > 260)
  mkdirSync(join(work, ...segments), { recursive: true })
  writeFileSync(join(work, file), 'isolated output\n')
  assert.ok((await snapshot(work)).has(file))
  const preview = await spaces.preview(root, id)
  assert.deepEqual(preview.files, [file])
  assert.equal(preview.conflict, undefined)
  await spaces.apply(root, id, preview.digest)
  assert.equal(readFileSync(join(root, file), 'utf8'), 'isolated output\n')
  assert.ok((await snapshot(root)).has(file))
  assert.equal(readFileSync(config, 'utf8'), before)
})
