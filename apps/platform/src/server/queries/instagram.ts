import { prisma } from "@/server/db"
import { PUBLIC_DATA, cachePublicQuery } from "@/server/cache/public-data"

const getCachedInstagramFeed = cachePublicQuery(
  "instagram-feed",
  (limit: number) =>
    prisma.instagramPost.findMany({
      where: { hidden: false, publicId: { not: null } },
      orderBy: { postedAt: "desc" },
      take: limit,
    }),
  { tags: [PUBLIC_DATA.instagram] },
)

/** Instagram posts for public pages: newest first, skipping hidden ones and any whose image didn't copy. Cached (server/cache/public-data.ts). */
export async function getInstagramFeed(limit = 8) {
  return getCachedInstagramFeed(limit)
}

/** Recent posts for the admin page, hidden ones included. */
export async function getInstagramPostsForAdmin(limit = 48) {
  return prisma.instagramPost.findMany({ orderBy: { postedAt: "desc" }, take: limit })
}
