// Picking the combat log to follow. Pure helpers; the Overwolf adapters call them.

const LOG_RE = /^WoWCombatLog(?:-(\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2}))?.*\.txt$/i;

/** Newest WoWCombatLog*.txt by the timestamp in its name (WoWCombatLog-MMDDYY_HHMMSS.txt); falls back to name order. */
export function newestLogName(names: string[]): string | undefined {
  const key = (n: string): string => {
    const m = LOG_RE.exec(n);
    if (!m) return "";
    const [, mo, d, y, hh, mm, ss] = m;
    return mo ? `${y}${mo}${d}${hh}${mm}${ss}` : "000000000000";
  };
  return names.filter((n) => LOG_RE.test(n)).sort((a, b) => key(a).localeCompare(key(b)) || a.localeCompare(b)).at(-1);
}

/** Where WoW usually keeps combat logs on Windows (Overwolf is Windows only), most likely first. */
export const CANDIDATE_LOG_DIRS: readonly string[] = [
  "C:\\Program Files (x86)\\World of Warcraft\\_forever_\\Logs",
  "C:\\Program Files\\World of Warcraft\\_forever_\\Logs",
  "C:\\Program Files (x86)\\World of Warcraft\\_retail_\\Logs",
  "C:\\Program Files\\World of Warcraft\\_retail_\\Logs",
];

export const joinPath = (dir: string, name: string): string => dir.replace(/[\\/]+$/, "") + "\\" + name;
