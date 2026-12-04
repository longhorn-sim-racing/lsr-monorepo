import { getFeaturedVideoSettings } from "@/lib/email/settings"
import { PUBLIC_DATA, cachePublicQuery } from "@/server/cache/public-data"

/**
 * The home page video settings, cached (server/cache/public-data.ts). Admin → Hotlap and clips reads
 * getFeaturedVideoSettings directly, so the form always shows what's saved.
 */
export const getPublicFeaturedVideoSettings = cachePublicQuery("featured-video", getFeaturedVideoSettings, {
  tags: [PUBLIC_DATA.featuredVideo],
})
