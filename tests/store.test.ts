import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/main/store.ts'
import { createFlow, begin, node } from '../src/shared/workflow.ts'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
test('应用重开时保存所有对话、实际提示词与日志，挂起任务恢复为已中断且不会自动写代码', () => {
  mkdirSync('.local', { recursive: true })
  const path = resolve('.local', randomUUID() + '.sqlite')
  const w = createFlow({ name: '真实工程', goal: '核心流程', agent: 'codex', root: process.cwd() })
  const db = new Store(path)
  const run = randomUUID()
  begin(w, 'read', '明确输入', run)
  w.auto = true
  w.writeAllowed = true
  db.start(
    w,
    {
      id: run,
      flow: w.id,
      node: 'read',
      title: '研读',
      agent: 'codex',
      model: '',
      host: 'native',
      status: 'running',
      start: Date.now(),
      command: 'codex exec',
    },
    '完整提示词',
  )
  db.append(run, { kind: 'tool', at: Date.now(), title: '读文件' })
  db.close()
  const back = new Store(path)
  const loaded = back.get(w.id)
  assert.equal(loaded.auto, false)
  assert.equal(loaded.writeAllowed, false)
  assert.equal(node(loaded, 'read').status, 'cancelled')
  assert.equal(node(loaded, 'read').messages[0].text, '明确输入')
  assert.equal(back.detail(run).prompt, '完整提示词')
  assert.equal(back.detail(run).events[0].title, '读文件')
  assert.equal(back.detail(run).status, 'cancelled')
  assert.equal(back.usage()[0].end, undefined)
  back.close()
})
