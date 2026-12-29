import { existsSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { STORAGE_BUCKET, storageObjectKey } from '../../utils/storage-assets.ts'
import { PRIVATE_BUCKET, uploadIdFromUrl, uploadObjectKey } from '../../utils/private-media.ts'

export function storageAdmin() {
  if (existsSync('.env')) process.loadEnvFile('.env')
  const url = (process.env.SUPABASE_URL ?? process.env.NUXT_PUBLIC_SUPABASE_URL)?.trim()
  const key = process.env.SUPABASE_SECRET_KEY?.trim()
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY are required')
  return {
    url,
    client: createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      db: { schema: 'artmind' },
    }),
  }
}

export type AdminClient = ReturnType<typeof storageAdmin>['client']

export async function readRows(client: AdminClient, table: string, columns: string) {
  const rows: Array<Record<string, unknown>> = []
  for (;;) {
    const offset = rows.length
    const { data, error, count } = await client
      .from(table)
      .select(columns, { count: 'exact' })
      .order('id')
      .range(offset, offset + 999)
    if (error) throw new Error(`Cannot read artmind.${table}: ${error.message}`)
    rows.push(...(data as unknown as Array<Record<string, unknown>>))
    if (count === null || (!data.length && rows.length < count))
      throw new Error(`Incomplete read of artmind.${table}`)
    if (rows.length >= count) return rows
  }
}

/** Query strings and transformed URLs can be dependencies, never migration sources. */
export function referenceKey(value: string, url: string, bucket: string) {
  const plain = value.trim().split(/[?#]/, 1)[0]!
  if (bucket === PRIVATE_BUCKET) {
    const id = uploadIdFromUrl(plain)
    return id ? uploadObjectKey(id) : null
  }
  const normalized = plain.replace(
    /^((?:https?:\/\/[^/]+)?\/storage\/v1\/)(?:render\/image|object)\/(?:public|sign|authenticated)\//,
    '$1object/public/',
  )
  return storageObjectKey(
    normalized.startsWith('/storage/') ? new URL(url).origin + normalized : normalized,
    url,
  )
}

export async function protectedStorageKeys(
  client: AdminClient,
  url: string,
  bucket = STORAGE_BUCKET,
) {
  const keys = new Set<string>()
  for (const [table, column] of [
    ['artworks', 'image_url'],
    ['style_corrections', 'image_url'],
    ['profiles', 'avatar_url'],
    ['uploads', 'temp_path'],
  ] as const) {
    const rows = await readRows(
      client,
      table,
      `id,${column}` + (table === 'uploads' ? ',expires_at' : ''),
    )
    for (const row of rows) {
      // An expired upload and its analysis log are history, not permanent image references.
      if (table === 'uploads' && Date.parse(String(row.expires_at)) <= Date.now()) continue
      const value = row[column]
      const key = typeof value === 'string' ? referenceKey(value, url, bucket) : null
      if (key) keys.add(key)
    }
  }
  return keys
}

export async function listStorageObjects(client: AdminClient, bucket: string, prefix: string) {
  const objects: Array<{ key: string; createdAt: string | null }> = []
  for (let offset = 0; ;) {
    const { data, error } = await client.storage.from(bucket).list(prefix, {
      limit: 1000,
      offset,
      sortBy: { column: 'name', order: 'asc' },
    })
    if (error) throw new Error(`Cannot list ${bucket}/${prefix}: ${error.message}`)
    for (const object of data) {
      const key = `${prefix}/${object.name}`
      if (!object.id) objects.push(...(await listStorageObjects(client, bucket, key)))
      else objects.push({ key, createdAt: object.created_at ?? null })
    }
    if (!data.length) return objects
    offset += data.length
  }
}
