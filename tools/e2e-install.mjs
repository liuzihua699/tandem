// Optional network test. Uses the real desktop download button, in a disposable application profile.
// No login or inference. Run after npm run build, with npm and Windows Node.js on PATH.
import { _electron as electron } from 'playwright'
import { mkdirSync, mkdtempSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { strict as assert } from 'node:assert'
import { catalog } from '../src/shared/catalog.ts'
mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const root = mkdtempSync(resolve('.local', 'install-check-'))
const env = {
  ...process.env,
  TANDEM_TEST_HIDDEN: '1',
  TANDEM_DATA_DIR: join(root, 'profile'),
  CODEX_HOME: join(root, 'empty-config'),
}
mkdirSync(env.CODEX_HOME, { recursive: true })
delete env.ELECTRON_RUN_AS_NODE
const exe = process.argv[2]
const app = await electron.launch({
  ...(exe ? { executablePath: resolve(exe), args: [] } : { args: ['.'] }),
  env,
  timeout: 35000,
})
try {
  const p = await app.firstWindow()
  p.setDefaultTimeout(13000)
  const call = (cmd, fields = {}) => p.evaluate(x => window.tandem.invoke(x), { cmd, ...fields })
  const state = () => call('boot')
  const btn = (name, scope = p) => scope.getByRole('button', { name, exact: true }).first()
  const settings = p.locator('.settings')
  const config = async () => {
    await p.locator('[title="工作台设置"]').click()
    await settings.locator('.choice').filter({ hasText: 'Codex' }).first().click()
  }
  await p.locator('.workbench').waitFor()
  const value = (await state()).settings
  value.agents.codex = { host: 'native', distro: '', model: '', executable: join(root, 'not-installed.cmd') }
  await call('saveSettings', { value })
  await p.reload()
  await p.locator('.workbench').waitFor()
  await p.locator('.rail .new-flow').click()
  const draftName = p.getByPlaceholder('例如，报销单多级审批')
  await draftName.fill('暂存中的需求')
  await btn('下载与配置').click()
  await settings.getByText('未检测到兼容的 CLI').waitFor()
  assert.ok(await btn('登录与配置').isDisabled())
  await btn('下载并安装', settings).click()
  const confirm = p.locator('dialog.small-dialog')
  await confirm.waitFor()
  assert.ok((await confirm.innerText()).includes('@openai/codex@' + catalog.codex.version))
  await btn('取消', confirm).click()
  assert.equal((await state()).settings.agents.codex.executable, value.agents.codex.executable)
  await btn('下载并安装', settings).click()
  await btn('下载并安装', confirm).click()
  await settings.locator('.probe-result.green,.warning-block').first().waitFor({ timeout: 610000 })
  if (await settings.locator('.warning-block').count())
    throw Error(await settings.locator('.warning-block').first().innerText())
  assert.ok(await btn('登录与配置', settings).isEnabled())
  const exePath = await settings.locator('#cli-path').inputValue()
  assert.ok(exePath.startsWith(join(root, 'profile', 'agent-tools', 'codex')))
  assert.ok(existsSync(exePath))
  await btn('保存设置', settings).click()
  await settings.waitFor({ state: 'hidden' })
  assert.equal((await state()).settings.agents.codex.executable, exePath)
  assert.equal(await draftName.inputValue(), '暂存中的需求')
  await btn('取消').click()
  await config()
  await settings.locator('.probe-result.green').waitFor()
  await settings.locator('[title="从 CLI 读取模型列表"]').click()
  await p.waitForFunction(
    () =>
      document.querySelectorAll('.settings .model-menu select option').length > 4 ||
      document.querySelector('.toast.err'),
    undefined,
    { timeout: 45000 },
  )
  assert.equal(
    await p.locator('.toast.err').count(),
    0,
    (await p.locator('.toast.err').allTextContents()).join('/'),
  )
  const ids = await settings.locator('.model-menu select option').allTextContents()
  await settings.locator('.model-menu select').selectOption({ index: 1 })
  assert.equal(await settings.getByLabel('默认模型 ID', { exact: true }).inputValue(), ids[1])
  await btn('保存设置', settings).click()
  await settings.waitFor({ state: 'hidden' })
  await config()
  await btn('发起对话', settings).click()
  await p.locator('.direct-input textarea').waitFor()
  assert.equal(await p.getByLabel('执行器', { exact: true }).inputValue(), 'codex')
  assert.equal((await state()).settings.agents.codex.model, ids[1])
  console.log(
    'PASS · canceled installation, installed pinned Codex from npm, verified the isolated executable, read CLI models and opened direct chat',
  )
} finally {
  await app.close()
}
