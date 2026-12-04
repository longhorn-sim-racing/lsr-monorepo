import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({ post: { findMany: vi.fn() }, entityTag: { findMany: vi.fn() } }))
// Next's cache, faked: results are stored as JSON, as the real unstable_cache does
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

import { getAllPosts } from "./news"

const post = (slug: string, publishedAt: string) => ({
  id: `id-${slug}`,
  slug,
  title: slug,
  excerpt: null,
  coverImageUrl: null,
  publishedAt: new Date(publishedAt),
  author: { displayName: "Avery Lane" },
})

beforeEach(() => {
  next.store.clear()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-10-15T15:00:00.000Z"))
  db.post.findMany.mockResolvedValue([post("results-day", "2026-10-16T14:00:00.000Z"), post("lsc-season-3", "2026-09-01T15:00:00.000Z")])
  db.entityTag.findMany.mockResolvedValue([{ entityId: "id-lsc-season-3", tag: { name: "Lone Star Cup" } }])
})

afterEach(() => {
  vi.useRealTimers()
})

describe("getAllPosts", () => {
  it("shows published posts from the cache, and a scheduled one from its publish time, with one read", async () => {
    expect(await getAllPosts()).toEqual([
      {
        slug: "lsc-season-3",
        title: "lsc-season-3",
        date: "2026-09-01T15:00:00.000Z",
        author: "Avery Lane",
        published: true,
        tags: ["Lone Star Cup"],
      },
    ])
    vi.setSystemTime(new Date("2026-10-16T14:00:00.000Z"))
    expect((await getAllPosts()).map((p) => p.slug)).toEqual(["results-day", "lsc-season-3"])
    expect(db.post.findMany).toHaveBeenCalledTimes(1)
    // Only the author's name is read, not their whole account
    expect(db.post.findMany.mock.calls[0][0]).toMatchObject({
      where: { publishedAt: { not: null }, visibility: "public" },
      include: { author: { select: { displayName: true } } },
    })
  })
})
