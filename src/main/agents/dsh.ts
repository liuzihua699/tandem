import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unlinkSync, writeFileSync } from 'node:fs'

// DSH has no --model flag. Use an invocation-scoped override of agent-default-model.
// A bare id selects the official provider. Never read, edit, or copy stored credentials.
export function dshModel(model: string) {
  const i = model.indexOf('/')
  const provider = i < 0 ? 'deepseek-official' : model.slice(0, i)
  const id = i < 0 ? model : model.slice(i + 1)
  if (
    !/^[a-zA-Z0-9][\w.-]*$/.test(provider) ||
    !/^([\p{L}\d])[\p{L}\d.\-/:+_@]*$/u.test(id) ||
    model.length > 140
  )
    throw Error('请输入 DSH 模型 ID 或 provider/model')
  return [{ id: 'agent-default-model', config: { provider, model: id } }]
}
export function temporaryDshModel(model: string) {
  const path = join(tmpdir(), 'tandem-dsh-' + randomUUID() + '.yml')
  writeFileSync(path, JSON.stringify(dshModel(model)), { mode: 0o600, flag: 'wx' })
  return {
    path,
    dispose: () => {
      try {
        unlinkSync(path)
      } catch {
        /* No secrets in this file. */
      }
    },
  }
}
