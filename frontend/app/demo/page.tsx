"use client";

// /demo: the demo landing screen. No username, no password, no registration. "Start Demo" opens the Admin view of a fictional company; the normal HRMS screens then
// run against the DEMO part of the server (its own database, its own signing key). Exiting the demo comes back here and clears the demo session.
// If the server has no demo (or it is locked with a password), this page only says so and never touches real sign-in or real data.
import { useEffect, useState } from "react";
import { API_BASE, DEMO_FLAG, demoActive } from "@/lib/api";
import { homeFor } from "@/lib/roleHome";

type State = "checking" | "ready" | "starting" | "unavailable" | "locked" | "error";

export default function DemoEntry() {
  const [state, setState] = useState<State>("checking");
  const [error, setError] = useState("");
  const [resume, setResume] = useState(false);
  const base = API_BASE.replace(/\/demo-app$/, "");

  useEffect(() => {
    // A demo tab that is still signed in can continue where it was (it is only offered, never forced: the landing page stays reachable).
    try { setResume(demoActive() && !!localStorage.getItem("demo-token")); } catch { /* storage blocked */ }
    let live = true;
    (async () => {
      try {
        const info = await fetch(`${base}/demo-app/demo/info`);
        if (!info.ok) { if (live) setState("unavailable"); return; }
        const j = await info.json().catch(() => null);
        if (live) setState(j?.open ? "ready" : "locked");
      } catch {
        if (live) { setError("Could not reach the server."); setState("error"); }
      }
    })();
    return () => { live = false; };
  }, [base]);

  async function start() {
    setState("starting"); setError("");
    try {
      const res = await fetch(`${base}/demo-app/demo/enter`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || "Could not open the demo.");
      sessionStorage.setItem(DEMO_FLAG, "1");
      localStorage.setItem("demo-token", body.token);
      window.location.assign(homeFor(body.user.role, false));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open the demo."); setState("error");
    }
  }

  const blocked = state === "unavailable" || state === "locked" || state === "error";
  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--background)] p-4">
      <div className="w-full max-w-lg space-y-5 rounded-2xl bg-white p-8 text-center shadow-[var(--shadow-card)]">
        <div className="mx-auto inline-flex rounded-lg bg-amber-100 px-3 py-1.5 text-xs font-bold tracking-wide text-amber-900" data-testid="demo-landing-badge">DEMO MODE</div>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Avatar HRMS</h1>
          <p className="mt-2 text-sm text-slate-600">Explore the HRMS using sample data. No sign-in is needed: you open as an Admin of a fictional company and can switch between Admin, HR, Manager and Employee at any time from the top bar.</p>
        </div>

        {!blocked ? (
          <div className="space-y-2">
            <button type="button" onClick={() => void start()} disabled={state !== "ready"} data-testid="demo-start"
              className="w-full rounded-xl bg-indigo-600 px-6 py-3 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:opacity-50">
              {state === "starting" ? "Opening the demo..." : state === "checking" ? "Checking..." : "Start Demo"}
            </button>
            {resume && state === "ready" && (
              <button type="button" onClick={() => window.location.assign("/dashboard")} data-testid="demo-continue" className="w-full rounded-xl border border-indigo-100 px-6 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
                Continue the demo I already opened
              </button>
            )}
          </div>
        ) : (
          <p role="alert" data-testid="demo-blocked" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {state === "unavailable" ? "The demo is not switched on for this server yet." : state === "locked" ? "This demo is locked. Ask the owner to open it." : error}
          </p>
        )}

        <p data-testid="demo-notice" className="rounded-xl bg-slate-50 px-4 py-3 text-xs text-slate-600">
          This is a demonstration environment. All displayed data is fictional. Nothing you do here is saved to, or can reach, the real HRMS.
        </p>
        {blocked && <a href="/login" className="block text-sm text-slate-500 hover:underline">Go to the real sign-in</a>}
      </div>
    </main>
  );
}
