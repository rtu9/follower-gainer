import assert from "node:assert/strict";
import test from "node:test";
import { parseSyndicationPolicies, planSyndication, syndicationPolicyDigest, type Destination } from "../src/syndication.ts";
import type { Trend } from "../src/trends.ts";
const now = Date.parse("2026-11-25T12:00:00Z");
const sources = [{id:"news", kind:"json" as const, url:"https://feed.example.com/posts"}];
const policy = {sourceId:"news", linkOrigin:"https://news.example.com", headlineAndLinkReuseApproved:true};
const approved = parseSyndicationPolicies(JSON.stringify([policy]), sources);
const accounts: Destination[] = [{id:"x1",platform:"x"},{id:"l1",platform:"linkedin"},{id:"i1",platform:"instagram"}];
const trend: Trend = {id:"news:1",sourceId:"news",title:"A current story",url:"https://news.example.com/story",publishedAt:new Date(now-1000).toISOString(),engagement:50,region:"global",imageUrl:"https://media.example.com/story.jpg"};
test("no explicit rights policy means no candidates; unknown or unapproved source is rejected", () => {
  assert.deepEqual(planSyndication([trend],accounts,[],now),[]);
  for(const p of [{...policy,headlineAndLinkReuseApproved:false},{...policy,sourceId:"unknown"},{...policy,imageOrigin:"https://media.example.com"},{...policy,linkOrigin:"https://127.0.0.1"}])
    assert.throws(()=>parseSyndicationPolicies(JSON.stringify([p]),sources),/invalid_syndication_policy/);
});
test("all connected text-capable destinations get the source link without copied images", () => {
  const plans = planSyndication([trend],accounts,approved,now);
  assert.deepEqual(plans.map(p=>p.accountId),["x1","l1"]);
  assert.ok(plans.every(p=>p.post.text.endsWith(trend.url)&&p.post.media.length===0));
  assert.equal(plans[0]?.key,plans[1]?.key);
});
test("Instagram requires explicit image rights and exact approved origin", () => {
  const withImage = parseSyndicationPolicies(JSON.stringify([{...policy,imageOrigin:"https://media.example.com",imageReuseApproved:true}]),sources);
  assert.equal(planSyndication([trend],accounts,withImage,now).length,3);
  assert.equal(planSyndication([{...trend,imageUrl:"https://media.example.com.evil.com/a"}],accounts,withImage,now).length,2);
  assert.equal(planSyndication([{...trend,imageUrl:"https://user@media.example.com/a"}],accounts,withImage,now).length,2);
});
test("unapproved link origins never appear even with a trusted source identifier", () => {
  for(const url of ["https://news.example.com.evil.com/story","https://user@news.example.com/story","http://news.example.com/story"])
    assert.deepEqual(planSyndication([{...trend,url}],accounts,approved,now),[]);
});
test("repeated discovery uses stable per-source-link identity, regardless of headline changes", () => {
  const a = planSyndication([trend],accounts,approved,now);
  const b = planSyndication([{...trend,title:"Updated title",id:"other"}],accounts,approved,now);
  assert.deepEqual(a.map(p=>p.key),b.map(p=>p.key));
  assert.equal(planSyndication([trend,trend],[accounts[0]!,accounts[0]!],approved,now).length,1);
});
test("long unicode headlines respect platform caps without truncating links or splitting code points", () => {
  const plans=planSyndication([{...trend,title:"😀".repeat(150)}],accounts,approved,now);
  const x=plans[0]!.post.text;
  assert.ok(x.length<=280);assert.ok(x.endsWith(trend.url));assert.doesNotMatch(x,/\uD83D\n/);
});
test("stale, invalid and future items cannot enter the plan", () => {
  assert.deepEqual(planSyndication([ {...trend,publishedAt:"bad"},{...trend,publishedAt:new Date(now+1000).toISOString()},{...trend,publishedAt:new Date(now-8*86400000).toISOString()}],accounts,approved,now),[]);
});
test("consent digest changes with source endpoint or reuse permissions", () => {
  const digest=syndicationPolicyDigest(sources,approved);
  assert.notEqual(digest,syndicationPolicyDigest([{...sources[0]!,url:"https://feed.example.com/other"}],approved));
  assert.notEqual(digest,syndicationPolicyDigest(sources,[{...approved[0]!,imageOrigin:"https://media.example.com"}]));
  assert.equal(digest,syndicationPolicyDigest(sources,[...approved].reverse()));
});
