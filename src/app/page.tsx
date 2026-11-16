"use client";
import { useMemo, useState } from "react";

const sample = [
  { title: "Open-source tools for independent creators", points: 782, age: 6, region: "Global", kind: "Technology" },
  { title: "A new approach to visual storytelling", points: 528, age: 24, region: "Europe", kind: "Creative" },
  { title: "Better workflows for small teams", points: 390, age: 48, region: "Asia", kind: "Work" },
  { title: "A thoughtful discussion on online publishing", points: 240, age: 120, region: "Americas", kind: "Media" }
];

function Tag({ children }: { children: React.ReactNode }) {
  return <span className="badge badge-outline badge-sm text-base-content/70">{children}</span>;
}

export default function Home() {
  const [ageHours, setAgeHours] = useState(168);
  const [minimum, setMinimum] = useState(0);
  const visible = useMemo(() => sample.filter((item) => item.age <= ageHours && item.points >= minimum).sort((a, b) => b.points - a.points), [ageHours, minimum]);

  return <main className="mx-auto max-w-6xl px-5 py-8 md:px-10">
    <header className="flex flex-wrap items-center justify-between gap-5 border-b border-base-content/10 pb-7">
      <div className="flex items-center gap-3">
        <div className="grid h-11 w-11 place-items-center rounded-xl bg-primary font-bold text-primary-content">FG</div>
        <div><p className="text-lg font-semibold tracking-tight">Follower Gainer</p><p className="text-xs uppercase tracking-[.2em] opacity-50">Stateless edition</p></div>
      </div>
      <div className="flex items-center gap-2"><span className="badge badge-success badge-outline">Azure-ready</span><span className="badge badge-outline">No database</span></div>
    </header>

    <section className="grid gap-8 py-12 md:grid-cols-[1.3fr_.7fr] md:items-center">
      <div>
        <p className="mb-3 text-sm font-medium uppercase tracking-[.2em] text-primary">Discover · Review · Publish</p>
        <h1 className="max-w-2xl text-4xl font-bold leading-tight tracking-tight md:text-6xl">A lighter way to test social publishing.</h1>
        <p className="mt-5 max-w-xl text-base leading-7 opacity-70">Track high-engagement content from configured global feeds, apply a configurable freshness window and optionally review with LiteLLM. Azure Functions handles the actual scheduled runs.</p>
        <div className="mt-7 flex flex-wrap gap-3"><a href="https://github.com/imxade/follower-gainer" className="btn btn-primary" target="_blank" rel="noopener noreferrer">View source</a><a href="#demo" className="btn btn-outline">Try ranking demo</a></div>
      </div>
      <div className="rounded-2xl border border-base-content/10 bg-base-200 p-6 shadow-xl">
        <p className="text-sm font-semibold opacity-70">Execution model</p>
        <div className="steps steps-vertical mt-5">
          <div className="step step-primary text-left">Read global trend feeds</div>
          <div className="step step-primary text-left">Filter by age and engagement</div>
          <div className="step step-primary text-left">Optional LiteLLM review</div>
          <div className="step step-primary text-left">Post through authorized platform APIs</div>
        </div>
        <p className="mt-4 text-xs opacity-60">Dry-run is the default. This static dashboard never exposes credentials or executes live posts.</p>
      </div>
    </section>

    <section id="demo" className="rounded-2xl border border-base-content/10 bg-base-200 p-5 shadow-lg md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><p className="text-xs font-semibold uppercase tracking-[.18em] text-primary">Interactive preview</p><h2 className="mt-1 text-2xl font-semibold">Trend ranking</h2><p className="mt-2 text-sm opacity-60">Illustrative sample records only — not live social network data.</p></div>
        <Tag>Worldwide by default</Tag>
      </div>
      <div className="mt-8 grid gap-4 md:grid-cols-2">
        <label className="form-control"><span className="label-text mb-2">Maximum age</span><select className="select select-bordered w-full" value={ageHours} onChange={(event) => setAgeHours(Number(event.target.value))}><option value={24}>Last 24 hours</option><option value={72}>Last 3 days</option><option value={168}>Last 7 days</option></select></label>
        <label className="form-control"><span className="label-text mb-2">Minimum engagement</span><select className="select select-bordered w-full" value={minimum} onChange={(event) => setMinimum(Number(event.target.value))}><option value={0}>All engagement</option><option value={300}>300+</option><option value={500}>500+</option></select></label>
      </div>
      <div className="mt-6 space-y-3">
        {visible.length ? visible.map((item, index) => <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-base-content/10 bg-base-100 p-4" key={item.title}>
          <div className="flex items-center gap-4"><div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 font-bold text-primary">{index + 1}</div><div><p className="font-semibold">{item.title}</p><div className="mt-2 flex flex-wrap gap-2"><Tag>{item.region}</Tag><Tag>{item.kind}</Tag><Tag>{item.age}h ago</Tag></div></div></div>
          <span className="font-mono text-sm font-semibold">{item.points} pts</span>
        </div>) : <p className="rounded-xl border border-dashed border-base-content/20 p-8 text-center opacity-60">No sample trends match your filters.</p>}
      </div>
    </section>

    <section className="grid gap-4 py-8 md:grid-cols-3">
      <div className="card bg-base-200"><div className="card-body"><h3 className="card-title text-base">Credential-safe</h3><p className="text-sm opacity-70">API access tokens stay in Azure Function App settings, never in the React bundle.</p></div></div>
      <div className="card bg-base-200"><div className="card-body"><h3 className="card-title text-base">Rate-aware</h3><p className="text-sm opacity-70">Read requests honor Retry-After; rate-limited writes stop rather than fan out.</p></div></div>
      <div className="card bg-base-200"><div className="card-body"><h3 className="card-title text-base">Modular AI</h3><p className="text-sm opacity-70">Use a LiteLLM-compatible gateway now; add a video provider later.</p></div></div>
    </section>
    <footer className="border-t border-base-content/10 py-6 text-xs opacity-60">Sample UI does not represent real-time discoveries, published posts, or follower analytics. Configure an Azure Function App to run the workflow.</footer>
  </main>;
}
