import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../src/lib/db", async () => {
  const { createClient } = await import("@libsql/client");
  return { libsql: createClient({ url: ":memory:" }) };
});
import { libsql } from "../src/lib/db";
import { computeTripsFromPoints, joinNewSessionToTrip } from "../src/lib/trip-grouping";
const start = Date.parse("2026-09-18T11:00:00Z");
const session = (id: string, userId: string | null) => ({ id, userId, deviceId: "phone", status: "completed", startTime: new Date(start).toISOString(), endTime: new Date(start + 90000).toISOString() });
const points = (sessionId: string, offset = 0) => Array.from({ length: 19 }, (_, i) => ({ sessionId, lat: 51.5 + i * 0.0005, lon: 46, speed: 11, altitude: null, accuracy: 5, bearing: 0, timestamp: start + offset + i * 5000 }));
describe("tenant boundaries", () => {
  beforeEach(async () => {
    await libsql.execute("DROP TABLE IF EXISTS Session");
    await libsql.execute("DROP TABLE IF EXISTS Trip");
    await libsql.execute("CREATE TABLE Session (id TEXT PRIMARY KEY, deviceId TEXT, userId TEXT, deletedAt TEXT)");
    await libsql.execute("CREATE TABLE Trip (id TEXT PRIMARY KEY, deviceId TEXT, userId TEXT, deletedAt TEXT, startTime TEXT, endTime TEXT, spanStart TEXT, spanEnd TEXT, sessionIds TEXT, sessionCount INTEGER, interFragmentGapSec REAL)");
  });
  it("separates overlapping streams of users with the same device name", () => {
    const trips = computeTripsFromPoints([...points("alice"), ...points("bob", 1000)].sort((a,b) => a.timestamp-b.timestamp), [session("alice", "u1"), session("bob", "u2")]);
    expect(trips).toHaveLength(2);
    expect(trips.find(t => t.userId === "u1")?.sessionIds).toEqual(["alice"]);
    expect(trips.find(t => t.userId === "u2")?.sessionIds).toEqual(["bob"]);
  });
  it("never live-joins an account to another user's or legacy trip (real SQLite)", async () => {
    await libsql.execute("INSERT INTO Session VALUES ('new', 'phone', 'bob', NULL)");
    await libsql.execute({ sql: "INSERT INTO Trip (id,deviceId,userId,spanStart,spanEnd,sessionIds) VALUES ('old','phone','alice',?,?,'[]')", args: [new Date(start).toISOString(), new Date(start+60000).toISOString()] });
    expect(await joinNewSessionToTrip("phone", "new", start+65000)).toBeNull();
    await libsql.execute("UPDATE Trip SET userId=NULL");
    expect(await joinNewSessionToTrip("phone", "new", start+65000)).toBeNull();
    expect((await libsql.execute("SELECT sessionIds FROM Trip")).rows[0].sessionIds).toBe("[]");
  });
  it.each([899000, 900000, 901000])("uses the exact 15-minute boundary for a silent gap of %s ms", (gap) => {
    const a=points("a"); const b=points("b",90000+gap);
    const trips=computeTripsFromPoints([...a,...b], [session("a","u1"),session("b","u1")]);
    expect(trips).toHaveLength(gap < 900000 ? 1 : 2);
  });
});
