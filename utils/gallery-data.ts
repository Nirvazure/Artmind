import { mapArtworkRow, type ArtworkRow } from '../composables/useArtworkMapper'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../types/database.types'

type Client = SupabaseClient<Database>
export const galleryPageSize = 24
export type GalleryCursor = { createdAt: string; id: string }
export type GalleryFilter = {
  style?: string | null
  personal?: boolean
  collected?: boolean
}

export async function randomArtworkId(db: Client, exclude?: string, random = Math.random) {
  function ids(head: boolean) {
    const query = db
      .from('artworks')
      .select('id', head ? { count: 'exact', head } : {})
      .eq('is_public', true)
      .eq('status', 'published')
    return exclude ? query.neq('id', exclude) : query
  }
  const { count, error } = await ids(true)
  if (error) throw error
  if (!count) return null
  const offset = Math.floor(random() * count)
  const result = await ids(false).order('id').range(offset, offset)
  if (result.error) throw result.error
  return result.data?.[0]?.id ?? null
}

function galleryQuery(
  db: Client,
  filter: GalleryFilter,
  viewerId: string | undefined,
  columns: string,
  count = false,
) {
  const join = filter.collected
    ? ',artwork_likes!inner(user_id)'
    : viewerId
      ? ',artwork_likes(user_id)'
      : ''
  const query = db.from('artworks').select(columns + join, count ? { count: 'exact' } : {})
  if (filter.personal && viewerId) query.eq('user_id', viewerId)
  else query.eq('is_public', true).eq('status', 'published')
  if (viewerId) query.eq('artwork_likes.user_id', viewerId)
  return query
}

export async function galleryPage(
  db: Client,
  filter: GalleryFilter,
  viewerId?: string,
  cursor?: GalleryCursor,
) {
  if ((filter.personal || filter.collected) && !viewerId)
    return { items: [], next: undefined, count: 0 }
  const query = galleryQuery(
    db,
    filter,
    viewerId,
    'id,user_id,title,style,image_url,image_width,image_height,created_at,is_public,uploader:profiles!artworks_user_id_fkey(display_name,avatar_url)',
    !cursor,
  )
  if (filter.style) query.eq('style', filter.style)
  if (cursor) {
    const date = JSON.stringify(cursor.createdAt)
    query.or(
      'created_at.lt.' +
        date +
        ',and(created_at.eq.' +
        date +
        ',id.lt.' +
        JSON.stringify(cursor.id) +
        ')',
    )
  }
  const { data, error, count } = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(galleryPageSize + 1)
    .overrideTypes<Omit<ArtworkRow, 'analysis_result'>[], { merge: false }>()
  if (error) throw error
  const items = data
    .slice(0, galleryPageSize)
    .map((row) => mapArtworkRow({ ...row, analysis_result: null }))
  const last = items.at(-1)
  const next =
    last && data.length > galleryPageSize ? { createdAt: last.createdAt, id: last.id } : undefined
  return { items, next, count }
}

// The style rail spans all pages. Keep its query separate from card data and selected style.
export async function galleryCounts(db: Client, filter: GalleryFilter, viewerId?: string) {
  const counts: Record<string, number> = {}
  if ((filter.personal || filter.collected) && !viewerId) return counts
  const batch = 1000
  for (let offset = 0; ;) {
    const { data, error, count } = await galleryQuery(
      db,
      filter,
      filter.personal || filter.collected ? viewerId : undefined,
      'style',
      true,
    )
      .order('id')
      .range(offset, offset + batch - 1)
      .overrideTypes<{ style: string }[], { merge: false }>()
    if (error) throw error
    for (const row of data) counts[row.style] = (counts[row.style] ?? 0) + 1
    offset += data.length
    if (!data.length || offset >= (count ?? 0)) return counts
  }
}
