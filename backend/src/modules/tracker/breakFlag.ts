// "Could anyone be on a break right now?" so the every-minute long-break watch can skip the database when the answer is no.
// Starts true (unknown after a restart). The 15-minute scheduler also marks it, in case a break was started by another server process.
let open = true;
let generation = 0;

export const breakMayBeOpen = () => open;
export const breakGeneration = () => generation;
export function markBreakOpen(): void {
  open = true;
  generation += 1;
}
/** The watch found nobody on a break. Ignored if a break started while it was looking. */
export function markNoBreaks(seen: number): void {
  if (seen === generation) open = false;
}
