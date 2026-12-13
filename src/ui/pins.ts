import { useSyncExternalStore } from 'react'
const storageKey = 'workbench.pins'
const eventName = 'tandem:pins-change'
const snapshot = () => localStorage.getItem(storageKey) || '[]'
function subscribe(cb: () => void) {
  window.addEventListener(eventName, cb)
  return () => window.removeEventListener(eventName, cb)
}
function list(value: string): string[] {
  try {
    const ids = JSON.parse(value)
    return Array.isArray(ids) ? ids.filter(i => typeof i === 'string') : []
  } catch {
    return []
  }
}
function save(ids: string[]) {
  localStorage.setItem(storageKey, JSON.stringify(ids))
  window.dispatchEvent(new Event(eventName))
}
export const usePins = () => list(useSyncExternalStore(subscribe, snapshot))
export const unpin = (id: string) => save(list(snapshot()).filter(v => v !== id))
export function pin(id: string) {
  const prev = list(snapshot())
  if (prev.includes(id)) unpin(id)
  else save([id, ...prev])
}
