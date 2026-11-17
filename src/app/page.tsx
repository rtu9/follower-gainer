"use client";

import { useState } from "react";

type Platform = "x" | "linkedin" | "instagram";
type View = "setup" | "schedule" | "activity";
const networkRequirements: Record<Platform, string[]> = {
  x: [
    "An authorized X user-context account with permission to create posts",
    "A server-side OAuth/token integration and account-scoped post limits",
    "A durable reservation and reconciliation ledger before any write",
  ],
  linkedin: [
    "A LinkedIn account and approved publishing API permissions",
    "A verified person or organization URN and supported API version",
    "A durable reservation and reconciliation ledger before any write",
  ],
  instagram: [
    "An eligible professional account with the authorized Meta API grant",
    "A publicly accessible rights-cleared HTTPS image and supported API version",
    "A durable two-stage media creation/publish recovery ledger",
  ],
};

export default function Home() {
  const [platform, setPlatform] = useState<Platform>("x");
  const [view, setView] = useState<View>("setup");

  return (
    <main className="mx-auto min-h-screen max-w-6xl px-4 py-7 sm:px-8 md:py-10">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-base-content/15 pb-6">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary font-bold text-primary-content">FG</span>
          <div>
            <p className="text-lg font-semibold">Follower Gainer</p>
            <p className="text-sm opacity-65">Social publishing workspace</p>
          </div>
        </div>
        <span className="badge badge-warning badge-outline">Provider connections not configured</span>
      </header>

      <section className="py-9 md:py-12">
        <p className="text-sm font-semibold uppercase tracking-widest text-primary">Configure · Review · Publish</p>
        <h1 className="mt-3 max-w-3xl text-3xl font-bold tracking-tight sm:text-4xl md:text-5xl">Publishing starts with explicit access and review.</h1>
        <p className="mt-4 max-w-3xl leading-7 opacity-75">
          This static workspace is a setup guide, not an authenticated publishing console.
          No social accounts, scheduled jobs, provider results or follower-growth metrics are connected.
          Do not enter passwords, API tokens or other credentials here.
        </p>
      </section>

      <div role="tablist" aria-label="Workspace sections" className="tabs tabs-bordered mb-6 flex flex-wrap">
        {([
          ["setup", "Account setup"],
          ["schedule", "Scheduling"],
          ["activity", "Activity and reconciliation"],
        ] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={view === id}
            className={"tab h-auto min-h-11 whitespace-normal px-4 py-2 " + (view === id ? "tab-active" : "")}
            onClick={() => setView(id)}>{label}</button>
        ))}
      </div>

      {view === "setup" && (
        <section className="grid gap-5 lg:grid-cols-[1fr_.9fr]">
          <div className="card border border-base-content/15 bg-base-100">
            <div className="card-body">
              <h2 className="card-title">Choose a supported network</h2>
              <p className="text-sm opacity-70">API access and permissions must be verified before connecting an account.</p>
              <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Choose network">
                {(["x", "linkedin", "instagram"] as const).map((id) => (
                  <button key={id} type="button" aria-pressed={platform === id}
                    onClick={() => setPlatform(id)}
                    className={"btn btn-sm " + (platform === id ? "btn-primary" : "btn-outline")}>
                    {id === "x" ? "X" : id === "linkedin" ? "LinkedIn" : "Instagram"}
                  </button>
                ))}
              </div>
              <h3 className="mt-4 font-semibold">Required before activation</h3>
              <ul className="list-disc space-y-3 pl-5 text-sm leading-6">
                {networkRequirements[platform].map((requirement) => <li key={requirement}>{requirement}</li>)}
              </ul>
            </div>
          </div>
          <div className="card border border-base-content/15 bg-base-200">
            <div className="card-body">
              <h2 className="card-title">Current connection state</h2>
              <p className="text-sm opacity-75">Authentication, account linking and tenant-scoped persistence are not deployed. A static page cannot safely receive or retain publishing credentials.</p>
              <div className="divider" />
              <dl className="space-y-3 text-sm">
                <div className="flex flex-wrap justify-between gap-2"><dt>Signed-in account</dt><dd className="font-semibold">Unavailable</dd></div>
                <div className="flex flex-wrap justify-between gap-2"><dt>Authorized networks</dt><dd className="font-semibold">Not connected</dd></div>
                <div className="flex flex-wrap justify-between gap-2"><dt>Live publishing</dt><dd className="font-semibold">Blocked pending durable ledger</dd></div>
              </dl>
              <p className="mt-3 text-xs opacity-65">Credentials belong in a verified Better Auth/server-side workflow and deployment secret store, never in this browser bundle.</p>
            </div>
          </div>
        </section>
      )}

      {view === "schedule" && (
        <section className="card border border-base-content/15 bg-base-100">
          <div className="card-body">
            <h2 className="card-title">Serverless scheduling</h2>
            <p className="max-w-3xl leading-7 opacity-75">
              Azure timer functions can initiate work after an approved schedule is configured.
              Scheduling remains disabled for live posts until a shared PostgreSQL ledger,
              per-account idempotency, reconciliation and safe pause controls are implemented.
              There is no active schedule to inspect or change in this static view.
            </p>
            <p className="text-sm opacity-70">Configured feed sources, limits and timer expressions must be kept server-side and validated before use.</p>
          </div>
        </section>
      )}

      {view === "activity" && (
        <section className="card border border-base-content/15 bg-base-100">
          <div className="card-body">
            <h2 className="card-title">Publication activity</h2>
            <p className="max-w-3xl leading-7 opacity-75">
              No authenticated history service is connected. An ambiguous provider response
              must be recorded as uncertain and reconciled with the authorized account before
              attempting another write. No posts or follower gains are being reported here.
            </p>
            <p className="text-sm opacity-70">Provider receipts do not establish follower growth, reach or engagement.</p>
          </div>
        </section>
      )}

      <footer className="mt-12 border-t border-base-content/15 py-6 text-sm opacity-65">
        Operator-facing foundation only. External provider approvals, authentication, persistence and deployment acceptance remain open.
      </footer>
    </main>
  );
}
