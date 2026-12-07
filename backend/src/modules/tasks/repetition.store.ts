// Repetitive task detection: is the feature's table there, and the Admin's threshold. Every function tolerates "table does not exist" (before the
// migration nothing is detected and every screen behaves as before).
import { prisma } from "../../lib/prisma.js";
import { DEFAULT_SETTINGS, type Settings } from "./repetition.logic.js";

export const isMissingTable = (e: unknown) => {
  const code = (e as { code?: unknown })?.code;
  const msg = e instanceof Error ? e.message : "";
  return code === "P2021" || (/repetition_/.test(msg) && /does not exist|relation/.test(msg));
};

let readyValue = false;
let checkedAt = 0;
export async function repetitionReady(): Promise<boolean> {
  if (readyValue) return true;
  if (Date.now() - checkedAt < 15_000) return false;
  checkedAt = Date.now();
  try {
    await Promise.all([prisma.repetitionFlag.findFirst({ select: { id: true } }), prisma.repetitionFlagTask.findFirst({ select: { id: true } }), prisma.repetitionFlagEvent.findFirst({ select: { id: true } })]);
    readyValue = true;
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    readyValue = false;
  }
  return readyValue;
}

/** The Admin's threshold (3 similar submissions within 7 days at 60% by default). No row = the defaults. */
export async function loadSettings(): Promise<Settings> {
  try {
    const r = await prisma.repetitionSettings.findUnique({ where: { id: "global" } });
    return r ? { enabled: r.enabled, minCount: r.minCount, windowDays: r.windowDays, similarityPct: r.similarityPct } : { ...DEFAULT_SETTINGS };
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    return { ...DEFAULT_SETTINGS };
  }
}

let notesValue = false;
let notesCheckedAt = 0;
/** Is the notes table there (migration 20261118120000)? Without it explanations, HR observations and escalation to Admin answer "not switched on yet". */
export async function notesReady(): Promise<boolean> {
  if (notesValue) return true;
  if (Date.now() - notesCheckedAt < 15_000) return false;
  notesCheckedAt = Date.now();
  try {
    await prisma.repetitionFlagNote.findFirst({ select: { id: true } });
    notesValue = true;
  } catch (e) {
    if (!isMissingTable(e) && !/repetition_flag_notes/.test(e instanceof Error ? e.message : "")) throw e;
    notesValue = false;
  }
  return notesValue;
}

let acksValue = false;
let acksCheckedAt = 0;
/** Is the acknowledgement table there (migration 20261207100000)? Without it nothing is hidden and "mark as noticed" answers "not switched on yet". */
export async function acksReady(): Promise<boolean> {
  if (acksValue) return true;
  if (Date.now() - acksCheckedAt < 15_000) return false;
  acksCheckedAt = Date.now();
  try {
    await prisma.$queryRaw`select 1 from "repetition_flag_acks" limit 1`;
    acksValue = true;
  } catch (e) {
    if (!/repetition_flag_acks/.test(e instanceof Error ? e.message : "") && (e as { code?: unknown })?.code !== "P2021") throw e;
    acksValue = false;
  }
  return acksValue;
}
