import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const exe = resolve('release', 'Tandem-' + version + '-win32-x64', 'Tandem.exe')
for (const script of [
  'e2e-issues',
  'e2e-profiles',
  'e2e-mcp',
  'e2e-view',
  'e2e-deliveries',
  'e2e-resolution',
  'e2e-usage',
  'e2e-archive',
  'e2e-pickers',
  'e2e-workbench',
  'e2e-intake',
  'e2e-upgrade',
  'e2e',
  'e2e-design',
  'e2e-repo',
]) {
  console.log('Testing', script)
  execFileSync(process.execPath, [resolve('tools', script + '.mjs'), exe], {
    windowsHide: true,
    stdio: 'inherit',
  })
}
