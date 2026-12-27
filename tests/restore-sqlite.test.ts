import { expect, it, vi } from "vitest";
vi.mock("../src/lib/db", () => ({multiRowInsertChunk: (columns: number) => Math.max(1,Math.floor(90/columns))}));
import { createClient } from "@libsql/client";
import { buildRestoreStatements } from "../src/lib/restore-core";
it("restores trip routing links with real foreign keys, without deleting identities", async () => {
  const client=createClient({url:":memory:"});
  try {
    await client.executeMultiple(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE User (id TEXT PRIMARY KEY);
      CREATE TABLE Session (id TEXT PRIMARY KEY,userId TEXT REFERENCES User(id),deviceId TEXT);
      CREATE TABLE Trip (id TEXT PRIMARY KEY,userId TEXT,deviceId TEXT,sessionIds TEXT);
      CREATE TABLE GpsPoint (id TEXT PRIMARY KEY,sessionId TEXT REFERENCES Session(id),timestamp INTEGER,lat REAL,lon REAL);
      CREATE TABLE TrafficJob (id TEXT PRIMARY KEY,sessionId TEXT REFERENCES Session(id),tripId TEXT REFERENCES Trip(id),status TEXT);
      CREATE TABLE IngestMessage (deviceId TEXT,messageId TEXT);
      CREATE TABLE _AlertState (key TEXT PRIMARY KEY,value TEXT,updatedAt TEXT);
      CREATE TABLE AuditLog (id TEXT PRIMARY KEY);
      CREATE TABLE ExportJob (id TEXT PRIMARY KEY);
      CREATE TABLE RouteCache (id TEXT PRIMARY KEY);
      CREATE TABLE Route (id TEXT PRIMARY KEY);
      CREATE TABLE BackupJob (id TEXT PRIMARY KEY);
      CREATE TABLE Setting (key TEXT PRIMARY KEY);
      INSERT INTO User VALUES ('alice');
      INSERT INTO Session VALUES ('old','alice','phone');
      INSERT INTO Trip VALUES ('old-trip','alice','phone','["old"]');
      INSERT INTO TrafficJob VALUES ('old-job',NULL,'old-trip','completed');
      INSERT INTO BackupJob VALUES ('restore-job');
    `);
    const {stmts}=buildRestoreStatements({version:"2.49.0",timestamp:"2026-12-27T10:00:00Z",Session:[{id:"new",userId:"alice",deviceId:"phone"}],Trip:[{id:"new-trip",userId:"alice",deviceId:"phone",sessionIds:'["new"]'}],GpsPoint:[{id:"point",sessionId:"new",timestamp:"BIGINT:1798365600000",lat:51.5,lon:46}],TrafficJob:[{id:"new-job",sessionId:null,tripId:"new-trip",status:"completed"}]},"restore-job");
    await client.batch(stmts as Parameters<typeof client.batch>[0],"write");
    expect((await client.execute("SELECT id FROM User")).rows.map(r=>r.id)).toEqual(["alice"]);
    expect((await client.execute("SELECT sessionId,tripId FROM TrafficJob")).rows[0]).toMatchObject({sessionId:null,tripId:"new-trip"});
    expect((await client.execute("PRAGMA foreign_key_check")).rows).toHaveLength(0);
    expect((await client.execute("SELECT id FROM Session")).rows.map(r=>r.id)).toEqual(["new"]);
  } finally { client.close(); }
});
