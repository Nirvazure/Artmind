import assert from 'node:assert/strict'
import test from 'node:test'
import { useAnalysisSession } from '../composables/useAnalysisSession'
import type { Artwork } from '../stores/artwork'

const a: Artwork = {
  id: 'A',
  title: 'Title A',
  imageUrl: 'A.jpg',
  style: 'Style A',
  userId: 'owner',
  isPublic: true,
  likes: [],
  comments: [],
  createdAt: '2026-01-01',
  analysisResult: { painters: ['Painter A'], styles: [] },
}

test('switching from A to B discards old metadata and ignores late results while keeping B for retries', () => {
  const state = useAnalysisSession()
  state.syncRouteArtwork(a)
  const stale = state.beginAnalysis()
  const file = new File(['b'], 'B.jpg')
  state.setLocalFile(file, 'blob:B')
  assert.equal(state.activeResult.value === null, true)
  assert.equal(state.resolveAnalysis(stale, a.analysisResult!), false)
  for (let attempt = 0; attempt < 2; attempt++) {
    const input = state.subject.value
    assert.ok(input?.type === 'local-file')
    assert.equal(input.file, file)
    assert.equal(
      state.resolveAnalysis(state.beginAnalysis(), {
        painters: ['Painter B'],
        styles: [],
        imageUrl: 'B.jpg',
      }),
      true,
    )
    assert.deepEqual(state.activeResult.value?.painters, ['Painter B'])
  }
})

test('saving replaces the local file with the persisted artwork', () => {
  const state = useAnalysisSession()
  state.setLocalFile(new File(['b'], 'B.jpg'), 'blob:B')
  state.commitSavedArtwork({ ...a, id: 'B', imageUrl: 'saved-B.jpg' })
  const current = state.subject.value
  assert.ok(current?.type === 'artwork')
  assert.equal(current.artwork.imageUrl, 'saved-B.jpg')
})
