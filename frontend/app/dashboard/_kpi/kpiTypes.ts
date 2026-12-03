// Shapes the server sends for KPI work (see backend/src/modules/kpi). A KPI is a named recurring duty with no numeric target.

export type MyKpi = { assignmentId: string; kpiId: string; name: string; description: string | null; frequency: string; frequencyLabel: string; scheduledDates: string[] };

export type KpiInfo = {
  kpiId: string; kpiName: string; frequency: string; frequencyLabel: string; brand: string | null;
  deliverablesCount: number | null; deliverablesNote: string | null; links: string[];
  files: { id: string; fileName: string; mimeType: string; fileSize: number }[];
};

/** What the task form keeps while the person fills in the KPI block. */
export type KpiFormState = {
  kpiId: string; brand: string; deliverablesCount: string; deliverablesNote: string; linksText: string;
  files: { fileName: string; data: string; size: number }[];
};
export const EMPTY_KPI_FORM: KpiFormState = { kpiId: "", brand: "", deliverablesCount: "", deliverablesNote: "", linksText: "", files: [] };

export const MAX_KPI_FILES = 5;
export const MAX_KPI_TOTAL_BYTES = 10 * 1024 * 1024;

/** The fields to add to a task request. Nothing is sent unless a KPI is chosen. */
export function kpiPayload(s: KpiFormState): Record<string, unknown> {
  if (!s.kpiId) return {};
  const links = s.linksText.split(/\r?\n|,/).map((x) => x.trim()).filter(Boolean);
  return {
    kpiId: s.kpiId,
    ...(s.brand.trim() ? { brand: s.brand.trim() } : {}),
    ...(s.deliverablesCount.trim() !== "" ? { deliverablesCount: Number(s.deliverablesCount) } : {}),
    ...(s.deliverablesNote.trim() ? { deliverablesNote: s.deliverablesNote.trim() } : {}),
    ...(links.length ? { links } : {}),
    ...(s.files.length ? { attachments: s.files.map((f) => ({ fileName: f.fileName, data: f.data })) } : {}),
  };
}

/** A reason the KPI block cannot be sent yet, or null. (The server checks everything again.) */
export function kpiProblem(s: KpiFormState): string | null {
  if (!s.kpiId) return null;
  if (s.deliverablesCount.trim() !== "") {
    const n = Number(s.deliverablesCount);
    if (!Number.isInteger(n) || n < 0 || n > 10000) return "Deliverables completed must be a whole number (0 or more).";
  }
  const links = s.linksText.split(/\r?\n|,/).map((x) => x.trim()).filter(Boolean);
  if (links.length > 10) return "Add at most 10 links.";
  for (const l of links) if (!/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(l)) return `"${l.slice(0, 40)}" is not a web address (start it with https://).`;
  return null;
}

export function readFileAsDataUrl(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("Could not read that file."));
    r.readAsDataURL(f);
  });
}

export const prettySize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
