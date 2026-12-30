import { describe, expect, it } from "vitest";
import { DATA_FEEDS, powerQueryScript } from "@/lib/dataFeedScript";
import { availableColumns, REPORT_GROUPS } from "@/lib/reportQueries";

describe("Report Queries", () => {
  it("lists every report once", () => {
    expect(REPORT_GROUPS.flatMap((group) => group.reports.map((report) => report.id)).sort()).toEqual(DATA_FEEDS.map((feed) => feed.id).sort());
  });

  it("writes scripts with no comments, guides or descriptions", () => {
    for (const feed of DATA_FEEDS.filter((item) => !item.bundle)) {
      const lines = powerQueryScript({ baseUrl: "https://example.test", feed, key: "k" }).split("\n");
      expect(lines[0], feed.id).toBe("let");
      expect(lines.filter((line) => line.replaceAll("https://", "").includes("//")), feed.id).toEqual([]);
    }
  });

  it("offers each option's own default among its values", () => {
    for (const setting of DATA_FEEDS.flatMap((feed) => feed.settings ?? [])) if (setting.options) expect(setting.options).toContain(setting.value);
  });

  it("offers the usual columns first, then the optional ones", () => {
    const mars = DATA_FEEDS.find((feed) => feed.id === "mars-sales")!;
    expect(availableColumns(mars)).toEqual([...mars.defaultColumns, "Pine Channel"]);
    expect(availableColumns(mars, ["Extra"]).at(-1)).toBe("Extra");
  });
});
