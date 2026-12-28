"use client";

// Shared bits of the Recruit CRM screens: the "who am I here" call, wording for stages and call outcomes, and small display helpers.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiGet } from "@/lib/api";

export type RecruitMe = { ready: boolean; allowed: boolean; isHr: boolean; isRecruiter: boolean; companies: { id: string; name: string }[]; defaultCompanyId?: string };

/** Asks the server who may use the CRM. Anyone not allowed is sent back to the dashboard (the server refuses them anyway). */
export function useRecruitMe(opts: { hrOnly?: boolean } = {}) {
  const router = useRouter();
  const [me, setMe] = useState<RecruitMe | null>(null);
  useEffect(() => {
    apiGet<RecruitMe>("/recruit/me").then(setMe).catch(() => setMe({ ready: false, allowed: false, isHr: false, isRecruiter: false, companies: [] }));
  }, []);
  const denied = me !== null && (!me.allowed || (opts.hrOnly && !me.isHr));
  useEffect(() => {
    if (denied) router.replace("/dashboard");
  }, [denied, router]);
  return { me, ok: me !== null && !denied };
}

export const DISPOSITIONS: { key: string; label: string; tone: string }[] = [
  { key: "RINGING", label: "Ringing", tone: "bg-slate-100 text-slate-700" },
  { key: "BUSY", label: "Busy", tone: "bg-slate-100 text-slate-700" },
  { key: "CALLBACK", label: "Callback", tone: "bg-amber-100 text-amber-800" },
  { key: "FOLLOW_UP", label: "Follow up / JD shared", tone: "bg-amber-100 text-amber-800" },
  { key: "SHORTLISTED", label: "Shortlisted", tone: "bg-emerald-100 text-emerald-800" },
  { key: "REJECTED", label: "Rejected", tone: "bg-rose-100 text-rose-800" },
  { key: "NOT_INTERESTED", label: "Not interested", tone: "bg-rose-100 text-rose-800" },
  { key: "CALL_REJECTED", label: "Call rejected / Voicemail", tone: "bg-slate-100 text-slate-700" },
];
export const dispLabel = (k: string | null) => DISPOSITIONS.find((d) => d.key === k)?.label ?? "Not called yet";
export const dispTone = (k: string | null) => DISPOSITIONS.find((d) => d.key === k)?.tone ?? "bg-slate-100 text-slate-500";

export const STAGE_LABEL: Record<string, string> = { NEW: "New", CALLING: "Calling", SHORTLISTED: "Shortlisted", INTERVIEW: "Interview", SELECTED: "Selected", CLOSED: "Closed", ONBOARDED: "Onboarded" };
export const STAGE_TONE: Record<string, string> = {
  NEW: "bg-indigo-100 text-indigo-800", CALLING: "bg-sky-100 text-sky-800", SHORTLISTED: "bg-emerald-100 text-emerald-800", INTERVIEW: "bg-violet-100 text-violet-800",
  SELECTED: "bg-green-200 text-green-900", CLOSED: "bg-slate-200 text-slate-700", ONBOARDED: "bg-teal-200 text-teal-900",
};

export function Chip({ tone, children }: { tone: string; children: React.ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${tone}`}>{children}</span>;
}

/** An ISO UTC time shown in the viewer's own zone: "28 Dec, 10:30 am". */
export function when(iso: string | null | undefined) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
}

export const inputCls = "h-10 w-full rounded-xl border border-indigo-100 bg-[var(--card)] px-3 text-sm text-slate-900 outline-none focus:border-indigo-400";
export const areaCls = "w-full rounded-xl border border-indigo-100 bg-[var(--card)] px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-400";
export const btnPrimary = "inline-flex h-10 items-center justify-center rounded-xl bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50";
export const btnGhost = "inline-flex h-10 items-center justify-center rounded-xl border border-indigo-100 bg-[var(--card)] px-4 text-sm font-medium text-slate-700 hover:bg-[var(--nav-hover)] disabled:opacity-50";
export const btnDanger = "inline-flex h-10 items-center justify-center rounded-xl border border-rose-200 px-4 text-sm font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50";

export const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

export function NotReady() {
  return (
    <div className="rounded-2xl bg-[var(--card)] p-8 text-center shadow-[var(--shadow-card)]">
      <p className="text-base font-semibold text-slate-900">The Recruit CRM is not switched on yet</p>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">An administrator needs to finish the database update on this server first.</p>
    </div>
  );
}

/** Turns a file chosen in the browser into base64 text (no data: prefix). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("The file could not be read."));
    r.readAsDataURL(file);
  });
}
export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("The file could not be read."));
    r.readAsDataURL(file);
  });
}
