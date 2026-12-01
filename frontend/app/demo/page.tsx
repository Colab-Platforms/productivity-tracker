"use client";

// /demo: the entry to the demo area. One universal sign-in, then the normal HRMS screens run against the DEMO part of the server (own database, own token).
// Nothing typed here is ever sent to the live sign-in, and a live session is never reused.
import { useEffect, useState } from "react";
import { API_BASE, DEMO_FLAG, demoActive } from "@/lib/api";
import { homeFor } from "@/lib/roleHome";

export default function DemoEntry() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  const base = API_BASE.replace(/\/demo-app$/, "");

  useEffect(() => {
    // A demo tab that is already signed in goes straight in; otherwise find out whether this server has a demo at all.
    if (demoActive() && localStorage.getItem("demo-token")) { window.location.replace("/dashboard"); return; }
    fetch(`${base}/demo-app/demo/info`).then(async (r) => {
      setAvailable(r.ok);
      const info = r.ok ? await r.json().catch(() => null) : null;
      if (info?.open) await enter(); // no demo password is set: go straight in
    }).catch(() => setAvailable(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  async function enter() {
    setOpening(true);
    try {
      const res = await fetch(`${base}/demo-app/demo/enter`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error || "Could not open the demo.");
      sessionStorage.setItem(DEMO_FLAG, "1");
      localStorage.setItem("demo-token", j.token);
      window.location.assign(homeFor(j.user.role, false));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the demo.");
      setOpening(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(""); setBusy(true);
    try {
      const res = await fetch(`${base}/demo-app/demo/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: username.trim(), password }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error || "Could not sign in to the demo.");
      sessionStorage.setItem(DEMO_FLAG, "1");
      localStorage.setItem("demo-token", j.token);
      window.location.assign(homeFor(j.user.role, false));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in to the demo.");
      setBusy(false);
    }
  }

  if (opening && !error) return <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4"><p role="status" className="text-sm text-slate-500">Opening the demo...</p></main>;

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 shadow-[var(--shadow-card)]">
        <div className="rounded-lg bg-amber-100 px-3 py-2 text-center text-xs font-bold tracking-wide text-amber-900">DEMO MODE</div>
        <h1 className="text-xl font-semibold text-slate-900">Avatar HRMS demo</h1>
        <p className="text-sm text-slate-500">Try Admin, HR, Manager and Employee views with entirely fictional data. Nothing here touches the live HRMS.</p>
        {available === false && <p role="alert" className="text-sm text-rose-700">The demo is not available on this server.</p>}
        <label className="block text-sm font-medium text-slate-700">Demo username
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" autoCapitalize="off" className="mt-1 w-full rounded-xl border border-indigo-100 px-3 py-2" />
        </label>
        <label className="block text-sm font-medium text-slate-700">Demo password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" className="mt-1 w-full rounded-xl border border-indigo-100 px-3 py-2" />
        </label>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <button type="submit" disabled={busy || available === false || !username || !password} className="w-full rounded-xl bg-indigo-600 px-4 py-2 font-medium text-white hover:bg-indigo-700 disabled:opacity-60">{busy ? "Opening demo..." : "Open demo"}</button>
        <a href="/login" className="block text-center text-sm text-slate-500 hover:underline">Back to the real sign-in</a>
      </form>
    </main>
  );
}
