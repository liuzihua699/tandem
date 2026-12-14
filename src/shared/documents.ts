import type { DocumentSpec } from './types.ts'
export const options: DocumentSpec[] = [
  { name: '接口文档', brief: '列出接口、请求响应示例、错误、鉴权和兼容性，标明端到端调用方。' },
  { name: '实施文档', brief: '按仓库说明变更范围、实现顺序、数据迁移、发布与回滚步骤。' },
  { name: '测试文档', brief: '对照验收条款给出前置条件、用例、测试数据、预期结果和回归范围。' },
  { name: '数据设计文档', brief: '说明数据模型、字段约束、索引、存量兼容及迁移验证。' },
]

// Recommendations have no effect until a person confirms the list. Only use a dedicated line,
// never reinterpret arbitrary document content, links or model output as workflow instructions.
export function suggestedDocuments(text: string): DocumentSpec[] {
  const line = text
    .split(/\r?\n/)
    .reverse()
    .map(v => v.trim().replace(/[*`]/g, ''))
    .find(v => /^[#>\s-]*建议文档[：:]/.test(v))
  if (!line || line.length > 360) return []
  const found = new Map<string, DocumentSpec>()
  const alias = new Map([
    ['接口', 0],
    ['api', 0],
    ['api文档', 0],
    ['实施', 1],
    ['测试', 2],
    ['数据设计', 3],
    ['数据库设计文档', 3],
  ])
  for (const part of line.slice(line.search(/[：:]/) + 1).split(/[,、，；;|]/)) {
    const name = part
      .trim()
      .replace(/[。.]$/, '')
      .trim()
    const normal = name.toLowerCase().replace(/\s+/g, '')
    const known = options.find(s => s.name === name) ?? options[alias.get(normal) ?? -1]
    if (known) found.set(known.name, known)
    else if (
      /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,22}(文档|手册|方案|清单|指南|说明|计划|规范|报告|用例|设计|说明书)$/u.test(
        name,
      ) &&
      !/^((主|编写)?spec|不需要|无需|不含|不要|没有|仅需|可选|其他)/.test(normal)
    ) {
      found.set(normal, { name, brief: '' })
    }
    if (found.size >= 15) break
  }
  return [...found.values()]
}
