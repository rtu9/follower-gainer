import assert from "node:assert/strict";
import test from "node:test";
import { discoverTrends,normalizeTrends,parseTrendSources,selectTrends } from "../src/trends.ts";

const source={id:"hn",kind:"hackernews" as const,url:"https://hn.algolia.com/api/v1/search",region:"global"};
test("trend feed config rejects localhost, private IP, credentials and non-HTTPS",()=>{
  for(const url of ["https://localhost/a","https://127.0.0.1/a","http://valid.example.com/a",
    "https://user:secret@valid.example.com/a","https://metadata.google.internal/a"]){
    assert.throws(()=>parseTrendSources(JSON.stringify([{id:"id",kind:"json",url}])),/invalid_trend_sources/);
  }
  assert.equal(parseTrendSources(JSON.stringify([source])).length,1);
});
test("ranking, freshness and attribution source metadata are deterministic",()=>{
  const now=Date.parse("2026-11-20T12:00:00Z");
  const raw={hits:[{objectID:"1",title:"News",url:"https://news.example.com/story",
      created_at_i:Math.floor((now-1_000_000)/1000),points:23,num_comments:4}]};
  const normalized=normalizeTrends(source,raw);
  assert.equal(normalized[0]?.engagement,31);
  assert.equal(normalized[0]?.region,"global");
  assert.deepEqual(selectTrends([...normalized,...normalized],{now}).map(v=>v.id),["hn:1"]);
});
test("bounded feed discovery rejects DNS private destinations and safe errors",async()=>{
  let network=0;
  const result=await discoverTrends([source],{
    lookupHost:async()=>[{address:"127.0.0.1",family:4}] as never,
    fetchImpl:async()=>{network++;throw Error("not allowed");},
  });
  assert.equal(network,0);
  assert.equal(result.errors.length,1);
});
test("JSON sources can be previewed via stubbed public DNS and fetch",async()=>{
  const now=Date.now();
  const row={items:[{id:"a",title:"Current",url:"https://news.example.com/a",
    publishedAt:new Date(now-1000).toISOString(),score:20}]};
  const got=await discoverTrends([{
    id:"feed",kind:"json",url:"https://feed.example.com/trends",
  }],{
    now,
    lookupHost:async()=>[{address:"8.8.8.8",family:4}] as never,
    fetchImpl:async()=>Response.json(row),
  });
  assert.equal(got.trends.length,1);
  assert.equal(got.trends[0]?.title,"Current");
});
