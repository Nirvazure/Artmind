import { insertArtwork } from '../../utils/artworks-data'
import type { Artwork } from '../../utils/artworks-data'
import { getUserIdFromToken } from '../../utils/auth'
import { getSupabaseAdmin } from '../../utils/supabase-admin'
import { getImageDimensions } from '../../utils/image-dimensions'
import { prepareArtwork } from '../../utils/media-access'
import { mediaViewer } from '../../utils/media-viewer'
import { insertStyleCorrection } from '../../utils/style-corrections'
import { normalizeArtworkTitle } from '../../../utils/analysis-helpers'

export default defineEventHandler(async (event) => {
  const userId = await getUserIdFromToken(event)
  if (!userId) {
    throw createError({ statusCode: 401, message: '请先登录后再保存到画廊' })
  }

  const body = await readBody<{
    title: string
    style: string
    imageUrl: string
    isPublic?: boolean
    aiPainters?: string[]
    analysisResult?: import('../../utils/artworks-data').ArtworkAnalysisResult
  }>(event)

  if (
    !body ||
    typeof body.title !== 'string' ||
    typeof body.style !== 'string' ||
    typeof body.imageUrl !== 'string'
  ) {
    throw createError({
      statusCode: 400,
      message: 'Missing or invalid title, style, or imageUrl',
    })
  }

  const title = normalizeArtworkTitle(body.title)
  const style = body.style.trim()
  const rawImageUrl = body.imageUrl.trim()

  if (!style || !rawImageUrl) {
    throw createError({
      statusCode: 400,
      message: 'Missing style or imageUrl',
    })
  }

  if (body.isPublic !== undefined && typeof body.isPublic !== 'boolean') {
    throw createError({ statusCode: 400, message: 'Invalid visibility' })
  }
  const { id, imageUrl, bytes } = await prepareArtwork(rawImageUrl, mediaViewer(event, userId))
  const dims = await getImageDimensions(bytes)
  const newArtwork: Artwork = {
    id,
    userId,
    title,
    style,
    imageUrl,
    isPublic: body.isPublic ?? false,
    likes: [],
    comments: [],
    createdAt: new Date().toISOString(),
    ...(dims && { imageWidth: dims.width, imageHeight: dims.height }),
    ...(body.analysisResult && { analysisResult: body.analysisResult }),
  }
  const created = await insertArtwork(newArtwork)

  if (body.analysisResult) {
    const aiTopStyle = body.analysisResult.styles[0]?.name ?? style
    const userPainters = body.analysisResult.painters ?? []
    const aiPainters = body.aiPainters ?? userPainters
    try {
      await insertStyleCorrection({
        userId,
        artworkId: created.id,
        imageUrl,
        aiTopStyle,
        aiStyles: body.analysisResult.styles,
        userStyle: style,
        aiPainters,
        userPainters,
        rawLabels: body.analysisResult.rawLabels,
      })
    } catch {
      // correction 失败不影响保存
    }
  }

  try {
    const supabase = getSupabaseAdmin()
    await supabase.from('uploads').update({ saved: true }).eq('id', id).eq('user_id', userId)
  } catch {
    // uploads 标记失败不影响保存
  }

  return created
})
