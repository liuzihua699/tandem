// Every launch returns to the workbench. Open the last demand explicitly.
export async function enterProject(page, id) {
  await page.locator('.workbench').waitFor()
  const current = await page.evaluate(async () => (await window.tandem.invoke({ cmd: 'boot' })).flow)
  const item = page.locator('[data-project="' + (id || current.id) + '"]')
  if (!(await item.count())) await page.locator('.rail-head button').filter({ hasText: '演练与草稿' }).click()
  await item.click()
  await page.locator('.project-tabs').waitFor()
}
