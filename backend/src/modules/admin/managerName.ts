// Pure helpers for reading a reporting manager written in a sheet ("jayesh sir", "Mr. Jayesh Ahire"). No database.
export const normMgr = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** The name with a form of address (sir, madam, mam, ma'am, mr, mrs, ms, miss, dr, shri, smt) and dots removed. */
export function stripAddress(name: string): string {
  return normMgr(name.replace(/\b(sir|ma'?am|mam|madam|mr|mrs|ms|miss|dr|shri|smt)\b\.?/gi, " ").replace(/\./g, " "));
}

/**
 * Is `word` one whole word of the person's full name? A record may store "Md" as the first name and "Faizan Qureshi" as the last, so a sheet that says just
 * "Faizan" (or "Faizan sir") must still find him. Used only when the exact name did not match, and only accepted when exactly one active Manager or Admin fits.
 */
export function hasNameWord(firstName: string, lastName: string, written: string): boolean {
  const have = normMgr(`${firstName} ${lastName}`).split(" ");
  const want = normMgr(written).split(" ").filter(Boolean);
  return want.length > 0 && want.every((w) => have.includes(w)); // "Faizan", or "Faizan Qureshi" for "Md Faizan Qureshi": every written word is a whole word of the name
}
