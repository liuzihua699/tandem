import { lookup } from 'node:dns/promises'
import { request as requestHttp } from 'node:http'
import { request as requestHttps } from 'node:https'
import { isIP } from 'node:net'
import { basename, extname } from 'node:path'
import ipaddr from 'ipaddr.js'
import { parse, type DefaultTreeAdapterMap } from 'parse5'
import { webUrl, type Source } from '../shared/types.ts'
import { parseDocument, supported } from './materials.ts'

const limit = 16 * 1024 * 1024
const internal = '自动读取仅支持公开网址。内网或登录文档可以保留链接，或粘贴已获授权的正文。'
export function publicIp(address: string) {
  try {
    const ip = ipaddr.process(address)
    if (ip.range() !== 'unicast') return false
    if (ip.kind() === 'ipv6') return (ip as ipaddr.IPv6).match(ipaddr.parse('2000::') as ipaddr.IPv6, 3)
    return true
  } catch {
    return false
  }
}
export function linkTarget(value: string) {
  if (!webUrl.safeParse(value).success) throw Error('请输入有效的 HTTP 或 HTTPS 链接')
  const target = new URL(value)
  const host = target.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (
    target.port ||
    !host ||
    /(^|\.)(localhost|local|internal|home|lan|onion)$/i.test(host) ||
    (isIP(host) ? !publicIp(host) : !host.includes('.'))
  )
    throw Error(internal)
  return target
}
export function htmlText(raw: string) {
  type N = DefaultTreeAdapterMap['node']
  const doc = parse(raw, { scriptingEnabled: false })
  const parts: string[] = []
  let title = ''
  const omit = new Set([
    'script',
    'style',
    'noscript',
    'svg',
    'iframe',
    'canvas',
    'template',
    'form',
    'button',
    'input',
    'select',
    'textarea',
    'object',
    'embed',
    'nav',
    'footer',
  ])
  const blocks = /^(p|div|article|section|tr|h[1-6]|ul|ol|li|br|pre|blockquote|table|hr|header|main|dd|dt)$/
  const stack: { n: N; closing?: boolean }[] = [{ n: doc }]
  while (stack.length) {
    const { n, closing } = stack.pop()!
    if (n.nodeName === '#text' && 'value' in n) {
      parts.push(n.value)
      continue
    }
    if (!('childNodes' in n)) continue
    const tag = n.nodeName
    if (
      omit.has(tag) ||
      ('attrs' in n &&
        n.attrs.some(a => a.name === 'hidden' || (a.name === 'aria-hidden' && a.value === 'true')))
    )
      continue
    if (tag === 'title') {
      title = n.childNodes
        .map(c => ('value' in c ? c.value : ''))
        .join('')
        .replace(/\s+/g, ' ')
        .trim()
      continue
    }
    if (blocks.test(tag)) parts.push('\n')
    if (closing) continue
    if (tag === 'li') parts.push('- ')
    if (tag === 'td' || tag === 'th') parts.push('\t')
    stack.push({ n, closing: true })
    for (let i = n.childNodes.length - 1; i >= 0; i--) stack.push({ n: n.childNodes[i] })
  }
  const content = parts
    .join('')
    .replace(/[ \r\f\v]+/g, ' ')
    .replace(/ *\n\s*/g, '\n')
    .trim()
  if (!content) throw Error('网页没有可读正文，可能需要登录或加载脚本。可以只添加链接或粘贴正文。')
  if (content.length > 150000) throw Error('网页正文超过 15 万字符，请截取关键内容')
  return { title, content }
}

type ResponseData = { location?: string; body?: Buffer; type?: string }
async function fetchPublicPage(target: URL, signal: AbortSignal): Promise<ResponseData> {
  const host = target.hostname.replace(/^\[|\]$/g, '')
  const records = await lookup(host, { all: true, order: 'ipv4first' })
  if (!records.length || records.some(r => !publicIp(r.address))) throw Error(internal)
  signal.throwIfAborted()
  const address = records[0]
  const secure = target.protocol === 'https:'
  return new Promise((resolve, reject) => {
    // Pin the previously checked address. Preserve the original host for TLS and HTTP.
    const req = (secure ? requestHttps : requestHttp)(
      target,
      {
        method: 'GET',
        signal,
        agent: false,
        family: address.family,
        lookup: (_name, _opts, done) => done(null, address.address, address.family),
        headers: {
          Accept: 'text/html, text/plain, application/pdf, text/markdown, */*',
          'Accept-Encoding': 'identity',
          'User-Agent': 'Tandem/1.3 document preview',
        },
      },
      res => {
        const status = res.statusCode || 0
        const fail = (message: string) => {
          reject(Error(message))
          res.destroy()
        }
        res.once('error', reject)
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          resolve({ location: res.headers.location })
          res.destroy()
          return
        }
        if (status !== 200) return fail('网站返回 HTTP ' + status + '，请检查链接或粘贴正文')
        if (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')
          return fail('网页编码不支持，请粘贴正文')
        if (Number(res.headers['content-length']) > limit) return fail('网页文件超过 16 MB')
        let size = 0
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > limit) return fail('网页文件超过 16 MB')
          chunks.push(chunk)
        })
        res.once('end', () =>
          resolve({ type: res.headers['content-type']?.toLowerCase() || '', body: Buffer.concat(chunks) }),
        )
      },
    )
    req.once('error', reject)
    req.end()
  })
}

export async function readWebDocument(url: string, fetcher = fetchPublicPage): Promise<Source> {
  const signal = AbortSignal.timeout(15000)
  let target = linkTarget(url)
  for (let attempt = 0; attempt <= 4; attempt++) {
    const result = await Promise.race([
      fetcher(target, signal),
      new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('网页读取超时，请改为添加链接或粘贴正文')), {
          once: true,
        }),
      ),
    ])
    if (result.location) {
      const next = linkTarget(new URL(result.location, target).href)
      if (next.protocol === 'http:' && target.protocol === 'https:') throw Error('不允许从 HTTPS 降级到 HTTP')
      target = next
      continue
    }
    const body = result.body
    if (!body?.length) throw Error('没有可读取的文档正文')
    const type = result.type || ''
    let filename = basename(target.pathname)
    try {
      filename = decodeURIComponent(filename)
    } catch {}
    let ext = extname(filename).toLowerCase().slice(1)
    if (type.includes('pdf')) ext = 'pdf'
    if (type.includes('wordprocessingml')) ext = 'docx'
    if (
      type.includes('html') ||
      ['html', 'htm'].includes(ext) ||
      /^\s*<(?:!doctype html|html\b)/i.test(body.subarray(0, 300).toString())
    ) {
      if (body.length > 4 * 1024 * 1024) throw Error('网页较大，请截取需要的文字')
      const charset =
        type.match(/charset=["']?([a-z0-9_-]+)/i)?.[1] ||
        body
          .subarray(0, 2048)
          .toString()
          .match(/<meta[^>]*charset=["']?([a-z0-9_-]+)/i)?.[1] ||
        'utf8'
      const { title, content } = htmlText(new TextDecoder(charset).decode(body))
      return { name: (title || filename || target.hostname).slice(0, 90), content, url, sourceType: 'web' }
    }
    if (!supported.includes(ext)) {
      if (!type.startsWith('text/') && !/(json|xml|yaml)/.test(type)) throw Error('该网址的文件类型不受支持')
      ext = 'txt'
    }
    return {
      name: (filename || target.hostname).slice(0, 90),
      content: await parseDocument('page.' + ext, body),
      url,
      sourceType: 'web',
    }
  }
  throw Error('跳转过多，请提供文档最终地址')
}
