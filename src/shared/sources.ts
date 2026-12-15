import type { Agent, ModelSource, Settings } from './types.ts'

// A source is local to one Agent installation. Templates and node snapshots only carry its opaque ID.
export type CatalogEntry = Pick<ModelSource, 'mode' | 'target' | 'models'>
export const canDiscover = (a: Agent) => ['codex', 'pi', 'opencode', 'qwen'].includes(a)
type SourceMode = ModelSource['mode']
type Adapter = {
  modes: SourceMode[]
  label: string
  hint: string
  example: string
  model: string
  help: string
}
export const adapters: Record<Agent, Adapter> = {
  codex: {
    modes: ['provider', 'profile', 'gateway'],
    label: '提供方 ID',
    hint: '使用当前环境 config.toml 中的 model_providers 名称，或选择已配置的 Codex 配置档。',
    example: 'openai',
    model: 'gpt-5.4',
    help: 'https://developers.openai.com/codex/config-advanced/',
  },
  pi: {
    modes: ['provider'],
    label: '提供方 ID',
    hint: '填写 Pi 的内置提供方，或 models.json 中已配置的名称。模型 ID 单独填写。',
    example: 'anthropic',
    model: 'claude-sonnet-4-6',
    help: 'https://docs.pi.dev/latest/cli',
  },
  opencode: {
    modes: ['provider'],
    label: '提供方 ID',
    hint: '使用已在 OpenCode 连接的提供方。运行时会自动组合提供方和模型 ID。',
    example: 'openai',
    model: 'gpt-5.4',
    help: 'https://opencode.ai/docs/providers/',
  },
  dsh: {
    modes: ['provider'],
    label: '提供方 ID',
    hint: '使用 DSH 中已配置的提供方。仅覆盖本次运行的模型。',
    example: 'deepseek-official',
    model: 'deepseek-flash',
    help: 'https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md',
  },
  qwen: {
    modes: ['provider'],
    label: '认证类型 / 提供方 ID',
    hint: '填写 Qwen Code 的 modelProviders 名称。模型 ID 需已在该提供方下配置。',
    example: 'openai',
    model: 'qwen3-coder-plus',
    help: 'https://qwenlm.github.io/qwen-code-docs/en/users/configuration/model-providers/',
  },
  claude: {
    modes: ['gateway'],
    label: 'Anthropic 兼容地址',
    hint: '使用兼容 Anthropic Messages 的网关和独立 API Key。',
    example: 'https://gateway.example.com',
    model: 'sonnet',
    help: 'https://code.claude.com/docs/en/llm-gateway',
  },
  gemini: {
    modes: ['gateway'],
    label: 'Gemini 兼容地址',
    hint: '使用 Gemini Developer API 兼容网关。请在 CLI 中选择 API Key 认证。',
    example: 'https://gateway.example.com',
    model: 'gemini-2.5-pro',
    help: 'https://geminicli.com/docs/reference/configuration/',
  },
  copilot: {
    modes: ['gateway'],
    label: 'OpenAI 兼容地址',
    hint: '使用 Copilot CLI 的自带密钥模式，仅适用于 OpenAI 兼容的服务。',
    example: 'https://gateway.example.com/v1',
    model: 'gpt-5.4',
    help: 'https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-cli',
  },
}
export const modeNames: Record<SourceMode, string> = {
  provider: 'CLI 提供方',
  profile: 'Codex 配置档',
  gateway: '自定义网关',
}

export function sourceProblem(s: Pick<ModelSource, 'agent' | 'mode' | 'target'>) {
  const { mode, agent, target } = s
  if (!adapters[agent].modes.includes(mode)) return '当前 Agent 不支持这种模型来源。'
  if (mode === 'gateway') {
    try {
      const u = new URL(target)
      if (
        u.protocol !== 'https:' &&
        !(u.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname))
      )
        return '网关应使用 HTTPS，本机环回地址可以使用 HTTP。'
      if (agent === 'codex' && !/^https?:\/\/[a-zA-Z0-9._:\[\]/~-]+$/.test(target))
        return 'Codex 网关地址仅支持常用网址字符，请移除参数或特殊符号。'
      if (u.username || u.password || /[?#@\\\s]/.test(target) || !/^https?:\/\//.test(target))
        return '网关只填写服务地址，不包含密钥、用户信息或查询参数。'
    } catch {
      return '请填写完整的服务地址。'
    }
  } else if (
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(target) ||
    (agent === 'codex' &&
      mode === 'provider' &&
      (!/^[A-Za-z]/.test(target) || /^(true|false|inf|nan)$/i.test(target)))
  )
    return '名称使用字母、数字、短横线或下划线，Codex 提供方以字母开头。'
}
export function sourceFor(settings: Settings, id: string | undefined, agent: Agent, sandbox?: string) {
  if (!id) return
  const src = settings.sources.find(s => s.id === id)
  if (!src) throw Error('关联的模型来源已移除，请重新选择。不会改用默认账户。')
  if (src.agent !== agent || src.sandbox !== sandbox)
    throw Error('模型来源与当前 Agent 或运行环境不匹配，请重新选择。')
  return src
}
