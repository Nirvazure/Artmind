import assert from 'node:assert/strict'
import test from 'node:test'
import { createClient } from '@supabase/supabase-js'
import type { Database } from '../types/database.types'
import { galleryCounts, galleryPage, galleryPageSize, randomArtworkId } from '../utils/gallery-data'

function fixture(rows: unknown[][], count = 0) {
  const calls: { method: string; params: URLSearchParams; prefer: string | null }[] = []
  const db = createClient<Database>('https://local.invalid', 'test', {
    db: { schema: 'artmind' },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (url, init) => {
        const method = init?.method ?? 'GET'
        const prefer = new Headers(init?.headers).get('Prefer')
        calls.push({ method, params: new URL(String(url)).searchParams, prefer })
        const body = method === 'HEAD' ? null : JSON.stringify(rows.shift() ?? [])
        return new Response(body, {
          headers: { 'content-range': '*/' + count, 'content-type': 'application/json' },
        })
      },
    },
  })
  return { db, calls }
}

test('random artwork reads only a count and one public ID, excluding the current ID', async () => {
  const { db, calls } = fixture([[{ id: 'another' }]], 100)
  assert.equal(await randomArtworkId(db, 'current', () => 0.42), 'another')
  assert.deepEqual(
    calls.map((call) => call.method),
    ['HEAD', 'GET'],
  )
  for (const { params } of calls) {
    assert.equal(params.get('select'), 'id')
    assert.equal(params.get('id'), 'neq.current')
    assert.equal(params.get('status'), 'eq.published')
    assert.equal(params.get('is_public'), 'eq.true')
  }
  assert.equal(calls[1].params.get('offset'), '42')
  assert.equal(calls[1].params.get('limit'), '1')
})

test('empty gallery makes no row request', async () => {
  const { db, calls } = fixture([])
  assert.equal(await randomArtworkId(db), null)
  assert.equal(calls.length, 1)
})

test('gallery uses a stable two-column cursor, carries filters and limits likes to the viewer', async () => {
  const created_at = '2026-01-01T00:00:00+00:00'
  const rows = Array.from({ length: galleryPageSize + 1 }, (_, i) => ({
    id: String(99 - i),
    title: 'Painting',
    style: 'Modern',
    image_url: 'B.jpg',
    created_at,
    uploader: { display_name: 'Uploader', avatar_url: null },
    artwork_likes: [{ user_id: 'user' }],
  }))
  const { db, calls } = fixture([rows, rows.slice(galleryPageSize)], rows.length)
  const filter = { style: 'Modern' }
  const first = await galleryPage(db, filter, 'user')
  assert.equal(first.items.length, galleryPageSize)
  assert.equal(first.count, rows.length)
  assert.equal(first.items[0].uploader?.name, 'Uploader')
  assert.deepEqual(first.items[0].likes, ['user'])
  assert.deepEqual(first.next, { id: rows[galleryPageSize - 1].id, createdAt: created_at })
  const last = await galleryPage(db, filter, 'user', first.next)
  assert.equal(last.next, undefined)
  assert.deepEqual(
    [...first.items, ...last.items].map((i) => i.id),
    rows.map((r) => r.id),
  )
  for (const { params } of calls) {
    assert.equal(params.get('order'), 'created_at.desc,id.desc')
    assert.equal(params.get('limit'), String(galleryPageSize + 1))
    assert.equal(params.get('artwork_likes.user_id'), 'eq.user')
    assert.equal(params.get('style'), 'eq.Modern')
    assert.doesNotMatch(params.get('select')!, /\*|rawLabels|analysis_result,/)
  }
  assert.match(calls[1].params.getAll('or')[0], /created_at.lt.*created_at.eq.*id.lt.*76/)
  assert.doesNotMatch(calls[1].prefer ?? '', /count=exact/)
})

test('guest gallery fetches no likes and applies style before pagination', async () => {
  const { db, calls } = fixture([[]])
  await galleryPage(db, { style: 'Modern' })
  assert.doesNotMatch(calls[0].params.get('select')!, /artwork_likes/)
  assert.equal(calls[0].params.get('style'), 'eq.Modern')
})

test('personal and bookmarked galleries require login and constrain rows before pagination', async () => {
  const { db, calls } = fixture([[], []])
  await galleryPage(db, { personal: true })
  await galleryPage(db, { collected: true })
  assert.equal(calls.length, 0)
  await galleryPage(db, { personal: true }, 'me')
  assert.equal(calls[0].params.get('user_id'), 'eq.me')
  assert.equal(calls[0].params.has('is_public'), false)
  await galleryPage(db, { collected: true }, 'me')
  assert.match(calls[1].params.get('select')!, /artwork_likes!inner/)
  assert.equal(calls[1].params.get('artwork_likes.user_id'), 'eq.me')
  assert.equal(calls[1].params.get('is_public'), 'eq.true')
})
test('style rail reads only style metadata across response limits', async () => {
  const { db, calls } = fixture([[{ style: 'A' }, { style: 'B' }], [{ style: 'B' }]], 3)
  assert.deepEqual(await galleryCounts(db, {}), { A: 1, B: 2 })
  assert.equal(calls[0].params.get('select'), 'style')
  assert.equal(calls[1].params.get('offset'), '2')
})
