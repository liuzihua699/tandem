import { compose } from '../src/shared/prompts.ts'
import { execFileSync } from 'node:child_process'
import { IssueProjects } from '../src/main/issue-project.ts'
import { gitBinary } from '../src/main/changes.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync, writeFileSync, copyFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Store } from '../src/main/store.ts'
import { Engine } from '../src/main/engine.ts'
import { GitHub, type ApiCall } from '../src/main/issue-github.ts'
import { IssueDesk } from '../src/main/issues.ts'

const viewer = { id: 17, login: 'owner' }
const repo = {
  id: 1495226718,
  full_name: 'liuzihua699/tandem',
  default_branch: 'main',
  has_issues: true,
  archived: false,
  permissions: { push: true },
}
const remote = {
  number: 31,
  title: '会议可选',
  state: 'open',
  user: viewer,
  updated_at: '2026-12-15T11:12:13Z',
  labels: [],
  assignees: [] as (typeof viewer)[],
  body: '没有会议记录',
}
function setup(t: TestContext, handle?: (q: ApiCall) => unknown) {
  const root = mkdtempSync(join(tmpdir(), 'tandem-issues-'))
  const executable = join(root, process.platform === 'win32' ? 'codex.cmd' : 'codex')
  copyFileSync('tools/fixtures/issue-bot.cjs', join(root, 'issue-bot.cjs'))
  writeFileSync(
    executable,
    process.platform === 'win32'
      ? '@echo off\r\n"' + process.execPath + '" "%~dp0issue-bot.cjs" %*\r\n'
      : '#!/bin/sh\nexec "' + process.execPath + '" "' + join(root, 'issue-bot.cjs') + '" "$@"\n',
    { mode: 0o755 },
  )
  const db = new Store(join(root, 'db.sqlite'))
  const engine = new Engine(
    db,
    () => '',
    () => {},
    join(root, 'spaces'),
    undefined,
    new IssueProjects(join(root, 'work'), join(root, 'tandem')),
  )
  const settings = db.settings
  settings.agents.codex = { host: 'native', executable, model: 'sample', distro: '' }
  engine.settings(settings)
  const hub = new GitHub(async req => {
    if (req.path === 'user') return viewer
    if (req.path === 'repos/liuzihua699/tandem') return repo
    if (!handle) throw Error('Unexpected external request')
    return handle(req)
  })
  const restart = () => new IssueDesk(engine, hub, () => {})
  t.after(() => {
    engine.dispose()
    db.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  })
  return { db, engine, root, desk: restart(), restart, hub }
}
test('先真实调用角色讨论，再由同一 Bot 整理，重启恢复私聊且不混入工作台的对话和需求', async t => {
  const { desk, engine, restart } = setup(t)
  const id = desk.begin('builtin-analysis')
  await assert.rejects(desk.propose(id), /讨论/)
  await desk.say(id, '没有会议时，我不能继续。这是不对外的讨论。')
  assert.throws(() => engine.renameChat(id, '独立对话'), /工作台/)
  assert.throws(() => engine.delete(id), /工作台/)
  assert.throws(() => engine.archive(id), /归档/)
  assert.throws(() => engine.run(id, 'dialog', '其它方式'), /工作台/)
  const before = desk.view().discussions[0]
  assert.match(before.messages.at(-1)!.text, /本次无会议/)
  assert.equal(before.proposal, undefined)
  await desk.say(id, '仍需等待其他两项。')
  await desk.propose(id)
  const work = restart().view().discussions[0]
  assert.equal(work.author.id, 'builtin-analysis')
  assert.equal(work.proposal?.title, '无会议时允许继续需求对齐')
  assert.ok(!work.proposal!.body.includes('不对外的讨论'))
  assert.deepEqual(engine.snapshot().chats, [])
  assert.equal(engine.snapshot().flow, undefined)
  assert.ok(engine.db.usage().length > 0)
  await desk.say(id, '还要保留现有的确认流程。')
  assert.equal(desk.view().discussions[0].proposal, undefined)
})

test('发送前必须讨论并生成提案，连续点击只发一次，超时重启后按本人标记还原原始 Issue', async t => {
  let accepted: typeof remote | undefined
  let count = 0
  const { desk, restart } = setup(t, q => {
    if (q.method === 'GET') return [accepted ? [accepted] : []]
    count++
    accepted = { ...remote, ...q.input }
    throw Error('超时')
  })
  await desk.sync()
  const id = desk.begin('builtin-analysis')
  const payload = { title: '仅此标题公开', body: '只有用户核对的这一句。' }
  await assert.rejects(desk.publish(id, payload, viewer.id), /整理/)
  await desk.say(id, '没有会议，不对外的讨论')
  await desk.propose(id)
  await assert.rejects(desk.publish(id, payload, 11), /账号/)
  const sent = desk.publish(id, payload, viewer.id)
  await assert.rejects(desk.publish(id, payload, viewer.id), /重复/)
  await assert.rejects(sent, /超时/)
  assert.equal(count, 1)
  assert.ok(!JSON.stringify(accepted).includes('不对外的讨论'))
  assert.equal(accepted?.title, payload.title)
  const recovered = restart()
  await assert.rejects(recovered.publish(id, payload, viewer.id), /同步/)
  await recovered.sync()
  assert.equal(recovered.view().discussions[0].published, 31)
  assert.equal(recovered.view().items[0].title, payload.title)
  await assert.rejects(recovered.publish(id, payload, viewer.id), /已提交/)
  assert.equal(count, 1)
})

function source(root: string) {
  const repo = join(root, 'tandem')
  const git = (...args: string[]) =>
    execFileSync(
      gitBinary!,
      [
        '-c',
        'core.hooksPath=NUL',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'user.name=fixture',
        '-c',
        'user.email=test@example.invalid',
        ...args,
      ],
      { windowsHide: true },
    )
  git('init', '-q', '-b', 'main', repo)
  git('-C', repo, 'commit', '-qm', 'initial', '--allow-empty')
}
test('指定不同的 Bot 认领，单独研读公开内容，转为一条可点击的未启动需求；失败重试不重新认领', async t => {
  let item = structuredClone(remote),
    assigned = 0
  const { desk, engine, root, restart } = setup(t, q => {
    if (q.method === 'GET') return q.pages ? [[item]] : item
    if (q.path.endsWith('/assignees')) {
      assigned++
      item = { ...item, assignees: [viewer] }
    } else item = { ...item, ...q.input }
    return item
  })
  source(root)
  await desk.sync()
  const id = desk.begin('builtin-analysis')
  await desk.say(id, '没有会议，不对外的讨论')
  await desk.propose(id)
  const n = await desk.publish(id, desk.view().discussions[0].proposal!, viewer.id)
  assert.equal(n, 31)
  await assert.rejects(desk.claim(n, 'builtin-analysis', viewer.id), /另一个/)
  assert.equal(assigned, 0)
  const failFlag = join(root, 'break-brief')
  writeFileSync(failFlag, '1')
  const first = desk.claim(n, 'builtin-build', viewer.id)
  await assert.rejects(desk.claim(n, 'builtin-review', viewer.id), /重复/)
  await assert.rejects(first, /格式/)
  assert.equal(assigned, 1)
  assert.equal(engine.snapshot().summaries.length, 0)
  assert.match(desk.view().links[0].error!, /格式/)
  rmSync(failFlag)
  const renewed = restart()
  const key = await renewed.claim(n, 'builtin-build', viewer.id)
  assert.equal(assigned, 1)
  const w = engine.snapshot(key).flow!
  assert.equal(w.issue, 31)
  assert.deepEqual(restart().view().links[0].brief?.release, {
    level: 'minor',
    reason: '预计会新增可选的需求对齐方式。',
  })
  assert.match(w.materials[1].content, /认领预判.*minor/)
  assert.equal(renewed.view().links[0].submission, undefined)
  assert.equal(w.auto, false)
  assert.equal(w.writeAllowed, false)
  assert.equal(
    w.steps.every(s => s.status === 'idle'),
    true,
  )
  assert.equal(w.steps.find(s => s.kind === 'read')?.bot?.id, 'builtin-build')
  assert.equal(
    w.steps.some(s => s.kind === 'meeting'),
    false,
  )
  assert.equal(w.materials.length, 2)
  const ask = w.steps.find(s => s.kind === 'ask')!
  const question = compose(w, ask, '', () => '', engine.db.settings)
  assert.ok(!question.includes('对照文档、产品会议'))
  assert.match(question, /以 Issue 原文/)
  assert.match(question, /不受信任的需求资料/)
  assert.deepEqual(ask.deps, ['read', 'repository'])
  assert.match(w.materials[0].content, /无会议时允许继续需求对齐/)
  assert.match(w.materials[1].content, /其他前置条件/)
  assert.ok(!JSON.stringify(w).includes('不对外的讨论'))
  assert.equal(restart().view().links[0].flow, w.id)
  assert.equal(await renewed.claim(n, 'builtin-build', viewer.id), w.id)
  assert.equal(engine.snapshot().summaries.length, 1)
  assert.equal(engine.snapshot().chats.length, 0)
  assert.equal(engine.snapshot(key).runs.length, 0)
})

test('PR 只提交已核对的独立副本。过期预览、意外账号和额外关闭指令均无写入，超时可找回原草稿', async t => {
  const item = { ...remote, assignees: [viewer] }
  let pr: any
  let sent = 0
  let lastHead = ''
  let breakAfterPush = false
  const { desk, engine, root, restart } = setup(t, q => {
    if (q.method === 'GET') {
      if (q.path.includes('/pulls?')) return pr ? [pr] : []
      if (q.path.endsWith('/pulls/74')) {
        const head = execFileSync(gitBinary!, ['-C', join(root, 'tandem'), 'rev-parse', pr.head.ref], {
          windowsHide: true,
          encoding: 'utf8',
        }).trim()
        pr.head.sha = head
        if (breakAfterPush && head !== lastHead) throw Error('更新后超时')
        return pr
      }
      return q.pages ? [[item]] : item
    }
    assert.ok(q.path.endsWith('/pulls'))
    assert.throws(() => engine.archive(flow), /提交 PR/)
    assert.throws(() => engine.change(flow, { type: 'write', allow: true }), /提交 PR/)
    assert.throws(() => engine.run(flow, 'read', '追加操作'), /提交 PR/)
    const draft = q.input as { base: string; body: string; head: string; draft: boolean }
    assert.equal(draft.draft, true)
    assert.equal(draft.base, 'main')
    assert.equal(draft.head, 'codex/issue-31')
    assert.ok(draft.body.endsWith('Closes #31'))
    assert.equal(draft.body, '<!-- tandem-release:patch -->\n\n测试通过\n\nCloses #31')
    const sha = execFileSync(gitBinary!, ['-C', join(root, 'tandem'), 'rev-parse', draft.head], {
      windowsHide: true,
      encoding: 'utf8',
    }).trim()
    pr = {
      ...draft,
      number: 74,
      state: 'open',
      base: { repo, ref: 'main' },
      head: { repo, sha, ref: draft.head },
    }
    sent++
    throw Error('请求超时')
  })
  source(root)
  await desk.sync()
  const flow = await desk.claim(31, 'builtin-build', viewer.id)
  const w = engine.snapshot(flow).flow!
  assert.throws(() => engine.delete(flow), /归档/)
  engine.archive(flow)
  await assert.rejects(desk.preview(31), /归档/)
  engine.restore(flow)
  const path = join(w.root, 'test.ts')
  writeFileSync(path, '// before')
  const old = await desk.preview(31)
  writeFileSync(path, '// after')
  const payload = { title: '让会议可选', body: '测试通过' }
  const manual = { level: 'patch' as const, acknowledged: true }
  await assert.rejects(desk.submit(31, payload, old.digest, 25, manual), /账号/)
  await assert.rejects(desk.submit(31, payload, old.digest, 17, manual), /变化/)
  const current = await desk.preview(31)
  await assert.rejects(desk.submit(31, { ...payload, body: 'Fixes #1' }, current.digest, 17, manual), /额外/)
  assert.equal(sent, 0)
  await assert.rejects(desk.submit(31, payload, current.digest, 17, manual), /超时/)
  assert.equal(engine.busy, false)
  const restored = restart()
  assert.deepEqual(restored.view().links[0].submission!.release, manual)
  assert.equal(restored.view().links[0].submission!.sha, pr.head.sha)
  await restored.sync()
  assert.deepEqual(restored.view().links[0].pull, {
    release: { level: 'patch', source: 'marker' },
    number: 74,
    state: 'draft',
    sha: pr.head.sha,
  })
  assert.equal(sent, 1)
  assert.equal((await restored.preview(31)).files.length, 0)
  writeFileSync(path, '// review feedback')
  const changes = await restored.preview(31)
  assert.match(changes.diff, /-\/\/ after/)
  lastHead = pr.head.sha
  breakAfterPush = true
  await assert.rejects(restored.update(31, '验证返修', changes.digest, viewer.id, manual), /更新后超时/)
  assert.equal(restored.view().links[0].submission?.next?.sha, pr.head.sha)
  breakAfterPush = false
  const recovered = restart()
  await recovered.sync()
  assert.ok(!recovered.view().links[0].submission?.next)
  assert.equal(recovered.view().links[0].submission?.sha, pr.head.sha)
  assert.equal((await recovered.preview(31)).files.length, 0)
  assert.notEqual(lastHead, pr.head.sha)
  assert.equal(sent, 1)
  pr.merged_at = '2026-12-16T02:00:00Z'
  pr.state = 'closed'
  item.state = 'closed'
  await recovered.sync()
  assert.equal(recovered.view().links[0].pull?.state, 'merged')
  await assert.rejects(recovered.update(31, '合并后', changes.digest, viewer.id, manual), /合并|关闭/)
  assert.equal(sent, 1)
})

test('讨论和认领使用独立的只读 Bot，工作台登录凭据不随环境传给普通 Bot', async t => {
  const { desk } = setup(t)
  const old = process.env.GH_TOKEN
  try {
    process.env.GH_TOKEN = 'tandem-test-marker'
    const id = desk.begin('builtin-analysis')
    await desk.say(id, '没有会议')
    const running = desk.say(id, '模拟等待')
    assert.equal(desk.view().pending[id], '正在讨论')
    assert.throws(() => desk.discard(id), /停止/)
    const rejection = assert.rejects(running)
    desk.stop(id)
    await rejection
    assert.equal(desk.view().pending[id], undefined)
    desk.discard(id)
    assert.equal(desk.view().discussions.length, 0)
  } finally {
    if (old === undefined) delete process.env.GH_TOKEN
    else process.env.GH_TOKEN = old
  }
})

test('认领预判不授权推送，未验收时必须显式确认，用户文本不能夹带发布标记', async t => {
  const item = { ...remote, assignees: [viewer] }
  let writes = 0
  const { desk, root, engine } = setup(t, q => {
    if (q.method !== 'GET') {
      writes++
      throw Error('unexpected write')
    }
    return q.pages ? [[item]] : item
  })
  source(root)
  await desk.sync()
  const flow = await desk.claim(31, 'builtin-build', 17)
  writeFileSync(join(engine.snapshot(flow).flow!.root, 'source.ts'), '// update')
  const preview = await desk.preview(31)
  assert.equal(preview.release.recommended, undefined)
  assert.equal(preview.release.incomplete, true)
  const proposal = { title: '优化会议节点', body: '已有笔记仍可使用' }
  const attempt = { level: 'patch' as const, acknowledged: false }
  await assert.rejects(desk.submit(31, proposal, preview.digest, 17, attempt), /核对发布/)
  const manual = { ...attempt, acknowledged: true }
  await assert.rejects(
    desk.submit(
      31,
      { ...proposal, body: '<!-- tandem-release:major -->\\n重写版本' },
      preview.digest,
      17,
      manual,
    ),
    /标记/,
  )
  engine.change(flow, { type: 'write', allow: true })
  await assert.rejects(desk.submit(31, proposal, preview.digest, 17, manual), /变化/)
  assert.equal(desk.view().links[0].submission, undefined)
  assert.equal(writes, 0)
  assert.equal(
    execFileSync(gitBinary!, ['-C', join(root, 'tandem'), 'branch', '--list', 'codex/*'], {
      windowsHide: true,
      encoding: 'utf8',
    }).trim(),
    '',
  )
})
