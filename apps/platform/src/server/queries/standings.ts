import { cache } from 'react';
import { isEventPublic, listedEventWhere } from '@/lib/events';
import { getStandings as getStandingsFromRepo } from '@/server/repos/standings.repo';
import { prisma } from '@/server/db';
import { parseRoundTitle } from '@/lib/rounds';
import { PUBLIC_DATA, cachePublicQuery } from '@/server/cache/public-data';

// Cached for every visitor (server/cache/public-data.ts). Jack's standings tool reads the repo directly.
const getCachedStandings = cachePublicQuery('season-standings', (seriesSlug: string) => getStandingsFromRepo(seriesSlug), {
  // Entry totals, the drivers' profiles, and the season or series the slug names
  tags: [PUBLIC_DATA.results, PUBLIC_DATA.users, PUBLIC_DATA.seasons, PUBLIC_DATA.events],
});

export const getStandings = cache(async (seriesSlug: string) => {
  return await getCachedStandings(seriesSlug);
});

export type PointsProgression = {
  rounds: string[];
  drivers: {
    name: string;
    data: number[]; // cumulative points, one per round
  }[];
};

/** The season's rounds with their race results; scheduled rounds not yet published are left in for the reader to drop */
const getProgressionRounds = cachePublicQuery(
  'points-progression-rounds',
  async (seriesSlug: string) => {
    const season = await prisma.season.findUnique({ where: { slug: seriesSlug }, select: { seriesId: true, startAt: true, endAt: true } });
    if (!season?.seriesId) return null;

    return prisma.event.findMany({
      where: {
        ...listedEventWhere(),
        seriesId: season.seriesId,
        startsAtUtc: {
          gte: season.startAt || undefined,
          lte: season.endAt || undefined,
        },
      },
      orderBy: { startsAtUtc: 'asc' },
      select: {
        title: true,
        status: true,
        visibility: true,
        publishedAt: true,
        ingestedSessions: {
          where: { sessionType: 'RACE' },
          select: {
            results: {
              select: { points: true, participant: { select: { userId: true, displayName: true } } },
            },
          },
        },
      },
    });
  },
  { tags: [PUBLIC_DATA.events, PUBLIC_DATA.results, PUBLIC_DATA.seasons, PUBLIC_DATA.users] },
);

export const getPointsProgression = cache(async (seriesSlug: string): Promise<PointsProgression | null> => {
  const now = new Date();
  const listed = await getProgressionRounds(seriesSlug);
  if (!listed) return null;
  const events = listed.filter((event) => isEventPublic(event, now));

  if (events.length === 0) return null;
  // Rounds run so far: the chart stops at the last round with results instead of flatlining to the finale
  const lastRun = events.findLastIndex((event) => event.ingestedSessions.some((session) => session.results.length > 0));
  if (lastRun === -1) return null;
  events.splice(lastRun + 1);

  // Build per-driver, per-event points
  const driverTotals = new Map<string, { name: string; perRound: number[] }>();

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const roundPoints = new Map<string, number>();

    for (const session of event.ingestedSessions) {
      for (const result of session.results) {
        const userId = result.participant.userId;
        if (!userId) continue;
        roundPoints.set(userId, (roundPoints.get(userId) || 0) + (result.points || 0));

        if (!driverTotals.has(userId)) {
          driverTotals.set(userId, {
            name: result.participant.displayName,
            perRound: new Array(events.length).fill(0),
          });
        }
      }
    }

    for (const [userId, pts] of roundPoints) {
      const driver = driverTotals.get(userId)!;
      driver.perRound[i] = pts;
    }
  }

  // Compute cumulative and sort by total
  const drivers = Array.from(driverTotals.values())
    .map((d) => {
      let cumulative = 0;
      const data = d.perRound.map((pts) => {
        cumulative += pts;
        return cumulative;
      });
      return { name: d.name, data, total: cumulative };
    })
    .sort((a, b) => b.total - a.total)
    .slice(0, 8)
    .map(({ name, data }) => ({ name, data }));

  const rounds = events.map((e, i) => parseRoundTitle(e.title, i).short);

  return { rounds, drivers };
});
