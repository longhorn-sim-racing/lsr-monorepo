import { revalidatePath } from "next/cache";
import { ALL_PUBLIC_DATA, PUBLIC_DATA, expirePublicData, type PublicDataTag } from "@/server/cache/public-data";

/** The public pages admin changes refresh, for code that lists paths instead of refreshing them (see revalidatePaths) */
export const publicPaths = {
  drivers: "/drivers",
  driverProfile: (handle: string) => `/drivers/${handle}`,
  events: "/events",
  event: (slug: string) => `/events/${slug}`,
  series: "/lone-star-cup",
  news: "/news",
  newsPost: (slug: string) => `/news/${slug}`,
};

/**
 * The cached data (public-data.ts) a public page shows, so refreshing the page also expires its data.
 * Keyed by the page's first path segment; the home page shows a bit of everything.
 */
export function publicDataForPath(path: string): PublicDataTag[] {
  const pathname = path.split(/[?#]/)[0];
  if (pathname === "" || pathname === "/") return [...ALL_PUBLIC_DATA];
  switch (pathname.split("/")[1]) {
    case "events":
      return [PUBLIC_DATA.events];
    case "lone-star-cup":
      return [PUBLIC_DATA.events, PUBLIC_DATA.results, PUBLIC_DATA.seasons];
    case "drivers":
      return [PUBLIC_DATA.users, PUBLIC_DATA.results];
    case "news":
      return [PUBLIC_DATA.posts];
    case "gallery":
      return [PUBLIC_DATA.gallery];
    default:
      return [];
  }
}

/**
 * Refreshes each path and expires the cached data those pages show. The event, results and news services
 * return the paths a change touched (`revalidate` on their results) instead of refreshing them, because
 * revalidatePath only works inside a request (a server action or route handler) and the services also run
 * from scripts. The admin actions and Jack's proposal apply pass those paths here.
 */
export function revalidatePaths(paths: readonly string[]) {
  for (const path of paths) revalidatePath(path);
  expirePublicData(...paths.flatMap(publicDataForPath));
}

export function revalidateDriverList() {
  revalidatePaths([publicPaths.drivers]);
}

export function revalidateDriverProfile(handle: string) {
  revalidatePaths([publicPaths.driverProfile(handle)]);
}

export function revalidateEventList() {
  revalidatePaths([publicPaths.events]);
}

export function revalidateEventDetail(slug: string) {
  revalidatePaths([publicPaths.event(slug)]);
}

export function revalidateSeriesPages() {
  revalidatePaths([publicPaths.series]);
}

export function revalidateNewsList() {
  revalidatePaths([publicPaths.news]);
}

export function revalidateNewsPost(slug: string) {
  revalidatePaths([publicPaths.newsPost(slug)]);
}

/** The public pages new race results show on: drivers, the event's page, the events list and the series */
export function resultsIngestionPaths(opts: { eventSlug?: string | null }): string[] {
  return [
    publicPaths.drivers,
    ...(opts.eventSlug ? [publicPaths.event(opts.eventSlug)] : []),
    publicPaths.events,
    publicPaths.series,
  ];
}
