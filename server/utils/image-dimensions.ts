import sharp from 'sharp'

export async function getImageDimensions(buffer: Buffer) {
  const { width, height } = await sharp(buffer).metadata()
  return width && height ? { width, height } : null
}
