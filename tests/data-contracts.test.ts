import { describe, expect, it } from "vitest";
import { parseTimestamp as nodeParse } from "../src/lib/parse-timestamp";
import { parseTimestamp as edgeParse } from "../cloudflare-worker/ingest-port.js";
import { ingestLedgerDevice, TRIP_SPLIT_SECONDS } from "../cloudflare-worker/data-contracts.js";

describe("shared ingest contracts", () => {
  it.each(["1789729200", "1789729200000", "1789729200000000", "1789729200000000000", "2026-09-18T11:00:00Z"])("normalizes %s to identical integer milliseconds", (raw) => {
    expect(nodeParse(raw)).toBe(1789729200000);
    expect(edgeParse(raw)).toBe(nodeParse(raw));
  });
  it.each(["Infinity", "-Infinity", "1e309", "", "0", "NaN", "2026-09-18T11:00:00", "12/01/2026"])("rejects invalid or ambiguous time %s", (raw) => {
    expect(nodeParse(raw)).toBeNull();
    expect(edgeParse(raw)).toBeNull();
  });
  it("keeps tenant ledgers separate and preserves the legacy ledger", () => {
    expect(ingestLedgerDevice(null, "phone")).toBe("phone");
    expect(ingestLedgerDevice("alice", "phone")).not.toBe(ingestLedgerDevice("bob", "phone"));
    expect(ingestLedgerDevice("a,b", "c")).not.toBe(ingestLedgerDevice("a", "b,c"));
    expect(TRIP_SPLIT_SECONDS).toBe(900);
  });
});
