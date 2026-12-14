import { writeFile } from 'node:fs/promises'

// Use the contents of the hidden test window directly. Chromium screenshot viewport
// emulation can stall after a high-DPI resize when the native window has never been shown.
export async function captureHidden(app, path, rect) {
  const data = await app.evaluate(async ({ BrowserWindow }, region) => {
    const windows = BrowserWindow.getAllWindows()
    if (windows.length !== 1 || process.env.TANDEM_TEST_HIDDEN !== '1')
      throw Error('Expected one hidden test window')
    const [win] = windows
    const ensureHidden = () => {
      if (win.isVisible() || win.isFocused()) throw Error('Unexpected visible test window')
    }
    ensureHidden()
    // A background compositor can still hold the previous frame after the DOM has changed.
    // Request a fresh paint and let the renderer send it before reading the surface.
    const options = { stayHidden: true, stayAwake: false }
    win.webContents.invalidate()
    await win.webContents.capturePage({ x: 0, y: 0, width: 1, height: 1 }, options)
    await new Promise(resolve => setTimeout(resolve, 650))
    const image = await win.webContents.capturePage(region, options)
    ensureHidden()
    if (image.isEmpty()) throw Error('No rendered content in hidden window')
    if (region) return image.toPNG().toString('base64')
    const width = win.getContentBounds().width
    return image.resize({ width, quality: 'best' }).toPNG().toString('base64')
  }, rect)
  await writeFile(path, Buffer.from(data, 'base64'))
}

// Every launch returns to the workbench. Open the last demand explicitly.
export async function enterProject(page, id) {
  await page.locator('.workbench').waitFor()
  const current = await page.evaluate(async () => (await window.tandem.invoke({ cmd: 'boot' })).flow)
  const item = page.locator('[data-project="' + (id || current.id) + '"]')
  if (!(await item.count())) await page.locator('.rail-head button').filter({ hasText: '演练与草稿' }).click()
  await item.click()
  await page.locator('.project-tabs').waitFor()
}
