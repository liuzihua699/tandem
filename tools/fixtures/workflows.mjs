// Seed isolated QA profiles before launch. No menu or IPC command creates these records.
import { readFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Store } from '../../src/main/store.ts'
import { example } from '../../src/main/example.ts'
import { createFlow } from '../../src/shared/workflow.ts'
import { blank } from '../../src/shared/templates.ts'

export function seedWorkflows(profile, design = false) {
  mkdirSync(profile, { recursive: true })
  const db = new Store(join(profile, 'studio.sqlite'), { fixtures: true })
  const guide = name => readFileSync(resolve('resources/matt', name, 'SKILL.md'), 'utf8')
  const graph = (name, template) => {
    const w = createFlow({ name, root: '', goal: '' }, template)
    w.demo = true
    db.save(w)
    return w.id
  }
  try {
    const original = example(db, guide)
    db.last = original.id
    if (design)
      return {
        parallel: example(db, guide, 'parallel').id,
        empty: graph('自定义编排测试', blank()),
        copy: graph('内置编排副本'),
      }
  } finally {
    db.close()
  }
}
