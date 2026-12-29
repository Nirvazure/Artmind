import { createTempUpload, readMedia } from '../utils/media-access'
import { mediaViewer } from '../utils/media-viewer'
import { classify } from '../utils/classifier'
import { getTopPaintersByStyle } from '../utils/painter-mapping'
import { getUserIdFromToken } from '../utils/auth'
import { getSupabaseAdmin } from '../utils/supabase-admin'
import type { Json } from '~/types/database.types'

export interface ClassifyResult {
  styles: { name: string; confidence: number }[]
  painters: string[]
  imageUrl: string
  /** 开发时可检查：painting=keremberke */
  source?: 'painting'
  /** 模型原始输出 */
  rawLabels?: Array<{ label: string; score: number }>
}

export default defineEventHandler(async (event): Promise<ClassifyResult> => {
  try {
    if (process.env.NODE_ENV === 'development') {
      console.warn('[classify] API 被调用')
    }
    const contentType = getHeader(event, 'content-type') ?? ''
    let imageUrl: string
    let model: string | undefined
    let imageBuffer: Buffer
    const userId = await getUserIdFromToken(event)

    if (contentType.includes('application/json')) {
      const body = await readBody<{ imageUrl: string; model?: string }>(event)
      if (typeof body?.imageUrl !== 'string' || !body.imageUrl) {
        throw createError({ statusCode: 400, message: 'No imageUrl provided' })
      }
      imageUrl = body.imageUrl
      model = body.model
      imageBuffer = await readMedia(imageUrl, mediaViewer(event, userId))
    } else {
      const formData = await readMultipartFormData(event)
      const image = formData?.find((f) => f.name === 'image')
      const modelField = formData?.find((f) => f.name === 'model')
      if (!image?.data) {
        throw createError({ statusCode: 400, message: 'No image provided' })
      }
      imageBuffer = Buffer.isBuffer(image.data) ? image.data : Buffer.from(image.data)
      try {
        imageUrl = await createTempUpload(
          mediaViewer(event, userId, true),
          imageBuffer,
          image.filename,
        )
      } catch {
        throw createError({
          statusCode: 503,
          message: '图片上传失败，请稍后重试',
        })
      }
      model = modelField?.data?.toString()
    }

    // multipart：用已有 buffer 直接推理，避免额外下载 Storage 中的图片。
    const result = await classify(imageBuffer, model)
    const painters = await getTopPaintersByStyle(result.topStyle, 3)
    if (process.env.NODE_ENV === 'development') {
      console.warn('[classify] 完成, source:', result.source, 'imageUrl:', imageUrl.slice(0, 50))
    }
    const classifyResult = {
      styles: result.styles,
      painters,
      imageUrl,
      source: result.source,
      rawLabels: result.rawLabels,
    }

    if (userId) {
      try {
        const supabase = getSupabaseAdmin()
        await supabase.from('analysis_logs').insert({
          user_id: userId,
          image_url: imageUrl,
          analysis_result: {
            styles: result.styles,
            painters,
            rawLabels: result.rawLabels,
          } as unknown as Json,
        })
      } catch {
        // analysis_logs 失败不影响分类结果
      }
    }

    return classifyResult
  } catch (e) {
    const err = e as Error & { statusCode?: number }
    if (err?.statusCode && err.statusCode >= 400) {
      throw e
    }
    console.error('[classify]', err)
    throw createError({
      statusCode: 503,
      message: '分类服务异常，请查看服务端日志或检查 PAINTING_INFERENCE_URL 配置',
    })
  }
})
