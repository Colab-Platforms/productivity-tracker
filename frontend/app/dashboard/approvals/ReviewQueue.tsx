// ===========================================================================
// REVIEW QUEUE — employee-submitted tasks to approve, send back, rate and manage (the "Employee submitted tasks" tab of Daily Tasks)
//
// Two queues, in the order a manager works them: what needs agreeing to
// before anyone starts, and what needs grading now it's finished.
//
// Grading is three buttons, not a form. A manager will do this twenty times
// a day and every extra click is a reason not to bother.
// ===========================================================================

"use client";

import { useEffect, useRef, useState } from "react";
import { useTaskRealtime } from "@/lib/realtime";
import { API_BASE, getToken } from "@/lib/api";
import { todayIso, getPlatformTimezone } from "@/lib/time";
import { plural } from "@/lib/plural";
import { useMe } from "../layout";
import { RevertModal } from "./RevertModal";
import { RateControl, Stars } from "../_ratings/Stars";
import { TimeReviewBox, type TimeReviewData } from "./TimeReviewBox";
import { TaskTimer } from "../_timer/TaskTimer";
import { KpiDetails } from "../_kpi/KpiDetails";
import type { KpiInfo } from "../_kpi/kpiTypes";
import type { TaskTimerData } from "../_timer/TaskTimer";
import { EmployeePicker } from "./EmployeePicker";
import FilterBar from "../_filters/FilterBar";
import { filterQuery, useFilterOptions, useHrFilters } from "../_filters/useHrFilters";
import { buildPeople } from "./people";
import { LateNote, type LateInfo } from "../_late/Late";
import { DeleteTaskModal } from "./DeleteTaskModal";
import { PROGRESS_CHIP_CLASS, PROGRESS_LABEL, PROGRESS_OPTIONS, normalProgress } from "../_progress/progress";
import { DeletedTasks } from "./DeletedTasks";
import { EditedChip } from "../_taskedit/EditedChip";
import { TaskHistoryModal } from "../_taskedit/TaskHistoryModal";
import { CorrectionRequests } from "../_taskedit/CorrectionRequests";

const API = API_BASE;

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${
        typeof window === "undefined" ? "" : getToken() ?? ""
      }`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "That didn't work");
  return data as T;
}

type Task = {
  id: string;
  timer?: TaskTimerData;
  /** KPI, brand, deliverables, links and files when the task is KPI work */
  kpi?: KpiInfo | null;
  timeReview?: TimeReviewData | null;
  title: string;
  description: string | null;
  weight: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  partial?: boolean;
  status: string;
  approvalStatus: string;
  // The manager's star rating (1-5) and comment; null = not rated yet.
  rating: number | null;
  ratingComment: string | null;
  completionNote: string | null;
  reviewNote: string | null;
  rejectionNote: string | null;
  // Set when a manager sent the task back (Partially / Not fully completed). resubmitted = the employee finished it again.
  reopened?: { type: string; label: string; remark: string; resubmitted: boolean } | null;
  personName: string | null;
  isCarriedOver: boolean;
  createdAt: string;
  // Daily task entry: progress is separate from approval. canAct is false for HR/Admin and for managers the task is not tagged to.
  progress?: "TODO" | "IN_PROGRESS" | "COMPLETED" | "BLOCKED" | "NOT_STARTED";
  hoursSpent?: number | null;
  taggedManager?: string | null;
  blockedNote?: string | null;
  approvalNote?: string | null;
  project?: string | null;
  canAct?: boolean;
  // Set when it was submitted for an earlier day: `date` is the original task day, `createdAt` the real submission time.
  late?: LateInfo | null;
  date?: string;
  completedAt?: string | null;
  // The employee edited this task, or asked for a correction (the manager can open the history).
  edited?: { at: string | null; count: number } | null;
  pendingCorrection?: boolean;
};

// Calendar day of a timestamp in the company timezone; used to flag work ticked off after its own day.
function doneDay(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: getPlatformTimezone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

// A task as the queue sends it: the task itself plus who it belongs to (an id, a name and an employee ID).
type Row = Task & { userId: string; who: string; employeeCode: string | null; date: string };

type Queue = {
  date: string; // the company's "today"
  // everyone this person may see, and how many the HR filters leave
  scope?: { orgTotal: number; filteredTotal: number };
  teamSize: number;
  members: { id: string; name: string; employeeCode: string | null }[];
  proposals: Task[];
  toReview: Task[];
  recent: Task[];
  all: Row[];
};

// Every task belongs to exactly ONE of these, so the tab counts always add up to the total in view.
type TabKey = "waiting" | "todo" | "inProgress" | "completed" | "closed" | "deleted";

function bucketOf(t: { approvalStatus?: string | null; status?: string | null }): TabKey {
  const a = String(t.approvalStatus ?? "");
  const st = String(t.status ?? "");
  if (st === "CANCELLED") return "closed"; // withdrawn or cancelled: nothing left to decide, even if it never got an answer
  if (a === "PENDING") return "waiting"; // not agreed yet, whatever its status says
  if (a === "REJECTED") return "closed"; // sent back
  if (st === "IN_PROGRESS") return "inProgress";
  if (st === "COMPLETED") return "completed"; // graded or not
  return "todo";
}

// The dates to ask the server for. null = the default view (today, plus anything older still waiting).
// Days are the company's calendar days, taken from the server's own "today".
function rangeFor(preset: string, today: string, customFrom: string, customTo: string): { from: string; to: string } | null {
  const plus = (iso: string, n: number) => {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  };
  if (preset === "yesterday") return { from: plus(today, -1), to: plus(today, -1) };
  if (preset === "week") return { from: plus(today, -6), to: today };
  if (preset === "thisweek") {
    const [y, m, d] = today.split("-").map(Number);
    const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // Monday = 0
    return { from: plus(today, -dow), to: today };
  }
  if (preset === "month") return { from: today.slice(0, 8) + "01", to: today };
  if (preset === "custom") return customFrom && customTo ? { from: customFrom, to: customTo } : null;
  return null;
}

const WEIGHTS = [
  { value: "LOW", label: "Low", points: 1 },
  { value: "MEDIUM", label: "Medium", points: 4 },
  { value: "HIGH", label: "High", points: 5 },
  { value: "CRITICAL", label: "Critical", points: 5 },
];

const WEIGHT_CHIP: Record<string, string> = {
  LOW: "bg-[#E7F6F1] text-slate-600",
  MEDIUM: "bg-sky-50 text-sky-700",
  HIGH: "bg-amber-50 text-amber-700",
  CRITICAL: "bg-rose-50 text-rose-700",
};

// The endpoint sends the person under several keys and the screen was reading
// one it never sends, so every row showed a blank name. Reading all of them
// means a rename on either side cannot silently empty this column again.
type RowLike = {
  personName?: string | null;
  name?: string | null;
  who?: string | null;
  employee?: string | null;
  employeeCode?: string | null;
  date?: string | null;
  status?: string | null;
  approvalStatus?: string | null;
  id?: string;
  title?: string;
};

function dayLabel(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso + "T00:00:00Z");
  const days = Math.round(
    (new Date(todayIso() + "T00:00:00Z").getTime() - d.getTime()) / 86400000
  );
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  // Past two days an actual date is more useful than "day before yesterday",
  // which stops meaning anything once you are chasing week-old work.
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

function personLabel(t: RowLike): string {
  const who = t.personName || t.name || t.who || t.employee || "Unknown";
  const code = t.employeeCode ? ` (${t.employeeCode})` : "";
  const when = dayLabel(t.date);
  return when ? `${who}${code} · ${when}` : `${who}${code}`;
}
/**
 * `allowEmployee`: the Daily Tasks page sets it for an EMPLOYEE who may approve tasks tagged to them (the approve-tasks capability, a Productivity Supervisor such as Saurabh).
 * The page has already checked that right with the server; without this the screen refused anyone whose role is not Manager, HR or Admin and showed "Approvals are for managers."
 * What the person may see and do is still decided by the server (their tagged tasks, "canAct" per row).
 */
export default function ReviewQueue({ allowEmployee = false }: { allowEmployee?: boolean } = {}) {
  const me = useMe();
  // HR and Admin see every employee of the companies they act on (and can narrow by company, project and reporting manager); a manager sees their
  // own reporting team, as before. Seeing a task is not approving it: only the tagged manager gets the Approve / Send back buttons.
  const staff = me?.role === "HR" || me?.role === "ADMIN";
  const { filters, update, clear, ready } = useHrFilters();
  const { options: filterOptions } = useFilterOptions(filters, update, ready && staff);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [revertFor, setRevertFor] = useState<Row | null>(null);
  // Delete task (soft delete by the tagged manager): the task being deleted, the server's error, and a confirmation line afterwards.
  const [deleteFor, setDeleteFor] = useState<Row | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const [deletedNotice, setDeletedNotice] = useState("");
  const [ratingEdit, setRatingEdit] = useState<string | null>(null); // the task whose saved rating is being changed
  const [comments, setComments] = useState<Record<string, string>>({});
  const [revertError, setRevertError] = useState("");
  const [assignTo, setAssignTo] = useState("");
  const [title, setTitle] = useState("");
  const [weight, setWeight] = useState("MEDIUM");

  // ONE source of truth. Every counter, chip and list on this page is computed from the same rows (the tasks the
  // server returned for the chosen dates) by the same helpers below, so they cannot disagree:
  //   person   - the selected employee's id ("" = Everyone). An id, never a display name: two people can share one.
  //   bucketOf - the ONE tab a task belongs to, so the tabs add up to the total for the selected scope.
  // Changing the person, the tab or the dates never resets the other two.
  const [person, setPerson] = useState<string>("");
  const [preset, setPreset] = useState<string>("default");
  const [customFrom, setCustomFrom] = useState<string>("");
  const [customTo, setCustomTo] = useState<string>("");
  const [tab, setTab] = useState<TabKey>("waiting");
  const [ratingFilter, setRatingFilter] = useState<"all" | "pending" | "rated">("all");
  const [submission, setSubmission] = useState<"all" | "normal" | "late">("all");
  // Progress filter (To Do / In Progress / Completed / Blocked). Progress is the work; approval is the manager's decision, a separate thing.
  const [progressFilter, setProgressFilter] = useState<"all" | "TODO" | "IN_PROGRESS" | "COMPLETED" | "BLOCKED">("all");
  const [reload, setReload] = useState(0);
  const [historyFor, setHistoryFor] = useState<{ id: string; title: string } | null>(null);
  // The company's "today" (from the server). Until the first answer arrives, the browser's own local date.
  const [today, setToday] = useState<string>(() => todayIso());

  // Live updates: when a task of anyone in view changes, the server sends a signal and the SAME reload as an
  // approve/grade click runs (same dates, same person, same tab). While the live connection is up the page
  // polls only as a slow safety net; while it is down it polls every 30 seconds, as it always did.
  const { connected } = useTaskRealtime(() => setReload((n) => n + 1));
  const connectedRef = useRef(connected);
  useEffect(() => {
    connectedRef.current = connected;
  });

  const rows: Row[] = queue?.all ?? [];
  const ofPerson = person ? rows.filter((t) => t.userId === person) : rows;
  const lateCount = ofPerson.filter((t) => !!t.late).length;
  // Normal / Late submissions: narrows the tabs, their counts and the list together, so they still add up.
  const afterSubmission = submission === "all" ? ofPerson : ofPerson.filter((t) => (submission === "late" ? !!t.late : !t.late));
  // Progress filter: narrows the tabs, their counts and the list together; the counts per progress follow the other filters.
  const progressCount = (p: string) => afterSubmission.filter((t) => normalProgress(t.progress) === p).length;
  const inScope = progressFilter === "all" ? afterSubmission : afterSubmission.filter((t) => normalProgress(t.progress) === progressFilter);
  const counts: Record<TabKey, number> = { waiting: 0, todo: 0, inProgress: 0, completed: 0, closed: 0, deleted: 0 };
  for (const t of inScope) counts[bucketOf(t)] += 1;
  // Rating status (Completed tab only): based on the saved rating itself (rating null = no rating saved), never on completion.
  const completedRows = inScope.filter((t) => bucketOf(t) === "completed");
  const pendingRatingCount = completedRows.filter((t) => t.rating == null).length;
  const ratedCount = completedRows.length - pendingRatingCount;
  const listed = inScope.filter((t) => {
    if (bucketOf(t) !== tab) return false;
    if (tab !== "completed" || ratingFilter === "all") return true;
    return ratingFilter === "pending" ? t.rating == null : t.rating != null;
  });

  // The whole reporting team for the dropdown, each with the number of tasks they have in the dates being viewed.
  const pickerPeople = buildPeople(queue?.members ?? [], rows, person);

  const range = rangeFor(preset, today, customFrom, customTo);
  const fq = staff ? filterQuery(filters) : "";
  // An Employee who may approve tasks sees only the tasks tagged to them here (the server also decides what they may see).
  const qs = [range ? `from=${range.from}&to=${range.to}` : "", fq, allowEmployee && me?.role === "EMPLOYEE" ? "taggedOnly=1" : ""].filter(Boolean).join("&");
  const path = `/tasks/review/queue${qs ? `?${qs}` : ""}`;
  const waitingForDates = preset === "custom" && !range; // custom needs both ends before anything is asked

  // The only place the queue is fetched. The same dates are used by the first load, the 30-second refresh and
  // the reload after an approve/grade, so nothing quietly snaps back to "Today".
  useEffect(() => {
    if (waitingForDates || !ready) return;
    let cancelled = false;
    let lastFetch = Date.now();
    const go = async () => {
      try {
        const next = await call<Queue>(path);
        if (cancelled) return;
        lastFetch = Date.now();
        setQueue(next);
        setToday(next.date);
        setError("");
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not load the queue");
      }
    };
    void go();
    const poll = setInterval(() => {
      if (!connectedRef.current || Date.now() - lastFetch > 5 * 60_000) void go();
    }, 30000);
    return () => {
      cancelled = true;
      clearInterval(poll);
    };
  }, [path, waitingForDates, reload, ready]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      setReload((n) => n + 1); // re-ask for the SAME dates
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work");
    } finally {
      setBusy(false);
    }
  }

  async function sendRevert(type: "PARTIAL" | "NOT_FULL", remark: string, reason: "QUALITY" | "REQUIREMENT_CHANGE") {
    if (!revertFor) return;
    setBusy(true);
    setRevertError("");
    try {
      await call<Queue>(`/tasks/review/${revertFor.id}/revert`, "POST", { type, remark, reason });
      setRevertFor(null);
      setReload((n) => n + 1);
    } catch (e) {
      setRevertError(e instanceof Error ? e.message : "That didn't work");
    } finally {
      setBusy(false);
    }
  }

  async function sendDelete(reasonCode: string, note: string) {
    if (!deleteFor) return;
    setBusy(true);
    setDeleteError("");
    try {
      await call<{ ok: boolean }>(`/tasks/review/${deleteFor.id}/delete`, "POST", { reasonCode, note });
      setDeletedNotice(`Deleted "${deleteFor.title}". It is out of the active records and is listed under Deleted tasks.`);
      setDeleteFor(null);
      setReload((n) => n + 1);
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : "That didn't work");
    } finally {
      setBusy(false);
    }
  }

  const allowed = ["MANAGER", "HR", "ADMIN"].includes(me?.role ?? "") || (allowEmployee && me?.role === "EMPLOYEE");

  if (me && !allowed) {
    return (
      <div>
        <div className="rounded-2xl bg-white shadow-[var(--shadow-card)] p-8 text-center text-sm text-slate-600">
          Approvals are for managers.
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Team tasks</h1>
        <p className="mt-1 text-sm text-slate-500">
          Agree the work before it starts, grade it once it's done.
          {queue ? (staff ? ` ${plural(queue.scope?.filteredTotal ?? queue.teamSize, "employee", "employees")} across your companies.` : ` ${plural(queue.teamSize, "person", "people")} in your teams.`) : ""}
        </p>
        <p className={"mt-1.5 inline-flex items-center gap-1.5 text-xs " + (connected ? "text-emerald-600" : "text-amber-600")} aria-live="polite">
          <span className={"h-1.5 w-1.5 rounded-full " + (connected ? "bg-emerald-500" : "bg-amber-400")} />
          {connected ? "Live: changes appear as they happen" : "Reconnecting… checking for changes every 30 seconds"}
        </p>
      </header>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {historyFor && <TaskHistoryModal taskId={historyFor.id} title={historyFor.title} onClose={() => setHistoryFor(null)} />}
      {/* Correction requests waiting for THIS person (the server lists only the ones they may decide; hidden when none). */}
      <CorrectionRequests reloadKey={reload} onDecided={() => setReload((n) => n + 1)} />

      {deleteFor && (
        <DeleteTaskModal
          who={deleteFor.who || personLabel(deleteFor as RowLike)}
          title={deleteFor.title}
          date={deleteFor.date ?? null}
          project={deleteFor.project ?? null}
          rated={deleteFor.rating != null}
          busy={busy}
          error={deleteError}
          onSubmit={(code, note) => void sendDelete(code, note)}
          onCancel={() => setDeleteFor(null)}
        />
      )}
      {deletedNotice && (
        <div role="status" className="flex items-start justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <span className="break-words">{deletedNotice}</span>
          <button type="button" onClick={() => setDeletedNotice("")} className="shrink-0 text-xs underline">Dismiss</button>
        </div>
      )}

      {revertFor && (
        <RevertModal title={revertFor.title} who={personLabel(revertFor as RowLike)} busy={busy} error={revertError} onSubmit={(type, remark, reason) => void sendRevert(type, remark, reason)} onCancel={() => setRevertFor(null)} />
      )}

      {staff && (
        <FilterBar
          filters={filters}
          update={update}
          clear={clear}
          options={filterOptions}
          show={{ company: true, project: true, manager: true }}
          counts={queue?.scope ? { filtered: queue.scope.filteredTotal, total: queue.scope.orgTotal } : null}
        />
      )}

      {/* --- assign ------------------------------------------------------- */}
      {/* --- who, what state, when --------------------------------------- */}
      <section className="rounded-2xl rounded-b-none border border-b-0 border-indigo-100 bg-white">
        {/* who: one searchable dropdown (default Everyone) instead of a row of name chips */}
        <div className="px-4 py-3">
          <EmployeePicker people={pickerPeople} total={rows.length} value={person} onChange={setPerson} everyoneSub={staff ? "All authorized employees" : "The whole reporting team"} />
        </div>

        {/* state + when */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-indigo-50 px-4">
          <div className="flex flex-wrap items-center gap-6">
            {([
              { key: "waiting", label: "Needs approval", n: counts.waiting },
              { key: "todo", label: "To do", n: counts.todo },
              { key: "inProgress", label: "In progress", n: counts.inProgress },
              { key: "completed", label: "Completed", n: counts.completed },
              { key: "closed", label: "Closed", n: counts.closed },
              { key: "deleted", label: "Deleted tasks", n: null },
            ] as { key: TabKey; label: string; n: number | null }[]).map((o) => (
              <button
                key={o.key}
                onClick={() => setTab(o.key)}
                className={`-mb-px flex items-center gap-2 border-b-2 py-3 text-sm transition ${
                  tab === o.key
                    ? "border-indigo-600 font-semibold text-indigo-700"
                    : "border-transparent text-slate-500 hover:text-slate-800"
                }`}
              >
                {o.label}
                {o.n !== null && <span
                  className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium ${
                    tab === o.key
                      ? "bg-indigo-100 text-indigo-700"
                      : "bg-[#E7F6F1] text-slate-500"
                  }`}
                >
                  {o.n}
                </span>}
              </button>
            ))}
          </div>

          <div className={`relative flex flex-wrap items-center gap-2 py-2 ${tab === "deleted" ? "hidden" : ""}`}>
            <select
              value={submission}
              onChange={(e) => setSubmission(e.target.value as "all" | "normal" | "late")}
              aria-label="Submission type"
              className="rounded-xl border border-indigo-100 bg-white px-3 py-1.5 text-sm text-slate-700"
            >
              <option value="all">All submissions ({ofPerson.length})</option>
              <option value="normal">Normal submissions ({ofPerson.length - lateCount})</option>
              <option value="late">Late submissions ({lateCount})</option>
            </select>
            <select
              value={progressFilter}
              onChange={(e) => setProgressFilter(e.target.value as typeof progressFilter)}
              aria-label="Progress"
              className="rounded-xl border border-indigo-100 bg-white px-3 py-1.5 text-sm text-slate-700"
            >
              <option value="all">All progress ({afterSubmission.length})</option>
              {PROGRESS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label} ({progressCount(o.value)})</option>
              ))}
            </select>
            {tab === "completed" && (
              <select
                value={ratingFilter}
                onChange={(e) => setRatingFilter(e.target.value as "all" | "pending" | "rated")}
                aria-label="Rating status"
                className="rounded-xl border border-indigo-100 bg-white px-3 py-1.5 text-sm text-slate-700"
              >
                <option value="all">All Completed Tasks ({completedRows.length})</option>
                <option value="pending">Pending Rating ({pendingRatingCount})</option>
                <option value="rated">Rated ({ratedCount})</option>
              </select>
            )}
            <select
              value={preset}
              onChange={(e) => setPreset(e.target.value)}
              className="rounded-xl border border-indigo-100 bg-white px-3 py-1.5 text-sm text-slate-700"
            >
              <option value="default">Today</option>
              <option value="yesterday">Yesterday</option>
              <option value="week">Last 7 days</option>
              <option value="thisweek">This week</option>
              <option value="month">This month</option>
              <option value="custom">Custom dates</option>
            </select>
          </div>
        </div>

        {preset === "custom" && (
          <div className="flex flex-wrap items-center gap-2 border-t border-indigo-50 px-4 py-3">
            <input
              type="date"
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              className="rounded-xl border border-indigo-100 px-2 py-1 text-xs"
            />
            <span className="text-xs text-slate-400">to</span>
            <input
              type="date"
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
              className="rounded-xl border border-indigo-100 px-2 py-1 text-xs"
            />
          </div>
        )}
      </section>

      {/* --- who and when ------------------------------------------------ */}
      {/* --- proposals ---------------------------------------------------- */}
      {tab === "deleted" && <DeletedTasks />}
      {tab === "waiting" && (
      <section className="overflow-hidden rounded-2xl rounded-t-none bg-white shadow-[var(--shadow-card)]">
        <div className="border-b border-indigo-50 px-5 py-3.5">
          <p className="mt-0.5 text-xs text-slate-400">
            Until you approve these, they don't count for anyone.
          </p>
        </div>

        <ul className="divide-y divide-indigo-50">
          {listed.length === 0 && (
            <li className="px-5 py-8 text-center text-sm text-slate-400">
              Nothing waiting.
            </li>
          )}

          {listed.map((t) => (
            <li key={t.id} className="px-5 py-4">
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-900">{t.title}</p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {personLabel(t as RowLike)}
                    {t.isCarriedOver && " · carried over"}
                  </p>
                  <LateNote date={t.date} late={t.late} forManager />
                <BlockedCallout t={t} />
                <KpiDetails kpi={t.kpi} />
                <div className="mt-1"><EditedChip edited={t.edited} pending={t.pendingCorrection} onHistory={t.edited || t.pendingCorrection ? () => setHistoryFor({ id: t.id, title: t.title }) : undefined} /></div>
                  {t.canAct && (
                    <button type="button" disabled={busy} onClick={() => { setDeleteError(""); setDeleteFor(t as Row); }} className="mt-1 text-xs font-medium text-rose-600 hover:underline disabled:opacity-40">
                      Delete task
                    </button>
                  )}
                  {t.description && (
                    <p className="mt-1 text-xs text-slate-500">{t.description}</p>
                  )}
                  <TaskMeta t={t} />
                </div>

                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
                    WEIGHT_CHIP[t.weight]
                  }`}
                >
                  {t.weight.toLowerCase()}
                </span>

                {t.canAct === false ? (
                  <span className="shrink-0 rounded-xl bg-slate-50 px-3 py-1.5 text-xs text-slate-500">
                    View only{t.taggedManager ? ` · ${t.taggedManager} decides` : ""}
                  </span>
                ) : (
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <input
                    value={comments[t.id] ?? ""}
                    onChange={(e) => setComments({ ...comments, [t.id]: e.target.value })}
                    maxLength={300}
                    aria-label="Comment (optional)"
                    placeholder="Comment (optional)"
                    className="w-40 rounded-xl border border-indigo-100 px-3 py-1.5 text-xs 2xl:w-56"
                  />
                  <button
                    disabled={busy}
                    onClick={() =>
                      run(() =>
                        call<Queue>(`/tasks/review/${t.id}/approve`, "POST", {
                          approve: true,
                          ...(comments[t.id]?.trim() ? { comment: comments[t.id].trim() } : {}),
                        })
                      )
                    }
                    className="rounded-xl bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-700 disabled:opacity-40"
                  >
                    Approve
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      setRejecting(rejecting === t.id ? null : t.id);
                      setReason("");
                    }}
                    className="rounded-xl border border-indigo-200 px-4 py-1.5 text-xs font-medium text-slate-600 transition hover:border-rose-300 hover:text-rose-700 disabled:opacity-40"
                  >
                    Send back
                  </button>
                </div>
                )}
              </div>

              {rejecting === t.id && t.canAct !== false && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    autoFocus
                    placeholder="Why are you sending it back? They'll see this."
                    className="min-w-56 flex-1 rounded-xl border border-indigo-200 px-3 py-2 text-sm outline-none focus:border-indigo-500"
                  />
                  <button
                    disabled={busy || !reason.trim()}
                    onClick={() =>
                      run(async () => {
                        const next = await call<Queue>(
                          `/tasks/review/${t.id}/approve`,
                          "POST",
                          { approve: false, rejectionNote: reason }
                        );
                        setRejecting(null);
                        setReason("");
                        return next;
                      })
                    }
                    className="rounded-xl bg-rose-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-rose-700 disabled:opacity-40"
                  >
                    Send back
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
      )}

      {/* --- to grade ------------------------------------------------------ */}
      {/* --- work already approved -------------------------------------- */}
      {["todo", "inProgress"].includes(tab) && (
      <section className="overflow-hidden rounded-2xl rounded-t-none bg-white shadow-[var(--shadow-card)]">
        <div className="border-b border-indigo-50 px-5 py-3.5">
          <p className="mt-0.5 text-xs text-slate-400">
            What you have already approved, and where it has got to.
          </p>
        </div>

        <ul className="divide-y divide-indigo-50">
          {listed.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm text-slate-900">{t.title}</p>
                <p className="mt-0.5 text-xs text-slate-500">{personLabel(t as RowLike)}</p>
                <LateNote date={t.date} late={t.late} forManager />
                <BlockedCallout t={t} />
                <KpiDetails kpi={t.kpi} />
                <div className="mt-1"><EditedChip edited={t.edited} pending={t.pendingCorrection} onHistory={t.edited || t.pendingCorrection ? () => setHistoryFor({ id: t.id, title: t.title }) : undefined} /></div>
                {t.canAct && (
                  <button type="button" disabled={busy} onClick={() => { setDeleteError(""); setDeleteFor(t as Row); }} className="mt-1 text-xs font-medium text-rose-600 hover:underline disabled:opacity-40">
                    Delete task
                  </button>
                )}
                {t.reopened && !t.reopened.resubmitted && (
                  <p className="mt-1 rounded-lg bg-violet-50 px-2.5 py-1.5 text-xs text-violet-900"><span className="font-medium">Reopened · {t.reopened.label}:</span> {t.reopened.remark}</p>
                )}
                {t.status === "IN_PROGRESS" && <TaskTimer timer={t.timer} status="IN_PROGRESS" compact />}
              </div>
            </li>
          ))}

          {listed.length === 0 && (
            <li className="px-5 py-6 text-center text-xs text-slate-400">
              Nothing here.
            </li>
          )}
        </ul>
      </section>
      )}

      {tab === "completed" && (
      <section className="overflow-hidden rounded-2xl rounded-t-none bg-white shadow-[var(--shadow-card)]">
        <div className="border-b border-indigo-50 px-5 py-3.5">
          <p className="mt-0.5 text-xs text-slate-400">
            Rate each finished task from 1 to 5 stars. A task you have not rated yet scores full marks; stars count as stars out of 5 (4 and 5 stars count as completed).
          </p>
        </div>

        <ul className="divide-y divide-indigo-50">
          {listed.length === 0 && (
            <li className="px-5 py-8 text-center text-sm text-slate-400">
              {ratingFilter === "pending" ? "No tasks are waiting for a rating." : ratingFilter === "rated" ? "No rated tasks." : "Nothing completed."}
            </li>
          )}

          {listed.map((t) => (
            // Two zones: the details take ALL the remaining width, the priority, the actions and the rating share one right column of a sensible width (one stacked column below 1024 px).
            <li key={t.id} className="grid items-start gap-x-8 gap-y-3 px-5 py-4 lg:grid-cols-[minmax(0,1fr)_clamp(21rem,32%,32rem)]">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900">{t.title}</p>
                <p className="mt-0.5 text-xs text-slate-500">{personLabel(t as RowLike)}</p>
                <LateNote date={t.date} late={t.late} forManager />
                <BlockedCallout t={t} />
                <KpiDetails kpi={t.kpi} />
                <div className="mt-1"><EditedChip edited={t.edited} pending={t.pendingCorrection} onHistory={t.edited || t.pendingCorrection ? () => setHistoryFor({ id: t.id, title: t.title }) : undefined} /></div>
                {t.canAct && (
                  <button type="button" disabled={busy} onClick={() => { setDeleteError(""); setDeleteFor(t as Row); }} className="mt-1 text-xs font-medium text-rose-600 hover:underline disabled:opacity-40">
                    Delete task
                  </button>
                )}
                {t.completionNote && (
                  <p className="mt-1 text-xs text-slate-500">
                    Their note: {t.completionNote}
                  </p>
                )}
                {t.status === "COMPLETED" && <TimeReviewBox timer={t.timer} timeReview={t.timeReview} />}
              </div>

              <div className="flex min-w-0 flex-col gap-3 lg:items-end">
              <div className="flex flex-wrap items-center gap-2 lg:justify-end">
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${
                  WEIGHT_CHIP[t.weight]
                }`}
              >
                {t.weight.toLowerCase()}
              </span>

              {t.completedAt && t.date && doneDay(t.completedAt) > t.date && <span className="shrink-0 rounded bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700" title={`Task was for ${t.date}; the employee ticked it done on ${doneDay(t.completedAt)}. Check their note and grade it as you see fit.`}>ticked later · {doneDay(t.completedAt)}</span>}
              {t.reopened?.resubmitted && <span className="shrink-0 rounded bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700" title={`Reopened (${t.reopened.label}) and finished again`}>resubmitted</span>}
              {t.partial && <span className="shrink-0 rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800" title="Partly done: not counted as completed in the Overall Performance Score">partially completed</span>}
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (t.partial) return void run(() => call<Queue>(`/tasks/review/${t.id}/partial`, "POST", { partial: false }));
                  const pct = window.prompt("How much of the work is done and verified? (1 to 99 %)");
                  if (!pct) return;
                  const milestone = window.prompt("Milestone reached (short note, e.g. 'draft finished, review pending')");
                  if (!milestone) return;
                  void run(() => call<Queue>(`/tasks/review/${t.id}/partial`, "POST", { partial: true, percent: Number(pct), milestone }));
                }}
                title={t.partial ? "Remove the partial mark (the task counts as fully completed again)" : "Mark this task as partially completed, with the verified progress and a milestone note"}
                className="shrink-0 rounded-xl border border-amber-300 px-3 py-1.5 text-xs font-medium text-amber-800 transition hover:bg-amber-50 disabled:opacity-40"
              >
                {t.partial ? "Undo partial" : "Mark partial"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => { setRevertError(""); setRevertFor(t as Row); }}
                title="Send this task back to In Progress with a remark"
                className="shrink-0 rounded-xl border border-indigo-200 px-3 py-1.5 text-xs font-medium text-indigo-700 transition hover:bg-indigo-50 disabled:opacity-40"
              >
                Revert / Reopen
              </button>
              </div>
              {t.rating != null && ratingEdit !== t.id ? (
                <div className="flex w-full min-w-0 flex-col gap-1 lg:items-end">
                  <Stars value={t.rating} size={16} />
                  {t.ratingComment && <p className="max-w-full break-words text-xs text-slate-500 [overflow-wrap:anywhere] lg:text-right">“{t.ratingComment}”</p>}
                  <button type="button" disabled={busy} onClick={() => setRatingEdit(t.id)} className="text-xs font-medium text-indigo-700 hover:underline disabled:opacity-40">Change rating</button>
                </div>
              ) : (
                <RateControl
                  key={`${t.id}:${t.rating ?? "none"}`}
                  initial={t.rating}
                  initialComment={t.ratingComment}
                  busy={busy}
                  saveLabel={t.rating != null ? "Update rating" : "Save rating"}
                  showTime
                  timeDefaultMinutes={t.timeReview ? Math.round(t.timeReview.expectedSeconds / 60) : null}
                  onSave={(rating, comment, expectedMinutes) =>
                    run(() => call<Queue>(`/tasks/review/${t.id}/rating`, "POST", { rating, comment: comment || undefined, expectedMinutes })).then(() => setRatingEdit(null))
                  }
                />
              )}
              </div>
            </li>
          ))}
        </ul>
      </section>
      )}

      {/* --- recent -------------------------------------------------------- */}
      {tab === "closed" && (
        <section className="overflow-hidden rounded-2xl rounded-t-none bg-white shadow-[var(--shadow-card)]">
          <div className="border-b border-indigo-50 px-5 py-3.5">
            <p className="mt-0.5 text-xs text-slate-400">
              Work that was sent back or cancelled. It does not count for anyone.
            </p>
          </div>
          <ul className="divide-y divide-indigo-50">
            {listed.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-slate-900">{t.title}</p>
                  <p className="mt-0.5 text-xs text-slate-500">{personLabel(t as RowLike)}</p>
                <LateNote date={t.date} late={t.late} forManager />
                <BlockedCallout t={t} />
                <KpiDetails kpi={t.kpi} />
                <div className="mt-1"><EditedChip edited={t.edited} pending={t.pendingCorrection} onHistory={t.edited || t.pendingCorrection ? () => setHistoryFor({ id: t.id, title: t.title }) : undefined} /></div>
                {t.canAct && (
                  <button type="button" disabled={busy} onClick={() => { setDeleteError(""); setDeleteFor(t as Row); }} className="mt-1 text-xs font-medium text-rose-600 hover:underline disabled:opacity-40">
                    Delete task
                  </button>
                )}
                  {t.rejectionNote && <p className="mt-1 text-xs text-slate-500">Sent back: {t.rejectionNote}</p>}
                </div>
                <span className="shrink-0 rounded px-2 py-0.5 text-xs font-medium bg-rose-50 text-rose-700">
                  {t.approvalStatus === "REJECTED" ? "sent back" : "cancelled"}
                </span>
              </li>
            ))}
            {listed.length === 0 && <li className="px-5 py-6 text-center text-xs text-slate-400">Nothing here.</li>}
          </ul>
        </section>
      )}
    </div>
  );
}
// Why a Blocked task cannot go on, in the employee's own words: shown to the manager on every row, in every tab.
function BlockedCallout({ t }: { t: { progress?: string; blockedNote?: string | null } }) {
  if (t.progress !== "BLOCKED") return null;
  return (
    <p className="mt-1 break-words rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900 [overflow-wrap:anywhere]">
      <span className="font-medium">Blocked:</span> {t.blockedNote ? t.blockedNote : "No reason was written (this task was blocked before a reason was required)."}
    </p>
  );
}

// The task's progress (is the work done?) next to its project, hours and tagged manager. Approval is what this screen decides.
function TaskMeta({ t }: { t: Task }) {
  if (!t.progress) return null;
  const p = { label: PROGRESS_LABEL[t.progress] ?? t.progress, cls: PROGRESS_CHIP_CLASS[t.progress] ?? "bg-slate-100 text-slate-600" };
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
      <span className={`rounded-full px-2 py-0.5 font-medium ${p.cls}`}>{p.label}</span>
      {t.hoursSpent != null && <span className="text-slate-500">{t.hoursSpent} h</span>}
      {t.project && <span className="text-slate-500">· {t.project}</span>}
      {t.taggedManager && <span className="text-slate-500">· Tagged to {t.taggedManager}</span>}
    </div>
  );
}
