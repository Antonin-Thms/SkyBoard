import type { ViewTransform } from "@/lib/gestures/transform";
import type { NormalizedPoint } from "@/lib/sync/protocol";

/** Écart en dessous duquel on considère la cible atteinte. */
const ZOOM_LOG_EPSILON = 1e-4;
const PAN_EPSILON = 1e-5;

/** Fraction du chemin à parcourir en dt ms (indépendante du nombre d'images/s). */
export function smoothingAlpha(dtMs: number, tauMs: number): number {
  if (tauMs <= 0) return 1;
  return 1 - Math.exp(-Math.max(0, dtMs) / tauMs);
}

/**
 * Rapproche la vue affichée de la vue cible (interpolation exponentielle).
 * Le zoom est interpolé en logarithme : un zoom ×2 → ×4 a la même allure
 * qu'un ×1 → ×2. Renvoie `done` quand la cible est atteinte.
 */
export function smoothView(
  current: ViewTransform,
  target: ViewTransform,
  dtMs: number,
  tauMs: number,
): { view: ViewTransform; done: boolean } {
  const a = smoothingAlpha(dtMs, tauMs);
  const logCur = Math.log(current.zoom);
  const logTarget = Math.log(target.zoom);
  const logZoom = logCur + (logTarget - logCur) * a;
  const panX = current.panX + (target.panX - current.panX) * a;
  const panY = current.panY + (target.panY - current.panY) * a;

  const done =
    Math.abs(logTarget - logZoom) < ZOOM_LOG_EPSILON &&
    Math.abs(target.panX - panX) < PAN_EPSILON &&
    Math.abs(target.panY - panY) < PAN_EPSILON;
  return done ? { view: { ...target }, done } : { view: { zoom: Math.exp(logZoom), panX, panY }, done };
}

export function smoothPoint(
  current: NormalizedPoint,
  target: NormalizedPoint,
  dtMs: number,
  tauMs: number,
): { point: NormalizedPoint; done: boolean } {
  const a = smoothingAlpha(dtMs, tauMs);
  const x = current.x + (target.x - current.x) * a;
  const y = current.y + (target.y - current.y) * a;
  const done = Math.abs(target.x - x) < PAN_EPSILON && Math.abs(target.y - y) < PAN_EPSILON;
  return { point: done ? { ...target } : { x, y }, done };
}

/** Au-delà de cet écart entre deux états, c'est un nouveau geste : pas une cadence. */
const GESTURE_GAP_MS = 400;
/** Lissage maximal : même très saccadés, les états ne sont pas suivis plus mollement. */
export const MAX_ADAPTIVE_TAU_MS = 140;

/**
 * Cadence d'arrivée des états (moyenne glissante de l'écart entre deux
 * états d'un même geste). Sur la liaison directe, les états arrivent
 * régulièrement (~30/s) ; par Internet ils arrivent souvent par paquets.
 */
export class ArrivalRate {
  private last = Number.NEGATIVE_INFINITY;
  private avg: number | null = null;

  /** Note l'arrivée d'un état à `now` (ms). */
  note(now: number): void {
    const gap = now - this.last;
    this.last = now;
    if (gap > GESTURE_GAP_MS || gap < 0) return;
    // Écarts plus longs que la moyenne pris en compte plus vite (paquets).
    const k = this.avg === null ? 1 : gap > this.avg ? 0.4 : 0.15;
    this.avg = this.avg === null ? gap : this.avg + (gap - this.avg) * k;
  }

  /** Écart moyen entre deux états (ms), ou null si pas encore mesuré. */
  get interval(): number | null {
    return this.avg;
  }
}

/**
 * Constante de lissage adaptée à la cadence des états : réactive quand ils
 * arrivent régulièrement, plus étalée quand ils arrivent par à-coups, pour
 * que le mouvement glisse d'un état au suivant au lieu de sauter.
 */
export function adaptiveTau(baseTauMs: number, intervalMs: number | null): number {
  if (intervalMs === null) return baseTauMs;
  return Math.min(MAX_ADAPTIVE_TAU_MS, Math.max(baseTauMs, intervalMs * 0.8));
}
