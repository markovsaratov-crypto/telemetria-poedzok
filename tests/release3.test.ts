import {describe,it,expect} from "vitest";
import {savedTrip} from "../src/lib/saved-trip";
import {recentTick} from "../src/lib/worker-health";
import type {TripListItem} from "../src/lib/api-client";

describe("Telemat 3.0",()=>{
  const now=Date.parse("2027-01-01T12:00:00Z");
  const at=new Date(now).toISOString();
  it("does not mistake old or failed scheduler executions for a heartbeat",()=>{
    expect(recentTick({at,ok:true},now+300000)).toBe(true);
    expect(recentTick({at,ok:false},now)).toBe(false);
    expect(recentTick({at,ok:true},now+900000)).toBe(false);
    expect(recentTick(null,now)).toBe(false);
    expect(recentTick({at:"bad",ok:true},now)).toBe(false);
  });
  it("keeps measured zero, excludes invalidated and live summaries",()=>{
    const trip={status:"completed",statsComputedAt:at,distanceM:0,activeDurationSec:0,pointCountActual:2,ecoScore:null} as TripListItem;
    expect(savedTrip(trip)).toHaveLength(1);
    expect(savedTrip({...trip,statsComputedAt:null})).toHaveLength(0);
    expect(savedTrip({...trip,status:"recording"})).toHaveLength(0);
    expect(savedTrip({...trip,distanceM:null})).toHaveLength(0);
  });
});
