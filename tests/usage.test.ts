import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeUsage, usageForRun } from '../src/main/agents/usage.ts'
import { Stream } from '../src/main/agents/stream.ts'
import { Store } from '../src/main/store.ts'
import { createFlow } from '../src/shared/workflow.ts'
import type { Agent, Trace } from '../src/shared/types.ts'
import { summarizeUsage, usageSeries, periodStart } from '../src/shared/usage.ts'
import type { UsageRow } from '../src/shared/usage.ts'
import { rememberView, restoreView, readCamera } from '../src/ui/view-memory.ts'

test('按 CLI 口径统一计数，已含缓存和推理的输入输出不再重复累加', () => {
  const fixtures: Record<Agent, unknown> = {
    codex: {
      input_tokens: 100,
      cached_input_tokens: 70,
      output_tokens: 20,
      reasoning_output_tokens: 15,
      cache_write_input_tokens: 7,
    },
    claude: {
      input_tokens: 23,
      cache_read_input_tokens: 70,
      cache_creation_input_tokens: 7,
      output_tokens: 20,
    },
    pi: { input: 30, cacheRead: 70, output: 20, totalTokens: 120 },
    gemini: { total_tokens: 120, input_tokens: 100, input: 30, output_tokens: 20, cached: 70 },
    opencode: { input: 25, output: 15, cache: { read: 70, write: 5 }, reasoning: 5 },
    qwen: { input_tokens: 30, cache_read_input_tokens: 70, output_tokens: 20 },
    copilot: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 70 },
    dsh: { prompt_tokens: 100, prompt_cache_hit_tokens: 70, completion_tokens: 20 },
  }
  for (const [agent, raw] of Object.entries(fixtures)) {
    const v = normalizeUsage(agent as Agent, raw)
    assert.deepEqual([v?.total, v?.input, v?.output, v?.read], [120, 100, 20, 70], agent)
  }
  assert.deepEqual(
    normalizeUsage('dsh', {
      inputTokens: 810,
      outputTokens: 32768,
      cacheReadTokens: 5190,
      totalTokens: 38768,
    }),
    { input: 6000, output: 32768, read: 5190, total: 38768 },
  )
  assert.deepEqual(
    normalizeUsage('qwen', {
      input_tokens: 10700,
      output_tokens: 82,
      cache_read_input_tokens: 10698,
      total_tokens: 10782,
    }),
    { input: 10700, output: 82, read: 10698, total: 10782 },
  )
  assert.equal(normalizeUsage('codex', { input_tokens: 30 }), undefined)
  assert.equal(normalizeUsage('codex', { input_tokens: 1, output_tokens: -1 }), undefined)
  assert.equal(
    normalizeUsage('codex', { input_tokens: 10, cached_input_tokens: 15, output_tokens: 3 })?.read,
    undefined,
  )
  assert.deepEqual(normalizeUsage('codex', { total_tokens: 120 }), { total: 120 })
})
test('逐步记录和最终汇总只计一次，缺失缓存不冒充零命中', () => {
  const history: Trace[] = []
  const stream = new Stream('dsh', e => history.push(e))
  const push = (event: object) => stream.line(JSON.stringify(event))
  for (let i = 0; i < 2; i++)
    push({ type: 'status', phase: 'step_end', usage: { inputTokens: 100, outputTokens: 20 } })
  assert.deepEqual(usageForRun('dsh', history), { total: 240, input: 200, output: 40 })
  push({ type: 'final', text: '完成', model: 'local/v1', usage: { inputTokens: 220, outputTokens: 25 } })
  assert.deepEqual(usageForRun('dsh', history), {
    total: 245,
    input: 220,
    output: 25,
    reportedModel: 'local/v1',
  })
  assert.deepEqual(usageForRun('codex', [{ kind: 'usage', title: 'token', at: 1, detail: '{bad' }]), {})
})
test('只显示 CLI 上报的费用，沿用初始化模型，完整结果只计一次', () => {
  const history: Trace[] = []
  const stream = new Stream('claude', e => history.push(e))
  stream.line(JSON.stringify({ type: 'system', subtype: 'init', model: 'example' }))
  const summary = {
    type: 'result',
    subtype: 'success',
    total_cost_usd: 0.02,
    usage: { input_tokens: 100, cache_read_input_tokens: 10, output_tokens: 5 },
  }
  for (let i = 0; i < 2; i++) stream.line(JSON.stringify(summary))
  assert.deepEqual(usageForRun('claude', history), {
    reportedModel: 'example',
    total: 115,
    read: 10,
    input: 110,
    output: 5,
    usd: 0.02,
  })
  assert.equal(normalizeUsage('codex', { total_tokens: 30 })?.usd, undefined)
})
const at = new Date(2026, 11, 14, 15, 18).getTime()
const base: UsageRow = {
  id: '123',
  flow: 'a',
  name: '一',
  title: '资料',
  node: 'read',
  model: '',
  agent: 'codex',
  start: at - 20000,
  end: at - 10000,
  status: 'success',
  chat: false,
}
test('命中率按输入量加权，未上报的运行保留耗时，并行时段可去重', () => {
  const rows = [
    { ...base, total: 100, input: 100, read: 90 },
    { ...base, start: at - 16000, end: at - 2000, total: 300, input: 300, read: 0 },
    { ...base, input: 1000, total: 1100 },
    { ...base, end: undefined, status: 'running' as const },
  ]
  const s = summarizeUsage(rows, at)
  assert.equal(s.total, 1500)
  assert.equal(s.reports, 3)
  assert.equal(s.cacheReports, 2)
  assert.equal(s.hit, 90 / 400)
  assert.equal(s.duration, 54000)
  assert.equal(s.wall, 20000)
  assert.equal(summarizeUsage([base], at).hit, undefined)
  assert.equal(summarizeUsage([base], at).total, undefined)
  const parts = usageSeries(rows, 'today', at)
  assert.equal(parts.length, 16)
  assert.equal(parts[14].summary.count, 0)
  assert.equal(parts[15].summary.total, 1500)
  assert.equal(usageSeries(rows, 'week', at).length, 7)
  assert.equal(periodStart('week', at), +new Date(2026, 11, 8))
})
test('读取历史日志，按需求隔离，保留归档，剔除演练和私有明细', () => {
  const db = new Store(':memory:')
  try {
    const ids: string[] = []
    for (const [i, name] of ['甲', '乙', '丙'].entries()) {
      const flow = createFlow({ root: process.cwd(), name, goal: '验证统计范围和敏感内容过滤' })
      ids.push(flow.id)
      if (i === 1) flow.archivedAt = at
      if (i === 2) flow.demo = true
      db.start(
        flow,
        { ...base, id: flow.id, flow: flow.id, host: 'native', command: 'hidden', session: 'hidden' },
        'hidden',
      )
      db.append(flow.id, { kind: 'output', title: 'hidden', detail: 'hidden', at })
      db.append(flow.id, {
        kind: 'usage',
        title: 'Token 用量',
        detail: JSON.stringify({ input_tokens: 100, output_tokens: 10, cached_input_tokens: 60 }),
        at,
      })
    }
    const rows = db.usage()
    assert.equal(rows.length, 2)
    assert.equal(JSON.stringify(rows).includes('hidden'), false)
    assert.equal(db.usage(ids[0])[0].total, 110)
    db.append(ids[0], {
      kind: 'usage',
      title: '本轮用量',
      usageScope: 'run',
      detail: JSON.stringify({ total_tokens: 155 }),
      at,
    })
    assert.equal(db.usage(ids[0])[0].total, 155)
    assert.equal(db.usage(ids[1]).length, 1)
    assert.equal(db.usage(ids[2]).length, 0)
  } finally {
    db.close()
  }
})
test('画布记忆跟随节点中心和容器大小，损坏的值或已移除的节点自动回到全览', () => {
  const size = { width: 700, height: 500 }
  const nodes = [
    { id: 'a', position: { x: 0, y: 0 } },
    { id: 'b', position: { x: 1000, y: 1000 } },
  ]
  const view = { zoom: 0.8, x: -450, y: -550 }
  const value = readCamera(JSON.stringify(rememberView(nodes, size, view)), 1.8)
  assert.equal(value?.anchor, 'b')
  assert.deepEqual(restoreView(nodes, size, value), view)
  assert.deepEqual(
    restoreView([{ id: 'b', position: { x: 1000, y: 1100 } }], { ...size, width: 900 }, value),
    { zoom: 0.8, x: -350, y: -630 },
  )
  assert.equal(restoreView(nodes.slice(0, 1), size, value), undefined)
  assert.equal(readCamera('invalid', 1.8), undefined)
  assert.equal(readCamera(JSON.stringify({ ...value, zoom: 2 }), 1.8), undefined)
})
