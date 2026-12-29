import { getUserIdFromToken } from '../../../utils/auth'
import { serveMedia } from '../../../utils/serve-media'

export default defineEventHandler(async (event) =>
  serveMedia(event, 'uploads', await getUserIdFromToken(event)),
)
