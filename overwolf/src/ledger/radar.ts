// Canvas drawing for the radar. Pure drawing against a minimal 2D context interface so it is testable.
import { REACTION_COLOR, project, type View } from "./model";
import type { SweepContact } from "../core/types";

export interface Ctx2D {
  clearRect(x: number, y: number, w: number, h: number): void;
  drawImage(img: CanvasImageSource, x: number, y: number, w: number, h: number): void;
  beginPath(): void; arc(x: number, y: number, r: number, a0: number, a1: number): void;
  rect(x: number, y: number, w: number, h: number): void;
  fill(): void; stroke(): void; fillText(t: string, x: number, y: number): void;
  fillStyle: string | CanvasGradient | CanvasPattern; strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number; font: string; globalAlpha: number;
}

export interface DrawOptions { image: CanvasImageSource | null; selected?: string; labels: boolean; now: number; staleMinutes: number }

export function draw(ctx: Ctx2D, contacts: SweepContact[], v: View, o: DrawOptions): void {
  ctx.clearRect(0, 0, v.w, v.h);
  if (o.image) ctx.drawImage(o.image, 0, 0, v.w, v.h);
  ctx.font = "11px sans-serif";
  for (const c of contacts) {
    const { px, py } = project(c.x, c.y, v);
    const stale = o.staleMinutes > 0 && o.now - c.lastSeen > o.staleMinutes * 60_000;
    ctx.globalAlpha = stale ? 0.4 : 1;
    ctx.fillStyle = REACTION_COLOR[c.reaction];
    ctx.beginPath();
    if (c.kind === "approx") ctx.rect(px - 4, py - 4, 8, 8); else ctx.arc(px, py, 5, 0, Math.PI * 2);
    ctx.fill();
    if (c.guid === o.selected) { ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 2; ctx.stroke(); }
    if (o.labels) { ctx.fillStyle = "#ffffff"; ctx.fillText(c.name, px + 8, py + 4); }
  }
  ctx.globalAlpha = 1;
}
