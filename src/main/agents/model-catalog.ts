import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import { homedir } from 'node:os'
import { parse as toml } from 'smol-toml'
import { parse as jsonc, type ParseError } from 'jsonc-parser'
import type { Agent } from '../../shared/types.ts'
import { sourceProblem, type CatalogEntry } from '../../shared/sources.ts'

function record(obj: unknown): Record<string, unknown> {
  return obj && typeof obj === 'object' && !Array.isArray(obj) ? (obj as Record<string, unknown>) : {}
}
function localFile(file: string) {
  if (!isAbsolute(file) || /^[/\\]{2}/.test(file)) return false
  const real = realpathSync.native(file)
  return process.platform === 'win32'
    ? real.toLowerCase() === normalize(file).toLowerCase()
    : real === normalize(file)
}
function read(file: string) {
  try {
    if (!localFile(file)) return {}
    const meta = lstatSync(file)
    if (!meta.isFile() || meta.size > 2 * 1024 * 1024) return {}
    const raw = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
    if (file.endsWith('.toml')) return record(toml(raw))
    const errors: ParseError[] = []
    const data = jsonc(raw, errors, { allowTrailingComma: true })
    return errors.length ? {} : record(data)
  } catch {
    return {}
  }
}

// Never return raw config, endpoint, authentication data or errors containing file contents.
export function localCatalog(agent: Agent, env: NodeJS.ProcessEnv): CatalogEntry[] {
  const home = env.USERPROFILE || env.HOME || homedir()
  const entries = new Map<string, CatalogEntry>()
  function put(mode: 'provider' | 'profile', target: string, models: unknown[]) {
    if (entries.size >= 128 || sourceProblem({ agent, mode, target })) return
    const key = mode + '/' + target
    const valid = models.filter(
      (m): m is string => typeof m === 'string' && /^[\p{L}\d][\p{L}\d.:+_/@#-]{0,139}$/u.test(m),
    )
    entries.set(key, {
      mode,
      target,
      models: [...new Set([...(entries.get(key)?.models ?? []), ...valid])].slice(0, 200),
    })
  }
  if (agent === 'codex') {
    const dir = env.CODEX_HOME || join(home, '.codex')
    const cfg = read(join(dir, 'config.toml'))
    for (const name of Object.keys(record(cfg.model_providers)))
      put('provider', name, cfg.model_provider === name ? [cfg.model] : [])
    // Current Codex uses standalone profiles, not the legacy [profiles] table.
    try {
      if (localFile(dir))
        for (const file of readdirSync(dir)
          .filter(n => n.endsWith('.config.toml'))
          .sort()
          .slice(0, 64)) {
          const config = read(join(dir, file))
          if (Object.keys(config).length)
            put('profile', file.slice(0, -'.config.toml'.length), [config.model])
        }
    } catch {
      /* no local profiles */
    }
  } else if (agent === 'pi' || agent === 'qwen') {
    const map =
      agent === 'pi'
        ? read(join(env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent'), 'models.json')).providers
        : read(join(env.QWEN_CODE_HOME || home, '.qwen', 'settings.json')).modelProviders
    for (const [name, obj] of Object.entries(record(map))) {
      const models = agent === 'pi' ? record(obj).models : obj
      put('provider', name, Array.isArray(models) ? models.map(m => record(m).id) : [])
    }
  } else if (agent === 'opencode') {
    const roots = new Set([
      join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode'),
      env.OPENCODE_CONFIG_DIR,
    ])
    const files = new Set<string>()
    for (const dir of roots)
      if (dir) for (const file of ['opencode.json', 'opencode.jsonc']) files.add(join(dir, file))
    if (env.OPENCODE_CONFIG && /\.jsonc?$/i.test(env.OPENCODE_CONFIG)) files.add(env.OPENCODE_CONFIG)
    for (const file of files) {
      const cfg = read(file)
      const providers = { ...record(cfg.provider), ...record(cfg.providers) }
      for (const [name, obj] of Object.entries(providers))
        put('provider', name, Object.keys(record(record(obj).models)))
    }
  }
  return [...entries.values()]
}
