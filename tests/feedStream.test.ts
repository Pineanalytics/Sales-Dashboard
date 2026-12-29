import { afterEach, describe, expect, it, vi } from "vitest";
import { csvByMonth } from "@/lib/feedStream";

async function* parts(...list: (string[] | Error)[]) {
  for (const part of list) {
    await new Promise((done) => setTimeout(done, 5));
    if (part instanceof Error) throw part;
    yield part;
  }
}
const text = (rows: string[]) => rows.map((row) => `${row}\r\n`).join("");
afterEach(() => vi.restoreAllMocks());

describe("a feed written part by part", () => {
  it("sends the header and every part, passing over the empty ones", async () => {
    expect(await new Response(csvByMonth(parts([], ["a"], [], [], ["b", "c"], []), "H\r\n", text, "x")).text()).toBe("H\r\na\r\nb\r\nc\r\n");
  });
  it("fails the download when a part fails, and says so in the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(new Response(csvByMonth(parts(["a"], new Error("database")), "H\r\n", text, "x")).text()).rejects.toThrow();
    expect(log).toHaveBeenCalledOnce();
  });
  it("stops reading, with nothing in the log, when the reader hangs up part way", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let read = 0;
    async function* endless() { for (;;) { await new Promise((done) => setTimeout(done, 5)); read++; yield ["a"]; } }
    const reader = csvByMonth(endless(), "H\r\n", text, "x").getReader();
    await reader.read();
    await reader.read();
    await reader.cancel();
    const atCancel = read;
    await new Promise((done) => setTimeout(done, 60));
    expect(read).toBeLessThanOrEqual(atCancel + 1);
    expect(log).not.toHaveBeenCalled();
  });
});
