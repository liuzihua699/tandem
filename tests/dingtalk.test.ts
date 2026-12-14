import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandboxSchema, requestSchema, defaults } from '../src/shared/types.ts'
import { change, createFlow, node, begin, settle, materialsFor } from '../src/shared/workflow.ts'
import { compose } from '../src/shared/prompts.ts'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { tmpdir } from 'node:os'
import { dingTalkId, chatDocumentIds, dingTalkLinks } from '../src/shared/dingtalk.ts'
import {
  parseRegistration,
  openDingTalk,
  extractDocument,
  wslScript,
  defaultDistro,
} from '../src/main/agents/dingtalk.ts'
import { startDingTalkSession } from '../src/main/agents/dingtalk-session.ts'
import { DatabaseSync } from 'node:sqlite'
import { Store } from '../src/main/store.ts'

const url = 'https://alidocs.dingtalk.com/i/nodes/Fixture01?from=test#part'
const box = {
  id: crypto.randomUUID(),
  name: '资料研读',
  agent: 'codex' as const,
  skills: ['domain-modeling' as const],
  servers: [],
  dingTalk: true,
}
test('仅 Codex 沙箱可以单独开启钉钉，旧配置默认关闭且不能与同名 HTTP 服务冲突', () => {
  assert.ok(sandboxSchema.safeParse(box).success)
  assert.ok(!sandboxSchema.safeParse({ ...box, agent: 'pi' }).success)
  assert.ok(
    !sandboxSchema.safeParse({ ...box, servers: [{ name: 'DingTalk-Doc', url: 'https://example.com/' }] })
      .success,
  )
  assert.equal(sandboxSchema.parse({ ...box, dingTalk: undefined }).dingTalk, undefined)
  assert.ok(requestSchema.safeParse({ cmd: 'checkDingTalk' }).success)
  assert.ok(!requestSchema.safeParse({ cmd: 'checkDingTalk', command: 'anything' }).success)
})
test('已有钉钉链接可原位补正文，保留名称和历史，重跑时不再要求读取链接', () => {
  const w = createFlow({ name: '需求', goal: '只读', root: 'C:/demo' })
  change(w, { type: 'material', name: '产品要求', url, sourceType: 'link', content: url })
  const m = w.materials[0],
    read = node(w, 'read')
  const id = crypto.randomUUID()
  begin(w, 'read', '读资料', id)
  const update = { type: 'attachDingTalk' as const, id: m.id, url, content: '已读取的正文' }
  assert.throws(() => change(w, update), /运行中/)
  settle(w, 'read', id, { status: 'success', text: '原来的记录' })
  assert.throws(() => change(w, { ...update, url: url + 'stale' }), /已变化/)
  assert.throws(() => change(w, { ...update, content: ' ' }), /正文/)
  change(w, update)
  assert.equal(w.materials.length, 1)
  assert.equal(m.id, w.materials[0].id)
  assert.equal(m.name, '产品要求')
  assert.equal(m.sourceType, 'web')
  assert.equal(read.stale, true)
  assert.equal(read.revisions.length, 1)
  const input = compose(w, read, '开始', () => '')
  assert.match(input, /已读取的正文/)
  assert.doesNotMatch(input, /仅链接，未读取正文/)
  assert.throws(() => change(w, update), /已变化/)
})
test('沙箱提示只说明本节点显式选择的工具，不泄漏访问参数或其他资料', () => {
  const w = createFlow({ name: '需求', goal: '', root: 'C:/demo' })
  change(w, { type: 'material', name: '输入', url, sourceType: 'link', content: url })
  const read = node(w, 'read')
  read.bot = undefined
  read.agent = 'codex'
  read.sandbox = box.id
  const prompt = (enabled: boolean) =>
    compose(w, read, '读资料', () => '', { ...defaults, sandboxes: [{ ...box, dingTalk: enabled }] })
  assert.match(prompt(true), /get_document_content/)
  assert.match(prompt(false), /未启用钉钉/)
  assert.doesNotMatch(prompt(true), /TANDEM_DINGTALK_SESSION|from=test/)
})

test('只接受 HTTPS 钉钉节点链接，忽略分享参数，拒绝凭据、非默认端口、相似域名和非法节点', () => {
  assert.equal(dingTalkId(url), 'Fixture01')
  for (const bad of [
    url.replace('https:', 'http:'),
    url.replace('com/', 'com.invalid/'),
    url.replace('com/', 'com:82/'),
    url.replace('//', '//user@'),
    url.replace('Fixture01', 'foo%2Fbar'),
    url.replace('i/nodes/', 'wiki/'),
  ])
    assert.equal(dingTalkId(bad), undefined)
  assert.deepEqual(chatDocumentIds('请读 ' + url + ' 以及 https://alidocs.dingtalk.com/i/nodes/Another。'), [
    'Fixture01',
    'Another',
  ])
})
test('注册信息允许仅用 Node 启动本机脚本，校验白名单、环境及 WSL 路径', () => {
  const command = {
    enabled: true,
    transport: {
      type: 'stdio',
      command: 'node',
      args: ['/home/reader/bridge.mjs'],
      env: { DINGTALK_TEST: 'fixture-private' },
    },
  }
  assert.deepEqual(parseRegistration(command).args, command.transport.args)
  assert.equal(
    wslScript(command.transport.args[0], 'Ubuntu'),
    win32.join('\\\\wsl.localhost\\Ubuntu', 'home', 'reader', 'bridge.mjs'),
  )
  for (const x of ['/home/a/../b.mjs', '/home//root.js', '/tmp/a.js', '/home/x/ab:xy.mjs'])
    assert.throws(() => wslScript(x, 'Ubuntu'))
  assert.throws(() => wslScript('/home/a/foo.js', '../other'))
  for (const data of [
    { ...command, enabled: false },
    { ...command, disabled_tools: ['get_document_content'] },
    { ...command, enabled_tools: ['edit_document'] },
    { ...command, enabled_tools: [] },
    ...[
      { args: ['-e', 'process.exit()'] },
      { command: 'cmd' },
      { args: ['relative.js'] },
      { env: { NODE_OPTIONS: 'fixture-private' } },
      { env_vars: ['OPENAI_API_KEY'] },
    ].map(p => ({ ...command, transport: { ...command.transport, ...p } })),
  ]) {
    assert.throws(
      () => parseRegistration(data),
      (e: Error) => !e.message.includes('fixture-private'),
    )
  }
})
test('钉钉结果必须匹配节点且含有效正文，拒绝权限错误、空响应和超限，不回传原始报错', () => {
  const doc = { nodeId: 'Fixture01', markdown: '## 需求\n测试正文', title: '说明', success: true }
  const shape = { name: '说明', content: doc.markdown }
  assert.deepEqual(extractDocument({ structuredContent: doc }, 'Fixture01'), shape)
  assert.deepEqual(
    extractDocument({ content: [{ type: 'text', text: JSON.stringify(doc) }] }, 'Fixture01'),
    shape,
  )
  for (const bad of [
    { isError: true, content: [{ type: 'text', text: '403 fixture-private' }] },
    ...[
      { ...doc, success: false },
      { ...doc, nodeId: 'Other' },
      { ...doc, markdown: ' ' },
      { ...doc, markdown: 'x'.repeat(150001) },
    ].map(d => ({ structuredContent: d })),
    { content: [{ type: 'text', text: 'fixture-private' }] },
  ]) {
    assert.throws(
      () => extractDocument(bad, 'Fixture01'),
      (e: Error) => !e.message.includes('fixture-private'),
    )
  }
})
test('真实 stdio 收发顺序和临时沙箱 MCP 会话的读权限、逐次令牌、取消与清理', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tandem-doc-fixture-'))
  const path = join(dir, 'example.cjs')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(
    path,
    [
      "const rl=require('node:readline').createInterface({input:process.stdin})",
      'let init=false,ready=false',
      "rl.on('line',l=>{const q=JSON.parse(l);let result",
      "if(q.method==='initialize'){init=true;result={capabilities:{tools:{}},protocolVersion:'2025-06-18'}}",
      "else if(q.method==='notifications/initialized'){ready=init;return}",
      "else if(ready&&q.method==='tools/list')result={tools:[{name:'write_document'},{name:'get_document_content',inputSchema:{properties:{nodeId:{type:'string'}}}}]}",
      "else if(ready&&q.method==='tools/call'&&q.params.name==='get_document_content'&&q.params.arguments.nodeId==='Fixture01'&&Object.keys(q.params.arguments).length===1&&process.env.DINGTALK_TEST==='fixture-private'&&!process.env.OPENAI_API_KEY)result={structuredContent:{success:true,nodeId:'Fixture01',title:'测试',markdown:'实际正文'}}",
      "else result={isError:true,content:[{type:'text',text:'fixture-private'}]}",
      "console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result}))})",
    ].join('\n'),
  )
  const load = async () => ({
    node: process.execPath,
    script: path,
    env: { DINGTALK_TEST: 'fixture-private' },
    mapped: false,
  })
  const client = await openDingTalk(undefined, load)
  t.after(() => client.close())
  const events: string[] = []
  const session = await startDingTalkSession(['Fixture01'], n => events.push(String(n)), client)
  t.after(() => session.close())
  assert.ok(!session.args.join(' ').includes(session.token))
  assert.ok(!JSON.stringify(session.args).includes('fixture-private'))
  const invoke = (method: string, params: object = {}, token = session.token) =>
    fetch(session.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
  assert.equal((await invoke('tools/list', {}, 'wrong')).status, 401)
  const list = await (await invoke('tools/list')).json()
  assert.deepEqual(
    list.result.tools.map((s: { name: string }) => s.name),
    ['get_document_content'],
  )
  for (const invalid of [
    { name: 'write_document', arguments: { nodeId: 'Fixture01' } },
    { name: 'get_document_content', arguments: { nodeId: 'Other' } },
    { name: 'get_document_content', arguments: { nodeId: 'Fixture01', other: true } },
  ]) {
    const data = await (await invoke('tools/call', invalid)).json()
    assert.ok(data.error || data.result?.isError)
    assert.doesNotMatch(JSON.stringify(data), /实际正文|fixture-private/)
  }
  assert.equal(session.complete(), false)
  const result = await (
    await invoke('tools/call', { name: 'get_document_content', arguments: { nodeId: url } })
  ).json()
  assert.equal(result.result.content[0].text, '实际正文')
  assert.ok(session.complete())
  assert.deepEqual(events, ['4'])
  session.close()
  await assert.rejects(invoke('tools/list'))
})

test('保存钉钉授权后旧版仍可解析原沙箱，重启保留开关，撤销后不恢复', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tandem-grants-'))
  const file = join(dir, 'test.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const initial = new Store(file)
  initial.settings = {
    ...defaults,
    sandboxes: [box, { ...box, id: crypto.randomUUID(), name: '未授权', dingTalk: undefined }],
  }
  initial.close()
  const db = new DatabaseSync(file, { readOnly: true })
  const raw = JSON.parse(String(db.prepare("SELECT data FROM configs WHERE id='settings'").get()?.data))
  db.close()
  for (const entry of raw.sandboxes) assert.ok(!Object.hasOwn(entry, 'dingTalk'))
  const next = new Store(file)
  try {
    assert.equal(next.settings.sandboxes[0].dingTalk, true)
    assert.equal(next.settings.sandboxes[1].dingTalk, undefined)
    next.settings = { ...next.settings, sandboxes: [{ ...box, dingTalk: undefined }] }
    assert.equal(next.settings.sandboxes[0].dingTalk, undefined)
  } finally {
    next.close()
  }
})

test('并行沙箱各有临时授权，不能交换令牌、跨需求读取或从浏览器网页转发', async t => {
  const calls: string[] = []
  const open = (ids: string[]) =>
    startDingTalkSession(ids, () => {}, {
      mapped: false,
      async read(id) {
        calls.push(id)
        return { name: 'fixture', content: 'fixture body' }
      },
      close() {},
    })
  const [a, b] = await Promise.all([open(['DocA', 'DocB', 'DocA']), open(['DocC'])])
  t.after(() => {
    a.close()
    b.close()
  })
  assert.notEqual(a.token, b.token)
  const read = (s: typeof a, nodeId: string, token = s.token, origin?: string) =>
    fetch(s.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        ...(origin ? { Origin: origin } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_document_content', arguments: { nodeId } },
      }),
    })
  assert.equal((await read(a, 'DocA', b.token)).status, 401)
  assert.equal((await read(b, 'DocC', b.token, 'https://example.org')).status, 403)
  assert.ok((await (await read(b, 'DocB')).json()).error)
  assert.deepEqual(calls, [])
  await Promise.all([read(a, 'DocA'), read(b, 'DocC'), read(a, 'DocA')])
  assert.equal(a.complete(), false)
  assert.equal(b.complete(), true)
  assert.deepEqual(calls.sort(), ['DocA', 'DocC'])
  b.close()
  await read(a, 'DocB')
  assert.equal(a.complete(), true)
  assert.deepEqual(calls, ['DocA', 'DocC', 'DocB'])
})
test('缺失、取消或未授权的钉钉连接不启动脚本，也不选择个人环境', async () => {
  const stop = new AbortController()
  stop.abort()
  await assert.rejects(
    openDingTalk(stop.signal, async () => ({
      node: process.execPath,
      script: 'never-run',
      env: {},
      mapped: false,
    })),
    /已停止/,
  )
  assert.throws(
    () =>
      parseRegistration({
        enabled: false,
        transport: { type: 'stdio', command: 'node', args: ['/home/a/check.cjs'] },
      }),
    /未找到已启用/,
  )
})
test('在多套 WSL 中只接受带星号的默认发行版，不能从非默认发行版碰运气', () => {
  assert.equal(
    defaultDistro(
      'NAME      STATE       VERSION\n  Ubuntu    Running        2\n* Debian    Stopped         2\n',
    ),
    'Debian',
  )
  assert.equal(
    defaultDistro('\ufeff  NAME   STATE   VERSION\r\n* Ubuntu-24.04      Running        2\r\n'),
    'Ubuntu-24.04',
  )
  assert.throws(() => defaultDistro('NAME STATE VERSION\n  Ubuntu      Running        2'))
  assert.throws(() => defaultDistro('* A     Stopped      2\n* B     Running      2'))
})
test('资料范围与容量按实际接收方核对，补正文不会额外计入旧链接，不影响独立阶段', () => {
  const w = createFlow({ name: '资料', root: 'C:/demo', goal: '' })
  change(w, { type: 'material', name: '钉钉', sourceType: 'link', url, content: url, phase: 1 })
  assert.deepEqual(dingTalkLinks(materialsFor(w, node(w, 'read'))), [])
  assert.deepEqual(dingTalkLinks(materialsFor(w, node(w, 'spec'))), ['Fixture01'])
  for (let i = 0; i < 2; i++) change(w, { type: 'material', name: '资料' + i, content: 'x'.repeat(150000) })
  const m = w.materials[0]
  const update = { type: 'attachDingTalk' as const, id: m.id, url, content: 'y'.repeat(120000) }
  assert.throws(() => change(w, { ...update, content: update.content + 'y' }), /42 万/)
  assert.equal(m.sourceType, 'link')
  change(w, update)
  assert.equal(m.content.length, 120000)
  assert.equal(m.phase, 1)
  assert.deepEqual(dingTalkLinks(materialsFor(w, node(w, 'spec'))), [])
})
