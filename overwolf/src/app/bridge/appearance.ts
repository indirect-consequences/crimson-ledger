// Port of internal/config/appearance.go: same defaults, presets, ranges and messages (the page is the Go page).
export type Palette = Record<string, string>;
export interface Appearance {
  scheme?: string; palette?: string; custom?: Record<string, string>; shapes?: Record<string, string>;
  dot_size?: number; selected_ring?: number; outline?: string; stale?: string; stale_minutes?: number; approx?: string;
  labels?: string; show_trails?: boolean; trail_style?: string; trail_width?: number; trail_dot?: number;
  trail_fade?: boolean; trail_arrow?: boolean; gap_minutes?: number; grid?: string; map_opacity?: number;
  background?: string; density?: string; shape_only?: boolean; reduce_motion?: boolean; ui_scale?: number; neutral_as_hostile?: boolean;
}

export const COLOR_KEYS = ["friendly", "hostile", "neutral", "stale", "trail", "selection", "background"];
export const TRACK_KEYS = ["track1", "track2", "track3", "track4", "track5", "track6", "track7", "track8"];

const withTracks = (base: Palette, t: string[]): Palette => { const o: Palette = { ...base }; TRACK_KEYS.forEach((k, i) => { o[k] = t[i] as string; }); return o; };

export function presets(): Record<string, Palette> {
  return {
    default: withTracks({ friendly: "#3b82f6", hostile: "#ef4444", neutral: "#f59e0b", stale: "#6b7280", trail: "#e0455b", selection: "#ffffff", background: "#0a0d12" },
      ["#332288", "#88ccee", "#44aa99", "#117733", "#999933", "#882255", "#aa4499", "#ddcc77"]),
    colorblind: withTracks({ friendly: "#0072b2", hostile: "#d55e00", neutral: "#e69f00", stale: "#7a7a7a", trail: "#cc79a7", selection: "#ffffff", background: "#0a0d12" },
      ["#0072b2", "#e69f00", "#009e73", "#cc79a7", "#56b4e9", "#d55e00", "#f0e442", "#999999"]),
    highcontrast: withTracks({ friendly: "#00ffff", hostile: "#ff3030", neutral: "#ffff00", stale: "#9a9a9a", trail: "#ff00ff", selection: "#ffffff", background: "#000000" },
      ["#00ffff", "#ffff00", "#00ff00", "#ff00ff", "#ff8800", "#ffffff", "#8888ff", "#ff8888"]),
    mono: withTracks({ friendly: "#ffffff", hostile: "#ffffff", neutral: "#bbbbbb", stale: "#666666", trail: "#dddddd", selection: "#ffffff", background: "#0a0d12" },
      ["#ffffff", "#dddddd", "#bbbbbb", "#999999", "#eeeeee", "#cccccc", "#aaaaaa", "#888888"]),
  };
}

export function appearanceDefaults(): Required<Omit<Appearance, "custom">> {
  return {
    scheme: "system", palette: "default", shapes: { friendly: "circle", hostile: "diamond", neutral: "square" },
    dot_size: 5, selected_ring: 9, outline: "thin", stale: "dim", stale_minutes: 5, approx: "filled", labels: "hover",
    show_trails: true, trail_style: "dashed", trail_width: 2, trail_dot: 3, trail_fade: true, trail_arrow: true, gap_minutes: 15,
    grid: "off", map_opacity: 100, background: "map", density: "comfortable", shape_only: false, reduce_motion: false, ui_scale: 100, neutral_as_hostile: false,
  };
}

/** Every unset (missing, empty or zero) field replaced by its default, like Appearance.Resolved. */
export function resolved(a: Appearance): Appearance {
  const d = appearanceDefaults() as Record<string, unknown>;
  const out: Record<string, unknown> = { ...a };
  for (const [k, def] of Object.entries(d)) {
    const v = out[k];
    if (k === "shapes") continue;
    if (v === undefined || v === null || v === "" || v === 0) out[k] = def;
  }
  out["shapes"] = { ...appearanceDefaults().shapes, ...(a.shapes ?? {}) };
  return out as Appearance;
}

const ONE_OF: Record<string, string[]> = {
  scheme: ["system", "light", "dark"], outline: ["none", "thin", "thick"], stale: ["dim", "hollow", "grey"], approx: ["filled", "hollow"],
  labels: ["none", "hover", "always"], trail_style: ["solid", "dashed", "dotted"], grid: ["off", "on"], background: ["map", "panel", "rings"], density: ["compact", "comfortable"],
};
const RANGE: Record<string, [number, number]> = {
  dot_size: [3, 12], selected_ring: [5, 20], stale_minutes: [1, 120], trail_width: [1, 4], trail_dot: [1, 6], gap_minutes: [1, 240], map_opacity: [30, 100], ui_scale: [90, 150],
};
const SHAPES = ["circle", "diamond", "square", "triangle", "cross"];
const REACTIONS = ["friendly", "hostile", "neutral"];
const ctx = "viewer.json appearance";

/** null when valid, else the message Appearance.Validate would give. */
export function validateAppearance(a: Appearance): string | null {
  const r = a as Record<string, unknown>;
  for (const [f, allowed] of Object.entries(ONE_OF)) {
    const v = r[f];
    if (v !== undefined && v !== "" && !allowed.includes(v as string)) return `${ctx}: ${f} must be one of [${allowed.join(" ")}]`;
  }
  for (const [f, [lo, hi]] of Object.entries(RANGE)) {
    const v = r[f];
    if (v !== undefined && v !== 0 && !(typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi)) return `${ctx}: ${f} must be between ${lo} and ${hi} (got ${String(v)})`;
  }
  if (a.palette && a.palette !== "custom" && !(a.palette in presets())) return `${ctx}: palette must be a preset name or custom`;
  for (const [k, v] of Object.entries(a.shapes ?? {})) if (!REACTIONS.includes(k) || !SHAPES.includes(v)) return `${ctx}: shapes must map friendly, hostile or neutral to one of [${SHAPES.join(" ")}]`;
  const valid = [...COLOR_KEYS, ...TRACK_KEYS];
  for (const [k, v] of Object.entries(a.custom ?? {})) {
    if (!valid.includes(k)) return `${ctx}: unknown custom colour "${k}"`;
    if (!/^#[0-9a-fA-F]{6}$/.test(v)) return `${ctx}: custom colour ${k} must look like #rrggbb`;
  }
  return null;
}

export function validTimeZone(z: string): boolean {
  if (z === "" || z === "local" || z === "UTC") return true;
  if (z.length > 64) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: z }); return true; } catch { return false; }
}
