import { revalidateTag, unstable_cache } from "next/cache";

/*
 * Cached public data.
 *
 * The site runs as one Node process about 40 ms from the database, with a pool of nine connections,
 * so a page that queries on every visit can only serve a few visits a second. The busy public pages
 * read the data every visitor sees (events, results, standings, posts, ...) through these caches
 * instead, and only the viewer's own data (their session, registrations, entitlements) stays live.
 *
 * Each cached loader is tagged with the kinds of data it reads. Code that changes that data expires
 * the tag (expirePublicData; the page helpers in revalidate-public.ts do it for the pages they
 * refresh), so the next visit reads fresh data. PUBLIC_DATA_REVALIDATE is the safety net for changes
 * made outside the app (scripts) and for any change that forgets to expire its tag.
 *
 * Rules for a cached loader (cachePublicQuery):
 * - Public data only, the same for every visitor: never anything about the viewer.
 * - Users only through publicUserSelect, and nothing a public page wouldn't show.
 * - Nothing that depends on the time. Scheduled publishing, "upcoming", "live" and the like are worked
 *   out after reading, so a cached copy doesn't go out of date just because time passed.
 * - Arguments are part of the cache key: slugs and numbers, never a Date.
 */

/** One tag per kind of data. A loader lists every kind it reads; a change expires the kinds it touched. */
export const PUBLIC_DATA = {
  /** Event, EventSeries, Venue */
  events: "public:events",
  /** Race sessions, participants and results, driver mappings, and the season standings (Entry) */
  results: "public:results",
  /** League and Season */
  seasons: "public:seasons",
  /** What public pages show of a user: name, handle, avatar, racing number, status, display roles, public badges */
  users: "public:users",
  /** Post and its tags */
  posts: "public:posts",
  /** GalleryAlbum and GalleryImage */
  gallery: "public:gallery",
  /** The home page video settings (SystemSetting homepage.*) */
  featuredVideo: "public:featured-video",
  /** InstagramPost */
  instagram: "public:instagram",
} as const;

export type PublicDataTag = (typeof PUBLIC_DATA)[keyof typeof PUBLIC_DATA];

export const ALL_PUBLIC_DATA: readonly PublicDataTag[] = Object.values(PUBLIC_DATA);

/** Seconds a cached copy is used before it's read again even if no change expired it */
export const PUBLIC_DATA_REVALIDATE = 300;

/** The errors Next throws when it's called outside a request (scripts, tests), where there is no cache */
function isOutsideNextRequest(error: unknown): boolean {
  return error instanceof Error && /incrementalCache missing|static generation store missing/.test(error.message);
}

/**
 * Expires cached public data, so the next visit reads it fresh. Call it next to revalidatePath after a
 * change, from a server action or route handler. Outside a Next request (scripts, the DB checks) there's
 * nothing here to expire; the running server's copy lapses within PUBLIC_DATA_REVALIDATE.
 */
export function expirePublicData(...tags: readonly PublicDataTag[]): void {
  for (const tag of new Set(tags)) {
    try {
      // { expire: 0 }: the next read waits for fresh data, rather than getting the old copy once more
      // while it refreshes ("max"), so an officer sees their change on the next load
      revalidateTag(tag, { expire: 0 });
    } catch (error) {
      if (!isOutsideNextRequest(error)) throw error;
    }
  }
}

const DATE_KEY = "__date";

/**
 * The cache stores results as JSON, which turns Dates into strings. This writes each Date as
 * { __date: iso } (and otherwise keeps exactly what JSON.stringify keeps), and fromCacheJson turns them
 * back into Dates, so a loader's result has the same types whether it came from the cache or not.
 */
export function toCacheJson(value: unknown): unknown {
  if (value instanceof Date) return { [DATE_KEY]: Number.isNaN(value.getTime()) ? null : value.toISOString() };
  if (value === null || value === undefined) return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") throw new TypeError("A BigInt can't be cached as JSON");
  if (typeof value === "function" || typeof value === "symbol") return undefined;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => toCacheJson(item) ?? null);
  const toJSON = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJSON === "function") return toCacheJson(toJSON.call(value));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const json = toCacheJson(item);
    if (json !== undefined) out[key] = json;
  }
  return out;
}

export function fromCacheJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fromCacheJson);
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value);
  if (entries.length === 1 && entries[0][0] === DATE_KEY) {
    const iso = entries[0][1];
    return new Date(typeof iso === "string" ? iso : Number.NaN);
  }
  return Object.fromEntries(entries.map(([key, item]) => [key, fromCacheJson(item)]));
}

/**
 * Part of every key. Next writes entries to .next/cache, which the self-hosted container keeps on a
 * volume across deploys, and its key doesn't include the build, while expiries (the tags) live only in
 * the server's memory. So each server process starts its own cache: a deploy or restart never reads an
 * entry an older build wrote (maybe in another shape), or one whose expiry was lost with the old process.
 * The cost is one cold read per loader after each start.
 */
const PROCESS_KEY = crypto.randomUUID();

type CacheKeyPart = string | number | boolean | null;

/**
 * A cached version of `load`, shared by every visitor and request until one of `tags` is expired or
 * `revalidate` seconds pass. `key` names the loader in the cache and must be unique: every loader made
 * here has the same wrapper function, so the key is all that tells them apart (a test checks).
 *
 * Errors aren't cached: a failed load throws, and the next call tries again. Outside a Next request
 * (scripts, tests) there's no cache, so it loads straight from the database.
 */
export function cachePublicQuery<Args extends CacheKeyPart[], Result>(
  key: string,
  load: (...args: Args) => Promise<Result>,
  options: { tags: readonly PublicDataTag[]; revalidate?: number },
): (...args: Args) => Promise<Result> {
  // Made on first use, so importing a module with cached loaders doesn't need Next's cache
  let cached: ((...args: Args) => Promise<unknown>) | undefined;
  return async (...args: Args): Promise<Result> => {
    cached ??= unstable_cache(async (...keyArgs: Args) => toCacheJson(await load(...keyArgs)), ["public-data", PROCESS_KEY, key], {
      tags: [...options.tags],
      revalidate: options.revalidate ?? PUBLIC_DATA_REVALIDATE,
    });
    let stored: unknown;
    try {
      stored = await cached(...args);
    } catch (error) {
      if (!isOutsideNextRequest(error)) throw error;
      return load(...args);
    }
    return fromCacheJson(stored) as Result;
  };
}
