import { describe, expect, it, vi } from "vitest"

const next = vi.hoisted(() => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }))
vi.mock("next/cache", () => next)

import { ALL_PUBLIC_DATA } from "./public-data"
import {
  publicDataForPath,
  resultsIngestionPaths,
  revalidateDriverList,
  revalidateEventDetail,
  revalidateNewsPost,
  revalidatePaths,
  revalidateSeriesPages,
} from "./revalidate-public"

const expired = () => next.revalidateTag.mock.calls.map(([tag]) => tag)

describe("publicDataForPath", () => {
  it("names the cached data each public page shows", () => {
    expect(publicDataForPath("/events")).toEqual(["public:events"])
    expect(publicDataForPath("/events/gm-2")).toEqual(["public:events"])
    expect(publicDataForPath("/lone-star-cup")).toEqual(["public:events", "public:results", "public:seasons"])
    expect(publicDataForPath("/lone-star-cup/rules")).toEqual(["public:events", "public:results", "public:seasons"])
    expect(publicDataForPath("/drivers")).toEqual(["public:users", "public:results"])
    expect(publicDataForPath("/drivers/avery-lane")).toEqual(["public:users", "public:results"])
    expect(publicDataForPath("/news/lsc-season-3")).toEqual(["public:posts"])
    expect(publicDataForPath("/gallery?album=cota#albums")).toEqual(["public:gallery"])
  })

  it("expires everything for the home page, which shows a bit of all of it", () => {
    expect(publicDataForPath("/")).toEqual([...ALL_PUBLIC_DATA])
  })

  it("expires nothing for admin pages, which aren't cached", () => {
    expect(publicDataForPath("/admin/events")).toEqual([])
    expect(publicDataForPath("/admin/results/up1")).toEqual([])
    expect(publicDataForPath("/account")).toEqual([])
  })
})

describe("revalidatePaths", () => {
  it("refreshes each page and expires the data they show, each kind once and right away", () => {
    revalidatePaths(["/admin/results/up1", ...resultsIngestionPaths({ eventSlug: "lsc-r3" })])
    expect(next.revalidatePath.mock.calls.map(([path]) => path)).toEqual(["/admin/results/up1", "/drivers", "/events/lsc-r3", "/events", "/lone-star-cup"])
    expect(new Set(expired())).toEqual(new Set(["public:users", "public:results", "public:events", "public:seasons"]))
    expect(expired()).toHaveLength(4)
    expect(next.revalidateTag.mock.calls.every(([, profile]) => JSON.stringify(profile) === JSON.stringify({ expire: 0 }))).toBe(true)
  })
})

describe("the page helpers", () => {
  it("expire the data of the page they refresh", () => {
    revalidateDriverList()
    expect(expired()).toEqual(["public:users", "public:results"])

    next.revalidateTag.mockClear()
    revalidateEventDetail("gm-2")
    expect(expired()).toEqual(["public:events"])

    next.revalidateTag.mockClear()
    revalidateSeriesPages()
    expect(expired()).toEqual(["public:events", "public:results", "public:seasons"])

    next.revalidateTag.mockClear()
    revalidateNewsPost("lsc-season-3")
    expect(expired()).toEqual(["public:posts"])
  })
})
