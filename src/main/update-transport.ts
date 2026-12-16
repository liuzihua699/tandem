import { net } from 'electron'
import { Readable } from 'node:stream'
import type { Transport } from './update-feed.ts'

// Electron net.fetch cancels manual redirects without exposing the Location
// header. Surface each hop to the feed's allowlist using ClientRequest instead.
export const fetchRelease: Transport = (url, { signal, headers }) =>
  new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const request = net.request({ url, redirect: 'manual', credentials: 'omit' })
    const stop = () => {
      request.abort()
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', stop, { once: true })
    request.once('close', () => signal?.removeEventListener('abort', stop))
    request.on('error', reject)
    request.once('redirect', (status, _method, location) => {
      resolve(new Response(null, { status, headers: { location } }))
    })
    request.once('response', response => {
      if (!(response instanceof Readable)) {
        request.abort()
        reject(Error('无法读取 GitHub 响应。'))
        return
      }
      const size = response.headers['content-length']
      const status = response.statusCode
      if (status !== 200) {
        response.destroy()
        resolve(new Response(null, { status }))
        return
      }
      const body = Readable.toWeb(response) as ReadableStream<Uint8Array>
      signal?.addEventListener('abort', () => response.destroy(Error('aborted')), { once: true })
      resolve(new Response(body, { status, headers: size ? { 'content-length': String(size) } : {} }))
    })
    new Headers(headers).forEach((value, name) => request.setHeader(name, value))
    request.setHeader('Cache-Control', 'no-cache')
    request.end()
  })
