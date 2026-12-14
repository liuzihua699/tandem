// Entirely offline Windows desktop test. The two local CLI stubs live in a private test directory.
import { captureHidden } from './desktop.mjs'
import { _electron as electron } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { dirname, join, resolve, delimiter } from 'node:path'
import { defaults, agents } from '../src/shared/types.ts'
mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const base = mkdtempSync(resolve('.local', 'mcp-discovery-'))
const data = join(base, 'test-profile')
const root = join(base, 'workspace')
const home = join(base, 'cli-home')
for (const dir of [data, root, home]) mkdirSync(dir)
const url = 'https://docs.example.test/wiki/TestProduct01'
const box = {
  id: crypto.randomUUID(),
  name: '需求研读',
  agent: 'codex',
  skills: ['domain-modeling'],
  servers: [],
}
const folder = '0.0.1-ABC123'
const boxDir = join(data, 'agent-sandboxes', box.id)
const bin = join(boxDir, 'tools', 'codex', folder, 'node_modules', '.bin')
mkdirSync(bin, { recursive: true })
writeFileSync(join(boxDir, 'runtime.json'), JSON.stringify({ agent: 'codex', folder }))
const makeCLI = dir =>
  writeFileSync(join(dir, 'codex.cmd'), '@echo off\r\n"' + process.execPath + '" "%~dp0cli.cjs" %*\r\n')
makeCLI(bin)
makeCLI(home)
writeFileSync(
  join(home, 'cli.cjs'),
  "if(process.argv.includes('--version'))console.log('fake-codex 0.0.1');else process.exit(1)",
)
const registry = join(data, 'registry')
mkdirSync(join(registry, '.codex'), { recursive: true })
writeFileSync(
  join(registry, '.codex', 'config.toml'),
  [
    '[mcp_servers.team-wiki]',
    'command = "node"',
    'args = [' + JSON.stringify(join(home, 'service.cjs')) + ']',
    'env = { WIKI_TEST = "fixture-private" }',
  ].join('\n'),
)
writeFileSync(
  join(registry, '.claude.json'),
  JSON.stringify({
    mcpServers: {
      issues: { type: 'http', url: 'https://example.invalid/private' },
      design: { command: 'node', args: ['disabled.cjs'], disabled: true },
    },
  }),
)
writeFileSync(
  join(home, 'service.cjs'),
  [
    "if(process.env.WIKI_TEST!=='fixture-private'||process.env.OPENAI_API_KEY)process.exit(1)",
    "require('node:readline').createInterface({input:process.stdin}).on('line',l=>{const q=JSON.parse(l);let result",
    "if(q.method==='initialize')result={capabilities:{tools:{}}}",
    "else if(q.method==='notifications/initialized')return",
    "else if(q.method==='tools/list')result={tools:[{name:'read_page',inputSchema:{properties:{pageId:{type:'string'}}}},{name:'edit_page'}]}",
    "else if(q.method==='tools/call'&&q.params.name==='read_page'&&q.params.arguments.pageId==='TestProduct01')result={structuredContent:{success:true,title:'退款申请说明',pageId:'TestProduct01',markdown:'## 退款申请\\n\\n支持部分退款，同一个申请只受理一次。'}}",
    "else result={isError:true,content:[{type:'text',text:'403 fixture-private'}]}",
    "console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result}))})",
  ].join('\n'),
)
writeFileSync(
  join(bin, 'cli.cjs'),
  [
    "const fs=require('node:fs'),assert=require('node:assert/strict'),args=process.argv.slice(2)",
    "if(args.includes('--version')){console.log('test-codex 0.0.1');process.exit(0)}",
    "const text=fs.readFileSync(0,'utf8')",
    'const token=process.env.TANDEM_MCP_SESSION_TOKEN_0',
    "assert.ok(!process.env.OPENAI_API_KEY&&!process.env.WIKI_TEST&&!text.includes('fixture-private'))",
    "const url=args.find(a=>a.startsWith('mcp_servers.team-wiki.url='))?.split('=')[1]",
    'async function main(){',
    "if(text.includes('仅链接，未读取正文')){",
    "assert.ok(token&&url&&text.includes('read_page'))",
    "assert.ok(args.includes('mcp_servers.team-wiki.bearer_token_env_var=TANDEM_MCP_SESSION_TOKEN_0'))",
    "if(!text.trim().endsWith('skip-read')){",
    "const result=await(await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'read_page',arguments:{pageId:'TestProduct01'}}})})).json()",
    "assert.ok(result.result.content[0].text.includes('支持部分退款'))",
    '}',
    "}else {assert.ok(!token&&!url&&text.includes('支持部分退款'))}",
    "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'文档研读已完成。'}}))",
    "console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}))",
    '}',
    'main().catch(()=>process.exit(3))',
  ].join('\n'),
)
const config = structuredClone(defaults)
config.sandboxes = [box]
for (const a of agents)
  config.agents[a] = { host: 'native', distro: '', model: '', executable: join(home, 'codex.cmd') }
for (const sub of ['Roaming', 'Local']) mkdirSync(join(home, 'AppData', sub), { recursive: true })
const env = {
  ...process.env,
  APPDATA: join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: join(home, 'AppData', 'Local'),
  TANDEM_TEST_HIDDEN: '1',
  TANDEM_DATA_DIR: data,
  USERPROFILE: home,
  HOME: home,
  CODEX_HOME: home,
  OPENAI_API_KEY: 'isolated-fixture-secret',
}
delete env.ELECTRON_RUN_AS_NODE
for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key]
env.PATH = [
  home,
  dirname(process.execPath),
  join(process.env.SystemRoot, 'System32'),
  process.env.SystemRoot,
].join(delimiter)
const exe = process.argv[2]
const app = await electron.launch({
  ...(exe ? { executablePath: resolve(exe), args: [] } : { args: ['.'] }),
  env,
  timeout: 50000,
})
const p = await app.firstWindow()
p.setDefaultTimeout(12000)
const errors = []
p.on('pageerror', e => errors.push(e.message))
const call = (cmd, fields = {}) => p.evaluate(req => window.tandem.invoke(req), { cmd, ...fields })
const field = n => p.getByLabel(n, { exact: true })
const click = (name, scope = p) => scope.getByRole('button', { name, exact: true }).first().click()
const dialog = p.locator('dialog[open]').last()
const hidden = async () =>
  assert.ok(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every(w => !w.isVisible() && !w.isFocused()),
    ),
  )
async function shot(name) {
  await hidden()
  await p.waitForTimeout(320)
  await captureHidden(app, resolve('artifacts', name + '.png'))
}
const later = async check => {
  const end = Date.now() + 20000
  while (!(await check())) {
    if (Date.now() > end) throw Error('Timeout ' + check)
    await p.waitForTimeout(100)
  }
}
try {
  await p.locator('.workbench').waitFor()
  await hidden()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 920))
  await call('saveSettings', { value: config })
  await click('新建需求')
  await p.getByPlaceholder('例如，报销单多级审批').fill('退款申请去重')
  await p.locator('#project-root').fill(root)
  await p.getByPlaceholder(/希望为谁解决/).fill('明确部分退款规则与验收条件。')
  await click('添加网址')
  await field('资料网址').fill(url.replace('TestProduct01', 'Denied'))
  const catalog = await call('discoverMcp')
  assert.equal(catalog.services.length, 3)
  assert.doesNotMatch(JSON.stringify(catalog), /private|service\.cjs|\.invalid|WIKI_TEST/)
  await click('用 MCP 读取')
  await click('检测工具', dialog)
  await click('读取并预览', dialog)
  await dialog.locator('.red').filter({ hasText: 'MCP 拒绝了访问' }).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /fixture-private/)
  await field('资料网址').fill(url + '?from=share')
  await click('检测工具', dialog)
  await click('读取并预览', dialog)
  await later(async () => (await field('资料正文').inputValue()).includes('支持部分退款'))
  await click('取消添加')
  await click('添加网址')
  await field('资料网址').fill(url + '?from=share')
  await field('资料名称').fill('退款申请说明')
  await click('仅添加链接')
  await click('创建需求')
  await dialog.waitFor({ state: 'hidden' })
  const card = p.locator('[data-id="read"]')
  await card.waitFor()
  await card.click()
  const state = async () => (await call('boot')).flow
  const {
    id: flow,
    materials: [m],
  } = await state()
  assert.equal(m.sourceType, 'link')
  assert.equal(m.url, url + '?from=share')
  const execute = async (text = '读资料') => {
    const id = await call('run', { flow, id: 'read', text })
    const info = () => call('runInfo', { id })
    await later(async () => (await info()).status !== 'running')
    const run = await info()
    assert.doesNotMatch(
      JSON.stringify(run),
      /fixture-private|isolated-fixture-secret|TANDEM_MCP_SESSION_TOKEN_0|127\.0\.0\.1:/,
    )
    return run
  }
  await p.locator('.mcp-files button').first().waitFor()
  await shot('81-mcp-notice')
  await click('配置沙箱')
  await p.locator('[title="配置 需求研读"]').click()
  await click('检测工具')
  await field('授权 read_page').check()
  assert.equal(await field('read_page 权限').inputValue(), 'reader')
  assert.equal(await field('传入内容').inputValue(), 'last')
  await field('限定域名').fill('docs.example.test')
  assert.equal(await field('授权 edit_page').isChecked(), false)
  await p.locator('.mcp-card').evaluate(el => el.scrollIntoView({ block: 'center' }))
  await shot('82-mcp-settings')
  await click('保存沙箱')
  await click('保存服务', dialog)
  await later(async () => (await call('boot')).settings.sandboxes[0].grants?.[0].reader?.tool === 'read_page')
  assert.doesNotMatch(
    JSON.stringify((await call('boot')).settings),
    /fixture-private|isolated-fixture-secret/,
  )
  await dialog.locator('header [title="关闭"]').click()
  await dialog.waitFor({ state: 'hidden' })
  await click('选择沙箱')
  await field('运行环境').selectOption(box.id)
  await click('应用')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await state()).steps.find(s => s.id === 'read').bot.sandbox, box.id)
  const missed = await execute('skip-read')
  assert.equal(missed.status, 'error')
  assert.match(missed.error, /未读全匹配 MCP/)
  const read = await execute()
  assert.equal(read.status, 'success', read.error)
  assert.ok(read.events.some(e => e.title === 'MCP 已读取正文'))
  assert.doesNotMatch(read.prompt, /支持部分退款|from=share/)
  assert.equal((await state()).materials[0].sourceType, 'link')
  await call('change', { flow, data: { type: 'reopen', id: 'read' } })
  await p.locator('.mcp-files button').first().click()
  await click('读取并预览')
  await dialog.locator('.mcp-article h2').filter({ hasText: '退款申请' }).waitFor()
  assert.doesNotMatch(await dialog.innerText(), /未读取正文/)
  await shot('83-mcp-preview')
  await click('放弃预览')
  assert.equal((await state()).materials[0].sourceType, 'link')
  await p.locator('.mcp-files button').first().click()
  await click('读取并预览')
  await click('保存正文')
  await click('确认保存', dialog)
  await dialog.waitFor({ state: 'hidden' })
  const after = await state()
  assert.equal(after.materials[0].sourceType, 'web')
  assert.equal(after.materials[0].id, m.id)
  assert.equal(after.materials[0].name, m.name)
  assert.equal(after.materials.length, 1)
  const saved = await execute()
  assert.equal(saved.status, 'success', saved.error)
  assert.match(saved.prompt, /支持部分退款/)
  assert.ok(!saved.events.some(e => e.title === 'MCP 已读取正文'))
  assert.doesNotMatch(
    readFileSync(join(boxDir, 'home', '.codex', 'config.toml'), 'utf8'),
    /team-wiki|fixture-private|TANDEM_MCP|127\.0\.0\.1/,
  )
  await hidden()
  assert.deepEqual(errors, [])
  console.log(
    'PASS · local MCP discovery, hidden intake, denied document, sandbox consent and binding, mandatory MCP evidence, snapshot preview/cancel/save, no fallback or persisted session',
  )
} catch (e) {
  await shot('mcp-failed').catch(() => {})
  console.error(
    errors,
    (
      await p
        .locator('body')
        .innerText()
        .catch(() => '')
    ).slice(-480),
  )
  throw e
} finally {
  await app.close()
}
