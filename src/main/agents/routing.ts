import type { Agent, ModelSource } from '../../shared/types.ts'
import { sourceProblem } from '../../shared/sources.ts'
import { cliArgs } from './process.ts'
import { temporaryDshModel } from './dsh.ts'

type Options = {
  agent: Agent
  source?: ModelSource
  model: string
  write: boolean
  version: string
  detachedChat: boolean
}
export function invocation({ agent, source, model, write, version, detachedChat }: Options) {
  const prefix: string[] = []
  if (source) {
    const issue = sourceProblem(source)
    if (issue || source.agent !== agent) throw Error(issue || '模型来源与 Agent 不匹配。')
    if (!model) throw Error('指定模型来源后需要选择模型。')
    const target = source.target
    switch (agent) {
      case 'codex': {
        if (source.mode === 'gateway') {
          const id = 'tandem_' + source.id.replaceAll('-', '')
          if (!/^tandem_[0-9a-f]{32}$/i.test(id)) throw Error('网关 ID 无效。')
          prefix.push('-c', 'model_provider=' + id)
          for (const field of [
            'name=Tandem',
            'wire_api=responses',
            'base_url=' + target,
            'env_key=TANDEM_PROVIDER_KEY',
          ])
            prefix.push('-c', 'model_providers.' + id + '.' + field)
        } else
          prefix.push(
            ...(source.mode === 'profile' ? ['--profile', target] : ['-c', 'model_provider=' + target]),
          )
        break
      }
      case 'qwen':
        prefix.push('--auth-type', target)
        break
      case 'pi':
        prefix.push('--provider', target)
        break
      case 'dsh':
      case 'opencode':
        model = target + '/' + model
        break
    }
  }
  const patch = agent === 'dsh' && model ? temporaryDshModel(model) : undefined
  const args = cliArgs(agent, model, write, version, detachedChat, patch?.path)
  if (prefix.length) args.splice(args.indexOf('--model'), 0, ...prefix)
  return { args, dispose: patch?.dispose }
}

// Keep gateway credentials out of command lines and global CLI configuration.
export function gatewayEnv(
  source: ModelSource,
  key: string,
  base: NodeJS.ProcessEnv,
  host: 'native' | 'wsl',
) {
  if (source.mode !== 'gateway' || sourceProblem(source)) throw Error('模型网关配置无效。')
  if (!/^[\x21-\x7e]{8,4096}$/.test(key)) throw Error('请配置有效的网关密钥。')
  const env = { ...base }
  const values: Record<string, string> = {}
  let conflicts: RegExp
  switch (source.agent) {
    case 'codex':
      conflicts = /^(?:OPENAI_(?:BASE_URL|API_KEY)|CODEX_API_KEY|TANDEM_PROVIDER_KEY)$/i
      values.TANDEM_PROVIDER_KEY = key
      break
    case 'claude':
      conflicts = /^(?:ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN)/i
      Object.assign(values, { ANTHROPIC_BASE_URL: source.target, ANTHROPIC_API_KEY: key })
      break
    case 'gemini':
      conflicts = /^(?:GOOGLE_GENAI_|GOOGLE_API_KEY|GOOGLE_GEMINI_|GEMINI_API_KEY|GOOGLE_VERTEX_)/i
      Object.assign(values, { GOOGLE_GEMINI_BASE_URL: source.target, GEMINI_API_KEY: key })
      break
    case 'copilot':
      conflicts = /^COPILOT_(?:PROVIDER_|MODEL)/i
      Object.assign(values, {
        COPILOT_PROVIDER_BASE_URL: source.target,
        COPILOT_PROVIDER_TYPE: 'openai',
        COPILOT_PROVIDER_API_KEY: key,
      })
      break
    default:
      throw Error('当前 Agent 不支持网关。')
  }
  for (const k of Object.keys(env)) if (conflicts.test(k)) delete env[k]
  if (host === 'wsl') {
    const shared = (env.WSLENV || '').split(':').filter(k => k && !conflicts.test(k.split('/')[0]))
    env.WSLENV = [...shared, ...Object.keys(values).map(k => k + '/u')].join(':')
  }
  return Object.assign(env, values)
}
