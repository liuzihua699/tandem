import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import { parseDocument } from '../src/main/materials.ts'
test('本地资料导入提取文档正文，保留中文与段落，拒绝不可读的二进制', async () => {
  const make = (s: string) => Buffer.from(strToU8(s))
  const doc = zipSync({
    'word/document.xml': make(
      '<w:document><w:p><w:t>一 &amp; 二</w:t></w:p><w:p><w:t>重提</w:t></w:p></w:document>',
    ),
  })
  assert.equal(await parseDocument('产品.docx', Buffer.from(doc)), '一 & 二\n重提')
  assert.equal(await parseDocument('文档.md', make('# 需求\n中文')), '# 需求\n中文')
  await assert.rejects(parseDocument('文档.txt', Buffer.from([0, 12, 24])))
})
