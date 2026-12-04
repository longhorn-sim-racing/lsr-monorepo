import { prisma } from "@/server/db"
import { isEventPublic, listedEventWhere } from "@/lib/events"
import { publicUserSelect } from "@/lib/public-user"
import { getStandings } from "@/server/queries/standings"
import { getPublicEvents } from "@/server/queries/schedule"
import { seasonLabel, seasonTerm } from "@/lib/seasons"
import { PUBLIC_DATA, cachePublicQuery } from "@/server/cache/public-data"

const LEAGUE_SLUG = "lone-star-cup"

// The loaders below are cached for every visitor (server/cache/public-data.ts)

/** The league's id, for the entry checks on /lone-star-cup */
export const getLeagueBySlug = cachePublicQuery(
  "league-by-slug",
  (slug: string) => prisma.league.findUnique({ where: { slug }, select: { id: true } }),
  { tags: [PUBLIC_DATA.seasons] },
)

/** Public Lone Star Cup seasons with an event series, newest first: the newest is current, the rest are the archive */
export const getLoneStarCupSeasons = cachePublicQuery(
  "lone-star-cup-seasons",
  () =>
    prisma.season.findMany({
      where: { league: { slug: LEAGUE_SLUG }, visibility: "public", seriesId: { not: null } },
      include: { series: { select: { id: true, slug: true } } },
      orderBy: [{ startAt: { sort: "desc", nulls: "last" } }, { year: "desc" }],
    }),
  { tags: [PUBLIC_DATA.seasons, PUBLIC_DATA.events] },
)

const getListedSeriesWithPodiums = cachePublicQuery(
  "series-with-podiums",
  (slug: string) =>
    prisma.eventSeries.findUnique({
      where: { slug },
      include: {
        events: {
          where: listedEventWhere(),
          orderBy: { startsAtUtc: "asc" },
          include: {
            ingestedSessions: {
              where: { sessionType: "RACE" },
              take: 1, // the main race
              orderBy: { startedAt: "desc" },
              include: {
                results: {
                  orderBy: { position: "asc" },
                  take: 3,
                  include: { participant: { include: { user: { select: publicUserSelect } } } },
                },
              },
            },
          },
        },
      },
    }),
  { tags: [PUBLIC_DATA.events, PUBLIC_DATA.results, PUBLIC_DATA.users] },
)

/** A season's public rounds, each with its race's top three. */
export async function getSeriesWithPodiums(slug: string, now = new Date()) {
  const series = await getListedSeriesWithPodiums(slug)
  return series && { ...series, events: series.events.filter((event) => isEventPublic(event, now)) }
}

/**
 * The current Lone Star Cup season at a glance, for the homepage: how far through it is and
 * who leads. "Current" is the newest public season with an event series, as on /lone-star-cup.
 */
export async function getLoneStarCupSnapshot() {
  const now = new Date()
  const [seasons, events] = await Promise.all([getLoneStarCupSeasons(), getPublicEvents(now)])
  const season = seasons[0]
  if (!season?.series) return null

  const { id: seriesId, slug: seriesSlug } = season.series
  const rounds = events.filter((event) => event.seriesId === seriesId)
  const standings = await getStandings(seriesSlug)
  const nextIndex = rounds.findIndex((round) => round.endsAtUtc > now)

  return {
    label: seasonLabel(season.name),
    term: seasonTerm(season.startAt),
    /** Seasons that have run or are on the calendar, as the LSC page's archive counts them */
    seasons: seasons.filter((s) => events.some((event) => event.seriesId === s.seriesId)).length,
    rounds: rounds.length,
    completed: nextIndex === -1 ? rounds.length : nextIndex,
    leaders: standings.filter((entry) => entry.points > 0).slice(0, 3),
  }
}
