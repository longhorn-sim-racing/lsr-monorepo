import { EventStatus } from "@prisma/client"
import { prisma } from "@/server/db"
import { publicUserSelect } from "@/lib/public-user"
import { isEventPublic, listedEventWhere } from "@/lib/events"
import { getActiveTierKey } from "@/lib/status-indicators"
import { pickRacingNumberStyle, type RacingNumberStyle } from "@/lib/racing-number"
import { byName } from "@/app/drivers/names"
import { PUBLIC_DATA, cachePublicQuery } from "@/server/cache/public-data"
import { getPublicEvents, type PublicEventRow } from "@/server/queries/schedule"

const LSC_LEAGUE_SLUG = "lone-star-cup"
const PUBLIC_TIERS = ["ALUMNI", "PARTNER"]

/** One row of the public roster. Everything here ends up in the page's HTML, so public fields only. */
export type RosterDriver = RacingNumberStyle & {
  id: string
  handle: string
  displayName: string
  avatarUrl: string | null
  pending: boolean
  officerTitle: string | null
  /** Display roles only: admins show as "officer", so who has full access stays private */
  roles: string[]
  /** "ALUMNI" or "PARTNER", the only tiers with a public badge; null otherwise, so dues stay private */
  tierKey: string | null
  /** Raced (or entered) the Lone Star Cup */
  lsc: boolean
  points: number
  /** All-time position; null until the driver scores */
  rank: number | null
  seasons: number
  starts: number
  wins: number
  podiums: number
  bestFinish: number | null
  /** Lone Star Cup titles, e.g. ["S2"] */
  titles: string[]
}

/** "Lone Star Cup | Season 2" → "S2" */
function shortSeason(name: string) {
  const number = name.match(/\bSeason\s+(\d+)/i)?.[1]
  return number ? `S${number}` : name.split("|").pop()!.trim()
}

/**
 * What the roster is built from: every driver, their season entries, and the Lone Star Cup seasons.
 * Cached for every visitor (server/cache/public-data.ts), so it keeps only what the roster shows: display
 * roles (an admin is just "officer") and the public badge tiers, never dues. Titles and badges that
 * depend on the date are worked out when reading.
 */
const getRosterSource = cachePublicQuery(
  "roster-source",
  async () => {
    const [users, entries, lscSeasons] = await Promise.all([
      prisma.user.findMany({
        where: { status: { not: "deleted" } },
        select: {
          ...publicUserSelect,
          status: true,
          officerTitle: true,
          roles: { select: { role: { select: { key: true } } } },
          memberships: { select: { validTo: true, tier: { select: { key: true } } } },
        },
      }),
      prisma.entry.findMany({
        where: { userId: { not: null }, season: { visibility: "public" } },
        select: {
          userId: true,
          totalPoints: true,
          starts: true,
          wins: true,
          podiums: true,
          bestFinish: true,
          season: { select: { league: { select: { slug: true } } } },
        },
      }),
      prisma.season.findMany({
        // Same seasons as /lone-star-cup, so both pages agree on which one is current
        where: { visibility: "public", league: { slug: LSC_LEAGUE_SLUG }, seriesId: { not: null } },
        orderBy: [{ startAt: { sort: "desc", nulls: "last" } }, { year: "desc" }],
        select: {
          name: true,
          endAt: true,
          entries: {
            where: { totalPoints: { gt: 0 } },
            orderBy: [{ rank: { sort: "asc", nulls: "last" } }, { totalPoints: "desc" }],
            take: 1,
            select: { userId: true },
          },
        },
      }),
    ])
    return {
      users: users.map(({ roles: userRoles, memberships, ...user }) => {
        const keys = userRoles.map((r) => r.role.key)
        const roles = [
          ...(keys.includes("officer") || keys.includes("admin") ? ["officer"] : []),
          ...keys.filter((key) => key === "lsc_driver" || key === "collegiate_driver"),
        ]
        // Only tiers with a public badge: dues stay private, and a paid membership can't hide an Alumni badge
        return { ...user, roles, badgeMemberships: memberships.filter((m) => PUBLIC_TIERS.includes(m.tier.key)) }
      }),
      entries,
      lscSeasons,
    }
  },
  { tags: [PUBLIC_DATA.users, PUBLIC_DATA.results, PUBLIC_DATA.seasons] },
)

/** Every driver with all-time totals from their season entries, ranked by points. */
export async function getRosterDrivers(now: Date): Promise<RosterDriver[]> {
  const { users, entries, lscSeasons } = await getRosterSource()

  // A season's champion is its leader once the season is over: any season but the newest, or the
  // newest after its end date. A champion whose account is gone keeps the title (nobody inherits it)
  const titles = new Map<string, string[]>()
  lscSeasons.forEach((season, i) => {
    const over = i > 0 || (!!season.endAt && season.endAt < now)
    const championId = season.entries[0]?.userId
    if (over && championId) titles.set(championId, [...(titles.get(championId) ?? []), shortSeason(season.name)])
  })

  const totals = new Map<string, { points: number; seasons: number; starts: number; wins: number; podiums: number; bestFinish: number | null; lsc: boolean }>()
  for (const entry of entries) {
    const total = totals.get(entry.userId!) ?? { points: 0, seasons: 0, starts: 0, wins: 0, podiums: 0, bestFinish: null, lsc: false }
    total.points += entry.totalPoints
    total.starts += entry.starts
    total.wins += entry.wins
    total.podiums += entry.podiums
    if (entry.starts > 0) total.seasons += 1
    if (entry.bestFinish != null) total.bestFinish = Math.min(total.bestFinish ?? Infinity, entry.bestFinish)
    if (entry.season.league?.slug === LSC_LEAGUE_SLUG) total.lsc = true
    totals.set(entry.userId!, total)
  }

  const drivers = users.map((user) => {
    const total = totals.get(user.id)
    const roles = user.roles
    const tierKey = getActiveTierKey(user.badgeMemberships)
    return {
      id: user.id,
      handle: user.handle,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      ...pickRacingNumberStyle(user),
      pending: user.status === "pending_verification",
      officerTitle: user.officerTitle,
      roles,
      tierKey,
      lsc: !!total?.lsc || roles.includes("lsc_driver"),
      points: total?.points ?? 0,
      rank: null as number | null,
      seasons: total?.seasons ?? 0,
      starts: total?.starts ?? 0,
      wins: total?.wins ?? 0,
      podiums: total?.podiums ?? 0,
      bestFinish: total?.bestFinish ?? null,
      titles: titles.get(user.id) ?? [],
    }
  })

  // Points first; wins, then podiums, then name break ties
  drivers.sort(
    (a, b) =>
      b.points - a.points || b.wins - a.wins || b.podiums - a.podiums || byName(a.displayName, b.displayName),
  )
  let rank = 0
  for (const driver of drivers) {
    if (driver.points > 0) driver.rank = ++rank
  }
  return drivers
}

/** Races with results, newest first, each with its top three (cached; scheduled ones not yet published are dropped when reading) */
const getScoredEvents = cachePublicQuery(
  "scored-events",
  () =>
    prisma.event.findMany({
      where: {
        ...listedEventWhere(),
        ingestedSessions: { some: { sessionType: "RACE", results: { some: {} } } },
      },
      orderBy: { startsAtUtc: "desc" },
      select: {
        status: true,
        visibility: true,
        publishedAt: true,
        slug: true,
        title: true,
        startsAtUtc: true,
        timezone: true,
        heroImageUrl: true,
        series: { select: { title: true, slug: true } },
        ingestedSessions: {
          where: { sessionType: "RACE", results: { some: {} } },
          orderBy: { startedAt: "desc" },
          take: 1,
          select: {
            results: {
              orderBy: { position: "asc" },
              take: 3,
              select: {
                id: true,
                points: true,
                participant: { select: { displayName: true, user: { select: publicUserSelect } } },
              },
            },
          },
        },
      },
    }),
  { tags: [PUBLIC_DATA.events, PUBLIC_DATA.results, PUBLIC_DATA.users] },
)

/** The newest race with results, with its top three. */
async function getLatestResult(now: Date) {
  const latest = (await getScoredEvents()).find((event) => isEventPublic(event, now))
  if (!latest) return null
  const { slug, title, startsAtUtc, timezone, heroImageUrl, series, ingestedSessions } = latest
  return { slug, title, startsAtUtc, timezone, heroImageUrl, series, ingestedSessions }
}

/** The next Lone Star Cup round. */
function nextRaceOf(events: PublicEventRow[], now: Date) {
  const next = events.find(
    (event) =>
      event.status !== EventStatus.CANCELLED &&
      event.status !== EventStatus.POSTPONED &&
      event.startsAtUtc > now &&
      !!event.series?.slug.includes(LSC_LEAGUE_SLUG),
  )
  if (!next) return null
  const { slug, title, startsAtUtc, timezone, heroImageUrl, series } = next
  return { slug, title, startsAtUtc, timezone, heroImageUrl, series }
}

export async function getRoster() {
  const now = new Date()
  const [drivers, latestResult, events] = await Promise.all([getRosterDrivers(now), getLatestResult(now), getPublicEvents(now)])
  return {
    drivers,
    latestResult,
    nextRace: nextRaceOf(events, now),
    // Rounds with uploaded race results: the list keeps an event's newest race session that has results
    scoredRaces: events.filter((event) => event.ingestedSessions.length > 0).length,
  }
}

export type Roster = Awaited<ReturnType<typeof getRoster>>

/** The top of the all-time table (the homepage shows five) */
export async function getAllTimeLeaders(limit: number) {
  const drivers = await getRosterDrivers(new Date())
  return drivers.filter((driver) => driver.rank !== null).slice(0, limit)
}
