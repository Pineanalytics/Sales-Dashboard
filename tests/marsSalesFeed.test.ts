// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { prismaMock, verifyFeedKey } = vi.hoisted(() => ({
  prismaMock: { marsPineSale: { groupBy: vi.fn(), aggregate: vi.fn() }, $transaction: vi.fn(), $executeRaw: vi.fn(), $queryRaw: vi.fn() },
  verifyFeedKey: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: prismaMock }));
vi.mock("@/lib/dataFeeds", () => ({ verifyFeedKey }));

import { GET } from "@/app/api/feeds/[feed]/route";

const get = (query: string) => GET(new NextRequest(`https://x/api/feeds/mars-sales${query}`, { headers: { "x-feed-key": "pfk_x" } }), { params: Promise.resolve({ feed: "mars-sales" }) });
const stored = {
  year: 2026, month: 3, marsYear: 2026, marsPeriod: 3, saleType: "Van sale", salesTeam: "DSR", stockpoint: "NAIROBI", customerId: "500", customerName: "Shop, A", customerType: "Kiosk",
  channel: "Small retailers", tradeChannel: "Independent", pineChannel: "retail", mainRegion: "Nairobi", region: "Jericho", territory: "Jericho", location: "Stage", outletStatus: "Active",
  itemCode: "MARS0007", itemName: "JCY FRT Orig (1.2gx10P)x30x8", category: "10P", brand: "JCY", units: 16, cases: 2, ssu: 32, volumeKg: 5.76, revenue: 1600,
};
const syncedAt = new Date("2026-03-31T20:00:00Z");
const queries = () => prismaMock.$queryRaw.mock.calls.map(([sql]) => ({ text: sql.sql as string, values: sql.values as unknown[] }));

describe("/api/feeds/mars-sales", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyFeedKey.mockResolvedValue({ name: "test", principals: [] });
    prismaMock.marsPineSale.groupBy.mockResolvedValue([{ year: 2026, month: 3 }, { year: 2026, month: 4 }]);
    prismaMock.marsPineSale.aggregate.mockResolvedValue({ _max: { syncedAt } });
    prismaMock.$transaction.mockImplementation((work) => work(prismaMock));
    // One customer, so only the first of a month's parts has rows.
    prismaMock.$queryRaw.mockImplementation(async (sql) => (sql.values.at(-1) === 0 ? [{ ...stored, month: sql.values[1] }] : []));
  });

  it("streams one header and then each stored month", async () => {
    const response = await get("?columns=Month|Customer Name|Sales Level|Revenue (KES)");
    expect(response.headers.get("X-Feed-Period")).toBe("Calendar 2025-2026: 2026-03 to 2026-04, by customer");
    expect((await response.text()).trim().split(/\r?\n/)).toEqual(["Month,Customer Name,Sales Level,Revenue (KES)", 'Mar,"Shop, A",Direct,1600', 'Apr,"Shop, A",Direct,1600']);
    expect(queries().map((query) => query.values)).toEqual([3, 4].flatMap((month) => [0, 1, 2, 3].map((part) => [2026, month, 3, part])));
  });

  it("goes down to the item or the category when asked, with the Mars period and SSU", async () => {
    const response = await get("?detail=Product&columns=Mars Period|Category|Item Code|Item|SSU");
    expect((await response.text()).split(/\r?\n/).slice(0, 2)).toEqual(["Mars Period,Category,Item Code,Item,SSU", "P03,10P,MARS0007,JCY FRT Orig (1.2gx10P)x30x8,32"]);
    expect(queries()[0].text).toMatch(/GROUP BY .*"category", "brand", "itemCode", "itemName"/);

    prismaMock.$queryRaw.mockClear();
    await (await get("?detail=category&columns=Category|SSU")).text();
    expect(queries()[0].text).toMatch(/'' AS "itemCode"/);
    expect(queries()[0].text).toMatch(/"outletStatus", "category"$/);
    expect((await get("?detail=Outlet")).status).toBe(400);
  });

  it("adds the customer's tier at the row's own sales level, by the shares asked for", async () => {
    const lines = prismaMock.$queryRaw.getMockImplementation()!;
    prismaMock.$queryRaw.mockImplementation(async (sql) =>
      sql.sql.includes("::float8 AS revenue FROM") && !sql.sql.includes("hashtext")
        ? [{ year: 2026, salesTeam: "DSR", customerId: "500", revenue: 30 }, { year: 2026, salesTeam: "KAMs", customerId: "501", revenue: 70 }, { year: 2026, salesTeam: "TDR", customerId: "500", revenue: 5 }]
        : lines(sql));
    const first = async (query: string) => (await (await get(query)).text()).split(/\r?\n/)[1];
    expect(await first("?columns=Sales Level|Customer ID|Customer Tier|Customer Rank")).toBe("Direct,500,Silver,2");
    expect(await first("?columns=Customer Tier&gold=80&silver=10")).toBe("Gold");
    expect((await get("?columns=Customer Tier&gold=80&silver=30")).status).toBe(400);
    expect((await get("?gold=most")).status).toBe(400);

    prismaMock.$queryRaw.mockClear();
    await first("?columns=Customer ID");
    expect(queries().every((query) => query.text.includes("hashtext"))).toBe(true);
  });

  it("gives a script made before the Detail setting one line per customer", async () => {
    await (await get("?columns=Customer ID")).text();
    expect(queries()[0].text).toMatch(/"outletStatus"$/);
  });

  it("reads calendar years by default and Mars years when asked", async () => {
    await get("?period=2025");
    expect(prismaMock.marsPineSale.aggregate.mock.calls[0][0].where).toEqual({ year: { in: [2025] } });
    const response = await get("?period=mars-2025-2026");
    expect(prismaMock.marsPineSale.aggregate.mock.calls[1][0].where).toEqual({ marsYear: { in: [2025, 2026] } });
    expect(response.headers.get("X-Feed-Period")).toBe("Mars 2025-2026: 2026-03 to 2026-04, by customer");
    await response.text();
    expect(queries().at(-1)!.text).toContain('"marsYear" = ANY(');
    expect((await get("?period=2024")).status).toBe(400);
  });

  it("says so when nothing has been loaded yet, and refuses a key without Mars", async () => {
    prismaMock.marsPineSale.aggregate.mockResolvedValue({ _max: { syncedAt: null } });
    expect((await get("")).status).toBe(503);
    verifyFeedKey.mockResolvedValue({ name: "test", principals: ["eabl"] });
    expect((await get("")).status).toBe(403);
  });
});
