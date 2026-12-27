import { beforeAll, expect, it, vi } from "vitest";
vi.mock("../src/lib/db", async () => {
  const {createClient}=await import("@libsql/client");
  return {libsql:createClient({url:":memory:"}),db:{session:{update:vi.fn()}}};
});
import {libsql} from "../src/lib/db";
import {findExistingSession} from "../src/lib/idempotency";
import {ingestClientId,ingestLedgerDevice} from "../cloudflare-worker/data-contracts.js";
beforeAll(async()=>{
  await libsql.execute("CREATE TABLE Session (id TEXT PRIMARY KEY,deviceId TEXT,clientId TEXT,userId TEXT,status TEXT,deletedAt TEXT,UNIQUE(deviceId,clientId))");
  await libsql.execute("CREATE TABLE IngestMessage (deviceId TEXT,messageId TEXT,PRIMARY KEY(deviceId,messageId))");
});
it("accepts the same client ID for different users without disclosing session IDs",async()=>{
  for(const user of ["alice","bob"]) await libsql.execute({sql:"INSERT INTO Session VALUES (?, 'phone', ?, ?, 'completed', NULL)",args:[`s-${user}`,ingestClientId(user,"batch-1"),user]});
  expect(await findExistingSession("phone","batch-1","alice")).toBe("s-alice");
  expect(await findExistingSession("phone","batch-1","bob")).toBe("s-bob");
  expect(await findExistingSession("phone","batch-1",null)).toBeNull();
});
it("recognizes pre-upgrade IDs within their original owner scope",async()=>{
  await libsql.execute("INSERT INTO Session VALUES ('old','phone','old-batch','alice','completed',NULL)");
  expect(await findExistingSession("phone","old-batch","alice")).toBe("old");
  expect(await findExistingSession("phone","old-batch","bob")).toBeNull();
});
it("does not drop a different user's identical message as a retry",async()=>{
  for(const user of ["alice","bob"]) await libsql.execute({sql:"INSERT INTO IngestMessage VALUES (?, 'message-1')",args:[ingestLedgerDevice(user,"phone")]});
  expect(Number((await libsql.execute("SELECT COUNT(*) AS n FROM IngestMessage")).rows[0].n)).toBe(2);
});
