import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { requestSchema } from '../src/shared/types.ts'
import { blank } from '../src/shared/templates.ts'
import { Store } from '../src/main/store.ts'
import { example } from '../src/main/example.ts'
import { Engine } from '../src/main/engine.ts'

const engine = (db: Store) =>
  new Engine(
    db,
    () => 'test',
    () => {},
  )
const project = { root: process.cwd(), name: '订单列表', goal: '按月份筛选' }

test('工作台为空不生成演练，旧示例不进入工作台，最后一条真实需求删除后仍为空', t => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const e = engine(db)
  assert.equal(e.snapshot().summaries.length, 0)
  assert.deepEqual(db.list(), [])
  const old = example(db, e.load)
  const w = e.create(project)
  assert.deepEqual(
    e.snapshot().summaries.map(i => i.id),
    [w.id],
  )
  e.delete(w.id)
  assert.equal(e.snapshot().flow, undefined)
  assert.deepEqual(e.snapshot().summaries, [])
  assert.equal(e.snapshot(old.id).flow, undefined)
  assert.equal(db.get(old.id).name, old.name)
  assert.throws(() => e.delete(old.id), /停用/)
  assert.throws(() => e.change(old.id, { type: 'auto', enabled: true }), /停用/)
})

test('列表按归档时间排序，归档其他需求不改变当前选择，重名项目按 ID 恢复', t => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const e = engine(db)
  const a = e.create(project)
  const b = e.create(project)
  const current = e.create({ ...project, name: '继续处理' })
  e.snapshot(current.id)
  e.archive(b.id)
  const first = e.readArchive(b.id)
  first.archivedAt = 1
  first.updated = Date.now() + 1000
  db.save(first)
  e.archive(a.id)
  e.archive(b.id)
  const snapshot = e.snapshot()
  assert.equal(snapshot.flow?.id, current.id)
  assert.deepEqual(
    snapshot.archives.map(s => s.id),
    [a.id, b.id],
  )
  assert.equal(e.readArchive(b.id).archivedAt, 1)
  e.restore(b.id)
  assert.equal(e.snapshot().flow?.id, current.id)
  assert.deepEqual(
    e.snapshot().archives.map(s => s.id),
    [a.id],
  )
  assert.throws(() => e.restore(b.id), /不在归档/)
})

test('同一工作台归档需求和对话，保留资料、输出和对话标题，可独立恢复', t => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const e = engine(db)
  const { id } = e.create(project, [{ name: '会议纪要', content: '只展示本月', sourceType: 'paste' }])
  e.change(id, { type: 'save', id: 'meeting', text: '数据按自然月展示' })
  const before = e.snapshot(id).flow!
  const thread = e.chat({ root: project.root, agent: 'claude', model: 'sonnet' })
  e.renameChat(thread.id, '接口范围')
  e.archive(id)
  assert.equal(e.snapshot(id).flow, undefined)
  const partial = e.snapshot()
  assert.equal(partial.flow?.id, thread.id)
  assert.deepEqual(partial.summaries, [])
  assert.equal(partial.chats.length, 1)
  assert.equal(partial.archives[0].name, '订单列表')
  assert.ok(partial.archives[0].archivedAt)
  assert.equal(partial.archives[0].updated, before.updated)
  assert.deepEqual(e.readArchive(id).materials, before.materials)
  assert.deepEqual(e.readArchive(id).steps, before.steps)
  e.archive(thread.id)
  const empty = e.snapshot()
  assert.equal(empty.flow, undefined)
  assert.deepEqual(empty.runs, [])
  assert.deepEqual(empty.chats, [])
  assert.equal(empty.archives.filter(i => i.chat).length, 1)
  e.restore(thread.id)
  assert.equal(e.snapshot().chats[0].name, '接口范围')
  assert.equal(e.snapshot().archives.length, 1)
  assert.throws(() => e.readArchive(thread.id), /归档/)
  e.restore(id)
  assert.deepEqual(e.snapshot(id).flow, before)
  assert.deepEqual(e.snapshot().archives, [])
})

test('执行中和等待协作时不能归档，归档后旧窗口不能继续运行、改写或交付，恢复不自动授权', t => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const e = engine(db)
  const w = e.create(project)
  const thread = e.chat({ root: project.root, agent: 'codex', write: true })
  thread.steps[0].status = 'running'
  db.save(thread)
  assert.throws(() => e.archive(thread.id), /运行/)
  thread.steps[0].status = 'idle'
  db.save(thread)
  w.exchanges = [
    {
      id: 'ask-1',
      from: 'read',
      to: 'ask',
      fromTitle: '研读',
      toTitle: '提问',
      agent: 'codex',
      model: '',
      question: '疑问',
      status: 'running',
      at: Date.now(),
    },
  ]
  db.save(w)
  assert.throws(() => e.archive(w.id), /运行/)
  w.exchanges[0].status = 'success'
  w.auto = w.writeAllowed = true
  db.save(w)
  const recipient = e.create({ ...project, name: '接收方' })
  e.archive(w.id)
  const archived = e.readArchive(w.id)
  assert.equal(archived.auto, false)
  assert.equal(archived.writeAllowed, false)
  assert.throws(() => e.change(w.id, { type: 'write', allow: true }), /已归档/)
  assert.throws(() => e.run(w.id, 'read', ''), /已归档/)
  assert.throws(() => e.consult(w.id, 'read', 'ask', '状态？', false), /已归档/)
  assert.throws(() => e.stop(w.id), /已归档/)
  assert.throws(() => e.delete(w.id), /已归档/)
  const req = { flow: w.id, target: recipient.id, revision: 'v1', id: 'read', phase: 0 }
  assert.throws(() => e.deliver(req), /已归档/)
  assert.throws(() => e.deliver({ ...req, flow: recipient.id, target: w.id }), /已归档/)
  e.archive(thread.id)
  assert.throws(() => e.renameChat(thread.id, '新名称'), /已归档/)
  e.restore(w.id)
  assert.equal(e.snapshot(w.id).flow?.auto, false)
  assert.equal(e.snapshot(w.id).flow?.writeAllowed, false)
})

test('从 1.3 升级只备份一次，归档状态跨重启，历史演练仍保留在数据库中', () => {
  const root = mkdtempSync(join(tmpdir(), 'tandem-archive-'))
  const path = join(root, 'studio.sqlite')
  const seed = new Store(path)
  const old = engine(seed)
  const w = seed.get(old.create(project).id)
  const sample = example(seed, old.load)
  seed.close()
  const prior = new DatabaseSync(path)
  prior.exec('PRAGMA user_version=3')
  prior.close()

  const upgraded = new Store(path)
  const e = engine(upgraded)
  assert.deepEqual(e.snapshot().flow, w)
  e.archive(w.id)
  upgraded.close()
  const reopened = new Store(path)
  const after = engine(reopened)
  assert.deepEqual(
    after.snapshot().archives.map(i => i.id),
    [w.id],
  )
  assert.equal(after.snapshot().flow, undefined)
  assert.equal(reopened.get(sample.id).demo, true)
  after.restore(w.id)
  assert.deepEqual(after.snapshot().flow, w)
  reopened.close()
  const backups = readdirSync(join(root, 'backups'))
  assert.equal(backups.length, 1)
  const original = new DatabaseSync(join(root, 'backups', backups[0]), { readOnly: true })
  try {
    assert.equal(original.prepare('PRAGMA user_version').get()?.user_version, 3)
    assert.equal(original.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
  } finally {
    original.close()
  }
})

test('桌面支持归档、查看和恢复，移除创建演练与草稿的命令', () => {
  for (const cmd of ['archive', 'readArchive', 'restore']) {
    assert.ok(requestSchema.safeParse({ cmd, flow: 'work-1' }).success)
    assert.ok(!requestSchema.safeParse({ cmd }).success)
  }
  assert.ok(!requestSchema.safeParse({ cmd: 'example' }).success)
  assert.ok(!requestSchema.safeParse({ cmd: 'draft', template: 'blank' }).success)
})

test('模板画布只保存合规的编排定义，不依赖需求或对话', t => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const graph = blank()
  const msg = requestSchema.parse({ cmd: 'saveBlueprint', graph })
  assert.equal(msg.cmd, 'saveBlueprint')
  if (msg.cmd !== 'saveBlueprint') return
  const id = db.saveTemplate(msg.graph)
  assert.equal(engine(db).snapshot().flow, undefined)
  assert.deepEqual(db.list(), [])
  assert.equal(db.template(id).name, graph.name)
  assert.equal(
    requestSchema.safeParse({ cmd: 'saveBlueprint', graph: { ...graph, messages: ['private'] } }).success,
    false,
  )
})

test('1.7 数据升级会备份一次，原有显式 Codex Bot 不改绑，其他内置职责从工作台取值', () => {
  const root = mkdtempSync(join(tmpdir(), 'tandem-profiles-upgrade-'))
  const path = join(root, 'studio.sqlite')
  const seed = new Store(path)
  const old = engine(seed)
  const work = seed.get(old.create(project).id)
  const legacy = {
    ...seed.settings,
    personas: undefined,
    sources: undefined,
    defaultAgent: 'pi',
    profiles: [{ id: 'legacy', name: '常用配置', agent: 'codex', model: 'legacy-model' }],
    bots: [
      {
        id: 'builtin-review',
        name: '审查',
        role: '审查员',
        instructions: '旧版指令',
        agent: 'codex',
        model: 'legacy-model',
        profile: '常用配置',
        profileId: 'legacy',
      },
    ],
  }
  seed.close()
  const prev = new DatabaseSync(path)
  prev
    .prepare('INSERT OR REPLACE INTO configs (id,data) VALUES (?,?)')
    .run('settings', JSON.stringify(legacy))
  prev.exec('PRAGMA user_version=4')
  prev.close()
  const upgraded = new Store(path)
  const now = engine(upgraded)
  try {
    assert.deepEqual(upgraded.get(work.id), work)
    assert.deepEqual(upgraded.settings.sources, [])
    assert.deepEqual(upgraded.settings.personas, [])
    assert.equal(upgraded.settings.bots[0].instructions, '旧版指令')
    assert.equal(upgraded.settings.bots[0].agent, 'codex')
    assert.equal(upgraded.settings.bots[0].profileId, 'legacy')
    assert.equal(upgraded.get(now.create(project).id).steps.find(s => s.id === 'read')?.agent, 'pi')
  } finally {
    upgraded.close()
  }
  const second = new Store(path)
  second.close()
  const backups = readdirSync(join(root, 'backups'))
  assert.equal(backups.length, 1)
  assert.match(backups[0], /^studio-before-1\.8-/)
  const original = new DatabaseSync(join(root, 'backups', backups[0]), { readOnly: true })
  try {
    assert.equal(original.prepare('PRAGMA user_version').get()?.user_version, 4)
    assert.equal(original.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
    assert.equal(
      original.prepare('SELECT data FROM configs WHERE id=?').get('settings')?.data,
      JSON.stringify(legacy),
    )
  } finally {
    original.close()
  }
})

test('升级 1.8 工作台时完整备份，普通需求与自定义执行器不变，重开不会重复迁移', t => {
  const root = mkdtempSync(join(tmpdir(), 'tandem-developer-upgrade-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  const path = join(root, 'studio.sqlite')
  const prior = new Store(path)
  const settings = { ...prior.settings, defaultAgent: 'pi' as const }
  prior.settings = settings
  const original = engine(prior)
  const w = prior.get(original.create(project).id)
  const old = original.create({ ...project, name: '已归档' })
  original.archive(old.id)
  prior.close()
  const mark = new DatabaseSync(path)
  mark.exec('PRAGMA user_version=5')
  mark.close()
  const next = new Store(path)
  try {
    const snapshot = engine(next).snapshot(w.id)
    assert.deepEqual(snapshot.flow, w)
    assert.equal(snapshot.archives[0].id, old.id)
    assert.deepEqual(snapshot.settings, settings)
    assert.deepEqual(next.issueRecords(), { items: [], discussions: [], links: [] })
    assert.ok(snapshot.flow!.steps.some(s => s.kind === 'meeting'))
  } finally {
    next.close()
  }
  const again = new Store(path)
  again.close()
  const backups = readdirSync(join(root, 'backups'))
  assert.equal(backups.length, 1)
  assert.match(backups[0], /^studio-before-1\.9-/)
  const restore = new DatabaseSync(join(root, 'backups', backups[0]), { readOnly: true })
  try {
    assert.equal(restore.prepare('PRAGMA user_version').get()?.user_version, 5)
    assert.equal(restore.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok')
    assert.equal(restore.prepare('SELECT COUNT(*) AS n FROM flows').get()?.n, 2)
  } finally {
    restore.close()
  }
})
