type Fix = {lat:number; lon:number};

// Ordered matching at equal distance intervals. Never use a straight-line
// fallback as evidence for matching roads. Bound work independently of GPS Hz.
function samples(path: readonly Fix[], scale: number) {
  if (path.length < 2 || path.some(({lat, lon}) =>
    !Number.isFinite(lat) || Math.abs(lat) > 90 ||
    !Number.isFinite(lon) || Math.abs(lon) > 180
  )) return [];
  const dist = [0];
  for (let i=1;i<path.length;i++) {
    const a=path[i-1], b=path[i];
    const m=Math.hypot((a.lat-b.lat)*111195,(a.lon-b.lon)*scale);
    if (!Number.isFinite(m) || m>1500) return [];
    dist.push(dist[i-1]+m);
  }
  const total=dist[dist.length-1];
  if (total<250) return [];
  const n=Math.min(512,Math.ceil(total/50));
  const result=[];
  let j=1;
  for(let i=0;i<=n;i++) {
    const d=total*(i/n);
    while(j<dist.length-1 && dist[j]<d) j++;
    const t=(d-dist[j-1])/(dist[j]-dist[j-1] || 1);
    const a=path[j-1], b=path[j];
    result.push({x:(a.lon+t*(b.lon-a.lon))*scale,y:(a.lat+t*(b.lat-a.lat))*111195});
  }
  return result;
}

export function routeOverlap(track: readonly Fix[], road: readonly Fix[]): number | null {
  if (!track.length || !road.length) return null;
  const scale=111195*Math.cos(track[0].lat*Math.PI/180);
  const a=samples(track,scale), b=samples(road,scale);
  if (!a.length || !b.length) return null;
  // Longest common subsequence prevents reversed or repeated paths scoring twice.
  const row=new Uint16Array(b.length+1);
  for (const p of a) {
    let diagonal=0;
    for(let j=1;j<=b.length;j++) {
      const q=b[j-1], old=row[j];
      row[j]=(p.x-q.x)**2+(p.y-q.y)**2<=45**2 ? diagonal+1 : Math.max(old,row[j-1]);
      diagonal=old;
    }
  }
  return row[b.length]/Math.max(a.length,b.length);
}
