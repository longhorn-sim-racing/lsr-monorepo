import { cache } from 'react';
import { EventStatus } from '@prisma/client';
import {
  listAllEvents,
  listAllEventsForAdmin,
  getAllEventSeries as getAllEventSeriesFromRepo,
  getEventBySlug as getEventBySlugFromRepo,
  getEventById,
} from '@/server/repos/event.repo';
import { getPublicEvents } from '@/server/queries/schedule';

export const getAllEventsForAdmin = cache(async () => {
  return await listAllEventsForAdmin();
});

export const getEventForAdmin = cache(async (id: string) => {
  return await getEventById(id);
});

export const getAllEventSeries = cache(async () => {
  return await getAllEventSeriesFromRepo();
});

export const getEventBySlug = cache(async (slug: string) => {
  return await getEventBySlugFromRepo(slug);
});

/**
 * Public events running right now, for the live banner on every page. Read from the cached public
 * event list (server/cache/public-data.ts), with the time checked here, so the banner costs no query.
 */
export const getLiveEvents = cache(async () => {
  const now = new Date();
  return (await getPublicEvents(now)).filter(
    (event) => event.startsAtUtc <= now && event.endsAtUtc >= now && LIVE_STATUSES.includes(event.status),
  );
});

const LIVE_STATUSES: EventStatus[] = [EventStatus.PUBLISHED, EventStatus.IN_PROGRESS, EventStatus.SCHEDULED];

export const getNextEventForHomepage = cache(async () => {
  const allEvents = await listAllEvents();
  const now = new Date();

  const upcoming = allEvents.filter(e => new Date(e.endsAtUtc) >= now);

  // The first event in the sorted list is the featured one.
  // It's either live or the next upcoming.
  return upcoming.slice(0, 5);
});
