// A deterministic renderer test with no system pickers, agent discovery or user profile.
import { _electron as electron } from 'playwright'
import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { resolve } from 'node:path'
import { captureHidden } from './desktop.mjs'

mkdirSync('.local', { recursive: true })
mkdirSync('artifacts', { recursive: true })
const env = {
  ...process.env,
  TANDEM_TEST_HIDDEN: '1',
  TANDEM_DATA_DIR: mkdtempSync(resolve('.local', 'pickers-')),
}
delete env.ELECTRON_RUN_AS_NODE
const exe = process.argv[2]
const app = await electron.launch({
  ...(exe ? { executablePath: resolve(exe), args: [] } : { args: ['.'] }),
  env,
  timeout: 45000,
})
try {
  const p = await app.firstWindow()
  p.setDefaultTimeout(15000)
  const errors = []
  p.on('pageerror', e => errors.push(e.message))
  const field = label => p.getByLabel(label, { exact: true })
  const agent = field('执行器')
  const shot = async name => {
    await p.waitForTimeout(640)
    await captureHidden(app, resolve('artifacts', name + '.png'))
  }
  const size = async (width, height) => {
    await app.evaluate(
      ({ BrowserWindow }, dims) => {
        const [w] = BrowserWindow.getAllWindows()
        if (w.isVisible() || w.isFocused()) throw Error('Expected a hidden test window')
        w.setSize(...dims)
      },
      [width, height],
    )
    await p.waitForTimeout(440)
  }
  await p.locator('.workbench').waitFor()
  await size(1440, 900)
  // Feed real UI components a predictable mix of Windows, WSL and missing tools.
  const snapshot = await p.evaluate(() => window.tandem.invoke({ cmd: 'boot' }))
  const hosts = {
    codex: 'native',
    claude: 'native',
    pi: null,
    dsh: 'wsl',
    gemini: null,
    opencode: 'wsl',
    qwen: null,
    copilot: null,
  }
  snapshot.probes = Object.fromEntries(
    Object.entries(hosts).map(([agent, host]) => [
      agent,
      { agent, ok: !!host, host: host || 'native', path: '', version: '' },
    ]),
  )
  const refresh = () =>
    app.evaluate(({ ipcMain, BrowserWindow }, data) => {
      if (process.env.TANDEM_TEST_HIDDEN !== '1') throw Error('Test profile required')
      ipcMain.removeHandler('tandem:call')
      ipcMain.handle('tandem:call', (_, q) =>
        q.cmd === 'boot'
          ? { ok: true, value: data }
          : q.cmd === 'window'
            ? { ok: true, value: false }
            : { ok: false, error: 'Unexpected command ' + q.cmd },
      )
      BrowserWindow.getAllWindows()[0].webContents.send('tandem:notice', { kind: 'refresh' })
    }, snapshot)
  await refresh()
  await p.locator('[title="新对话"]').first().click()
  await p.locator('.agent-select option .loc-wsl').first().waitFor({ state: 'attached' })
  assert.equal(await agent.evaluate(el => getComputedStyle(el).appearance), 'base-select')
  const choose = async locator => {
    assert.equal(await locator.evaluate(el => getComputedStyle(el).appearance), 'base-select')
    await locator.click()
    await p.locator('select:open').waitFor({ state: 'attached' })
  }
  const selectOption = async (select, value) => {
    const point = await select.evaluate((el, value) => {
      const option = Array.from(el.options).find(o => o.value === value)
      const rect = option.getBoundingClientRect()
      return { x: rect.x + rect.width * 0.45, y: rect.top + rect.height / 2 }
    }, value)
    await p.mouse.click(point.x, point.y)
    await p.locator('select:open').waitFor({ state: 'detached' })
    assert.equal(await select.inputValue(), value)
  }
  const checkMenu = async () => {
    const info = await agent.evaluate(el => {
      const rect = el.getBoundingClientRect()
      const rows = Array.from(el.options).map(o => o.getBoundingClientRect())
      return {
        labels: Array.from(el.options).map(o => o.getAttribute('aria-label')),
        marked: el.querySelectorAll('option:checked').length,
        aligned: rows.every(
          r => Math.abs(r.x - rect.left - 6) < 1.5 && Math.abs(r.right - rect.right + 6) < 1.5,
        ),
        onscreen: rows.every(
          r => r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.top >= 0,
        ),
        symbols: el.querySelectorAll('option .agent-symbol svg').length,
        trigger: el.querySelector('button')?.innerText,
        above: rows.at(-1).bottom < rect.top,
        below: rows[0].top > rect.bottom,
      }
    })
    assert.equal(info.symbols, 8)
    assert.equal(info.marked, 1)
    assert.ok(info.onscreen && info.aligned && (info.above || info.below), JSON.stringify(info))
    assert.match(info.trigger, /Codex\s*本机/)
    assert.deepEqual(info.labels.slice(0, 4), [
      'Codex · 本机',
      'Claude Code · 本机',
      'Pi · 未检测到',
      'DSH · WSL',
    ])
  }
  const detail = async name => {
    const rect = await agent.evaluate(el => {
      const panel = el.closest('.direct-options').getBoundingClientRect()
      const title = document.querySelector('.chat-intro h1').getBoundingClientRect()
      const last = el.options[el.options.length - 1].getBoundingClientRect()
      const y = Math.floor(Math.max(0, title.top - 7))
      return {
        x: Math.floor(panel.x - 22),
        y,
        width: Math.ceil(panel.width + 44),
        height: Math.ceil(Math.min(innerHeight, last.bottom + 31) - y),
      }
    })
    await captureHidden(app, resolve('artifacts', name + '.png'), rect)
  }
  await choose(agent)
  await checkMenu()
  await shot('70-agent-picker')
  await detail('76-agent-detail')
  await p.keyboard.press('Escape')
  assert.equal(await agent.inputValue(), 'codex')
  // A late probe must refresh the collapsed button without changing the selection.
  snapshot.probes.codex.host = 'wsl'
  await refresh()
  await agent.locator('button .loc-wsl').waitFor({ state: 'attached' })
  assert.equal(await agent.inputValue(), 'codex')
  snapshot.probes.codex.host = 'native'
  await refresh()
  await agent.locator('button .loc-native').waitFor({ state: 'attached' })
  await agent.focus()
  await p.keyboard.press('Space')
  await p.locator('select:open').waitFor({ state: 'attached' })
  await p.keyboard.press('ArrowDown')
  await p.keyboard.press('Enter')
  assert.equal(await agent.inputValue(), 'claude')
  await choose(agent)
  await selectOption(agent, 'dsh')
  assert.match(await agent.locator('button').innerText(), /DSH\s*WSL/)
  await choose(agent)
  await selectOption(agent, 'pi')
  await p.getByText('未检测到 Pi，下载与配置').waitFor()
  await choose(agent)
  await selectOption(agent, 'codex')
  const bot = field('选择 Bot')
  await choose(bot)
  await shot('71-bot-picker')
  await selectOption(bot, 'builtin-review')
  assert.match(await p.locator('.agent-toggle').innerText(), /CR · Codex/)
  await choose(bot)
  await selectOption(bot, '')
  const model = field('聊天模型列表')
  await choose(model)
  const modelRect = await field('聊天模型').boundingBox()
  const first = await model.evaluate(el => el.options[0].getBoundingClientRect().toJSON())
  assert.ok(Math.abs(first.left - modelRect.x - 6) < 2)
  await shot('72-model-picker')
  const next = await model.evaluate(el => el.options[1].value)
  await selectOption(model, next)
  assert.equal(await field('聊天模型').inputValue(), next)
  await field('聊天模型').fill('local/example')
  assert.equal(await field('聊天模型').inputValue(), 'local/example')
  await field('聊天模型').press('ArrowDown')
  await p.locator('select:open').waitFor({ state: 'attached' })
  assert.equal(await model.inputValue(), 'local/example')
  await selectOption(model, '')
  assert.equal(await field('聊天模型').inputValue(), '')
  await choose(field('运行环境'))
  await shot('73-environment-picker')
  await p.keyboard.press('Escape')
  await field('聊天模型').fill('')
  for (const [width, height] of [
    [1366, 768],
    [1280, 800],
    [1040, 655],
  ]) {
    await size(width, height)
    await choose(agent)
    await checkMenu()
    await selectOption(agent, 'copilot')
    await choose(agent)
    await selectOption(agent, 'codex')
  }
  // Reproduce the narrow, right-aligned control used in the role editor.
  await agent.evaluate(el => {
    el.parentElement.style.cssText = 'position:fixed;right:12px;top:380px;width:112px;z-index:1000'
  })
  await choose(agent)
  const narrow = await agent.evaluate(el => {
    const first = el.options[0].getBoundingClientRect()
    const field = el.getBoundingClientRect()
    const names = Array.from(el.querySelectorAll('option .agent-entry .ellipsis'))
    return {
      flipped: first.left < field.left && first.right <= field.right && first.left >= 0,
      clipped: names.filter(n => n.scrollWidth > n.clientWidth).map(n => n.innerText),
    }
  })
  assert.ok(narrow.flipped)
  assert.deepEqual(narrow.clipped, [])
  await selectOption(agent, 'copilot')
  await choose(agent)
  await selectOption(agent, 'codex')
  await agent.evaluate(el => el.parentElement.removeAttribute('style'))
  await size(1100, 680)
  await p.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await p.waitForTimeout(500)
  await choose(agent)
  await checkMenu()
  await shot('74-dark-picker')
  await detail('77-agent-detail-dark')
  await p.keyboard.press('Escape')
  await p.locator('[title="工作台设置"]').click()
  const dialogAgent = p.locator('.settings').getByLabel('执行器', { exact: true })
  await choose(dialogAgent)
  await shot('75-dialog-picker')
  await selectOption(dialogAgent, 'opencode')
  assert.match(await dialogAgent.locator('button').innerText(), /OpenCode\s*WSL/)
  assert.deepEqual(errors, [])
  console.log(
    'PASS · all eight agent symbols and statuses, keyboard, mouse, Bot assignment, model entry, aligned menus, compact dark theme',
  )
} finally {
  await app.close()
}
