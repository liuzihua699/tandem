import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { snapshot, changes, preview } from '../src/main/changes.ts'

function workspace() {
  mkdirSync('.local', { recursive: true })
  const folder = mkdtempSync(resolve('.local', 'Git 测试-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, windowsHide: true })
  git('init', '-q')
  writeFileSync(join(folder, '无关.txt'), 'previous\n')
  writeFileSync(join(folder, '合同 字段.txt'), 'rule alpha\n')
  git('add', '--', '无关.txt', '合同 字段.txt')
  // A staged, uncommitted change is valid baseline. No commit is made.
  writeFileSync(join(folder, '合同 字段.txt'), 'rule beta\n')
  return folder
}
test('按运行前后对比实际文件。已存在但没再动的改动不归入本次，脏文件再次修改也能识别', async () => {
  const folder = workspace()
  const before = await snapshot(folder)
  writeFileSync(join(folder, '合同 字段.txt'), 'rule gamma\n')
  writeFileSync(join(folder, '新建 文件.txt'), '你好，世界')
  const list = changes(before, await snapshot(folder))
  assert.equal(list.length, 2)
  assert.deepEqual(new Set(list.map(d => d.path)), new Set(['合同 字段.txt', '新建 文件.txt']))
  const prior = list.find(d => d.path === '合同 字段.txt')!
  assert.ok(prior.before)
  assert.match((await preview(folder, prior)).content, /rule gamma/)
  const created = list.find(d => d.path === '新建 文件.txt')!
  assert.equal((await preview(folder, created)).content, '你好，世界')
  writeFileSync(join(folder, '新建 文件.txt'), '其他操作')
  assert.equal((await preview(folder, created)).changedAgain, true)
  await assert.rejects(preview(folder, { ...prior, path: '../outside.txt' }), /目录/)
  assert.equal(readFileSync(join(folder, '无关.txt'), 'utf8'), 'previous\n')
})
test('Git 子目录只展示当前工程中的变化，忽略文件不会写入动向', async () => {
  const folder = workspace()
  const child = join(folder, '子模块')
  mkdirSync(child)
  writeFileSync(join(folder, '.gitignore'), '*.ignore\n')
  const before = await snapshot(child)
  writeFileSync(join(folder, 'other.txt'), 'keep out')
  writeFileSync(join(child, 'ignored.ignore'), 'not recorded')
  writeFileSync(join(child, 'included.txt'), 'relevant')
  const list = changes(before, await snapshot(child))
  assert.deepEqual(
    list.map(d => d.path),
    ['included.txt'],
  )
})
