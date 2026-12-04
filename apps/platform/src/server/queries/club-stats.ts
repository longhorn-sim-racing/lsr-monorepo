import { EventStatus } from "@prisma/client"
import { prisma } from "@/server/db"
import { PUBLIC_DATA, cachePublicQuery } from "@/server/cache/public-data"
import { getPublicEvents } from "@/server/queries/schedule"

export type ClubStats = { members: number; eventsHosted: number }

const countActiveMembers = cachePublicQuery("active-member-count", () => prisma.user.count({ where: { status: "active" } }), {
  tags: [PUBLIC_DATA.users],
})

/** Member and past-event counts for the stats strips; null if the database can't be reached, so pages still render. */
export async function getClubStats(): Promise<ClubStats | null> {
  const now = new Date()
  try {
    const [members, events] = await Promise.all([countActiveMembers(), getPublicEvents(now)])
    // Counted here rather than cached, so an event counts as hosted the moment it starts
    const eventsHosted = events.filter(
      (event) => event.startsAtUtc < now && event.status !== EventStatus.CANCELLED && event.status !== EventStatus.POSTPONED,
    ).length
    return { members, eventsHosted }
  } catch (error) {
    console.error("[club-stats] Failed to load stats:", error)
    return null
  }
}
