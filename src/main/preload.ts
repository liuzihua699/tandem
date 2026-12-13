import { contextBridge, ipcRenderer } from 'electron'
import type { Desktop } from '../shared/types.ts'

const api: Desktop = {
  async invoke(request) {
    const r = await ipcRenderer.invoke('tandem:call', request)
    if (!r.ok) throw Error(r.error)
    return r.value
  },
  listen(cb) {
    const listener = (_event: unknown, notice: Parameters<typeof cb>[0]) => cb(notice)
    ipcRenderer.on('tandem:notice', listener)
    return () => {
      ipcRenderer.removeListener('tandem:notice', listener)
    }
  },
}
contextBridge.exposeInMainWorld('tandem', api)
