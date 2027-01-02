import {it,expect} from "vitest";
import {routeOverlap} from "../src/lib/route-overlap";
const track=Array.from({length:101},(_,i)=>({lat:51+i/10000,lon:46}));
it("checks direction, parallel roads, sampling rate and missing geometry",()=>{
  expect(routeOverlap(track,track.filter((_,i)=>i%5===0))).toBeGreaterThan(.95);
  expect(routeOverlap(track,[...track].reverse())).toBeLessThan(.15);
  expect(routeOverlap(track,track.map(p=>({...p,lon:46.002})))).toBe(0);
  expect(routeOverlap(track,[])).toBeNull();
});
