import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({
  event: { findMany: vi.fn() },
  eventRegistration: { groupBy: vi.fn(), findMany: vi.fn() },
}))
// Next's cache, faked: results are stored as JSON, as the real unstable_cache does, so the second
// visit gets back what JSON.parse makes of the first (where Dates would come back as strings)
const next = vi.hoisted(() => ({ store: new Map<string, string>() }))
vi.mock("@/server/db", () => ({ prisma: db }))
vi.mock("next/cache", () => ({
  revalidateTag: () => {},
  unstable_cache:
    (fn: (...args: unknown[]) => Promise<unknown>, keyParts: string[]) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify([keyParts, args])
      const hit = next.store.get(key)
      if (hit !== undefined) return JSON.parse(hit)
      const result = await fn(...args)
      next.store.set(key, JSON.stringify(result))
      return result
    },
}))

import { getSchedule } from "./schedule"

const NOW = new Date("2026-10-15T15:00:00.000Z")

function event(slug: string, extra: Record<string, unknown> = {}) {
  return {
    id: `id-${slug}`,
    slug,
    title: `Event ${slug}`,
    summary: null,
    heroImageUrl: null,
    startsAtUtc: new Date("2026-10-17T15:00:00.000Z"),
    endsAtUtc: new Date("2026-10-17T17:00:00.000Z"),
    timezone: "America/Chicago",
    status: "PUBLISHED",
    visibility: "public",
    publishedAt: null,
    streamUrl: null,
    registrationEnabled: true,
    registrationOpensAt: null,
    registrationClosesAt: null,
    registrationMax: 10,
    registrationWaitlistEnabled: false,
    registrationFeeCents: null,
    seriesId: null,
    series: null,
    venue: null,
    galleryAlbums: [],
    ingestedSessions: [],
    ...extra,
  }
}

beforeEach(() => {
  next.store.clear()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  db.eventRegistration.groupBy.mockResolvedValue([{ eventId: "id-sim-night", status: "REGISTERED", _count: 10 }])
  db.eventRegistration.findMany.mockResolvedValue([{ eventId: "id-sim-night", status: "REGISTERED" }])
})

afterEach(() => {
  vi.useRealTimers()
})

describe("getSchedule", () => {
  it("reads the events once, and a visit from the cache shows exactly what the first did", async () => {
    db.event.findMany.mockResolvedValue([
      event("gm-1", { startsAtUtc: new Date("2026-10-01T23:00:00.000Z"), endsAtUtc: new Date("2026-10-02T01:00:00.000Z") }),
      event("sim-night"),
    ])

    const first = await getSchedule("user-1")
    const second = await getSchedule("user-1")
    expect(db.event.findMany).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)
    expect(second.map((e) => [e.slug, e.state, e.date, e.startsIn, e.registration, e.viewer])).toEqual([
      ["gm-1", "past", "Thu, Oct 1, 2026", null, null, null],
      ["sim-night", "upcoming", "Sat, Oct 17, 2026", "In 2 days", "full", "registered"],
    ])
    // The cache holds no time-based filter and no viewer: drafts are left out, everything else is checked when reading
    expect(db.event.findMany.mock.calls[0][0].where).toEqual({ visibility: "public", status: { not: "DRAFT" } })
  })

  it("keeps sign-up counts and the viewer's own registrations live", async () => {
    db.event.findMany.mockResolvedValue([event("sim-night")])
    await getSchedule("user-1")
    await getSchedule(null)
    expect(db.eventRegistration.groupBy).toHaveBeenCalledTimes(2)
    expect(db.eventRegistration.findMany).toHaveBeenCalledTimes(1)
    expect(db.eventRegistration.findMany.mock.calls[0][0].where).toMatchObject({ userId: "user-1" })
  })

  it("shows a scheduled event once its publish time passes, without reading the events again", async () => {
    db.event.findMany.mockResolvedValue([event("gm-3", { status: "SCHEDULED", publishedAt: new Date("2026-10-15T16:00:00.000Z") })])

    expect(await getSchedule(null)).toEqual([])
    vi.setSystemTime(new Date("2026-10-15T16:00:00.000Z"))
    expect((await getSchedule(null)).map((e) => e.slug)).toEqual(["gm-3"])
    expect(db.event.findMany).toHaveBeenCalledTimes(1)
  })

  it("picks the next few still to run from the same cached list", async () => {
    db.event.findMany.mockResolvedValue([
      event("gm-1", { startsAtUtc: new Date("2026-10-01T23:00:00.000Z"), endsAtUtc: new Date("2026-10-02T01:00:00.000Z") }),
      event("sim-night"),
      event("cancelled", { status: "CANCELLED", startsAtUtc: new Date("2026-10-18T15:00:00.000Z"), endsAtUtc: new Date("2026-10-18T17:00:00.000Z") }),
      event("gm-2", { startsAtUtc: new Date("2026-10-19T23:00:00.000Z"), endsAtUtc: new Date("2026-10-20T01:00:00.000Z") }),
      event("gm-3", { startsAtUtc: new Date("2026-10-26T23:00:00.000Z"), endsAtUtc: new Date("2026-10-27T01:00:00.000Z") }),
    ])
    const upcoming = await getSchedule(null, { upcoming: { take: 2, exceptSlug: "sim-night" } })
    expect(upcoming.map((e) => e.slug)).toEqual(["gm-2", "gm-3"])
    expect((await getSchedule(null)).map((e) => e.slug)).toEqual(["gm-1", "sim-night", "cancelled", "gm-2", "gm-3"])
    expect(db.event.findMany).toHaveBeenCalledTimes(1)
  })
})
