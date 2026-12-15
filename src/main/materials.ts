import { unzipSync, zipSync, strToU8 } from 'fflate'
import { extname } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { revisionText } from '../shared/resolution.ts'
import { report } from '../shared/report.ts'
import { displayText, ownsRun, stagesOf, documentNodes, output, latest } from '../shared/workflow.ts'
import { names } from '../shared/types.ts'
import type { Workflow, Step } from '../shared/types.ts'
import type { Store } from './store.ts'

export const supported = [
  'md',
  'txt',
  'docx',
  'pdf',
  'csv',
  'json',
  'xml',
  'yaml',
  'yml',
  'rst',
  'log',
  'html',
  'sql',
  'feature',
]
const maxBytes = 16 * 1024 * 1024
const bytes = (b: Buffer, encoding = 'utf-8') => new TextDecoder(encoding, { fatal: true }).decode(b)
export async function parseDocument(name: string, b: Buffer) {
  if (b.length > maxBytes) throw Error('文件超过 16 MB，请拆分后导入')
  const ext = extname(name).slice(1).toLowerCase()
  if (!supported.includes(ext)) throw Error('暂不支持该文件类型')
  let content = ''
  if (ext === 'docx') {
    const path = 'word/document.xml'
    const data = unzipSync(b, { filter: f => f.name === path && f.originalSize < maxBytes })[path]
    if (!data) throw Error('未发现可读正文，请将文件另存为标准 .docx')
    content = new TextDecoder()
      .decode(data)
      .replace(/<\/w:p>/g, '\n')
      .replace(/<w:br[^>]*>/g, '\n')
      .replace(/<w:tab[^>]*>/g, '\t')
      .replace(/<[^>]+>/g, '')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&apos;', "'")
      .replaceAll('&amp;', '&')
  } else if (ext === 'pdf') {
    const { extractText } = await import('unpdf')
    content = (await extractText(new Uint8Array(b), { mergePages: true })).text
  } else if (b[0] === 255 && b[1] === 254) content = bytes(b, 'utf-16le')
  else if (b[0] === 254 && b[1] === 255) content = bytes(b, 'utf-16be')
  else {
    try {
      content = bytes(b)
    } catch {
      content = bytes(b, 'gb18030')
    }
    if (content.includes('\0')) throw Error('无法识别文本编码')
  }
  if (!content.trim()) throw Error('没有可读取的正文。扫描件请先转为文字。')
  if (content.length > 150000) throw Error('正文超过 15 万字符，请拆分后导入')
  return content.trim()
}
export async function loadDocuments(paths: string[]) {
  const materials = []
  let sum = 0
  for (const file of paths) {
    const name = basename(file)
    try {
      if ((await stat(file)).size > maxBytes) throw Error('文件超过 16 MB')
      const content = await parseDocument(name, await readFile(file))
      sum += content.length
      if (sum > 420000) throw Error('批次总字数超出限制，请分批选择内容')
      materials.push({ name: name.slice(0, 90), content })
    } catch (e) {
      throw Error(name + '：' + (e as Error).message)
    }
  }
  return materials
}
const date = (v: number) => new Date(v).toLocaleString('zh-CN', { hour12: false })
export function documentBundle(w: Workflow) {
  const spec = w.steps.find(n => n.kind === 'spec')
  if (
    !spec ||
    !w.signed ||
    !output(spec) ||
    latest(spec)?.id !== w.signed ||
    spec.status !== 'done' ||
    !w.steps.some(s => s.kind === 'sign' && s.status === 'done')
  )
    throw Error('请先签署当前文档')
  const files: Record<string, Uint8Array> = {}
  for (const [i, n] of [spec, ...documentNodes(w)].entries()) {
    if (n !== spec && (!output(n) || n.status !== 'done' || w.signedDocuments?.[n.id] !== latest(n)?.id))
      throw Error('有文档尚未签署当前版本')
    const name = (n.document?.name || 'Spec').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    files[String(i + 1).padStart(2, '0') + '-' + name + '-v' + n.revisions.length + '.md'] = strToU8(
      displayText(output(n)),
    )
  }
  return zipSync(files)
}
export function exportFile(w: Workflow, db: Store, target?: Step, history = false) {
  if (target && !history) return latest(target) ? revisionText(latest(target)!) : ''
  const blocks = ['# ' + w.name + (w.demo ? '（本地演练）' : ''), w.goal]
  const runs = db.runs(w.id)
  if (!target) blocks.push(...report(w, runs))
  if (history)
    for (const q of w.exchanges ?? []) {
      if (
        target &&
        !(
          (q.from === target.id && q.fromInstance === target.instanceId) ||
          (q.to === target.id && q.toInstance === target.instanceId)
        )
      )
        continue
      blocks.push(
        '## 协作 · ' + q.fromTitle + ' → ' + q.toTitle + ' · ' + date(q.at),
        q.question,
        q.reply || q.error || '暂无回复',
      )
    }
  if (history)
    blocks.push(
      ...w.materials.map(
        m => '## 资料 · ' + m.name + '\n\n' + (m.url ? '来源 · ' + m.url + '\n\n' : '') + m.content,
      ),
    )
  for (const s of target ? [target] : [...w.steps, ...(history ? w.archived : [])]) {
    blocks.push('## ' + (w.archived.includes(s) ? '已归档 · ' : '') + s.title + ' · ' + s.id)
    if (!w.archived.includes(s))
      blocks.push(
        '阶段 · ' +
          stagesOf(w)[s.phase] +
          '　|　前置节点 · ' +
          (s.deps.join('、') || '无') +
          '　|　产出版本 · ' +
          s.revisions.length,
      )
    if (history) {
      for (const m of s.messages)
        blocks.push(
          '**' +
            date(m.at) +
            ' · ' +
            (m.agent ? names[m.agent] : m.role === 'notice' ? '记录' : '我') +
            '**\n\n' +
            m.text,
        )
      for (const [i, r] of s.revisions.entries())
        blocks.push('### 产出 v' + (i + 1) + '\n\n' + (r.report ? revisionText(r) : r.content))
    } else {
      if (s.stale) blocks.push('旧版产出，待重新执行。')
      blocks.push(displayText(s.revisions.at(-1)?.content || '尚未产出'))
    }
  }
  if (history)
    for (const row of runs.reverse()) {
      if (target && !ownsRun(target, row)) continue
      const r = db.detail(row.id)
      blocks.push(
        '## 运行 · ' +
          (w.steps.some(s => ownsRun(s, row)) ? '' : '已归档 · ') +
          r.node +
          ' · ' +
          r.title +
          ' · ' +
          date(r.start) +
          ' · ' +
          names[r.agent],
        '运行编号 · ' + r.id,
        r.command,
        '### 发送的上下文',
        r.prompt,
        '### 动向',
      )
      for (const e of r.events) blocks.push('**' + date(e.at) + ' ' + e.title + '**\n\n' + (e.detail || ''))
    }
  return blocks.join('\n\n')
}
