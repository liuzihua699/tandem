import type { Agent, Trace } from '../../shared/types.ts'
import type { Meter } from '../../shared/usage.ts'

type Fields = Record<string, unknown>
const object = (x: unknown): Fields => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Fields) : {})
const counter = (...values: unknown[]) =>
  values.find(v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) as number | undefined

// Normalize once at the CLI boundary, including when replaying pre-1.5 usage traces.
// "input" is always inclusive of reads and writes, "output" includes reasoning.
export function normalizeUsage(agent: Agent, raw: unknown): Meter | undefined {
  const v = object(raw),
    cache = object(v.cache)
  const read = counter(
    v.cached_input_tokens,
    v.cache_read_input_tokens,
    v.cacheRead,
    v.cacheReadTokens,
    v.cachedInputTokens,
    v.cachedReadTokens,
    v.cacheHitTokens,
    v.prompt_cache_hit_tokens,
    v.cached,
    v.cached_tokens,
    cache.read,
    object(v.prompt_tokens_details).cached_tokens,
    object(v.input_tokens_details).cached_tokens,
  )
  const written = counter(
    v.cache_write_input_tokens,
    v.cache_creation_input_tokens,
    v.cacheWrite,
    v.cacheWriteTokens,
    cache.write,
  )
  const inputRaw = counter(v.input_tokens, v.inputTokens, v.prompt_tokens, v.promptTokens, v.input)
  const outputRaw = counter(
    v.output_tokens,
    v.outputTokens,
    v.completion_tokens,
    v.completionTokens,
    v.output,
  )
  const reported = counter(v.total_tokens, v.totalTokens, v.total)
  const cacheTokens = (read ?? 0) + (written ?? 0)
  const rawSum = inputRaw !== undefined && outputRaw !== undefined ? inputRaw + outputRaw : undefined
  // Some CLI versions report net input while their providers report inclusive prompt_tokens.
  // Prefer an explicit, reconcilable total when both shapes exist.
  const split =
    reported !== undefined && rawSum !== undefined && reported === rawSum
      ? false
      : (reported !== undefined && rawSum !== undefined && reported === rawSum + cacheTokens) ||
        agent === 'pi' ||
        agent === 'claude' ||
        agent === 'opencode' ||
        (agent === 'dsh' && v.inputTokens !== undefined) ||
        (agent === 'qwen' && (v.cache_creation_input_tokens !== undefined || (read ?? 0) > (inputRaw ?? 0)))
  const input = inputRaw === undefined ? undefined : inputRaw + (split ? cacheTokens : 0)
  const reasoning = agent === 'opencode' ? (counter(v.reasoning) ?? 0) : 0
  const output =
    outputRaw === undefined
      ? undefined
      : outputRaw + (reported !== undefined && reported === (input ?? 0) + outputRaw ? 0 : reasoning)
  const sum = input !== undefined && output !== undefined ? input + output : undefined
  const total = reported ?? sum
  if (total === undefined || total < (sum ?? input ?? output ?? 0)) return
  const result: Meter = { total }
  if (input !== undefined) result.input = input
  if (output !== undefined) result.output = output
  if (input !== undefined && read !== undefined && read <= input) result.read = read
  if (written !== undefined) result.written = written
  const usd = v.total_cost_usd ?? object(v.cost).total
  if (typeof usd === 'number' && Number.isFinite(usd) && usd >= 0) result.usd = usd
  return result
}

export function usageForRun(agent: Agent, events: Trace[]): Meter & { reportedModel?: string } {
  const complete = events.findLast(e => e.usageScope === 'run')
  const samples = complete ? [complete] : events
  const values: Meter[] = []
  const models = new Set<string>()
  for (const event of samples) {
    if (event.kind !== 'usage') continue
    if (event.model) models.add(event.model)
    try {
      const value = normalizeUsage(agent, JSON.parse(event.detail ?? ''))
      if (value) values.push(value)
    } catch {
      /* Old or malformed trace: no token count available. */
    }
  }
  const result: Meter & { reportedModel?: string } = {}
  if (models.size === 1) result.reportedModel = [...models][0]
  if (!values.length) return result
  for (const field of ['total', 'input', 'output', 'read', 'written', 'usd'] as const) {
    if (values.every(v => v[field] !== undefined))
      result[field] = values.reduce((sum, v) => sum + v[field]!, 0)
  }
  return result
}
