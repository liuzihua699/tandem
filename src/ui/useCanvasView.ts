import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { getNodesBounds, getViewportForBounds, useReactFlow } from '@xyflow/react'
import type { Node, OnMove, Viewport } from '@xyflow/react'
import { readCamera, rememberView, restoreView } from './view-memory'

// Each ReactFlowProvider is keyed by demand, stage and canvas mode.
export function useCanvasView(
  id: string,
  phase: number | 'all',
  mode: 'map' | 'nodes',
  nodes: Node[],
  layout: object,
  fan = false,
  preferred?: string,
) {
  const key = 'canvas/' + id + '/' + phase + '/' + mode
  const ref = useRef<HTMLDivElement>(null)
  const { setViewport } = useReactFlow()
  const [initial] = useState(() => {
    try {
      return readCamera(localStorage.getItem(key), mode === 'map' ? 1.7 : 1.8)
    } catch {
      return
    }
  })
  const saved = useRef(initial)
  const latest = useRef(nodes)
  const anchor = useRef(preferred)
  const showingAll = useRef(false)
  const pending = useRef<Viewport | undefined>(undefined)
  const automatic = useRef<Viewport | undefined>(undefined)
  useLayoutEffect(() => {
    latest.current = nodes
    anchor.current = preferred
  })
  const flush = useCallback(() => {
    if (!pending.current || !ref.current) return
    const { clientWidth: width, clientHeight: height } = ref.current
    const camera = rememberView(latest.current, { width, height }, pending.current)
    pending.current = undefined
    if (!camera) return
    saved.current = camera
    try {
      localStorage.setItem(key, JSON.stringify(camera))
    } catch {
      /* The current canvas still works with storage disabled. */
    }
  }, [key])
  // A wheel gesture can outlive the tab. Persist on unmount, too, before React clears its DOM ref.
  useLayoutEffect(() => {
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [flush])
  const onMove = useCallback<OnMove>((event, v) => {
    const a = automatic.current
    if (
      !event &&
      a &&
      Math.abs(a.x - v.x) < 0.01 &&
      Math.abs(a.y - v.y) < 0.01 &&
      Math.abs(a.zoom - v.zoom) < 0.0001
    )
      return
    automatic.current = undefined
    pending.current = v
  }, [])
  const place = useCallback(() => {
    if (!ref.current || !latest.current.length) return
    const { clientWidth: width, clientHeight: height } = ref.current
    if (!width || !height) return
    flush()
    const restored = restoreView(latest.current, { width, height }, saved.current)
    let target =
      restored ??
      getViewportForBounds(
        getNodesBounds(latest.current),
        width,
        height,
        0.1,
        1.12,
        mode === 'map' ? 0.15 : { top: '30px', bottom: '75px', x: fan ? '40px' : '28px' },
      )
    // Keep the initial work item legible on long task graphs. A saved view or
    // explicit fit always wins, including when the inspector changes width.
    if (!restored && !showingAll.current && target.zoom < 0.77 && anchor.current) {
      const first = latest.current.find(n => n.id === anchor.current)
      if (first) {
        const zoom = Math.min(1, Math.max(0.6, (width - 36) / (first.width || 320)))
        const bounds = getNodesBounds(latest.current)
        const keepInside = (focus: number, origin: number, length: number, size: number) => {
          if (length * zoom + 56 <= size) return (size - length * zoom) / 2 - origin * zoom
          return Math.min(
            28 - origin * zoom,
            Math.max(size - 28 - (origin + length) * zoom, size / 2 - focus * zoom),
          )
        }
        target = {
          x: keepInside(first.position.x + (first.width || 0) / 2, bounds.x, bounds.width, width),
          y: keepInside(first.position.y + (first.height || 0) / 2, bounds.y, bounds.height, height - 45),
          zoom,
        }
      }
    }
    automatic.current = target
    void setViewport(target)
  }, [setViewport, flush, mode, fan])
  useLayoutEffect(() => {
    if (!ref.current || !nodes.length) return
    place()
    const observer = new ResizeObserver(place)
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [place, layout, !!nodes.length])
  function reset() {
    saved.current = undefined
    pending.current = undefined
    try {
      localStorage.removeItem(key)
    } catch {
      /* ignore unavailable storage */
    }
  }
  return {
    ref,
    events: { defaultViewport: initial, onMove, onMoveEnd: flush },
    fit: () => {
      reset()
      showingAll.current = true
      place()
    },
    reset,
  }
}
