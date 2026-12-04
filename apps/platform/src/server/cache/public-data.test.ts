import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

// Next's cache, faked: unstable_cache stores each result as JSON, as the real one does, so a second
// call gets back what JSON.parse makes of it (Dates as strings, unless they're wrapped)
const next = vi.hoisted(() => {
  const store = new Map<string, string>()
  return {
    store,
    calls: [] as { keyParts: string[]; options: unknown }[],
    revalidateTag: vi.fn(),
    unstable_cache: vi.fn(),
  }
})
vi.mock("next/cache", () => ({ unstable_cache: next.unstable_cache, revalidateTag: next.revalidateTag }))

import { ALL_PUBLIC_DATA, PUBLIC_DATA, PUBLIC_DATA_REVALIDATE, cachePublicQuery, expirePublicData, fromCacheJson, toCacheJson } from "./public-data"

function jsonCache() {
  next.unstable_cache.mockImplementation(
    (fn: (...args: unknown[]) => Promise<unknown>, keyParts: string[], options: unknown) =>
      async (...args: unknown[]) => {
        next.calls.push({ keyParts, options })
        const key = JSON.stringify([keyParts, args])
        const hit = next.store.get(key)
        if (hit !== undefined) return JSON.parse(hit)
        const result = await fn(...args)
        next.store.set(key, JSON.stringify(result))
        return result
      },
  )
}

/** What Next throws when there's no request (scripts, tests) */
const outsideNext = (what: string) => new Error(`Invariant: ${what}`)

beforeEach(() => {
  next.store.clear()
  next.calls.length = 0
  jsonCache()
})

const row = () => ({
  id: "e1",
  startsAtUtc: new Date("2026-10-19T23:00:00.000Z"),
  publishedAt: null,
  summary: undefined,
  series: { title: "Lone Star Cup S3", seasons: [{ endAt: new Date("2026-11-21T18:00:00.000Z") }] },
  ingestedSessions: [] as unknown[],
})

describe("toCacheJson and fromCacheJson", () => {
  it("bring Dates back as Dates, nested in objects and arrays, after a trip through JSON", () => {
    const back = fromCacheJson(JSON.parse(JSON.stringify(toCacheJson(row())))) as ReturnType<typeof row>
    expect(back.startsAtUtc).toBeInstanceOf(Date)
    expect(back.startsAtUtc.toISOString()).toBe("2026-10-19T23:00:00.000Z")
    expect(back.series.seasons[0].endAt).toEqual(new Date("2026-11-21T18:00:00.000Z"))
    expect(back.publishedAt).toBeNull()
    expect(back).toEqual({ ...row(), summary: undefined })
  })

  it("give the same result straight from the loader as from the cache", () => {
    const value = { ...row(), list: [1, undefined, Number.NaN], bad: new Date("nope"), fn: () => 1 }
    const fresh = fromCacheJson(toCacheJson(value))
    const cached = fromCacheJson(JSON.parse(JSON.stringify(toCacheJson(value))))
    expect(fresh).toEqual(cached)
    // As JSON.stringify keeps them: undefined and functions dropped, holes and NaN as null
    expect(Object.keys(fresh as object)).not.toContain("summary")
    expect(Object.keys(fresh as object)).not.toContain("fn")
    expect((fresh as { list: unknown[] }).list).toEqual([1, null, null])
    expect(Number.isNaN((cached as { bad: Date }).bad.getTime())).toBe(true)
  })

  it("use an object's toJSON, like JSON.stringify, and refuse a BigInt rather than lose it", () => {
    expect(toCacheJson({ amount: { toJSON: () => "12.50" } })).toEqual({ amount: "12.50" })
    expect(() => toCacheJson({ size: BigInt(1) })).toThrow(TypeError)
  })
})

describe("cachePublicQuery", () => {
  it("loads once, then serves the cached copy with its Dates intact", async () => {
    const load = vi.fn(async (slug: string) => [{ slug, startsAtUtc: new Date("2026-10-19T23:00:00.000Z") }])
    const cached = cachePublicQuery("test-events", load, { tags: [PUBLIC_DATA.events] })

    const first = await cached("lsc-r1")
    const second = await cached("lsc-r1")
    expect(load).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)
    expect(second[0].startsAtUtc).toBeInstanceOf(Date)
    expect(next.calls[0]).toEqual({
      // The middle part is this process's own: a restart or deploy never reads an older build's entries
      keyParts: ["public-data", expect.stringMatching(/^[0-9a-f-]{36}$/), "test-events"],
      options: { tags: ["public:events"], revalidate: PUBLIC_DATA_REVALIDATE },
    })

    // The arguments are part of the key
    await cached("lsc-r2")
    expect(load).toHaveBeenCalledTimes(2)
  })

  it("takes its own revalidate time", async () => {
    await cachePublicQuery("test-posts", async () => [], { tags: [PUBLIC_DATA.posts], revalidate: 60 })()
    expect(next.calls[0].options).toEqual({ tags: ["public:posts"], revalidate: 60 })
  })

  it("loads straight from the database outside a Next request (scripts, tests)", async () => {
    next.unstable_cache.mockImplementation(() => async () => {
      throw outsideNext("incrementalCache missing in unstable_cache async () => {}")
    })
    const load = vi.fn(async () => ({ at: new Date("2026-12-01T00:00:00.000Z") }))
    expect(await cachePublicQuery("test-script", load, { tags: [PUBLIC_DATA.users] })()).toEqual({ at: new Date("2026-12-01T00:00:00.000Z") })
    expect(load).toHaveBeenCalledTimes(1)
  })

  it("lets a failed load throw, without caching it or trying again", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("Can't reach database server")).mockResolvedValueOnce(3)
    const cached = cachePublicQuery("test-flaky", load, { tags: [PUBLIC_DATA.users] })
    await expect(cached()).rejects.toThrow("Can't reach database server")
    expect(load).toHaveBeenCalledTimes(1)
    expect(await cached()).toBe(3)
  })
})

describe("expirePublicData", () => {
  it("expires each tag once, right away rather than serving the old copy once more", () => {
    expirePublicData(PUBLIC_DATA.events, PUBLIC_DATA.results, PUBLIC_DATA.events)
    expect(next.revalidateTag.mock.calls).toEqual([
      ["public:events", { expire: 0 }],
      ["public:results", { expire: 0 }],
    ])
  })

  it("does nothing outside a Next request, where there's no cache to expire", () => {
    next.revalidateTag.mockImplementation(() => {
      throw outsideNext("static generation store missing in revalidateTag public:events")
    })
    expect(() => expirePublicData(PUBLIC_DATA.events)).not.toThrow()
  })

  it("still throws when it's called somewhere it can't work, like during a render", () => {
    next.revalidateTag.mockImplementation(() => {
      throw new Error('Route / used "revalidateTag public:events" during render which is unsupported.')
    })
    expect(() => expirePublicData(PUBLIC_DATA.events)).toThrow("during render")
  })
})

describe("the tags", () => {
  it("are all different", () => {
    expect(new Set(ALL_PUBLIC_DATA).size).toBe(ALL_PUBLIC_DATA.length)
  })
})

describe("cached loaders in the app", () => {
  // Every loader shares cachePublicQuery's wrapper function, so Next tells them apart by key alone:
  // two loaders with one key would get each other's data
  it("each have their own key, written out where they're made", () => {
    const srcDir = path.join(__dirname, "..", "..")
    const files = (function walk(dir: string): string[] {
      return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) return walk(full)
        return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".test.ts") ? [full] : []
      })
    })(srcDir).filter((file) => !file.endsWith(path.join("cache", "public-data.ts")))

    const keys: string[] = []
    let calls = 0
    for (const file of files) {
      const source = readFileSync(file, "utf8")
      calls += source.match(/cachePublicQuery\(/g)?.length ?? 0
      for (const match of source.matchAll(/cachePublicQuery\(\s*(["'])([^"']+)\1/g)) keys.push(match[2])
    }
    expect(calls).toBeGreaterThan(5)
    expect(keys).toHaveLength(calls)
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([])
  })
})
