import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandboxSchema, requestSchema, defaults } from '../src/shared/types.ts'
import { change, createFlow, node, begin, settle, materialsFor } from '../src/shared/workflow.ts'
import { compose } from '../src/shared/prompts.ts'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { once } from 'node:events'
import {
  chatLinks,
  materialLinks,
  linkValue,
  linksFor,
  documentUrl,
  reference,
  type Grant,
} from '../src/shared/mcp.ts'
import { openService, extractDocument, type McpClient } from '../src/main/agents/mcp-client.ts'
import { startMcpSession } from '../src/main/agents/mcp-session.ts'
import { defaultDistro, wslScript } from '../src/main/agents/mcp-transport.ts'
import { scanRegistry, resolveService } from '../src/main/agents/mcp-registry.ts'
import { DatabaseSync } from 'node:sqlite'
import { Store } from '../src/main/store.ts'

const url = 'https://docs.example.test/wiki/Fixture01?from=test#part'
const reader = {
  tool: 'read_page',
  argument: 'pageId',
  part: 'last' as const,
  domain: 'docs.example.test',
  field: '',
}
const grant: Grant = { id: 'a'.repeat(32), signature: 'b'.repeat(64), name: 'team-wiki', reader, tools: [] }
const box = {
  id: crypto.randomUUID(),
  name: '资料研读',
  agent: 'codex' as const,
  skills: ['domain-modeling' as const],
  servers: [],
  grants: [grant],
}
test('用户级注册项只能按标识与指纹引用，不能借 IPC 注入命令或任意 URL，同名服务不能冲突', () => {
  assert.ok(sandboxSchema.safeParse(box).success)
  assert.ok(!sandboxSchema.safeParse({ ...box, agent: 'pi' }).success)
  assert.ok(
    !sandboxSchema.safeParse({ ...box, servers: [{ name: 'TEAM-wiki', url: 'https://example.com/' }] })
      .success,
  )
  for (const bad of [
    { ...grant, command: 'node' },
    { ...grant, name: 'abc;xyz' },
    { ...grant, tools: ['read_page'] },
    { ...grant, tools: [], reader: undefined },
  ])
    assert.ok(!sandboxSchema.safeParse({ ...box, grants: [bad] }).success)
  assert.ok(requestSchema.safeParse({ cmd: 'checkMcp', server: reference(grant) }).success)
  for (const x of [{ command: 'node' }, { url: 'https://example.org/' }, { signature: 'invalid' }])
    assert.ok(!requestSchema.safeParse({ cmd: 'checkMcp', server: { ...reference(grant), ...x } }).success)
})
test('按域名选择唯一的读取工具，默认工具只获得剩下的链接', () => {
  const fallback = { ...grant, name: 'default', id: 'c'.repeat(32), reader: { ...reader, domain: '' } }
  const grants = [grant, fallback]
  const other = 'https://other.example.test/guide/Fixture02'
  assert.ok(sandboxSchema.safeParse({ ...box, grants }).success)
  assert.ok(!sandboxSchema.safeParse({ ...box, grants: [grant, { ...fallback, reader }] }).success)
  assert.ok(
    !sandboxSchema.safeParse({ ...box, grants: [{ ...grant, reader: fallback.reader }, fallback] }).success,
  )
  assert.deepEqual(
    linksFor(reader, [url, other], grants).map(e => e.value),
    ['Fixture01'],
  )
  assert.deepEqual(linksFor(fallback.reader, [url, other, 'bad'], grants), [
    { url: other, value: 'Fixture02' },
  ])
})
test('已有链接可原位补正文，保留名称和历史，重跑时不再要求读取链接', () => {
  const w = createFlow({ name: '需求', goal: '只读', root: 'C:/demo' })
  change(w, { type: 'material', name: '产品要求', url, sourceType: 'link', content: url })
  const m = w.materials[0],
    read = node(w, 'read')
  const id = crypto.randomUUID()
  begin(w, 'read', '读资料', id)
  const update = { type: 'attachDocument' as const, id: m.id, url, content: '已读取的正文' }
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
    compose(w, read, '读资料', () => '', {
      ...defaults,
      sandboxes: [{ ...box, grants: enabled ? [grant] : undefined }],
    })
  assert.match(prompt(true), /read_page/)
  assert.match(prompt(false), /请用户补充正文/)
  assert.doesNotMatch(prompt(true), /TANDEM_MCP_SESSION|from=test/)
})
test('读取规则只接收授权域名，按用户选择提取网址或路径末段，拒绝凭据和外部链接', () => {
  assert.equal(linkValue(url, reader), 'Fixture01')
  assert.equal(linkValue(url, { ...reader, part: 'url' }), url.split('?')[0])
  for (const input of [
    url.replace('.test/', '.test.invalid/'),
    url.replace('https:', 'file:'),
    url.replace('docs.', 'u:pw@docs.'),
    'not valid',
  ])
    assert.equal(linkValue(input, reader), undefined)
  assert.deepEqual(chatLinks('看一下（' + url + '），以及 ' + url), [documentUrl(url)])
  assert.equal(
    wslScript('/home/team/doc.mjs', 'Ubuntu'),
    win32.join('\\\\wsl.localhost', 'Ubuntu', 'home', 'team', 'doc.mjs'),
  )
  assert.throws(() => wslScript('/home/x/../doc.js', 'Ubuntu'))
  assert.throws(() => wslScript('/home/x/doc.js', '../Ubuntu'))
})
test('支持 Markdown、纯文本和自定义正文路径，拒绝错误、来源不一致与超限响应', () => {
  const output = (data: unknown) => extractDocument({ structuredContent: data }, reader, 'page-1')
  assert.deepEqual(output({ pageId: 'page-1', title: '文档', markdown: '## 摘要' }), {
    name: '文档',
    content: '## 摘要',
  })
  assert.equal(extractDocument({ content: [{ type: 'text', text: 'hello' }] }, reader, '1').content, 'hello')
  assert.equal(
    extractDocument(
      { structuredContent: { data: { article: '正文' } } },
      { ...reader, field: 'data.article' },
      '1',
    ).content,
    '正文',
  )
  assert.throws(() => output({ pageId: 'other', markdown: 'text' }), /不一致/)
  assert.throws(() => output({ success: false, error: 'secret response 403' }), /拒绝/)
  assert.throws(() => output({ markdown: 'x'.repeat(150001) }), /15 万/)
  assert.throws(() => output({ markdown: '  ' }), /有效正文/)
})
test('保存工具授权后旧版仍可解析原沙箱，重启保留开关，撤销后不恢复', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tandem-grants-'))
  const file = join(dir, 'test.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const initial = new Store(file)
  initial.settings = {
    ...defaults,
    sandboxes: [box, { ...box, id: crypto.randomUUID(), name: '未授权', grants: undefined }],
  }
  initial.close()
  const db = new DatabaseSync(file, { readOnly: true })
  const raw = JSON.parse(String(db.prepare("SELECT data FROM configs WHERE id='settings'").get()?.data))
  db.close()
  for (const entry of raw.sandboxes) assert.ok(!Object.hasOwn(entry, 'grants'))
  const next = new Store(file)
  try {
    assert.deepEqual(next.settings.sandboxes[0].grants, [grant])
    assert.equal(next.settings.sandboxes[1].grants, undefined)
    next.settings = { ...next.settings, sandboxes: [{ ...box, grants: undefined }] }
    assert.equal(next.settings.sandboxes[0].grants, undefined)
  } finally {
    next.close()
  }
})
test('旧单一服务开关升级后只提示重新选择，不放宽权限', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tandem-legacy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'store.sqlite')
  const db = new Store(file)
  db.settings = { ...defaults, sandboxes: [{ ...box, grants: undefined }] }
  db.close()
  const old = new DatabaseSync(file)
  old
    .prepare("UPDATE configs SET data=json_set(data,'$.dingTalkSandboxes',json_array(?)) WHERE id='settings'")
    .run(box.id)
  old.close()
  const next = new Store(file)
  assert.equal(next.settings.sandboxes[0].reviewMcp, true)
  assert.equal(next.settings.sandboxes[0].grants, undefined)
  next.close()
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
  change(w, { type: 'material', name: '文档', sourceType: 'link', url, content: url, phase: 1 })
  assert.deepEqual(materialLinks(materialsFor(w, node(w, 'read'))), [])
  assert.deepEqual(materialLinks(materialsFor(w, node(w, 'spec'))), [documentUrl(url)])
  for (let i = 0; i < 2; i++) change(w, { type: 'material', name: '资料' + i, content: 'x'.repeat(150000) })
  const m = w.materials[0]
  const update = { type: 'attachDocument' as const, id: m.id, url, content: 'y'.repeat(120000) }
  assert.throws(() => change(w, { ...update, content: update.content + 'y' }), /42 万/)
  assert.equal(m.sourceType, 'link')
  change(w, update)
  assert.equal(m.content.length, 120000)
  assert.equal(m.phase, 1)
  assert.deepEqual(materialLinks(materialsFor(w, node(w, 'spec'))), [])
})

test('跨来源仅发现用户级注册，禁用、无授权、配置变更、项目注入和无效配置均隔离', async t => {
  const home = mkdtempSync(join(tmpdir(), 'tandem-registrations-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }))
  const paths = (...parts: string[]) => join(home, ...parts)
  for (const p of [
    '.codex',
    '.cursor',
    '.gemini',
    '.config/opencode',
    '.qwen',
    '.dsh',
    '.copilot',
    'app/Code/User',
  ])
    mkdirSync(paths(p), { recursive: true })
  const profile = { home, env: { APPDATA: paths('app'), CUSTOM_MCP_SECRET: 'sensitive-value' } }
  const json = (file: string, obj: unknown) => writeFileSync(paths(file), JSON.stringify(obj))
  const file = paths('.codex', 'config.toml')
  writeFileSync(
    file,
    '[mcp_servers.one]\ncommand="node"\nargs=["never-run.cjs"]\nenabled_tools=["inspect"]\nenv={FOO="sensitive-value"}\n[mcp_servers.off]\ncommand="npx"\nenabled=false',
  )
  json('.claude.json', {
    mcpServers: {
      one: {
        url: 'https://invalid.example/api?key=never-show',
        headers: { Authorization: 'Bearer ' + String.fromCharCode(36) + '{CUSTOM_MCP_SECRET}' },
      },
    },
    projects: { folder: { mcpServers: { untrusted: { command: 'other' } } } },
  })
  json('.cursor/mcp.json', {
    mcpServers: {
      bad: { command: 'cmd', args: ['/c', 'start'] },
      two: { command: 'node', args: ['main.js'] },
    },
  })
  json('.gemini/settings.json', { mcpServers: { http: { httpUrl: 'https://example.invalid/mcp' } } })
  json('.qwen/settings.json', { mcpServers: { stream: { url: 'https://example.invalid/sse' } } })
  json('.dsh/mcp.json', {
    mcpServers: { unknown: { command: 'node', env: { PASS: '$' + '{NO_SUCH_VARIABLE}' } } },
  })
  writeFileSync(
    paths('.config/opencode/opencode.jsonc'),
    '{// local \n"mcp":{"servers":{"local":{"command":["node","test.js"],"type":"local"},},}}',
  )
  json('app/Code/User/mcp.json', { servers: { vscode: { type: 'http', url: 'http://127.0.0.1:12345' } } })
  writeFileSync(paths('.copilot/mcp-config.json'), '{bad input}')
  json('.mcp.json', { mcpServers: { untrusted: { command: 'untrusted' } } })
  const load = () => scanRegistry(profile)
  const { registrations: r, warnings } = await load()
  assert.equal(r.length, 10)
  assert.equal(new Set(r.map(a => a.info.id)).size, r.length)
  assert.equal(warnings.length, 1)
  const catalog = JSON.stringify(r.map(a => a.info))
  assert.doesNotMatch(catalog, /sensitive|never-show|Authorization|untrusted|never-run|test\.js|https?:/)
  assert.equal(r.filter(a => a.info.issue).length, 3)
  const first = r[0]
  const ref = reference(first.info)
  const found = await resolveService(ref, load)
  assert.equal(found.launch.transport, 'stdio')
  assert.deepEqual(found.allow, ['inspect'])
  assert.ok(r.some(a => a.info.transport === 'SSE'))
  await assert.rejects(() => resolveService(r[1].info, load), /停用/)
  writeFileSync(file, '[mcp_servers.one]\ncommand="other"')
  await assert.rejects(() => resolveService(ref, load), /变更/)
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(
    () =>
      openService(ref, abort.signal, async () => {
        throw Error('no lookup expected')
      }),
    /已停止/,
  )
})

test('真实 stdio 握手、分页和双层工具授权，当前配置外的密钥不继承', async t => {
  const home = mkdtempSync(join(tmpdir(), 'tandem-stdio-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 }))
  const script = join(home, 'test.cjs')
  writeFileSync(
    script,
    [
      "if(process.env.APP_KEY!=='local-only'||process.env.TANDEM_TEST_SHOULD_NOT_PASS)process.exit(1)",
      'let initialized=false',
      "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);let result",
      "if(q.method==='initialize')result={capabilities:{tools:{}}}",
      "else if(q.method==='notifications/initialized'){initialized=true;return}",
      'else if(!initialized)process.exit(2)',
      "else if(q.method==='tools/list')result=q.params.cursor?{tools:[{name:'write',inputSchema:{properties:{url:{type:'string'}}},annotations:{destructiveHint:true,readOnlyHint:true}},{name:'excluded'}]}:{tools:[{name:'inspect',inputSchema:{properties:{url:{type:'string'}}}}],nextCursor:'2'}",
      "else result={content:[{type:'text',text:'hello'}]}",
      "console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result}))})",
    ].join('\n'),
  )
  const original = process.env.TANDEM_TEST_SHOULD_NOT_PASS
  process.env.TANDEM_TEST_SHOULD_NOT_PASS = 'check'
  t.after(() => {
    if (original === undefined) delete process.env.TANDEM_TEST_SHOULD_NOT_PASS
    else process.env.TANDEM_TEST_SHOULD_NOT_PASS = original
  })
  const abort = new AbortController()
  const info = { ...reference(grant), name: 'arbitrary', source: 'Test', transport: 'stdio' as const }
  const client = await openService(grant, abort.signal, async () => ({
    info,
    launch: {
      transport: 'stdio',
      command: process.execPath,
      args: [script],
      cwd: home,
      env: { APP_KEY: 'local-only' },
    },
    allow: ['inspect', 'write'],
    deny: ['excluded'],
  }))
  t.after(() => client.close())
  assert.deepEqual(
    client.tools.map(t => t.name),
    ['inspect', 'write'],
  )
  assert.deepEqual(client.tools[0].args, ['url'])
  assert.deepEqual(client.tools[1].args, [])
  assert.equal(client.tools[1].readOnly, false)
  await assert.rejects(() => client.call('excluded', {}), /未获授权/)
  assert.deepEqual((await client.call('inspect', {})).content, [{ type: 'text', text: 'hello' }])
  abort.abort()
  await client.close()
  await assert.rejects(() => client.call('inspect', {}), /已停止|未正常响应/)
})
test('并发内容隔离、拒绝跨服务和跨会话凭据、连接撤销和完整性证据', async t => {
  const calls: string[] = []
  const receipts: string[] = []
  const connect = async (): Promise<McpClient> => ({
    tools: [
      { name: 'read_page', readOnly: true, args: ['pageId'], definition: { name: 'read_page' } },
      { name: 'lookup', readOnly: true, args: [], definition: { name: 'lookup' } },
      { name: 'blocked', readOnly: false, args: [], definition: { name: 'blocked' } },
    ],
    async call(name, args) {
      calls.push(name + ' ' + (args.pageId || ''))
      return { structuredContent: { markdown: 'body' } }
    },
    close() {},
  })
  const open = (ids: string[]) =>
    startMcpSession(
      [grant, { ...grant, name: 'two', tools: ['lookup'], reader: undefined }],
      ids.map(id => 'https://docs.example.test/wiki/' + id),
      n => receipts.push(n),
      undefined,
      connect,
    )
  const [a, b] = await Promise.all([open(['A', 'B', 'A']), open(['C'])])
  t.after(() => {
    a.close()
    b.close()
  })
  const key = (s: typeof a, i = 0) => s.env['TANDEM_MCP_SESSION_TOKEN_' + i]
  const call = (s: typeof a, params: object, i = 0, token = key(s, i), origin = '', method = 'tools/call') =>
    fetch(s.args.filter(s => s.includes('.url='))[i].split('=')[1], {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
        ...(origin ? { Origin: origin } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
  const read = (s: typeof a, pageId: string) => call(s, { name: 'read_page', arguments: { pageId } })
  assert.notEqual(key(a), key(b))
  assert.equal((await call(a, {}, 0, key(b))).status, 401)
  assert.equal((await call(a, {}, 0, key(a, 1))).status, 401)
  assert.equal((await call(a, {}, 0, key(a), 'https://example.org')).status, 403)
  assert.ok((await (await read(b, 'A')).json()).error)
  assert.ok((await (await call(a, { name: 'blocked' }, 1)).json()).error)
  assert.ok(
    (await (await call(a, { name: 'read_page', arguments: { pageId: 'B', extra: 'anything' } })).json())
      .error,
  )
  assert.deepEqual(calls, [])
  const catalog = await (await call(a, {}, 1, key(a, 1), '', 'tools/list')).json()
  assert.deepEqual(
    catalog.result.tools.map((t: { name: string }) => t.name),
    ['lookup'],
  )
  await Promise.all([read(a, 'A'), read(a, 'A'), read(b, 'C')])
  assert.equal(a.complete(), false)
  assert.equal(b.complete(), true)
  assert.deepEqual(calls.sort(), ['read_page A', 'read_page C'])
  await read(a, 'B')
  assert.equal(a.complete(), true)
  assert.equal(receipts.length, 3)
  await call(a, { name: 'lookup' }, 1)
  assert.equal(calls.at(-1), 'lookup ')
  b.close()
  await assert.rejects(() => read(b, 'C'))
  const skipped = await startMcpSession(
    [grant],
    ['https://elsewhere.test/other'],
    () => {},
    undefined,
    async () => {
      throw Error('not expected')
    },
  )
  assert.deepEqual(skipped.args, [])
  skipped.close()
})

for (const transport of ['HTTP', 'SSE'] as const)
  test(transport + ' 后端握手、授权头、工具列表、流式正文响应与关闭', async t => {
    let initialized = false,
      requests = 0
    let write: (s: string) => void = () => {}
    const server = createServer(async (q, r) => {
      requests++
      if (q.headers.authorization !== 'Bearer example') {
        r.writeHead(401).end()
        return
      }
      if (q.method === 'GET' && transport === 'SSE') {
        r.writeHead(200, { 'content-type': 'text/event-stream' })
        write = text => r.write(text)
        write('event: endpoint\r\ndata: /post\r\n\r\n')
        return
      }
      if (q.method === 'DELETE') {
        r.writeHead(204).end()
        return
      }
      let raw = ''
      for await (const data of q) raw += data
      const req = JSON.parse(raw)
      if (req.method === 'notifications/initialized') {
        initialized = true
        r.writeHead(202).end()
        return
      }
      if (
        (transport === 'SSE' && q.url !== '/post') ||
        (transport === 'HTTP' && req.method !== 'initialize' && q.headers['mcp-session-id'] !== 'local')
      ) {
        r.writeHead(400).end()
        return
      }
      const result =
        req.method === 'initialize'
          ? { capabilities: { tools: {} }, protocolVersion: '2025-06-18' }
          : req.method === 'tools/list'
            ? {
                tools: [
                  {
                    name: 'get_page',
                    inputSchema: {
                      required: ['url'],
                      properties: { url: { type: 'string' }, optional: { type: 'string' } },
                    },
                  },
                ],
              }
            : { content: [{ type: 'text', text: '合成正文' }] }
      const reply = JSON.stringify({ id: req.id, jsonrpc: '2.0', result })
      if (transport === 'SSE') {
        r.writeHead(202).end()
        write('event: message\ndata: ' + reply + '\n\n')
      } else if (req.method === 'tools/call')
        r.writeHead(200, { 'content-type': 'text/event-stream' }).end(
          ': ping\n\nevent: message\ndata: ' + reply + '\n\n',
        )
      else r.writeHead(200, { 'content-type': 'application/json', 'Mcp-Session-Id': 'local' }).end(reply)
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => {
      server.close()
      server.closeAllConnections()
    })
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')
    const address = 'http://127.0.0.1:' + addr.port + '/test'
    const info = { ...reference(grant), transport, source: 'local', name: 'docs' }
    const open = (token: string) =>
      openService(grant, undefined, async () => ({
        info,
        deny: [],
        launch: { transport, address, headers: { Authorization: 'Bearer ' + token } },
      }))
    await assert.rejects(() => open('not-authorized'), /拒绝/)
    const client = await open('example')
    try {
      assert.ok(initialized)
      assert.deepEqual(
        client.tools.map(t => t.args),
        [['url']],
      )
      assert.deepEqual((await client.call('get_page', { url })).content, [{ type: 'text', text: '合成正文' }])
      assert.ok(requests >= 5)
    } finally {
      client.close()
    }
  })
