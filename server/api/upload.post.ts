import { createTempUpload } from '../utils/media-access'
import { mediaViewer } from '../utils/media-viewer'
import { getUserIdFromToken } from '../utils/auth'

export default defineEventHandler(async (event) => {
  const formData = await readMultipartFormData(event)
  const file = formData?.find((f) => f.name === 'file')
  if (!file?.data) throw createError({ statusCode: 400, message: 'No file provided' })
  const viewer = mediaViewer(event, await getUserIdFromToken(event), true)
  const url = await createTempUpload(viewer, file.data, file.filename)
  return { url }
})
