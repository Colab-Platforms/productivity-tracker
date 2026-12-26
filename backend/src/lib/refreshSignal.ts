import { prisma } from "./prisma.js";
import { emitTaskChange } from "./realtime.js";

// Tell the screens that show a person (attendance board, calendar, timers) to read again. The signal carries no
// content and goes to that person's room, which the managers/HR who can see them are also in. Never throws.
export function signalPerson(userId: string): void {
  emitTaskChange({ taskId: "refresh", ownerId: userId, action: "updated" });
}

// After a leave request or an attendance correction is decided, find whose it is and signal that person.
export async function signalRequestOwner(kind: "leave" | "correction", requestId: string): Promise<void> {
  try {
    const row =
      kind === "leave"
        ? await prisma.leaveRequest.findUnique({ where: { id: requestId }, select: { userId: true } })
        : await prisma.attendanceCorrectionRequest.findUnique({ where: { id: requestId }, select: { userId: true } });
    if (row) signalPerson(row.userId);
  } catch {
    /* a signal problem never fails the action */
  }
}
