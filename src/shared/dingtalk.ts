import type { Source, Sandbox } from './types.ts'

export function sandboxTools(box?: Sandbox) {
  return [...(box?.dingTalk ? ['钉钉文档 · 只读'] : []), ...(box?.servers.map(s => s.name) ?? [])]
}

// A sandbox may already have a manually configured connector. Preserve that route.
export function missingDingTalk(box?: Sandbox) {
  return (
    box?.agent === 'codex' && !box.dingTalk && !box.servers.some(s => s.name.toLowerCase() === 'dingtalk-doc')
  )
}

// Pass only the node ID to DingTalk. Share parameters and fragments may contain private data.
export function isAliDocs(value?: string) {
  if (!value || !URL.canParse(value)) return false
  return /^(?:[\w-]+\.)?alidocs\.dingtalk\.com\.?$/i.test(new URL(value).hostname)
}
export function dingTalkId(value?: string) {
  if (!value || value.length > 4096 || !isAliDocs(value)) return
  const u = new URL(value)
  if (u.protocol !== 'https:' || u.port || u.username || u.password || /[\\\r\n]/.test(value)) return
  return u.pathname.match(/^\/i\/nodes\/([a-zA-Z0-9_-]{1,256})\/?$/)?.[1]
}
export function documentUrl(value: string) {
  const id = dingTalkId(value)
  return id ? new URL(value).origin + '/i/nodes/' + id : value
}
export function dingTalkLinks(items: Pick<Source, 'url' | 'sourceType'>[]) {
  return items.flatMap(item => {
    const id = item.sourceType === 'link' && dingTalkId(item.url)
    return id ? [id] : []
  })
}
// Only current user input can add scope in a direct chat. Never inspect a model response,
// a stored transcript, a document body or an attached file for additional permissions.
export function chatDocumentIds(message: string) {
  return [
    ...message.matchAll(
      /https:\/\/(?:[\w-]+\.)?alidocs\.dingtalk\.com\/i\/nodes\/[\w-]+(?=$|[/?#\s，。！？、：;；）)\]>])/gi,
    ),
  ].flatMap(m => dingTalkId(m[0]) || [])
}
