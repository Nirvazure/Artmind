import { randomUUID, createHash } from 'node:crypto'
import { getCookie, setCookie, type H3Event } from 'h3'
import { isMediaId } from '../../utils/private-media'

export interface MediaViewer {
  userId: string | null
  guestHash: string | null
}

const cookieName = 'artmind-upload-session'
export function mediaViewer(event: H3Event, userId: string | null, create = false): MediaViewer {
  let secret = getCookie(event, cookieName)
  if (!secret || !isMediaId(secret)) secret = undefined
  if (!userId && create) {
    secret ??= randomUUID()
    setCookie(event, cookieName, secret, {
      maxAge: 86400,
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api',
    })
  }
  return { userId, guestHash: secret ? createHash('sha256').update(secret).digest('hex') : null }
}
