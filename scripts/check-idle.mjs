import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { idleTick } from '../cloudflare-worker/queue-state.js';
const db = new DatabaseSync(':memory:');
db.exec(readFileSync('prisma/migrations/0_init/migration.sql','utf8'));
const d1={prepare(sql){return {first:()=>db.prepare(sql).get()}}};
let skips=0;
for(let i=0;i<1440;i++) skips+=Number(await idleTick(d1,i%60));
assert.equal(skips,1152);
assert.equal(await idleTick({},1),false);
db.exec('PRAGMA foreign_keys=OFF');
for(const table of ['Session','Trip','TrafficJob','ExportJob']){
  for(const status of table.endsWith('Job')?['pending','running']:['recording']){
    const cols=db.prepare('PRAGMA table_info('+table+')').all().filter(c=>c.notnull && c.dflt_value==null && c.name!=='status').map(c=>c.name);
    db.prepare('INSERT INTO '+table+' (status,'+cols.join(',')+') VALUES (?,'+cols.map(()=>'?').join(',')+')').run(status,...cols.map(()=>1));
    assert.equal(await idleTick(d1,1),false,table+' '+status);
    db.exec('DELETE FROM '+table);
  }
}
db.close();
console.log('PASS: idle ticks skipped',skips,'of 1440. Active queues retained.');
