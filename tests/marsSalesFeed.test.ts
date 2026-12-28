// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { prismaMock, verifyFeedKey } = vi.hoisted(() => ({
  prismaMock: { marsPineSale: { groupBy: vi.fn(), aggregate: vi.fn(), findMany: vi.fn() } },
  verifyFeedKey: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: prismaMock }));
vi.mock("@/lib/dataFeeds", () => ({ verifyFeedKey }));

import { GET } from "@/app/api/feeds/[feed]/route";

const get = (query: string) => GET(new NextRequest(`https://x/api/feeds/mars-sales${query}`, { headers: { "x-feed-key": "pfk_x" } }), { params: Promise.resolve({ feed: "mars-sales" }) });
const stored = {
  id: 1, year: 2026, month: 3, marsYear: 2026, saleType: "Van sale", salesTeam: "DSR", stockpoint: "NAIROBI", customerId: "500", customerName: "Shop, A", customerType: "Kiosk",
  channel: "Small retailers", tradeChannel: "Independent", pineChannel: "retail", region: "Jericho", territory: "Jericho", location: "Stage", outletStatus: "Active",
  units: 16, cases: 2, volumeKg: 5.76, revenue: 1600, syncedAt: new Date("2026-03-31T20:00:00Z"),
};

describe("/api/feeds/mars-sales", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyFeedKey.mockResolvedValue({ name: "test", principals: [] });
    prismaMock.marsPineSale.groupBy.mockResolvedValue([{ year: 2026, month: 3 }, { year: 2026, month: 4 }]);
    prismaMock.marsPineSale.aggregate.mockResolvedValue({ _max: { syncedAt: stored.syncedAt } });
    prismaMock.marsPineSale.findMany.mockImplementation(async ({ where }) => [{ ...stored, month: where.month }]);
  });

  it("streams one header and then each stored month", async () => {
    const response = await get("?columns=Month|Customer Name|Sales Level|Revenue (KES)");
    expect(response.headers.get("X-Feed-Period")).toBe("Mars 2025-2026: 2026-03 to 2026-04");
    expect((await response.text()).trim().split(/\r?\n/)).toEqual(["Month,Customer Name,Sales Level,Revenue (KES)", 'Mar,"Shop, A",Direct,1600', 'Apr,"Shop, A",Direct,1600']);
    expect(prismaMock.marsPineSale.findMany.mock.calls[0][0].where).toEqual({ marsYear: { in: [2025, 2026] }, year: 2026, month: 3 });
  });

  it("says so when nothing has been loaded yet, and refuses a key without Mars", async () => {
    prismaMock.marsPineSale.aggregate.mockResolvedValue({ _max: { syncedAt: null } });
    expect((await get("")).status).toBe(503);
    verifyFeedKey.mockResolvedValue({ name: "test", principals: ["eabl"] });
    expect((await get("")).status).toBe(403);
  });
});
