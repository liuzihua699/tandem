import type { Agent } from './types.ts'
type Entry = {
  pkg: string
  version: string
  node: string
  guide: string
  setup: string
  models: string[]
  list?: string[]
  scripts?: boolean
  config: string[]
}
export const catalog: Record<Agent, Entry> = {
  codex: {
    pkg: '@openai/codex',
    version: '0.177.4',
    node: '16+',
    guide: 'https://developers.openai.com/codex/cli/',
    setup: '在登录窗口选择 ChatGPT 账户或配置 API Key。',
    config: ['login'],
    models: ['gpt-5.4', 'gpt-5.3-codex', 'gpt-5.2-codex'],
    list: ['debug', 'models', '--bundled'],
  },
  claude: {
    pkg: '@anthropic-ai/claude-code',
    version: '2.1.346',
    node: '18+',
    guide: 'https://code.claude.com/docs/en/setup',
    setup: '按提示登录 Claude 账户。Windows 还需要 Git for Windows。',
    config: ['auth', 'login'],
    models: ['sonnet', 'opus', 'haiku'],
    scripts: true,
  },
  pi: {
    pkg: '@earendil-works/pi-coding-agent',
    version: '1.10.0',
    node: '22.19+',
    guide: 'https://pi.dev/',
    setup: '启动 Pi 后输入 /login 连接模型提供方，输入 /model 选择模型。',
    config: [],
    models: ['openai/gpt-5.4', 'anthropic/claude-sonnet-4-6'],
    list: ['--list-models'],
  },
  dsh: {
    pkg: '@deepseek-ai/dsh',
    version: '0.2.2-rc.5',
    node: '24.9+',
    guide: 'https://github.com/deepseek-ai/deepseek-harness',
    setup: '在 DSH 的本地 Web 页面配置提供方，核对 headless 使用的模型与权限。',
    config: ['web'],
    models: ['deepseek-official/deepseek-flash', 'deepseek-official/deepseek-pro'],
  },
  gemini: {
    pkg: '@google/gemini-cli',
    version: '0.73.0',
    node: '20+',
    guide: 'https://geminicli.com/docs/get-started/',
    setup:
      '在 Gemini CLI 中选登录方式，输入 /model 检查模型。在工程内使用前，请先在该目录启动 Gemini CLI，确认信任该目录。',
    config: [],
    models: ['auto', 'gemini-2.5-pro', 'gemini-3.5-flash', 'gemini-3.1-flash-lite'],
    list: ['--list-models'],
  },
  opencode: {
    pkg: '@opencode/cli',
    version: '2.5.1',
    node: '22+',
    guide: 'https://opencode.ai/docs/cli/commands/',
    setup: '在 OpenCode 中连接提供方。模型 ID 使用 provider/model 格式。',
    config: ['auth', 'login'],
    models: ['openai/gpt-5.4', 'anthropic/claude-sonnet-4-6'],
    list: ['models'],
    scripts: true,
  },
  qwen: {
    pkg: '@qwen-code/qwen-code',
    version: '0.29.10',
    node: '22+',
    guide: 'https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/',
    setup: '打开 Qwen Code，使用 /auth 配置提供方。',
    config: [],
    models: ['qwen3-coder-plus', 'qwen3-coder-flash'],
  },
  copilot: {
    pkg: '@github/copilot',
    version: '1.0.125',
    node: '22+',
    guide: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/cli-getting-started',
    setup: '在 GitHub Copilot CLI 中登录有 Copilot 权限的账户。',
    config: ['login'],
    models: ['gpt-5.4', 'claude-sonnet-4.6', 'claude-opus-4.6'],
  },
}
export function packageSpec(a: Agent) {
  return catalog[a].pkg + '@' + catalog[a].version
}
export const cautious = (agent: string) => agent === 'dsh' || agent === 'opencode'
export const npmRegistry = 'https://registry.npmjs.org/'
