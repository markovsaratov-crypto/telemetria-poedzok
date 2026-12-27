import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("../src/lib/db", async () => {
  const { createClient } = await import("@libsql/client");
  return { libsql: createClient({ url: ":memory:" }) };
});
import { libsql } from "../src/lib/db";
import { getCorpusEcoBaselines } from "../src/lib/eco-corpus";

describe("private smoothness reference corpus (real SQLite)", () => {
  beforeAll(async () => {
    await libsql.execute("CREATE TABLE Session (id TEXT PRIMARY KEY, userId TEXT, startTime TEXT, endTime TEXT, status TEXT, deletedAt TEXT, pointCount INTEGER)");
    await libsql.execute("CREATE TABLE GpsPoint (sessionId TEXT, lat REAL, lon REAL, timestamp INTEGER, speed REAL, bearing REAL, altitude REAL, accuracy REAL)");
    await libsql.execute("CREATE TABLE Setting (key TEXT PRIMARY KEY, value TEXT, updatedBy TEXT, updatedAt TEXT)");
    const ts=Date.parse("2026-09-18T10:00:00Z");
    for (let n=0;n<6;n++) {
      const id=`a${n}`;
      await libsql.execute({sql:"INSERT INTO Session VALUES (?, 'alice', ?, ?, 'completed', NULL, 81)",args:[id,new Date(ts).toISOString(),new Date(ts+160000).toISOString()]});
      await libsql.batch(Array.from({length:81},(_,i)=>({sql:"INSERT INTO GpsPoint VALUES (?, ?, 46, ?, 15, 0, NULL, 5)",args:[id,51.5+i*30/111320,ts+i*2000]})));
    }
  });
  it("one user's corpus never becomes another user's baseline", async () => {
    const alice=await getCorpusEcoBaselines("alice");
    const bob=await getCorpusEcoBaselines("bob");
    const legacy=await getCorpusEcoBaselines(null);
    expect(alice.corpusSize).toBe(6);
    expect(bob.corpusSize).toBe(0);
    expect(legacy.corpusSize).toBe(0);
  });
});
