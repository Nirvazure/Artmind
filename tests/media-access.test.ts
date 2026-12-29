import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createApp, createRouter, defineEventHandler, toWebHandler } from 'h3'
import sharp from 'sharp'
import { createTempUpload, prepareArtwork, readMedia } from '../server/utils/media-access'
import { mediaViewer } from '../server/utils/media-viewer'
import { serveMedia } from '../server/utils/serve-media'
import { artworkImageUrl, uploadImageUrl, uploadIdFromUrl } from '../utils/private-media'

const base = 'https://storage-test.supabase.co'
const id = '00000000-0000-4000-8000-000000000001'
const owner = { userId: '00000000-0000-4000-8000-000000000002', guestHash: null }
const other = { userId: '00000000-0000-4000-8000-000000000003', guestHash: null }
const guest = { userId: null, guestHash: 'guest' }
const url = artworkImageUrl(id)
const temp = uploadImageUrl(id)
const jpeg = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
  .jpeg()
  .toBuffer()
Object.assign(globalThis, {
  useRuntimeConfig: () => ({
    public: { supabase: { url: base } },
    supabaseSecretKey: 'sb_secret_test-storage',
  }),
})

function mockStorage(t: TestContext) {
  const state = {
    artwork: { image_url: url, user_id: owner.userId, is_public: false, status: 'published' },
    upload: {
      user_id: null as string | null,
      guest_hash: 'guest' as string | null,
      temp_path: temp,
      saved: false,
      expires_at: new Date(Date.now() + 60000).toISOString(),
    },
    signs: [] as string[],
    copies: 0,
    claim: true,
    failInsert: false,
    removed: [] as string[],
  }
  t.mock.method(
    globalThis,
    'fetch',
    async (input: Request | string | URL, init: RequestInit = {}) => {
      const { origin, pathname, searchParams } = new URL(String(input))
      assert.equal(origin, base)
      const body = () => JSON.parse(String(init.body))
      if (pathname === '/rest/v1/artworks') {
        assert.equal(searchParams.get('id'), 'eq.' + id)
        return Response.json([state.artwork])
      }
      if (pathname === '/rest/v1/uploads') {
        if (init.method === 'POST') {
          if (state.failInsert) return Response.json({ message: 'denied' }, { status: 403 })
          Object.assign(state.upload, body())
          return new Response(null, { status: 201 })
        }
        assert.equal(searchParams.get('id'), 'eq.' + uploadIdFromUrl(state.upload.temp_path))
        if (init.method === 'PATCH') {
          assert.equal(searchParams.get('guest_hash'), 'eq.' + state.upload.guest_hash)
          assert.equal(searchParams.get('user_id'), 'is.null')
          assert.equal(searchParams.get('saved'), 'eq.false')
          assert.match(searchParams.get('expires_at')!, /^gt\./)
          if (!state.claim) return Response.json([])
          Object.assign(state.upload, body())
        }
        return Response.json([state.upload])
      }
      if (pathname === '/storage/v1/object/copy') {
        state.copies++
        assert.equal(body().destinationKey, 'artworks/' + owner.userId + '/' + id)
        return Response.json({ Key: 'ok' })
      }
      if (init.method === 'DELETE') {
        assert.equal(pathname, '/storage/v1/object/Artmind-private')
        state.removed.push(...body().prefixes)
        return Response.json([])
      }
      if (pathname.startsWith('/storage/v1/object/Artmind-private/temp/'))
        return Response.json({ Key: pathname })
      if (
        init.method === 'POST' &&
        pathname.startsWith('/storage/v1/object/sign/Artmind-private/')
      ) {
        assert.equal(body().expiresIn, 60)
        state.signs.push(pathname)
        return Response.json({ signedURL: '/object/sign/Artmind-private/image?token=test' })
      }
      assert.equal(searchParams.get('token'), 'test')
      assert.equal(init.redirect, 'error')
      return new Response(new Uint8Array(jpeg))
    },
  )
  return state
}

test('one image URL checks publication on each request and never redirects or caches', async (t) => {
  const state = mockStorage(t)
  let userId: string | null = null
  const router = createRouter()
  router.get(
    '/api/artworks/:id/image',
    defineEventHandler((event) => serveMedia(event, 'artworks', userId)),
  )
  const handle = toWebHandler(createApp().use(router))
  const load = () => handle(new Request('https://app.test' + url))
  assert.equal((await load()).status, 404)
  userId = other.userId
  assert.equal((await load()).status, 404)
  assert.equal(state.signs.length, 0)
  userId = owner.userId
  const response = await load()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.equal(response.headers.get('content-type'), 'image/jpeg')
  assert.equal(response.headers.get('location'), null)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), jpeg)
  assert.ok(state.signs[0]?.endsWith('/artworks/' + owner.userId + '/' + id))
  state.artwork.is_public = true
  userId = null
  assert.equal((await load()).status, 200)
  userId = other.userId
  assert.equal((await load()).status, 200)
  state.artwork.is_public = false
  assert.equal((await load()).status, 404)
  userId = null
  assert.equal((await load()).status, 404)
  state.artwork.is_public = true
  state.artwork.status = 'pending'
  assert.equal((await load()).status, 404)
  assert.equal(state.signs.length, 3)
})

test('guest uploads use a browser cookie, storing only its hash', async (t) => {
  const state = mockStorage(t)
  const router = createRouter()
  router.post(
    '/upload',
    defineEventHandler(async (event) => ({
      url: await createTempUpload(mediaViewer(event, null, true), jpeg),
    })),
  )
  router.get(
    '/api/uploads/:id/image',
    defineEventHandler((event) => serveMedia(event, 'uploads', null)),
  )
  const handle = toWebHandler(createApp().use(router))
  const response = await handle(new Request('https://app.test/upload', { method: 'POST' }))
  const { url: ref } = await response.json()
  assert.ok(uploadIdFromUrl(ref))
  const cookie = response.headers.get('set-cookie')!
  assert.match(cookie, /HttpOnly/i)
  assert.ok(state.upload.guest_hash && !cookie.includes(state.upload.guest_hash))
  assert.equal((await handle(new Request('https://app.test' + ref))).status, 404)
  assert.equal(
    (
      await handle(
        new Request('https://app.test' + ref, { headers: { cookie: cookie.split(';')[0]! } }),
      )
    ).status,
    200,
  )
})

test('claiming after login binds the temporary image to one account before copying', async (t) => {
  const state = mockStorage(t)
  await assert.rejects(prepareArtwork(temp, guest), { statusCode: 404 })
  await assert.rejects(prepareArtwork(temp, other), { statusCode: 404 })
  assert.equal(state.signs.length, 0)
  const result = await prepareArtwork(temp, { ...owner, guestHash: guest.guestHash })
  assert.equal(result.imageUrl, url)
  assert.deepEqual(result.bytes, jpeg)
  assert.equal(state.upload.user_id, owner.userId)
  assert.equal(state.upload.guest_hash, null)
  assert.equal(state.copies, 1)
  await assert.rejects(readMedia(temp, guest), { statusCode: 404 })
  await assert.rejects(prepareArtwork(temp, other), { statusCode: 404 })
  assert.deepEqual(await readMedia(temp, owner), jpeg)
  state.upload.saved = true
  await assert.rejects(readMedia(temp, owner), { statusCode: 404 })
})

test('a lost guest claim, expired upload or untrusted URL cannot sign or copy an object', async (t) => {
  const state = mockStorage(t)
  state.claim = false
  await assert.rejects(prepareArtwork(temp, { ...owner, guestHash: guest.guestHash }), {
    statusCode: 404,
  })
  state.upload.expires_at = new Date(0).toISOString()
  await assert.rejects(readMedia(temp, guest), { statusCode: 404 })
  for (const ref of [
    'https://external.example' + url,
    temp + '?key=a',
    url + '/../image',
    '/api/uploads/../image',
  ]) {
    await assert.rejects(readMedia(ref, owner), { statusCode: 404 })
    await assert.rejects(prepareArtwork(ref, owner), { statusCode: 404 })
  }
  state.artwork.image_url = 'https://external.example/test.jpg'
  await assert.rejects(readMedia(url, owner), { statusCode: 404 })
  assert.equal(state.signs.length, 0)
  assert.equal(state.copies, 0)
})

test('failed metadata insert removes the unbound private upload', async (t) => {
  const state = mockStorage(t)
  state.failInsert = true
  await assert.rejects(createTempUpload(owner, jpeg))
  assert.equal(state.removed.length, 1)
  assert.match(state.removed[0]!, /^temp\/[a-f0-9-]{36}$/)
})
