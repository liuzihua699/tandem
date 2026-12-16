import { parseProposal, parseBrief, marker } from '../src/shared/issues.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { GitHub, type ApiCall } from '../src/main/issue-github.ts'

const actor = { login: 'owner', id: 17 }
const repo = {
  id: 1495226718,
  full_name: 'liuzihua699/tandem',
  default_branch: 'main',
  has_issues: true,
  permissions: { push: true },
  archived: false,
}
const issue = {
  number: 14,
  title: '允许跳过会议',
  body: '只有文档',
  state: 'open',
  user: actor,
  assignees: [],
  updated_at: '2026-12-14T04:05:06Z',
  labels: [{ name: '体验' }],
}
test('同步仅返回 Tandem 的 Issue，过滤 PR，跨页去重，保留关闭状态和负责人', async () => {
  const gh = new GitHub(async ({ path, method }: ApiCall) => {
    assert.equal(method, 'GET')
    if (path === 'user') return actor
    if (path === 'repos/liuzihua699/tandem') return repo
    if (path.startsWith('repos/liuzihua699/tandem/issues?'))
      return [
        [issue, { ...issue, number: 15, pull_request: {} }],
        [issue, { ...issue, number: 8, state: 'closed', body: null, assignees: [actor] }],
      ]
    throw Error('unexpected path ' + path)
  })
  const data = await gh.list()
  assert.deepEqual(data.viewer, { ...actor, write: true, base: 'main' })
  assert.deepEqual(
    data.items.map(i => [i.number, i.state, i.body, i.assignees]),
    [
      [14, 'open', '只有文档', []],
      [8, 'closed', '', ['owner']],
    ],
  )
  assert.deepEqual(data.items[0].labels, ['体验'])
})

const viewer = { ...actor, base: 'main', write: true }
const posted = {
  ...issue,
  state: 'open' as const,
  author: actor.login,
  updated: issue.updated_at,
  labels: [],
}
function server(handler: (q: ApiCall) => unknown) {
  return new GitHub(async q =>
    q.path === 'user' ? actor : q.path === 'repos/liuzihua699/tandem' ? repo : handler(q),
  )
}
test('GitHub 认领确认实际负责人，阻止抢占、过期正文、已关闭、PR 和意外切换账号', async () => {
  const ok = server(q => {
    if (q.path === 'repos/liuzihua699/tandem/issues/14' && q.method === 'GET') return issue
    assert.equal(q.path, 'repos/liuzihua699/tandem/issues/14/assignees')
    assert.deepEqual(q.input, { assignees: ['owner'] })
    return { ...issue, assignees: [actor] }
  })
  assert.deepEqual((await ok.assign(viewer, posted)).assignees, ['owner'])
  const changed = server(() => issue)
  await assert.rejects(changed.assign(viewer, posted), /未确认认领/)
  await assert.rejects(ok.assign({ ...viewer, id: 22 }, posted), /账号/)
  for (const patch of [
    { assignees: [{ login: 'someone' }] },
    { title: '变更' },
    { body: '新版本' },
    { state: 'closed' },
    { pull_request: {} },
  ]) {
    const api = server(q => {
      assert.equal(q.method, 'GET')
      return { ...issue, ...patch }
    })
    await assert.rejects(api.assign(viewer, posted), /负责人|更新|关闭|预期/)
  }
})

test('提案只使用可核对的公开字段，正文原样交付，排除私密信息、冒用标记和夹带执行参数', async () => {
  const id = crypto.randomUUID()
  const title = '会议记录可选'
  const body = '## 现象\n空内容无法继续\n\n## 期望\n允许明确跳过'
  const proposal = parseProposal('\x60\x60\x60json\n' + JSON.stringify({ title, body }) + '\n\x60\x60\x60')
  assert.deepEqual(proposal, { title, body })
  const api = server(q => {
    assert.deepEqual(q, {
      method: 'POST',
      path: 'repos/liuzihua699/tandem/issues',
      input: { title, body: body + '\n\n' + marker(id) },
    })
    return { ...issue, ...q.input }
  })
  assert.equal((await api.publish(viewer, proposal, id)).title, title)
  for (const text of [
    marker(id),
    'a\u202eb',
    'unsafe\0x',
    'ghp_' + 'x'.repeat(36),
    'https://u:userpass@example.net',
    'Authorization: Bearer secret',
    'C:\\Users\\someone\\private',
    'api_key=12345678',
  ]) {
    await assert.rejects(
      server(() => {
        throw Error('不应发送')
      }).publish(viewer, { title, body: text }, id),
      /公开|标记/,
    )
  }
  assert.throws(() => parseProposal(JSON.stringify({ title, body, assignees: ['x'] })))
  const brief = {
    name: '会议确认',
    goal: '避免阻塞',
    scope: ['确认页'],
    criteria: ['没有笔记也能进入提问'],
    questions: [],
  }
  assert.deepEqual(parseBrief(JSON.stringify(brief)), brief)
  assert.throws(() => parseBrief(JSON.stringify({ ...brief, root: '/override' })))
  assert.throws(() => parseBrief(JSON.stringify({ ...brief, criteria: [] })))
})

test('创建草稿 PR 只指向本仓库的 Issue 分支，自动关联原编号，丢失回执后不重复提交', async () => {
  const sha = 'a'.repeat(40)
  const request = { sha, title: '允许无会议继续', body: '已检查已有笔记的确认流程。', digest: 'a'.repeat(64) }
  const existing = {
    number: 23,
    state: 'open',
    draft: true,
    merged_at: null,
    head: { sha, ref: 'codex/issue-14', repo },
    base: { ref: 'main', repo },
    body: request.body + '\n\nCloses #14',
  }
  let saved = false
  const gh = server(q => {
    if (q.method === 'GET') {
      assert.match(q.path, /pulls\?state=all&/)
      assert.ok(decodeURIComponent(q.path).includes('head=liuzihua699:codex/issue-14'))
      return saved ? [existing] : []
    }
    assert.ok(!saved)
    assert.equal(q.path, 'repos/liuzihua699/tandem/pulls')
    assert.deepEqual(q.input, {
      base: 'main',
      head: 'codex/issue-14',
      title: request.title,
      body: existing.body,
      draft: true,
    })
    saved = true
    throw Error('超时')
  })
  await assert.rejects(gh.submitPull(14, request), /超时/)
  const found = await gh.submitPull(14, request)
  const release = { level: 'patch', source: 'default' }
  assert.deepEqual(found, { release, number: 23, state: 'draft', sha })
  const later = server(() => ({ ...existing, state: 'closed', merged_at: '2026-12-16' }))
  assert.deepEqual(await later.pullStatus(14, 23), { release, number: 23, state: 'merged', sha })
  await assert.rejects(gh.submitPull(14, { ...request, sha: 'f'.repeat(40) }), /已有/)
  await assert.rejects(gh.submitPull(14, { ...request, body: 'Closes #23' }), /关联/)
})

test('升级后重试旧版草稿只保留原先确认的一处发布标记', async () => {
  const sha = 'a'.repeat(40)
  let sent = 0
  const github = server(q => {
    if (q.method === 'GET') return []
    const input = q.input as { body: string }
    assert.equal(input.body, '<!-- tandem-release:minor -->\n\n调整导航\n\nCloses #14')
    sent++
    return {
      number: 23,
      state: 'open',
      draft: true,
      head: { sha, ref: 'codex/issue-14', repo },
      base: { ref: 'main', repo },
      body: input.body,
    }
  })
  const saved = {
    sha,
    title: '调整导航',
    body: '<!-- tandem-release:minor -->\r\n\r\n调整导航',
    digest: 'a'.repeat(64),
  }
  assert.deepEqual((await github.submitPull(14, saved)).release, { level: 'minor', source: 'marker' })
  await assert.rejects(
    github.submitPull(14, { ...saved, body: saved.body + '\n<!-- tandem-release:major -->' }),
    /标记/,
  )
  await assert.rejects(
    github.submitPull(14, { ...saved, release: { level: 'patch', acknowledged: true } }),
    /标记/,
  )
  assert.equal(sent, 1)
})

test('开发者通道 IPC 只接收具体动作，禁止选择其他仓库、目录、命令、分支和用户', async () => {
  const { requestSchema } = await import('../src/shared/types.ts')
  const accepts = (action: unknown) => requestSchema.safeParse({ cmd: 'issues', action }).success
  const claim = { op: 'claim', botId: 'builtin-review', viewerId: 3, number: 49 }
  assert.ok(accepts(claim))
  const meta = { number: 1, viewerId: 1, digest: 'a'.repeat(64) }
  for (const action of [
    { op: 'submit', ...meta, proposal: { title: '改进交付', body: '测试通过' } },
    { op: 'update', ...meta, title: '补充测试' },
  ]) {
    assert.equal(accepts(action), false)
    assert.equal(accepts({ ...action, release: { level: 'minor', acknowledged: 'true' } }), false)
    assert.equal(
      accepts({ ...action, release: { level: 'minor', acknowledged: true, branch: 'main' } }),
      false,
    )
    assert.equal(accepts({ ...action, release: { level: 'minor', acknowledged: false } }), true)
  }
  for (const bad of [
    { ...claim, number: -1 },
    { ...claim, actor: 'another' },
    { ...claim, botId: '' },
    { op: 'open', target: 'issue', number: 2, url: 'https://example.org' },
    {
      op: 'publish',
      id: crypto.randomUUID(),
      viewerId: 1,
      proposal: { title: '1', body: 'b', args: ['--repo'] },
    },
    { op: 'view', repo: 'other' },
    {
      op: 'submit',
      number: 1,
      viewerId: 1,
      digest: 'd'.repeat(64),
      proposal: { title: '1', body: 'b' },
      branch: 'main',
    },
    { op: 'preview', number: 1, root: '/' },
    { op: 'git', args: ['status'] },
  ]) {
    assert.equal(accepts(bad), false)
  }
})

test('按文件查看 PR 时严格保留原始差异，区分文件头和加减号开头的源码行', async () => {
  const { reviewFiles } = await import('../src/shared/issue-diff.ts')
  const paths = ['a b.ts', '新文件.ts']
  const diff =
    'diff --git a/a b.ts b/a b.ts\nindex 123..456 100644\n--- a/a b.ts\n+++ b/a b.ts\n@@ -3,1 +3,2 @@\n--- source\n+++ source\n+diff --git a/fake\ndiff --git a/新文件.ts b/新文件.ts\nnew file mode 100644\nindex 000..e69\n'
  const groups = reviewFiles({ files: paths, diff })
  assert.deepEqual(
    groups.map(i => [i.path, i.add, i.remove]),
    [
      [paths[0], 2, 1],
      [paths[1], 0, 0],
    ],
  )
  assert.equal(groups.map(g => g.text).join(''), diff)
  assert.deepEqual(reviewFiles({ files: ['a.ts'], diff }), [])
})

test('PR 返修读取 GitHub 实际发布级别和来源，冲突时保留远端状态并标记为不可推送', async () => {
  const pr = {
    number: 12,
    state: 'open',
    draft: true,
    head: { sha: 'a'.repeat(40), ref: 'codex/issue-14', repo },
    base: { ref: 'main', repo },
    body: '<!-- tandem-release:minor -->\n\nCloses #14',
  }
  const inspect = (labels: string[], body = pr.body) =>
    server(() => ({ ...pr, body, labels: labels.map(name => ({ name })) })).pullStatus(14, 12)
  assert.deepEqual((await inspect([])).release, { level: 'minor', source: 'marker' })
  assert.deepEqual((await inspect(['bug', 'release:MAJOR'])).release, { level: 'major', source: 'label' })
  assert.deepEqual((await inspect([], '旧版 PR')).release, { level: 'patch', source: 'default' })
  assert.match((await inspect(['release:minor', 'release:patch'])).releaseError!, /冲突/)
  assert.match((await inspect([], '<!-- tandem-release:wrong -->')).releaseError!, /标记/)
})
