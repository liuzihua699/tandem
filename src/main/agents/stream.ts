import type { Agent, Trace, Result } from '../../shared/types.ts'

const show = (x: unknown): string => (typeof x === 'string' ? x : (JSON.stringify(x, null, 2) ?? ''))
const summary = (x: string) => x.replace(/\s+/g, ' ').trim().slice(0, 180)
export function cleanLog(s: string) {
  return s
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(
      /(\b(?:authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|auth[_-]?token)\b["']?\s*[:=]\s*["']?(?:bearer\s+)?)[^\s"',;]+/gi,
      '$1[redacted]',
    )
    .replace(/\b(?:sk-(?:proj-|ant-)?|gh[oprsu]_)[\w-]{18,}/g, '[redacted]')
}
export class Stream {
  agent: Agent
  emit: (e: Trace) => void
  session?: string
  private model?: string
  private last = ''
  private failure = ''
  private completed = false
  private stderr = ''
  private delta = ''
  private fragments = ''
  private prev = ''
  constructor(agent: Agent, emit: (e: Trace) => void) {
    this.agent = agent
    this.emit = emit
  }
  private event(kind: Trace['kind'], title: string, detail?: unknown, link?: string) {
    const value = detail !== undefined ? cleanLog(show(detail)) : ''
    this.emit({ kind, title: cleanLog(title), detail: value || undefined, at: Date.now(), link })
  }
  diagnostic(text: string) {
    const clean = cleanLog(text.trim())
    if (!clean) return
    this.stderr = (this.stderr + '\n' + clean).slice(-3500)
    this.event('warning', summary(clean), clean)
  }
  private usage(raw: unknown, model: unknown = this.model, scope: 'step' | 'run' = 'step') {
    const id =
      typeof model === 'string' && model.length <= 140 && /^[\w./:@+-]+$/.test(model)
        ? cleanLog(model)
        : undefined
    this.emit({
      kind: 'usage',
      title: 'Token 用量',
      at: Date.now(),
      detail: cleanLog(show(raw)),
      model: id,
      usageScope: scope,
    })
  }
  private message(text: string) {
    this.delta = ''
    if (!text?.trim()) return
    this.last = text
    if (text !== this.prev) this.event('output', 'Agent 消息', text)
    this.prev = text
  }
  private fail(msg: string) {
    this.failure = cleanLog(msg || 'Agent 报告失败')
    this.event('error', summary(this.failure), this.failure)
  }
  private open(id: string) {
    if (!id || this.session === id) return
    this.session = id
    this.event('session', '会话已建立', id)
  }
  line(line: string) {
    line = line.trim()
    if (!line) return
    let e
    try {
      e = JSON.parse(line)
    } catch {
      this.diagnostic(line)
      return
    }
    if (!e || typeof e !== 'object') return
    switch (this.agent) {
      case 'codex':
        return this.codex(e)
      case 'claude':
      case 'qwen':
        return this.claude(e)
      case 'pi':
        return this.pi(e)
      case 'gemini':
        return this.gemini(e)
      case 'copilot':
        return this.copilot(e)
      case 'opencode':
        return this.opencode(e)
      case 'dsh':
        return this.dsh(e)
    }
  }
  private pi(e: any) {
    const m = e.message
    if (e.type === 'session') this.open(e.id)
    if (e.type === 'agent_start' || e.type === 'turn_start') {
      this.completed = false
      this.event('status', '开始处理')
    }
    if (e.type === 'tool_execution_start') this.event('tool', e.toolName || '调用工具', e.args, e.toolCallId)
    if (e.type === 'tool_execution_end')
      this.event(
        'result',
        e.isError ? '工具返回错误' : '工具执行完毕',
        e.result?.content
          ?.filter?.((b: any) => b.type === 'text')
          .map((b: any) => b.text)
          .join('\n'),
        e.toolCallId,
      )
    if (e.type === 'message_end' && m?.role === 'assistant') {
      if (['error', 'aborted'].includes(m.stopReason)) this.fail(m.errorMessage || 'Pi 本轮未完成')
      const content = Array.isArray(m.content)
        ? m.content
            .filter((b: any) => b.type === 'text')
            .map((b: any) => b.text)
            .join('')
        : m.content
      if (typeof content === 'string') this.message(content)
      if (m.usage) this.usage(m.usage, m.model)
    }
    if (e.type === 'agent_end') this.completed = !e.willRetry
    if (e.type === 'agent_settled' && e.aborted) this.fail('Pi 中断')
    if (e.type === 'error') this.fail(e.message || 'Pi 执行失败')
  }
  private gemini(e: any) {
    if (e.type === 'init') {
      this.open(e.session_id)
      this.model = e.model
      this.event('status', 'Gemini CLI 就绪', e.model)
    }
    if (e.type === 'message' && e.role === 'assistant' && typeof e.content === 'string') {
      this.fragments = e.delta ? this.fragments + e.content : e.content
      this.delta += e.content
      if (this.delta.length >= 140) {
        this.event('output', '正在回复', this.delta)
        this.delta = ''
      }
    }
    if (e.type === 'tool_use') {
      if (this.fragments) this.message(this.fragments)
      this.fragments = ''
      this.event('tool', e.tool_name || '调用工具', e.parameters, e.tool_id)
    }
    if (e.type === 'tool_result')
      this.event(
        'result',
        e.status === 'error' ? '工具返回错误' : '工具执行完毕',
        e.output ?? e.error?.message,
        e.tool_id,
      )
    if (e.type === 'error' && e.severity !== 'warning') this.fail(e.message || 'Gemini CLI 执行失败')
    if (e.type === 'result') {
      if (e.stats) this.usage(e.stats, this.model, 'run')
      if (e.status !== 'success') return this.fail(e.error?.message || 'Gemini CLI 没有正常结束')
      this.last = ''
      this.message(this.fragments || e.response)
      this.completed = true
    }
  }
  private opencode(e: any) {
    const p = e.part ?? e.properties?.part ?? e.data ?? {}
    this.open(e.sessionID || e.sessionId || p.sessionID)
    if (e.type === 'step_start' || e.type === 'step.start') {
      this.completed = false
      this.fragments = ''
      this.event('status', '开始处理')
    }
    if (e.type === 'text' && !p.ignored && !p.synthetic) this.fragments += p.text ?? e.text ?? ''
    if (e.type === 'tool_use' || e.type === 'tool') {
      const t = p.state || p
      this.event('tool', p.tool || '调用工具', t.input, p.callID)
      if (t.status === 'completed' || t.status === 'error' || t.output !== undefined)
        this.event('result', t.error ? '工具返回错误' : '工具执行完毕', t.output ?? t.error, p.callID)
    }
    if (e.type === 'step_finish' || e.type === 'step.finish') {
      if (p.tokens) this.usage({ ...p.tokens, total_cost_usd: p.cost }, p.modelID ?? e.modelID)
      if (this.fragments) this.message(this.fragments)
      this.completed =
        !!this.fragments.trim() && ['stop', 'end_turn', 'completed'].includes(p.reason || e.reason)
    }
    if (e.type === 'error')
      this.fail(e.error?.data?.message || e.error?.message || e.message || 'OpenCode 执行失败')
  }
  private copilot(e: any) {
    const d = e.data ?? e
    if (e.type === 'session.start' || e.type === 'session.resume') this.open(d.sessionId || d.session_id)
    if (e.type === 'assistant.turn_start') this.completed = false
    if (e.type === 'assistant.message' && typeof d.content === 'string') this.message(d.content)
    if (e.type === 'tool.execution_start')
      this.event('tool', d.toolName || '调用工具', d.arguments, d.toolCallId)
    if (e.type === 'tool.execution_complete')
      this.event(
        'result',
        d.success === false ? '工具返回错误' : '工具执行完毕',
        d.result?.content ?? d.error?.message,
        d.toolCallId,
      )
    if (e.type === 'assistant.usage')
      this.usage(
        {
          inputTokens: d.inputTokens,
          outputTokens: d.outputTokens,
          cacheReadTokens: d.cacheReadTokens,
          cacheWriteTokens: d.cacheWriteTokens,
        },
        d.model,
      )
    if (e.type === 'session.error' || e.type === 'error') this.fail(d.message || 'Copilot 执行失败')
    if (['session.idle', 'session.shutdown', 'result'].includes(e.type)) {
      if (
        d.aborted ||
        d.error ||
        d.is_error ||
        d.exitCode > 0 ||
        d.success === false ||
        d.sessionEndReason === 'error'
      )
        this.fail(d.error?.message || d.message || 'Copilot 未成功结束')
      else {
        if (typeof d.result === 'string') this.message(d.result)
        this.completed = true
      }
    }
  }
  private codex(e: any) {
    switch (e.type) {
      case 'thread.started':
        this.open(e.thread_id)
        break
      case 'turn.started':
        this.event('status', '开始处理')
        break
      case 'turn.completed':
        this.completed = true
        if (e.usage) this.usage(e.usage, e.model)
        break
      case 'turn.failed':
        this.fail(e.error?.message || e.message || 'Codex 执行失败')
        break
      case 'error':
        this.diagnostic(e.message || e.error?.message || 'Codex 异常')
        break
      case 'item.started':
      case 'item.updated':
      case 'item.completed': {
        const i = e.item || {},
          done = e.type === 'item.completed'
        if (i.type === 'agent_message' && done) this.message(i.text)
        if (i.type === 'command_execution') {
          const cmd = summary(i.command || '命令')
          if (!done) this.event('tool', cmd, i.command, i.id)
          else
            this.event(
              'result',
              (i.exit_code === 0 ? '命令完成' : '命令退出 ' + (i.exit_code ?? '')) + ' · ' + cmd,
              [i.command, i.aggregated_output].filter(Boolean).join('\n'),
              i.id,
            )
        } else if (i.type === 'file_change') {
          this.event(
            'file',
            (done ? '文件已变更' : '准备变更文件') + ' · ' + (i.changes?.length || 0),
            i.changes,
            i.id,
          )
        } else if (
          ['mcp_tool_call', 'web_search', 'collab_tool_call', 'dynamic_tool_call'].includes(i.type)
        ) {
          const label = [i.server, i.tool || i.query || i.type].filter(Boolean).join(' / ')
          this.event(
            done ? 'result' : 'tool',
            summary(label),
            done ? i.error || i.result || i.status : i.arguments || i.query,
            i.id,
          )
        } else if (i.type === 'todo_list') this.event('status', '任务进度更新', i.items)
        else if (i.type === 'error') this.diagnostic(i.message || 'Agent 异常')
        break
      }
    }
  }
  private claude(e: any) {
    if (e.session_id) this.open(e.session_id)
    if (e.type === 'stream_event' && e.event?.delta?.type === 'text_delta') {
      this.delta += e.event.delta.text || ''
      if (this.delta.length >= 140) {
        this.event('output', '正在回复', this.delta)
        this.delta = ''
      }
    }
    if (e.type === 'system' && e.subtype === 'init') {
      this.model = e.model
      this.event('status', this.agent === 'qwen' ? 'Qwen Code 就绪' : 'Claude Code 就绪', {
        model: e.model,
        tools: e.tools,
      })
    }
    if (e.type === 'assistant' || e.type === 'user') {
      const blocks = e.message?.content
      if (!Array.isArray(blocks)) return
      for (const b of blocks) {
        if (b.type === 'text' && e.type === 'assistant') this.message(b.text)
        else if (b.type === 'tool_use') this.event('tool', b.name || '调用工具', b.input, b.id)
        else if (b.type === 'tool_result')
          this.event('result', b.is_error ? '工具返回错误' : '工具执行完毕', b.content, b.tool_use_id)
      }
    }
    if (e.type === 'result') {
      this.completed = true
      if (e.usage)
        this.usage(
          { ...e.usage, total_cost_usd: e.total_cost_usd ?? e.usage.total_cost_usd },
          e.model ?? this.model,
          'run',
        )
      if (e.permission_denials?.length) this.event('warning', '有操作未获权限', e.permission_denials)
      if (e.is_error || (e.subtype && e.subtype !== 'success'))
        this.fail(e.result || show(e.errors) || e.subtype)
      else this.message(e.result)
    }
  }
  private dsh(e: any) {
    switch (e.type) {
      case 'session':
        this.open(e.sessionId)
        break
      case 'tool_call':
        this.event('tool', e.tool || '调用工具', e.input, e.callId)
        break
      case 'tool_result':
        this.event('result', e.status === 'error' ? '工具返回错误' : '工具执行完毕', e.result, e.callId)
        break
      case 'status':
        if (e.phase === 'turn_start') this.event('status', '开始处理')
        if (e.phase === 'step_start') this.event('status', '执行步骤 ' + (e.step ?? ''))
        if (e.usage) this.usage(e.usage, e.model, e.phase === 'turn_end' ? 'run' : 'step')
        if (e.reason === 'error') this.diagnostic('DSH 报告错误')
        break
      case 'text':
        this.message(e.text)
        break
      case 'final':
        if (e.usage) this.usage(e.usage, e.model, 'run')
        this.completed = true
        this.last = e.text || ''
        this.message(e.text)
        break
      case 'error':
        this.fail(e.message || show(e.error))
        break
    }
    if (e.truncated) this.event('warning', 'DSH 已截短此事件')
  }
  end(code: number | null): Result {
    if (this.failure || code !== 0 || !this.completed || !this.last.trim()) {
      const note =
        code !== 0
          ? 'CLI 退出，代码 ' + (code ?? '未知')
          : !this.completed
            ? '未收到完成事件，无法确认本次结果'
            : '未收到最终答复'
      return {
        status: 'error',
        text: '',
        error: this.failure || [note, this.stderr.trim()].filter(Boolean).join('\n'),
      }
    }
    return { status: 'success', text: this.last }
  }
}
