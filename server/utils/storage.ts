import { PRIVATE_BUCKET, uploadObjectKey, artworkObjectKey } from '../../utils/private-media'
import { compressImageToUnder1MB } from './image-compress'
import { getImageContentType } from './image-content-type'
import { getSupabaseAdmin } from './supabase-admin'

export async function saveFile(buffer: Buffer, filename: string, id: string) {
  const objectName = uploadObjectKey(id)
  const bufferToSave = await compressImageToUnder1MB(buffer, filename)
  const contentType = await getImageContentType(bufferToSave)
  const storage = getSupabaseAdmin().storage.from(PRIVATE_BUCKET)
  const { error } = await storage.upload(objectName, bufferToSave, {
    contentType,
    upsert: false,
    cacheControl: '0',
  })
  if (error) throw error
}

// Never redirect the caller to the signed URL. Even a previously public link must
// pass a fresh visibility check after the owner unpublishes the artwork.
export async function downloadPrivateImage(key: string) {
  const storage = getSupabaseAdmin().storage.from(PRIVATE_BUCKET)
  const { data, error } = await storage.createSignedUrl(key, 60)
  if (error) throw new Error('Image signing failed')
  try {
    const response = await fetch(data.signedUrl, {
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw new Error()
    return Buffer.from(await response.arrayBuffer())
  } catch {
    throw new Error('Image download failed')
  }
}

export async function copyFromTempToArtworks(id: string, ownerId: string) {
  const sourceKey = uploadObjectKey(id)
  const destinationKey = artworkObjectKey(ownerId, id)
  const storage = getSupabaseAdmin().storage.from(PRIVATE_BUCKET)
  const { error } = await storage.copy(sourceKey, destinationKey)
  if (!error) return
  const isLegacyDuplicate = error.status === 400 && /already exists|duplicate/i.test(error.message)
  if (
    error.status !== 409 &&
    !['409', 'Duplicate', 'ResourceAlreadyExists'].includes(error.statusCode ?? '') &&
    !isLegacyDuplicate
  ) {
    throw error
  }

  // A retry may follow a successful copy whose response never reached the caller.
  // Accept it only after comparing the source and destination bytes.
  const source = await storage.download(sourceKey)
  if (source.error) throw source.error
  const destination = await storage.download(destinationKey)
  if (destination.error) throw destination.error
  const sourceBytes = Buffer.from(await source.data.arrayBuffer())
  const destinationBytes = Buffer.from(await destination.data.arrayBuffer())
  if (!sourceBytes.equals(destinationBytes)) throw error
}
