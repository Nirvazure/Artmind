import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { migratePrivate, migrationLog } from '../scripts/lib/private-migration'
import { protectedStorageKeys, type AdminClient } from '../scripts/lib/storage-admin'
import { STORAGE_BUCKET, storagePublicUrl } from '../utils/storage-assets'
import {
  PRIVATE_BUCKET,
  artworkImageUrl,
  artworkObjectKey,
  uploadImageUrl,
  uploadObjectKey,
} from '../utils/private-media'

const project = 'https://storage-test.example'
const id = 'aaaa0000-0000-0000-0000-000000000000'
const otherId = 'bbbb0000-0000-0000-0000-000000000000'
const owner = 'cccc0000-0000-0000-0000-000000000000'
const original = 'artworks/a.jpg'
const temp = 'temp/a.jpg'
const source = storagePublicUrl(project, original)
const target = artworkObjectKey(owner, id)
const stable = artworkImageUrl(id)

// In-memory PostgREST and Storage subset. No environment variables or network.
async function fixture() {
  const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } })
    .png()
    .toBuffer()
  const old = new Map([
    [original, bytes],
    [temp, bytes],
    ['painters/test.webp', bytes],
    ['temp/unmatched.jpg', bytes],
  ])
  const next = new Map<string, Buffer>()
  const row = { id, user_id: owner, image_url: source, is_public: false, status: 'published' }
  const correction = { id: otherId, artwork_id: id, image_url: source }
  type Row = Record<string, unknown>
  const tables: Record<string, Row[]> = {
    artworks: [row],
    style_corrections: [correction],
    profiles: [],
    uploads: [],
  }
  const bucket = { id: PRIVATE_BUCKET, public: false }
  const client = {
    from(name: string) {
      const rows = tables[name]!
      const filters: Array<[string, unknown]> = []
      let update: Row
      const write = () => {
        const matches = rows.filter((item) => filters.every(([k, v]) => item[k] === v))
        for (const item of matches) Object.assign(item, update)
        return { data: matches[0], error: null }
      }
      return {
        select() {
          return this
        },
        order() {
          return this
        },
        range(start: number) {
          return {
            data: structuredClone(rows.slice(start, start + 1)),
            count: rows.length,
            error: null,
          }
        },
        update(values: Row) {
          update = values
          return this
        },
        eq(key: string, value: unknown) {
          filters.push([key, value])
          return this
        },
        single() {
          return write()
        },
        then(resolve: (result: ReturnType<typeof write>) => void) {
          resolve(write())
        },
      }
    },
    storage: {
      getBucket: () => ({ data: bucket }),
      from(name: string) {
        const files = name === STORAGE_BUCKET ? old : next
        return {
          list(prefix: string, { offset }: { offset: number }) {
            const data = [...files.keys()]
              .filter((key) => key.startsWith(prefix + '/'))
              .slice(offset, offset + 1)
              .map((key) => ({ id: key, name: key.slice(prefix.length + 1) }))
            return { data }
          },
          download(key: string) {
            assert.doesNotMatch(key, /[?#]/)
            const buffer = files.get(decodeURIComponent(key))
            return buffer
              ? { data: new Blob([new Uint8Array(buffer)]) }
              : { error: Error('missing') }
          },
          upload(key: string, data: Buffer, options: { upsert: boolean; contentType: string }) {
            assert.equal(name, PRIVATE_BUCKET)
            assert.equal(options.upsert, false)
            assert.equal(options.contentType, 'image/png')
            if (files.has(key)) return { error: { status: 409 } }
            files.set(key, data)
            return {}
          },
          remove(keys: string[]) {
            assert.equal(name, STORAGE_BUCKET)
            return { data: keys.filter((key) => files.delete(key)).map((name) => ({ name })) }
          },
        }
      },
    },
  } as unknown as AdminClient
  const log = migrationLog(project)
  const run = (mode: 'preview' | 'apply' | 'purge', checkpoint = async () => {}) =>
    migratePrivate(client, log, mode, checkpoint)
  return { old, next, row, correction, bucket, tables, client, log, run }
}

test('dry run is read-only, apply checkpoints before switching, only purge removes verified pairs', async () => {
  const { old, next, row, correction, log, run } = await fixture()
  assert.deepEqual((await run('preview')).pending, [id])
  assert.equal(next.size, 0)
  assert.equal(log.entries.length, 0)
  await assert.rejects(run('purge'), /requires/)
  let snapshot = ''
  const applied = await run('apply', async () => {
    assert.equal(row.image_url, source)
    snapshot = JSON.stringify(log)
  })
  assert.deepEqual(applied.blocked, [])
  assert.deepEqual(migrationLog(project, snapshot), log)
  assert.throws(() => migrationLog('https://other.example', snapshot), /mismatch/)
  assert.equal(row.image_url, stable)
  assert.equal(correction.image_url, stable)
  assert.deepEqual(next.get(target), old.get(original))
  assert.deepEqual((await run('preview')).removable, [original, temp])
  assert.deepEqual((await run('purge')).removed, [original, temp])
  assert.deepEqual([...old.keys()], ['painters/test.webp', 'temp/unmatched.jpg'])
  assert.deepEqual((await run('purge')).removed, [])
})

test('direct old temp references are migrated with exact object paths and active uploads prevent purge', async () => {
  const { row, old, tables, run } = await fixture()
  const key = 'temp/图 #1.jpg'
  old.set(key, old.get(original)!)
  row.image_url = storagePublicUrl(project, key)
  tables.uploads!.push({ id, temp_path: row.image_url, expires_at: '2999-01-01' })
  assert.deepEqual((await run('apply')).migrated, [id])
  assert.deepEqual((await run('purge')).removed, [])
  tables.uploads![0]!.expires_at = '2000-01-01'
  assert.deepEqual((await run('purge')).removed, [key])
  assert.ok(old.has(original))
})

test('a failed checkpoint never switches the working URL', async () => {
  const { row, run } = await fixture()
  const report = await run('apply', async () => {
    throw Error('disk full')
  })
  assert.match(report.blocked[0]!, /disk full/)
  assert.equal(row.image_url, source)
})

test('conditional update rejects changed ownership, then can resume without overwriting bytes', async () => {
  const { row, log, client, run } = await fixture()
  const failed = await run('apply', async () => {
    row.user_id = otherId
  })
  assert.match(failed.blocked[0]!, /Conditional/)
  assert.equal(row.image_url, source)
  row.user_id = owner
  const restored = migrationLog(project, JSON.stringify(log))
  const done = await migratePrivate(client, restored, 'apply', async () => {
    assert.fail('existing checkpoint')
  })
  assert.deepEqual(done.migrated, [id])
  assert.equal(row.image_url, stable)
})

test('a public target, altered target or unverifiable source never replaces the artwork', async () => {
  const { next, row, bucket, run } = await fixture()
  bucket.public = true
  await assert.rejects(run('apply'), /public/)
  bucket.public = false
  next.set(target, Buffer.from('wrong'))
  assert.match((await run('apply')).blocked[0]!, /mismatch/)
  assert.equal(row.image_url, source)
  for (const value of [
    source + '?transform=1',
    storagePublicUrl(project, 'painters/test.webp'),
    'https://other.example/a.jpg',
  ]) {
    row.image_url = value
    assert.match((await run('apply')).blocked[0]!, /manual review/)
    assert.equal(row.image_url, value)
  }
})

test('purge checks live private bytes, public references and paired temp bytes independently', async () => {
  const { old, next, tables, run } = await fixture()
  await run('apply')
  const bytes = next.get(target)!
  next.set(target, Buffer.from('corrupt'))
  assert.deepEqual((await run('purge')).removed, [])
  next.set(target, bytes)
  tables.profiles!.push({
    id,
    avatar_url: source.replace('/object/public/', '/render/image/public/') + '?width=64',
  })
  old.set(temp, Buffer.from('not the paired image'))
  const result = await run('purge')
  assert.deepEqual(result.removed, [])
  assert.match(result.blocked.join(' '), /Still referenced/)
  assert.match(result.blocked.join(' '), /differs/)
})

test('both private and published rows receive independent copies of shared assets', async () => {
  const { tables, row, next, run } = await fixture()
  tables.artworks!.push({ ...row, id: otherId, is_public: true })
  const result = await run('apply')
  assert.deepEqual(result.sharedVisibility, [original])
  assert.deepEqual(result.migrated, [id, otherId])
  assert.equal(next.size, 2)
  assert.deepEqual((await run('purge')).removed, [original, temp])
})

test('private cleanup isolates buckets, protects active uploads and ignores expired history', async () => {
  const { client, tables } = await fixture()
  tables.uploads!.push(
    { id, temp_path: uploadImageUrl(id), expires_at: '2000-01-01' },
    { id: otherId, temp_path: uploadImageUrl(otherId), expires_at: '2999-01-01' },
  )
  assert.deepEqual(
    await protectedStorageKeys(client, project, PRIVATE_BUCKET),
    new Set([uploadObjectKey(otherId)]),
  )
  assert.deepEqual(await protectedStorageKeys(client, project), new Set([original]))
  tables.style_corrections!.push({ id, image_url: uploadImageUrl(id) })
  assert.equal(
    (await protectedStorageKeys(client, project, PRIVATE_BUCKET)).has(uploadObjectKey(id)),
    true,
  )
})
