// Pure helpers for reading a reporting manager written in a sheet ("jayesh sir", "Mr. Jayesh Ahire"). No database.
export const normMgr = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** The name with a form of address (sir, madam, mam, ma'am, mr, mrs, ms, miss, dr, shri, smt) and dots removed. */
export function stripAddress(name: string): string {
  return normMgr(name.replace(/\b(sir|ma'?am|mam|madam|mr|mrs|ms|miss|dr|shri|smt)\b\.?/gi, " ").replace(/\./g, " "));
}
