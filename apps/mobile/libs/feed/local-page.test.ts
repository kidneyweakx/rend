import { describe, expect, test } from "bun:test";
import { scanLocalPage } from "./local-page";

interface FakeEntry {
  id: string;
  eligible: boolean;
}

describe("scanLocalPage", () => {
  test("keeps scanning when the first reservoir batch is hard-filtered", async () => {
    const entries: FakeEntry[] = [
      { id: "blocked-1", eligible: false },
      { id: "blocked-2", eligible: false },
      { id: "good-1", eligible: true },
      { id: "good-2", eligible: true },
    ];
    const reads: number[] = [];

    const page = await scanLocalPage({
      batchSize: 2,
      maxScan: entries.length,
      pageSize: 2,
      readBatch: async ({ limit, offset }) => {
        reads.push(offset);
        return entries.slice(offset, offset + limit);
      },
      rank: async (candidateEntries) => ({
        ranked: candidateEntries
          .filter((entry) => entry.eligible)
          .slice(0, 2)
          .map((entry) => entry.id),
      }),
    });

    expect(page.result.ranked).toEqual(["good-1", "good-2"]);
    expect(reads).toEqual([0, 2]);
    expect(page.hasMore).toBe(false);
  });
});
