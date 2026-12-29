import { getRouterParam, setResponseHeaders, type H3Event } from 'h3'
import { mediaViewer } from './media-viewer'
import { readMedia } from './media-access'
import { getImageContentType } from './image-content-type'

export async function serveMedia(
  event: H3Event,
  kind: 'artworks' | 'uploads',
  userId: string | null,
) {
  setResponseHeaders(event, {
    'Cache-Control': 'private, no-store',
    Vary: 'Cookie, Authorization',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
  const id = getRouterParam(event, 'id')
  const viewer = mediaViewer(event, userId)
  const bytes = await readMedia('/api/' + kind + '/' + id + '/image', viewer)
  setResponseHeaders(event, { 'Content-Type': await getImageContentType(bytes) })
  return bytes
}
