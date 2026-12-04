import { EventStatus, Visibility, type Prisma } from "@prisma/client";

export function getEffectiveEventStatus(event: {
  status: EventStatus;
  startsAtUtc: Date;
  endsAtUtc: Date;
  publishedAt?: Date | null;
}): EventStatus {
  const { status, startsAtUtc, endsAtUtc, publishedAt } = event;
  const now = new Date();

  // 1. Handle overrides / static states
  if (status === EventStatus.DRAFT) return EventStatus.DRAFT;
  if (status === EventStatus.CANCELLED) return EventStatus.CANCELLED;
  if (status === EventStatus.POSTPONED) return EventStatus.POSTPONED;

  // 2. Handle "Scheduled to Publish"
  // If status is SCHEDULED, it is effectively DRAFT (hidden) unless publishedAt has passed.
  if (status === EventStatus.SCHEDULED) {
    if (publishedAt && now >= publishedAt) {
      // It has auto-published! Fall through to PUBLISHED logic.
    } else {
      return EventStatus.SCHEDULED; // Still hidden/pending
    }
  }

  // 3. Handle PUBLISHED (or auto-published SCHEDULED)
  // This state derives "Live" or "Completed" based on event timing.
  if (status === EventStatus.PUBLISHED || (status === EventStatus.SCHEDULED && publishedAt && now >= publishedAt)) {
    if (now > endsAtUtc) {
      return EventStatus.COMPLETED;
    }
    if (now >= startsAtUtc && now <= endsAtUtc) {
      return EventStatus.IN_PROGRESS;
    }
    return EventStatus.PUBLISHED; // Upcoming
  }

  // Fallback for explicit legacy states if they exist in DB
  return status;
}

// "Public" = visible to everyone: not a draft, a SCHEDULED event only once its publish
// time has passed, and public visibility. Keep these two in sync.
export function publicEventWhere(now = new Date()): Prisma.EventWhereInput {
  return {
    visibility: Visibility.public,
    OR: [
      { status: { notIn: [EventStatus.DRAFT, EventStatus.SCHEDULED] } },
      { status: EventStatus.SCHEDULED, publishedAt: { lte: now } },
    ],
  };
}

/**
 * Public events plus SCHEDULED ones whose publish time hasn't come yet: publicEventWhere without the
 * time. For cached loaders (server/cache/public-data.ts), which mustn't depend on when they ran; select
 * status, publishedAt and visibility, and keep the ones isEventPublic passes when reading.
 */
export function listedEventWhere(): Prisma.EventWhereInput {
  return { visibility: Visibility.public, status: { not: EventStatus.DRAFT } };
}

export function isEventPublic(
  event: { status: EventStatus; publishedAt?: Date | null; visibility: Visibility },
  now = new Date()
): boolean {
  if (event.visibility !== Visibility.public) return false;
  if (event.status === EventStatus.DRAFT) return false;
  if (event.status === EventStatus.SCHEDULED) {
    return !!(event.publishedAt && now >= event.publishedAt);
  }
  return true; // PUBLISHED, CANCELLED, POSTPONED (and legacy states) are public
}

/** How far back "results missing" looks, so old seasons don't sit there forever */
export const RESULTS_LOOKBACK_DAYS = 90;

/**
 * Ended racing events with no ingested results: in a series that has a season, published (or
 * auto-published) and past their end time or a legacy COMPLETED, in the last RESULTS_LOOKBACK_DAYS, with
 * no INGESTED upload. The Overview's "Results missing" panel and the digest's check both use it.
 */
export function missingResultsWhere(now = new Date()): Prisma.EventWhereInput {
  return {
    endsAtUtc: { lt: now, gte: new Date(now.getTime() - RESULTS_LOOKBACK_DAYS * 24 * 60 * 60 * 1000) },
    OR: [{ status: { in: [EventStatus.PUBLISHED, EventStatus.COMPLETED] } }, { status: EventStatus.SCHEDULED, publishedAt: { lte: now } }],
    series: { seasons: { some: {} } },
    rawResultUploads: { none: { status: "INGESTED" } },
  };
}

export function isEventLive(event: {
  status: EventStatus;
  startsAtUtc: Date;
  endsAtUtc: Date;
  publishedAt?: Date | null;
}): boolean {
  const effectiveStatus = getEffectiveEventStatus(event);
  return effectiveStatus === EventStatus.IN_PROGRESS;
}
