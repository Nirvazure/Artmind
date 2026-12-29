import { getImageContentType } from '../../server/utils/image-content-type.ts'
import { randomUUID } from 'node:crypto'
import { PRIVATE_BUCKET, artworkImageUrl, artworkObjectKey } from '../../utils/private-media.ts'
import { STORAGE_BUCKET, storageObjectKey } from '../../utils/storage-assets.ts'
import {
  listStorageObjects,
  protectedStorageKeys,
  readRows,
  type AdminClient,
} from './storage-admin.ts'
import { objectHash, verifyObjectBytes } from './storage-maintenance.ts'

type Mode = 'preview' | 'apply' | 'purge'
interface Entry {
  id: string
  owner: string
  source: string
  sha256: string
  bytes: number
}
export interface MigrationLog {
  version: 1
  project: string
  bucket: string
  entries: Entry[]
}

function legacyKey(value: string, project: string) {
  const key = storageObjectKey(value, project)
  return key && /^(artworks|temp)\//.test(key) ? key : null
}

export function migrationLog(project: string, json?: string): MigrationLog {
  if (json === undefined) return { version: 1, project, bucket: PRIVATE_BUCKET, entries: [] }
  const log = JSON.parse(json) as MigrationLog
  if (
    log.version !== 1 ||
    log.project !== project ||
    log.bucket !== PRIVATE_BUCKET ||
    !Array.isArray(log.entries)
  )
    throw Error('Migration log version/project/bucket mismatch')
  const ids = new Set<string>()
  for (const item of log.entries) {
    artworkObjectKey(item.owner, item.id)
    if (
      ids.has(item.id) ||
      !legacyKey(item.source, project) ||
      !Number.isSafeInteger(item.bytes) ||
      item.bytes <= 0 ||
      !/^[0-9a-f]{64}$/.test(item.sha256)
    )
      throw Error('Invalid migration log entry')
    ids.add(item.id)
  }
  return log
}

async function download(client: AdminClient, bucket: string, key: string) {
  // The SDK appends paths to a URL directly. Read the exact object even for '#' or '?'.
  const path = key.split('/').map(encodeURIComponent).join('/')
  const { data, error } = await client.storage
    .from(bucket)
    .download(path, { cacheNonce: randomUUID() }, { cache: 'no-store' })
  if (error) throw Error(`Download ${bucket}/${key}: ${error.message}`)
  return Buffer.from(await data.arrayBuffer())
}

function checkDigest(entry: Entry, bytes: Buffer) {
  if (bytes.length !== entry.bytes || objectHash(bytes) !== entry.sha256)
    throw Error('Object differs from migration log')
}

async function artworks(client: AdminClient) {
  const rows = await readRows(client, 'artworks', 'id,user_id,image_url,is_public,status')
  return rows.map((row) => ({
    id: String(row.id),
    owner: String(row.user_id),
    source: String(row.image_url),
    published: row.is_public === true && row.status === 'published',
  }))
}

export async function migratePrivate(
  client: AdminClient,
  log: MigrationLog,
  mode: Mode,
  checkpoint: () => Promise<void>,
) {
  const { project } = log
  const report = {
    mode,
    project,
    pending: [] as string[],
    migrated: [] as string[],
    verified: [] as string[],
    removable: [] as string[],
    removed: [] as string[],
    blocked: [] as string[],
    unrelated: [] as string[],
    sharedVisibility: [] as string[],
  }
  if (mode === 'purge' && !log.entries.length)
    throw Error('Purge requires a verified migration log')
  const { data: bucket, error } = await client.storage.getBucket(PRIVATE_BUCKET)
  if (error || bucket?.public !== false || bucket.id !== PRIVATE_BUCKET) {
    const reason = `${PRIVATE_BUCKET} missing, public or inaccessible`
    if (mode !== 'preview') throw Error(reason)
    report.blocked.push(reason)
  }
  const rows = await artworks(client)
  const byId = new Map(log.entries.map((entry) => [entry.id, entry]))
  const visibility = new Map<string, boolean>()
  for (const row of rows) {
    const key = legacyKey(byId.get(row.id)?.source ?? row.source, project)
    if (!key) continue
    if (visibility.has(key) && visibility.get(key) !== row.published)
      report.sharedVisibility.push(key)
    visibility.set(key, row.published)
  }
  const oldFiles = new Set<string>()
  for (const prefix of ['artworks', 'temp']) {
    for (const { key } of await listStorageObjects(client, STORAGE_BUCKET, prefix))
      oldFiles.add(key)
  }
  const verified = new Set<string>()
  const old = client.storage.from(STORAGE_BUCKET)
  const target = client.storage.from(PRIVATE_BUCKET)
  for (const { id, owner, source } of rows) {
    try {
      const stable = artworkImageUrl(id)
      const key = artworkObjectKey(owner, id)
      let entry = byId.get(id)
      if (entry && (entry.owner !== owner || (source !== entry.source && source !== stable)))
        throw Error('Owner or URL changed since checkpoint')
      if (source !== stable) {
        const sourceKey = legacyKey(source, project)
        if (!sourceKey) throw Error('External, transformed or unsupported URL; manual review')
        if (!oldFiles.has(sourceKey)) throw Error('Source missing')
        if (mode !== 'apply') {
          report.pending.push(id)
          continue
        }
        const bytes = await download(client, STORAGE_BUCKET, sourceKey)
        const contentType = await getImageContentType(bytes)
        if (entry) checkDigest(entry, bytes)
        // No overwrite. A previous run may have uploaded successfully before exiting.
        const { error: uploadError } = await target.upload(key, bytes, {
          contentType,
          upsert: false,
          cacheControl: '0',
        })
        if (
          uploadError &&
          uploadError.status !== 409 &&
          !['409', 'Duplicate', 'ResourceAlreadyExists'].includes(uploadError.statusCode ?? '') &&
          !(uploadError.status === 400 && /already exists|duplicate/i.test(uploadError.message))
        )
          throw uploadError
        const sha256 = verifyObjectBytes(bytes, await download(client, PRIVATE_BUCKET, key))
        if (!entry) {
          entry = { id, owner, source, sha256, bytes: bytes.length }
          log.entries.push(entry)
          byId.set(id, entry)
          // Save the old URL before the database stops carrying it.
          await checkpoint()
        }
        const { data, error } = await client
          .from('artworks')
          .update({ image_url: stable })
          .eq('id', id)
          .eq('user_id', owner)
          .eq('image_url', source)
          .select('id')
          .single()
        if (error || data?.id !== id)
          throw Error('Conditional artwork update failed; check concurrent writes')
        report.migrated.push(id)
      } else if (entry) {
        checkDigest(entry, await download(client, PRIVATE_BUCKET, key))
      }
      if (!entry) continue // Native private uploads have no public predecessor.
      if (mode === 'apply') {
        // Also retried if the previous run stopped just after updating the artwork.
        const { error } = await client
          .from('style_corrections')
          .update({ image_url: stable })
          .eq('artwork_id', id)
          .eq('image_url', entry.source)
        if (error) throw Error('Cannot update linked style corrections')
      }
      verified.add(id)
      report.verified.push(id)
    } catch (error) {
      report.blocked.push(`${id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // Re-read the authoritative rows, including shared keys, before planning removals.
  const current = new Map((await artworks(client)).map((row) => [row.id, row]))
  const candidates = new Map<string, Entry[]>()
  for (const entry of log.entries) {
    const key = legacyKey(entry.source, project)!
    const keys = key.startsWith('artworks/')
      ? [key, 'temp/' + key.slice('artworks/'.length)]
      : [key]
    for (const item of keys) {
      if (!candidates.has(item)) candidates.set(item, [])
      candidates.get(item)!.push(entry)
    }
    if (!current.has(entry.id)) report.blocked.push(`${entry.id}: Artwork missing`)
  }
  const protectedKeys = await protectedStorageKeys(client, project)
  for (const key of oldFiles) {
    const entries = candidates.get(key)
    if (!entries) {
      if (!protectedKeys.has(key)) report.unrelated.push(key)
      continue
    }
    try {
      if (protectedKeys.has(key))
        throw Error('Still referenced, including possible public references')
      for (const entry of entries) {
        const row = current.get(entry.id)
        if (
          !verified.has(entry.id) ||
          row?.owner !== entry.owner ||
          row.source !== artworkImageUrl(entry.id)
        )
          throw Error('Migration not verified for every source reference')
      }
      const bytes = await download(client, STORAGE_BUCKET, key)
      for (const entry of entries) checkDigest(entry, bytes)
      report.removable.push(key)
    } catch (error) {
      report.blocked.push(`${key}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (mode === 'purge') {
    // Require a write freeze. Cross-service reads and deletes cannot be made atomic.
    for (let offset = 0; offset < report.removable.length; offset += 100) {
      const batch = report.removable.slice(offset, offset + 100)
      const liveKeys = await protectedStorageKeys(client, project)
      if (batch.some((key) => liveKeys.has(key)))
        throw Error('References changed; stop writes and retry')
      const { data, error } = await old.remove(batch)
      if (error || !data || batch.some((key) => !data.some((item) => item.name === key)))
        throw Error('Deletion incomplete; rerun preview before retry')
      report.removed.push(...batch)
    }
  }
  return report
}
