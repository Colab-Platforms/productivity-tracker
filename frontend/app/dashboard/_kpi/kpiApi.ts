// Shapes of the KPI management answers (backend/src/modules/kpi/kpi.service.ts).

export type KpiDef = {
  id: string; companyId: string; company: string; name: string; description: string | null; frequency: string; frequencyLabel: string; active: boolean;
  assignments: { id: string; userId: string; name: string; code: string | null; active: boolean }[];
};
export type KpiList = {
  ready: boolean; canEdit: boolean; frequencies?: { value: string; label: string }[];
  companies: { id: string; name: string }[];
  people: { id: string; name: string; code: string | null; companyId: string; company: string }[];
  kpis: KpiDef[];
};

export type Counts = {
  activities: number; completed: number; partial: number; open: number; deliverables: number; deliverablesReported: number;
  ratedCount: number; averageRating: number | null; activeSeconds: number;
};
export type HistoryRow = Counts & { key: string };
export type KpiSummaryKpi = Counts & {
  assignmentId: string; kpiId: string; name: string; frequency: string; frequencyLabel: string; active: boolean;
  daysWithActivity: number; lastActivityDate: string | null; scheduledDates: number; pendingScheduled: string[];
  history: { daily: HistoryRow[]; weekly: HistoryRow[]; monthly: HistoryRow[] };
};
export type KpiSummaryPerson = Counts & { userId: string; name: string; code: string | null; assignedKpis: number; pendingScheduledCount: number; kpis: KpiSummaryKpi[] };
export type KpiSummary = {
  ready: boolean; from: string; to: string; today: string; people: KpiSummaryPerson[];
  totals: (Counts & { people: number; assignedKpis: number; pendingScheduled: number }) | null;
};

/** 5400 -> "1h 30m". Under a minute reads "<1m"; nothing tracked reads "0m". */
export function hm(seconds: number): string {
  if (!seconds) return "0m";
  if (seconds < 60) return "<1m";
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}
