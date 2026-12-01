"use client";

// /demo: opens the demo straight away, with no sign-in. The normal HRMS screens then run against the DEMO part of the server (own database, own token).
// There is no username or password here. If the server has no demo (or it is locked with a password), this page only says so.
import { useEffect, useState } from "react";
import { API_BASE, DEMO_FLAG, demoActive } from "@/lib/api";
import { homeFor } from "@/lib/roleHome";

type State = "opening" | "unavailable" | "locked" | "error";

export default function DemoEntry() {
  const [state, setState] = useState<State>("opening");
  const [error, setError] = useState("");
  const base = API_BASE.replace(/\/demo-app$/, "");

  useEffect(() => {
    // A demo tab that is already open goes straight back in.
    if (demoActive() && localStorage.getItem("demo-token")) { window.location.replace("/dashboard"); return; }
    let live = true;
    (async () => {
      try {
        const info = await fetch(`${base}/demo-app/demo/info`);
        if (!info.ok) { if (live) setState("unavailable"); return; }
        const j = await info.json().catch(() => null);
        if (!j?.open) { if (live) setState("locked"); return; }
        const res = await fetch(`${base}/demo-app/demo/enter`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.error || "Could not open the demo.");
        sessionStorage.setItem(DEMO_FLAG, "1");
        localStorage.setItem("demo-token", body.token);
        window.location.assign(homeFor(body.user.role, false));
      } catch (e) {
        if (live) { setError(e instanceof Error ? e.message : "Could not open the demo."); setState("error"); }
      }
    })();
    return () => { live = false; };
  }, [base]);

  const message =
    state === "opening" ? "Opening the demo..."
    : state === "unavailable" ? "The demo is not switched on for this server yet."
    : state === "locked" ? "This demo is locked. Ask the owner to open it."
    : error;

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-sm space-y-3 rounded-2xl bg-white p-6 text-center shadow-[var(--shadow-card)]">
        <div className="rounded-lg bg-amber-100 px-3 py-2 text-xs font-bold tracking-wide text-amber-900">DEMO MODE</div>
        <p role={state === "opening" ? "status" : "alert"} className={`text-sm ${state === "opening" ? "text-slate-500" : "text-rose-700"}`}>{message}</p>
        {state !== "opening" && <a href="/login" className="block text-sm text-slate-500 hover:underline">Go to the real sign-in</a>}
      </div>
    </main>
  );
}
