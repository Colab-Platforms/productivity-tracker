"use client";

// The demo's role switcher in the top-right of the header: "Viewing as: <role>" with a menu of every supported role. Choosing one signs the tester in as that demo
// person instantly (no login) and opens that role's own home. Renders nothing on a normal server (the server only answers the demo info request in demo mode).
import { useEffect, useRef, useState } from "react";
import { exitDemo, getDemoInfo, switchDemoRole, type DemoInfo } from "@/lib/demo";

export default function DemoRoleMenu({ role, name, compact = false }: { role: string; name?: string; compact?: boolean }) {
  const [info, setInfo] = useState<DemoInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { void getDemoInfo().then(setInfo); }, []);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  if (!info) return null;
  const current = info.roles.find((r) => r.role === role)?.label ?? "";
  const choose = async (r: string) => {
    setBusy(true); setErr("");
    try { await switchDemoRole(r); } catch (e) { setErr(e instanceof Error ? e.message : "Could not switch"); setBusy(false); }
  };
  return (
    <div ref={box} className="relative shrink-0" data-testid="demo-role-menu">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="demo-role-trigger"
        className="flex h-9 items-center gap-1.5 rounded-lg bg-amber-100 px-2.5 text-xs font-semibold text-amber-950 ring-1 ring-amber-300 hover:bg-amber-200"
      >
        <span className="rounded bg-amber-500 px-1 py-0.5 text-[10px] font-bold tracking-wide text-white">DEMO</span>
        {!compact && <span className="hidden sm:inline">Viewing as:</span>}
        <span data-testid="demo-current-role">{current || "Role"}</span>
        {name && !compact && <span className="hidden max-w-[9rem] truncate font-normal md:inline" data-testid="demo-current-name">· {name}</span>}
        <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M5 8l5 5 5-5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div role="menu" aria-label="Switch demo role" data-testid="demo-role-list" className="absolute right-0 z-50 mt-1.5 w-52 rounded-xl border border-amber-200 bg-white p-1 shadow-lg">
          <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-slate-500">Switch role (no login)</p>
          {info.roles.map((r) => (
            <button
              key={r.role}
              type="button"
              role="menuitemradio"
              aria-checked={r.role === role}
              disabled={busy || r.role === role}
              onClick={() => void choose(r.role)}
              data-testid={`demo-menu-${r.role}`}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm ${r.role === role ? "bg-amber-50 font-semibold text-amber-900" : "text-slate-700 hover:bg-slate-50"} disabled:opacity-70`}
            >
              {r.label}
              {r.role === role && <span className="text-xs text-amber-700">current</span>}
            </button>
          ))}
          <button type="button" role="menuitem" onClick={exitDemo} data-testid="demo-menu-home" className="mt-1 flex w-full items-center rounded-lg border-t border-amber-100 px-2.5 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">Return to Demo Home</button>
          {err && <p role="alert" className="px-2.5 py-1.5 text-xs text-rose-700">{err}</p>}
        </div>
      )}
    </div>
  );
}
