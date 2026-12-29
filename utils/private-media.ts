export const PRIVATE_BUCKET = 'Artmind-private'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function isMediaId(value: string): boolean {
  return uuid.test(value)
}

function checked(value: string) {
  if (!isMediaId(value)) throw new Error('Invalid media ID')
  return value
}

export function artworkObjectKey(ownerId: string, id: string) {
  return 'artworks/' + checked(ownerId) + '/' + checked(id)
}

export function uploadObjectKey(id: string) {
  return 'temp/' + checked(id)
}

export function artworkImageUrl(id: string) {
  return '/api/artworks/' + checked(id) + '/image'
}

export function uploadImageUrl(id: string) {
  return '/api/uploads/' + checked(id) + '/image'
}

export function uploadIdFromUrl(url: string): string | null {
  const id = url.split('/')[3]
  return id && isMediaId(id) && url === uploadImageUrl(id) ? id : null
}

export function artworkIdFromUrl(url: string): string | null {
  const id = url.split('/')[3]
  return id && isMediaId(id) && url === artworkImageUrl(id) ? id : null
}
