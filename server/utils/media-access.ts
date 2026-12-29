import { randomUUID } from 'node:crypto'
import { createError } from 'h3'
import {
  PRIVATE_BUCKET,
  artworkIdFromUrl,
  artworkObjectKey,
  artworkImageUrl,
  uploadIdFromUrl,
  uploadObjectKey,
  uploadImageUrl,
} from '../../utils/private-media'
import { getSupabaseAdmin } from './supabase-admin'
import { saveFile, downloadPrivateImage, copyFromTempToArtworks } from './storage'
import type { MediaViewer } from './media-viewer'

function inaccessible(): never {
  throw createError({ statusCode: 404, message: '图片不存在、已过期或无权访问' })
}

export async function createTempUpload(
  viewer: MediaViewer,
  bytes: Buffer,
  filename = 'upload.jpg',
) {
  if (!viewer.userId && !viewer.guestHash) inaccessible()
  const id = randomUUID()
  const url = uploadImageUrl(id)
  const admin = getSupabaseAdmin()
  await saveFile(bytes, filename, id)
  const { error } = await admin.from('uploads').insert({
    id,
    user_id: viewer.userId,
    guest_hash: viewer.userId ? null : viewer.guestHash,
    temp_path: url,
    expires_at: new Date(Date.now() + 86400000).toISOString(),
  })
  if (error) {
    await admin.storage.from(PRIVATE_BUCKET).remove([uploadObjectKey(id)])
    throw error
  }
  return url
}

async function authorizeUpload(id: string, viewer: MediaViewer) {
  const { data, error } = await getSupabaseAdmin()
    .from('uploads')
    .select('user_id,guest_hash,temp_path,expires_at,saved')
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  if (
    !data ||
    data.saved ||
    data.temp_path !== uploadImageUrl(id) ||
    !(Date.parse(data.expires_at) > Date.now())
  )
    inaccessible()
  if (
    data.user_id
      ? data.user_id !== viewer.userId
      : !data.guest_hash || data.guest_hash !== viewer.guestHash
  )
    inaccessible()
  return data
}

// Only these two exact same-origin routes are media references. Never dereference a supplied URL.
export async function readMedia(url: string, viewer: MediaViewer) {
  const uploadId = uploadIdFromUrl(url)
  if (uploadId) {
    await authorizeUpload(uploadId, viewer)
    return downloadPrivateImage(uploadObjectKey(uploadId))
  }
  const id = artworkIdFromUrl(url)
  if (!id) inaccessible()
  const { data, error } = await getSupabaseAdmin()
    .from('artworks')
    .select('image_url,user_id,is_public,status')
    .eq('id', id)
    .maybeSingle()
  if (error) throw error
  if (!data || data.image_url !== url || !data.user_id) inaccessible()
  const published = data.is_public && data.status === 'published'
  if (!published && data.user_id !== viewer.userId) inaccessible()
  return downloadPrivateImage(artworkObjectKey(data.user_id, id))
}

export async function prepareArtwork(url: string, viewer: MediaViewer) {
  const id = uploadIdFromUrl(url)
  const owner = viewer.userId
  if (!id || !owner) inaccessible()
  const upload = await authorizeUpload(id, viewer)
  if (!upload.user_id) {
    // Atomically bind a pre-login upload. Only the claiming account can retry a failed save.
    const { data, error } = await getSupabaseAdmin()
      .from('uploads')
      .update({ user_id: owner, guest_hash: null })
      .eq('id', id)
      .is('user_id', null)
      .eq('guest_hash', upload.guest_hash!)
      .eq('saved', false)
      .gt('expires_at', new Date().toISOString())
      .select('id')
      .maybeSingle()
    if (error) throw error
    if (!data) inaccessible()
  }
  const bytes = await downloadPrivateImage(uploadObjectKey(id))
  await copyFromTempToArtworks(id, owner)
  return { id, imageUrl: artworkImageUrl(id), bytes }
}
