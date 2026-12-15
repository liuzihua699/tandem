import type { Reader, Registration, ToolInfo } from '../../shared/mcp.ts'
import type { Source } from '../../shared/types.ts'
import { documentUrl, linkValue } from '../../shared/mcp.ts'
import { resolveService, obj } from './mcp-registry.ts'
import { connect, failure } from './mcp-transport.ts'

type Json = Record<string, unknown>
type Tool = ToolInfo & { definition: Json }
export type McpClient = {
  tools: Tool[]
  call: (name: string, args: Json) => Promise<Json>
  close: () => void | Promise<void>
}
const valid = (key: unknown): key is string =>
  typeof key === 'string' &&
  /^[\w.-]{1,128}$/.test(key) &&
  !['constructor', 'prototype', '__proto__'].includes(key)

function describe(raw: unknown): Tool | undefined {
  const { name, description, inputSchema, annotations } = obj(raw)
  if (!valid(name)) return
  const schema = obj(inputSchema)
  const fields = obj(schema.properties)
  const required = Array.isArray(schema.required) ? schema.required : []
  const args = Object.keys(fields).filter(k => {
    const property = obj(fields[k])
    return valid(k) && (!property.type || property.type === 'string') && required.every(a => a === k)
  })
  const hints = obj(annotations)
  const readOnly = hints.readOnlyHint === true && hints.destructiveHint !== true
  return {
    name,
    args: hints.destructiveHint === true ? [] : args,
    readOnly,
    definition: {
      name,
      inputSchema: { ...schema, type: 'object' },
      description: typeof description === 'string' ? description.slice(0, 2500) : undefined,
      annotations: { readOnlyHint: readOnly, destructiveHint: hints.destructiveHint !== false },
    },
  }
}

export async function openService(
  ref: Registration,
  signal?: AbortSignal,
  load = resolveService,
): Promise<McpClient> {
  if (signal?.aborted) throw Error('已停止')
  const server = await load(ref)
  const transport = await connect(server.launch, signal)
  try {
    const init = await transport.request('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'Tandem', version: '1.7.0' },
      capabilities: {},
    })
    if (!init.capabilities) throw Error('无法完成 MCP 协议握手。')
    await transport.notify('notifications/initialized', {})
    const seen = new Set<string>()
    const tools: Tool[] = []
    let cursor: string | undefined
    do {
      const page = await transport.request('tools/list', cursor ? { cursor } : {})
      if (!Array.isArray(page.tools)) throw Error('服务未提供工具目录。')
      for (const raw of page.tools) {
        const tool = describe(raw)
        if (!tool || server.deny.includes(tool.name) || (server.allow && !server.allow.includes(tool.name)))
          continue
        if (tools.some(t => t.name === tool.name)) throw Error('MCP 工具名重复，请检查来源应用中的配置。')
        tools.push(tool)
        if (tools.length > 1000) throw Error('服务返回的工具数量过多，请先在来源应用中筛选。')
      }
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined
      if (cursor) {
        if (seen.has(cursor) || seen.size >= 30) throw Error('工具目录分页异常，请在来源应用中检查。')
        seen.add(cursor)
      }
    } while (cursor)
    return {
      tools,
      close: transport.close,
      async call(name, args) {
        if (!tools.some(t => t.name === name)) throw Error('此工具未获授权。')
        const reply = await transport.request('tools/call', { name, arguments: args })
        if (reply.isError) throw failure(reply)
        return { content: reply.content, structuredContent: reply.structuredContent }
      },
    }
  } catch (e) {
    await transport.close()
    throw e
  }
}

export async function checkService(ref: Registration) {
  const client = await openService(ref, AbortSignal.timeout(45000))
  try {
    return client.tools.map(({ name, args, readOnly }) => ({ name, args, readOnly }))
  } finally {
    await client.close()
  }
}

function pick(body: unknown, field: string) {
  let value = body
  for (const key of field.split('.')) {
    if (!Object.hasOwn(obj(value), key) || !valid(key)) return
    value = obj(value)[key]
  }
  return value
}
export function extractDocument(reply: Json, rule: Reader, expected: string) {
  if (reply.isError) throw failure(reply)
  const blocks = Array.isArray(reply.content) ? reply.content.map(obj) : []
  const text = blocks
    .filter(c => c.type === 'text' && typeof c.text === 'string')
    .map(c => c.text)
    .join('\n')
    .trim()
  let body: unknown = reply.structuredContent ?? text
  if (typeof body === 'string' && body.trim().startsWith('{')) {
    try {
      body = JSON.parse(body)
    } catch {
      /* A plain text document can start with a brace. */
    }
  }
  const data = obj(body)
  if (data.success === false || data.error) throw failure(data)
  const returned = data[rule.argument]
  if (typeof returned === 'string' && returned !== expected && linkValue(returned, rule) !== expected)
    throw Error('工具返回的资料与所选链接不一致。')
  const content = rule.field
    ? pick(body, rule.field)
    : typeof body === 'string'
      ? body
      : (['markdown', 'text', 'content', 'body', 'data.markdown', 'data.text', 'data.content']
          .map(k => pick(body, k))
          .find(s => typeof s === 'string') ??
        (reply.structuredContent && text && !text.startsWith('{') ? text : undefined))
  if (typeof content !== 'string' || !content.trim() || content.includes('\0'))
    throw Error('没有读到有效正文，请检查链接、权限或指定返回正文字段。')
  if (content.length > 150000) throw Error('文档超过 15 万字符，请分段导入。没有截断或保存正文。')
  const title = data.title ?? data.name ?? obj(data.data).title
  const name =
    typeof title === 'string'
      ? title
          .replace(/[\0\r\n]/g, ' ')
          .trim()
          .slice(0, 90)
      : ''
  return { name: name || 'MCP 文档', content }
}
export function ensureReader(client: McpClient, rule: Reader) {
  if (!client.tools.some(t => t.name === rule.tool && t.args.includes(rule.argument)))
    throw Error('所选工具的链接参数不可用，请重新检测工具。')
}
export async function readUsing(client: McpClient, rule: Reader, value: string) {
  ensureReader(client, rule)
  return extractDocument(await client.call(rule.tool, { [rule.argument]: value }), rule, value)
}
export async function previewMcp(url: string, ref: Registration, rule: Reader): Promise<Source> {
  const value = linkValue(url, rule)
  if (!value) throw Error('此链接与读取规则不匹配，请检查域名和路径。')
  const client = await openService(ref, AbortSignal.timeout(60000))
  try {
    return { ...(await readUsing(client, rule, value)), url: documentUrl(url), sourceType: 'web' }
  } finally {
    await client.close()
  }
}
