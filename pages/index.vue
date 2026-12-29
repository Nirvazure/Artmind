<template>
  <AppBootSplash :caption="caption">
    <NuxtLink v-if="showGalleryLink" to="/gallery">前往画廊</NuxtLink>
  </AppBootSplash>
</template>

<script setup lang="ts">
import { randomArtworkId } from '~/utils/gallery-data'

definePageMeta({ layout: false })

const router = useRouter()
const db = useSupabaseClient()

const caption = ref('正在为你挑选一幅画…')
const showGalleryLink = ref(false)

onMounted(async () => {
  try {
    const id = await randomArtworkId(db)
    if (!id) {
      caption.value = '暂无作品，前往画廊看看'
      showGalleryLink.value = true
      return
    }
    await router.replace('/' + id)
  } catch {
    caption.value = '加载失败，请稍后重试'
    showGalleryLink.value = true
  }
})
</script>
