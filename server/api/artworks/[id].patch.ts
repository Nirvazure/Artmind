import { artworkImageUrl } from '../../../utils/private-media'
import { getArtworkById, updateArtwork } from '../../utils/artworks-data'
import { getUserIdFromToken } from '../../utils/auth'
import { insertStyleCorrection } from '../../utils/style-corrections'
import { normalizeArtworkTitle } from '../../../utils/analysis-helpers'

export default defineEventHandler(async (event) => {
  const userId = await getUserIdFromToken(event)
  if (!userId) {
    throw createError({ statusCode: 401, message: '请先登录' })
  }

  const id = getRouterParam(event, 'id')
  if (!id) {
    throw createError({ statusCode: 400, message: 'Missing id' })
  }

  const existing = await getArtworkById(id)
  if (!existing) {
    throw createError({ statusCode: 404, message: 'Artwork not found' })
  }
  if (existing.userId !== userId) {
    throw createError({ statusCode: 403, message: '无权修改此作品' })
  }

  const body = await readBody<{
    title?: string
    style?: string
    isPublic?: boolean
    aiPainters?: string[]
    analysisResult?: import('../../utils/artworks-data').ArtworkAnalysisResult
  }>(event)

  if (body?.title !== undefined && typeof body.title !== 'string') {
    throw createError({ statusCode: 400, message: 'Invalid title' })
  }
  if (body?.style !== undefined && typeof body.style !== 'string') {
    throw createError({ statusCode: 400, message: 'Invalid style' })
  }

  if (body?.isPublic !== undefined) {
    if (typeof body.isPublic !== 'boolean')
      throw createError({ statusCode: 400, message: 'Invalid visibility' })
    if (existing.imageUrl !== artworkImageUrl(id)) {
      throw createError({
        statusCode: 409,
        message: '作品原图尚未迁移到私有存储，暂不能切换公开状态',
      })
    }
  }

  const normalizedTitle = body?.title !== undefined ? normalizeArtworkTitle(body.title) : undefined
  const normalizedStyle = body?.style !== undefined ? body.style.trim() : undefined

  if (body?.style !== undefined && !normalizedStyle) {
    throw createError({ statusCode: 400, message: 'Style cannot be empty' })
  }

  const updated = await updateArtwork(id, {
    ...(normalizedTitle !== undefined && { title: normalizedTitle }),
    ...(normalizedStyle !== undefined && { style: normalizedStyle }),
    ...(body.isPublic !== undefined && { isPublic: body.isPublic }),
    ...(body.analysisResult !== undefined && { analysisResult: body.analysisResult }),
  })

  if (!updated) {
    throw createError({ statusCode: 404, message: 'Artwork not found' })
  }

  if (body.analysisResult) {
    const aiTopStyle = body.analysisResult.styles[0]?.name ?? updated.style
    const userPainters = body.analysisResult.painters ?? []
    const aiPainters = body.aiPainters ?? userPainters
    try {
      await insertStyleCorrection({
        userId,
        artworkId: id,
        imageUrl: updated.imageUrl,
        aiTopStyle,
        aiStyles: body.analysisResult.styles,
        userStyle: normalizedStyle ?? updated.style,
        aiPainters,
        userPainters,
        rawLabels: body.analysisResult.rawLabels,
      })
    } catch {
      // correction 失败不影响更新
    }
  }

  return updated
})
