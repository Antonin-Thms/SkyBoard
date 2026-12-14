"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageView } from "@/components/viewer/page-view";
import type { Stroke } from "@/lib/annotations/model";
import type { Rotation } from "@/lib/database.types";
import type { NormalizedPoint } from "@/lib/sync/protocol";
import type { Size } from "@/lib/viewer/fit";
import type { ViewerDocument } from "@/lib/viewer/types";
import type { DeviceKind } from "@/lib/device/kind";
import { DEVICE_GESTURE_OVERRIDES, GESTURE_CONFIG } from "@/lib/gestures/constants";
import { GestureRecognizer, type GestureAction } from "@/lib/gestures/recognizer";
import type { ViewTransform } from "@/lib/gestures/transform";
import { fmt } from "@/lib/i18n/define";
import { useLocale, useT } from "@/lib/i18n/client";
import type { LinkStatus } from "@/lib/sync/cockpit-link";
import { LogOut, Moon, MousePointer2, PenLine, Star } from "lucide-react";
import { EMPTY, type RtbaSlot } from "@/lib/rtba/model";
import { HoldButton } from "@/components/hold-button";
import { StatusDot, type StatusTone } from "@/components/ui/status-dot";

interface FlightModeProps {
  getView: () => ViewTransform;
  onActions: (actions: GestureAction[]) => void;
  device: DeviceKind;
  onExit: () => void;
  status: LinkStatus;
  cursorEnabled: boolean;
  onToggleCursor: () => void;
  night: boolean;
  onToggleNight: () => void;
  /** Crayon actif (affichage) */
  pen: boolean;
  info: {
    docName: string | null;
    page: number;
    pageCount: number;
    zoom: number;
    /** Position dans les favoris (index 0 : le document affiché n'est pas favori) */
    favorites: { index: number; count: number };
    /** Planche RTBA affichée : slot T0 (et chiffre en cours de réglage) */
    slot: RtbaSlot | null;
  };
  /** Appui long : crayon, ou réglage du slot sur une planche RTBA */
  holdMode: "pen" | "action";
  /** Page du casque reproduite à l'écran (null : écran d'informations) */
  mirror: MirrorPage | null;
}

/** Page affichée dans le casque, telle que la remote la reproduit. */
export interface MirrorPage {
  doc: ViewerDocument;
  page: number;
  rotation: Rotation;
  view: ViewTransform;
  strokes: Stroke[];
  /** Trait en cours (relu à chaque image pendant l'écriture) */
  liveStroke: () => Stroke | null;
  /** Crayon au doigt : où il vise (le stylet, lui, se voit) */
  cursor: NormalizedPoint | null;
  cursorMode: "default" | "aim" | "ink";
  touching: boolean;
}

const STATUS_TONE: Record<LinkStatus, StatusTone> = {
  connecting: "pending",
  connected: "ok",
  disconnected: "pending",
};

/** Bouton de la barre du haut : icône seule sur téléphone. */
const topButton = (active: boolean) =>
  `flex h-10 items-center gap-2 rounded-[2px] px-3 text-sm ${active ? "bg-accent-subtle text-accent" : "text-muted"}`;

/**
 * Mode vol : tout l'écran reçoit les gestes, sans bouton au centre.
 * Le zoom / défilement natifs de Safari sont neutralisés.
 */
export function FlightMode({
  getView,
  onActions,
  device,
  onExit,
  status,
  cursorEnabled,
  onToggleCursor,
  night,
  onToggleNight,
  pen,
  info,
  holdMode,
  mirror,
}: FlightModeProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const config = { ...GESTURE_CONFIG, ...DEVICE_GESTURE_OVERRIDES[device] };
  const compact = device === "phone";
  const t = useT().remote.flight;
  const locale = useLocale();
  const statusLabel = {
    connecting: t.statusConnecting,
    connected: t.statusConnected,
    disconnected: t.statusDisconnected,
  }[status];
  const holdSeconds = new Intl.NumberFormat(locale).format(config.penHoldMs / 1000);
  // Références stables pour les écouteurs natifs.
  const getViewRef = useRef(getView);
  const onActionsRef = useRef(onActions);
  useEffect(() => {
    getViewRef.current = getView;
    onActionsRef.current = onActions;
  });

  // Plein écran (tablettes) et blocage du défilement de la page pendant le mode vol.
  useEffect(() => {
    const root = document.documentElement;
    const prev = { overflow: root.style.overflow, overscroll: root.style.overscrollBehavior };
    root.style.overflow = "hidden";
    root.style.overscrollBehavior = "none";
    root.requestFullscreen?.().catch(() => {});
    const blockGesture = (e: Event) => e.preventDefault();
    // Safari : pincement natif (événements gesture*, non standard).
    document.addEventListener("gesturestart", blockGesture);
    document.addEventListener("gesturechange", blockGesture);
    return () => {
      root.style.overflow = prev.overflow;
      root.style.overscrollBehavior = prev.overscroll;
      document.removeEventListener("gesturestart", blockGesture);
      document.removeEventListener("gesturechange", blockGesture);
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    };
  }, []);

  // Effet de l'appui long selon le document affiché (planche RTBA : réglage du slot).
  const recognizerRef = useRef<GestureRecognizer | null>(null);
  const holdModeRef = useRef(holdMode);
  useEffect(() => {
    holdModeRef.current = holdMode;
    recognizerRef.current?.setHoldMode(holdMode);
  }, [holdMode]);

  // Page reproduite : les gestes sont repérés sur la page telle qu'elle est
  // affichée (centrée, ajustée à l'écran), comme dans le casque. Sans page,
  // tout l'écran représente la page.
  const pageSizeRef = useRef<Size | null>(null);
  const relayoutRef = useRef<() => void>(() => {});
  const onPageSize = useCallback((size: Size | null) => {
    pageSizeRef.current = size;
    relayoutRef.current();
  }, []);
  const hasMirror = mirror !== null;
  useEffect(() => {
    if (!hasMirror) onPageSize(null);
  }, [hasMirror, onPageSize]);

  // Gestes : Pointer Events natifs, multi-touch.
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const geometry = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      const p = pageSizeRef.current;
      return p && p.width > 0 && p.height > 0
        ? { width: p.width, height: p.height, ox: (w - p.width) / 2, oy: (h - p.height) / 2 }
        : { width: w, height: h, ox: 0, oy: 0 };
    };
    let geo = geometry();
    const size = () => ({ width: geo.width, height: geo.height });
    const recognizer = new GestureRecognizer(
      size(),
      () => getViewRef.current(),
      DEVICE_GESTURE_OVERRIDES[device],
    );
    recognizer.setHoldMode(holdModeRef.current);
    recognizerRef.current = recognizer;
    // Position de la surface mémorisée (pas de getBoundingClientRect, qui
    // force une mise en page, à chaque événement tactile).
    let origin = el.getBoundingClientRect();
    const relayout = () => {
      geo = geometry();
      recognizer.setSurface(size());
    };
    relayoutRef.current = relayout;
    const resize = new ResizeObserver(() => {
      relayout();
      origin = el.getBoundingClientRect();
    });
    resize.observe(el);

    const local = (e: PointerEvent) => [e.clientX - origin.left - geo.ox, e.clientY - origin.top - geo.oy] as const;
    const emit = (actions: GestureAction[]) => {
      if (actions.length) onActionsRef.current(actions);
    };

    // Appui long (crayon) et pointe posée (doigt arrêté) : vérifiés par un
    // minuteur tant qu'un doigt est posé, sans attendre un mouvement.
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    const stopPolling = () => {
      clearInterval(pollTimer);
      pollTimer = undefined;
    };
    const afterRelease = () => {
      if (recognizer.activePointers === 0) stopPolling();
    };

    // Apple Pencil (pointerType « pen ») : écrit directement, voir le reconnaisseur.
    const isStylus = (e: PointerEvent) => e.pointerType === "pen";

    const onDown = (e: PointerEvent) => {
      e.preventDefault();
      // Début de geste : position relue une fois (rotation d'écran, barre d'adresse…).
      origin = el.getBoundingClientRect();
      el.setPointerCapture?.(e.pointerId);
      if (isStylus(e)) {
        emit(recognizer.stylusDown(e.pointerId, ...local(e)));
        return;
      }
      emit(recognizer.down(e.pointerId, ...local(e), e.timeStamp));
      pollTimer ??= setInterval(() => emit(recognizer.poll(performance.now())), 50);
    };
    const onMove = (e: PointerEvent) => {
      if (isStylus(e)) {
        // Trait : tous les points intermédiaires (le Pencil en donne jusqu'à
        // 240 par seconde), pour une écriture fidèle. Survol : le dernier suffit.
        const events = recognizer.stylusActive ? (e.getCoalescedEvents?.() ?? []) : [];
        emit((events.length ? events : [e]).flatMap((c) => recognizer.stylusMove(e.pointerId, ...local(c))));
        return;
      }
      // Événements coalescés : on prend la position la plus récente.
      emit(recognizer.move(e.pointerId, ...local(e), e.timeStamp));
    };
    const onUp = (e: PointerEvent) => {
      if (isStylus(e)) {
        emit(recognizer.stylusUp(e.pointerId, ...local(e)));
        return;
      }
      emit(recognizer.up(e.pointerId, ...local(e), e.timeStamp));
      afterRelease();
    };
    const onCancel = (e: PointerEvent) => {
      if (isStylus(e)) {
        emit(recognizer.stylusCancel(e.pointerId));
        return;
      }
      emit(recognizer.cancel(e.pointerId));
      afterRelease();
    };
    // Pencil qui s'éloigne de l'écran (fin du survol) : curseur masqué.
    const onLeave = (e: PointerEvent) => {
      if (isStylus(e) && !recognizer.stylusActive) emit(recognizer.stylusCancel(e.pointerId));
    };
    // iOS : empêche défilement, zoom double tap, loupe et menu contextuel.
    const prevent = (e: Event) => e.preventDefault();

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onCancel);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("touchstart", prevent, { passive: false });
    el.addEventListener("touchmove", prevent, { passive: false });
    el.addEventListener("contextmenu", prevent);
    return () => {
      relayoutRef.current = () => {};
      stopPolling();
      resize.disconnect();
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onCancel);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("touchstart", prevent);
      el.removeEventListener("touchmove", prevent);
      el.removeEventListener("contextmenu", prevent);
    };
  }, [device]);

  return (
    <div className="fixed inset-0 z-50 flex select-none flex-col bg-black pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)] text-slate-500 [-webkit-touch-callout:none]">
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line px-2 text-sm">
        {/* Appui long : un tap à l'aveugle près du bord ne fait pas sortir du mode vol. */}
        <HoldButton
          label={t.exitLabel}
          onHold={onExit}
          className={`${topButton(false)} text-slate-300`}
        >
          <LogOut size={18} strokeWidth={1.75} className="rotate-180" />
          {compact ? t.exit : t.exitHold}
        </HoldButton>
        <span role="status" className="flex items-center gap-2" aria-label={statusLabel}>
          <StatusDot tone={STATUS_TONE[status]} />
          {status !== "connected" && <span className="text-xs text-muted">{statusLabel}</span>}
        </span>
        <span className="flex items-center gap-1">
          <HoldButton
            label={night ? t.nightOnLabel : t.nightOffLabel}
            onHold={onToggleNight}
            className={topButton(night)}
          >
            <Moon size={18} strokeWidth={1.75} />
            {!compact && t.night}
          </HoldButton>
          <HoldButton
            label={cursorEnabled ? t.cursorOnLabel : t.cursorOffLabel}
            onHold={onToggleCursor}
            className={topButton(cursorEnabled)}
          >
            <MousePointer2 size={18} strokeWidth={1.75} />
            {!compact && t.cursor}
          </HoldButton>
        </span>
      </div>

      <div ref={surfaceRef} className="relative flex-1 touch-none overflow-hidden">
        {mirror && <MirrorView mirror={mirror} dim={night} onPageSize={onPageSize} />}
        {pen && <div className="pointer-events-none absolute inset-0 border-[3px] border-accent/80" />}

        <div
          className={
            mirror
              ? // Page affichée : informations en bandeau discret, en haut.
                "pointer-events-none absolute inset-x-0 top-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-0.5 px-3 text-center [&>p]:rounded-[2px] [&>p]:bg-black/65 [&>p]:px-2 [&>p]:py-0.5"
              : "pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 px-6 text-center"
          }
        >
          {pen && (
            <p className={`flex items-center gap-2 font-semibold text-accent ${mirror ? "text-sm" : "mb-2 text-lg"}`}>
              <PenLine size={mirror ? 16 : 22} strokeWidth={1.75} />
              {t.penActive}
            </p>
          )}
          {!mirror && (
            <p className={`max-w-full truncate text-slate-300 ${compact ? "text-base" : "text-lg"}`}>{info.docName ?? t.noDocument}</p>
          )}
          {info.docName && (
            <p className="numeric text-sm tracking-wider text-subtle">
              {fmt(t.pageInfo, { page: info.page, count: info.pageCount, zoom: info.zoom.toFixed(1) })}
            </p>
          )}
          {/* Planche RTBA : slot T0, chiffre en cours de réglage souligné */}
          {info.slot && (
            <p className={`numeric tracking-[0.15em] ${mirror ? "text-xl" : "mt-2 text-3xl"} ${info.slot.edit !== null ? "text-accent" : "text-slate-300"}`}>
              {info.slot.digits.map((d, i) => (
                <span key={i}>
                  <span className={info.slot?.edit === i ? "border-b-4 border-accent" : ""}>{d === EMPTY ? "_" : d}</span>
                  {i === 1 || i === 3 ? ":" : ""}
                </span>
              ))}
            </p>
          )}
          {/* Favoris : position quand le document en est un, sinon leur nombre */}
          <p className={`numeric flex items-center gap-1.5 text-sm tracking-wider ${info.favorites.index ? "text-accent" : "text-subtle"}`}>
            {info.favorites.count > 0 && <Star size={13} strokeWidth={2} className={info.favorites.index ? "fill-accent" : ""} />}
            {info.favorites.count === 0
              ? t.noFavorites
              : info.favorites.index
                ? fmt(t.favoriteInfo, { index: info.favorites.index, count: info.favorites.count })
                : fmt(t.favoriteCount, { count: info.favorites.count })}
          </p>
        </div>

        {/* Aide : masquée quand la page est affichée (elle cacherait le bas de la page). */}
        {!mirror && (
          <p className="pointer-events-none absolute inset-x-0 bottom-3 px-6 text-center text-xs leading-relaxed text-subtle">
            {info.slot?.edit !== null && info.slot
              ? t.hintSlotEdit
              : info.slot && !pen
                ? fmt(t.hintSlot, { s: holdSeconds })
                : pen
                  ? fmt(t.hintPen, { s: holdSeconds })
                  : compact
                    ? t.hintCompact
                    : fmt(t.hint, { s: holdSeconds })}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * Page du casque reproduite sur la remote : même rendu que le viewer (zoom,
 * déplacement, annotations), avec le trait en cours relu à chaque image.
 */
function MirrorView({
  mirror,
  dim,
  onPageSize,
}: {
  mirror: MirrorPage;
  dim: boolean;
  onPageSize: (size: Size | null) => void;
}) {
  const [live, setLive] = useState<Stroke | null>(null);
  const { liveStroke } = mirror;
  useEffect(() => {
    let frame = 0;
    let seen: { id: string; n: number } | null = null;
    const tick = () => {
      const s = liveStroke();
      const n = s?.points.length ?? 0;
      if (s?.id !== seen?.id || n !== seen?.n) {
        seen = s ? { id: s.id, n } : null;
        setLive(s ? { ...s, points: [...s.points] } : null);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [liveStroke]);

  const strokes = useMemo(
    () => (live ? [...mirror.strokes.filter((s) => s.id !== live.id), live] : mirror.strokes),
    [live, mirror.strokes],
  );
  return (
    <PageView
      doc={mirror.doc}
      page={mirror.page}
      rotation={mirror.rotation}
      view={mirror.view}
      cursor={mirror.cursor}
      cursorMode={mirror.cursorMode}
      dim={dim}
      strokes={strokes}
      touching={mirror.touching}
      onDisplaySize={onPageSize}
    />
  );
}
