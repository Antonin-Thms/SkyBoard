"use client";

import { useRouter } from "next/navigation";
import { useMemo, useOptimistic, useRef, useState, useTransition } from "react";
import { setActiveFolder } from "@/app/(app)/cockpits/actions";
import { useLocalStorage } from "@/hooks/use-local-storage";
import { useInkSession } from "@/hooks/use-ink-session";
import { useMirrorPage } from "@/hooks/use-mirror-page";
import { useT } from "@/lib/i18n/client";
import { useRemoteSync } from "@/hooks/use-remote-sync";
import type { DeviceKind } from "@/lib/device/kind";
import { isVisibleInActiveFolder, type FolderSummary } from "@/lib/documents/folders";
import type { GestureAction } from "@/lib/gestures/recognizer";
import { IDENTITY_VIEW } from "@/lib/gestures/transform";
import { readPageMemory, rememberPage } from "@/lib/remote/page-memory";
import type { RemoteCockpit, RemoteDocument } from "@/lib/remote/types";
import type { ViewState } from "@/lib/sync/protocol";
import { selectDocument, stepDocument, stepFavorite, stepPage } from "@/lib/sync/state";
import { EMPTY, emptyDigits, SLOT_DIGITS, stepDigit } from "@/lib/rtba/model";
import { FlightMode, type MirrorPage } from "./flight-mode";
import { InkEditor } from "./ink-editor";
import { PrepMode } from "./prep-mode";
import { folderOptions } from "@/components/ui/folder-options";
import { Select } from "@/components/ui/select";
import { SyncStatus } from "./sync-status";

/** Notification « documents modifiés » ignorée juste après notre propre changement. */
const OWN_CHANGE_WINDOW_MS = 3_000;

interface CockpitRemoteProps {
  cockpit: RemoteCockpit;
  documents: RemoteDocument[];
  folders: FolderSummary[];
  mode: "prep" | "flight";
  device: DeviceKind;
  onExitFlight: () => void;
}

/** Pilotage d'un cockpit : commandes de haut niveau au-dessus de la synchro. */
export function CockpitRemote({
  cockpit,
  documents: allDocuments,
  folders,
  mode,
  device,
  onExitFlight,
}: CockpitRemoteProps) {
  const router = useRouter();
  const tAll = useT();
  const t = tAll.remote.cockpit;
  // Documents modifiés ailleurs (upload, autre remote, page Cockpits) : on recharge.
  // Sauf juste après notre propre changement de dossier, déjà rechargé par l'action.
  const ownChangeAt = useRef(0);
  const { state, status, direct, update, flush, stateRef, sendInk } = useRemoteSync(cockpit, () => {
    if (Date.now() - ownChangeAt.current > OWN_CHANGE_WINDOW_MS) router.refresh();
  });
  const [activeFolderId, setOptimisticFolder] = useOptimistic(cockpit.activeFolderId);
  const [folderPending, startFolderTransition] = useTransition();
  // Dossier actif : ses documents + les communs. Les gestes ne parcourent que ceux-là.
  const documents = useMemo(
    () => allDocuments.filter((d) => isVisibleInActiveFolder(d, activeFolderId)),
    [allDocuments, activeFolderId],
  );
  const [cursorPref, setCursorPref] = useLocalStorage("skyboard:cursor");
  const cursorEnabled = cursorPref === "1";
  const current = documents.find((d) => d.id === state.docId) ?? null;
  // Mode vol : position dans les favoris (swipe vertical).
  const favoriteIds = documents.filter((d) => d.favorite).map((d) => d.id);
  const favoriteInfo = {
    count: favoriteIds.length,
    index: current ? favoriteIds.indexOf(current.id) + 1 : 0,
  };
  const pageMemory = () => readPageMemory(cockpit.id);

  const apply = (next: ViewState | null, immediate = true) => {
    if (!next) return;
    update(next, { immediate });
    if (next.docId) rememberPage(cockpit.id, next.docId, next.page);
  };

  const changeFolder = (folderId: string | null) =>
    startFolderTransition(async () => {
      setOptimisticFolder(folderId);
      // Le document affiché n'est plus dans le dossier : on passe au premier visible.
      const visible = allDocuments.filter((d) => isVisibleInActiveFolder(d, folderId));
      if (state.docId && !visible.some((d) => d.id === state.docId)) {
        apply(visible[0] ? selectDocument(state, visible[0], pageMemory()) : { ...state, docId: null, page: 1 });
      }
      ownChangeAt.current = Date.now();
      await setActiveFolder(cockpit.id, folderId);
      ownChangeAt.current = Date.now();
    });

  const [editing, setEditing] = useState(false);
  // Annotations (crayon du mode vol).
  const ink = useInkSession(sendInk);
  // Mode vol : la page du casque est reproduite à l'écran (on voit où l'on écrit).
  const mirrorPage = useMirrorPage(current, state.page, mode === "flight");
  /** Page du trait en cours (il s'ajoute à la page reproduite une fois terminé). */
  const inkPage = useRef<{ docId: string; page: number } | null>(null);
  const inkTarget = (s: ViewState) => {
    const doc = documents.find((d) => d.id === s.docId);
    return doc ? { docId: doc.id, page: s.page, rotation: doc.rotation } : null;
  };

  /** Sortie du mode vol : le crayon se désactive. */
  const exitFlight = () => {
    ink.end();
    const s = stateRef.current;
    if (s.pen) apply({ ...s, pen: false, cursor: null });
    onExitFlight();
  };

  /** Mode nuit : page atténuée dans le casque. */
  const toggleNight = () => {
    const s = stateRef.current;
    apply({ ...s, night: !s.night });
  };

  /** Première navigation sans document affiché : on démarre sur le premier. */
  const stepPageOrStart = (from: ViewState, delta: number) => {
    const doc = documents.find((d) => d.id === from.docId);
    return doc ? stepPage(from, doc, delta) : stepDocument(from, documents, 1, pageMemory());
  };

  /** Regroupe les actions d'un même événement tactile en un seul état. */
  const handleGestures = (actions: GestureAction[]) => {
    let next = stateRef.current;
    let changed = false;
    let immediate = false;
    let end = false;

    for (const action of actions) {
      switch (action.type) {
        case "view":
          next = { ...next, ...action.view, touching: true };
          changed = true;
          break;
        case "cursor": {
          // Crayon actif : le curseur est toujours montré (on voit où l'on dessine).
          const show = cursorEnabled || next.pen === true || next.stylus !== undefined;
          const cursor = show ? action.point : null;
          if (cursor !== next.cursor) {
            next = { ...next, cursor };
            changed = changed || show || action.point === null;
          }
          break;
        }
        case "pen":
          if (!action.on) ink.end();
          next = { ...next, pen: action.on, cursor: action.on ? next.cursor : cursorEnabled ? next.cursor : null };
          if (!action.on) delete next.inkArmed;
          changed = immediate = true;
          break;
        case "inkArmed":
          // Pointe posée : le curseur du casque change d'aspect (le trait partira de là).
          next = { ...next };
          if (action.armed) next.inkArmed = true;
          else delete next.inkArmed;
          changed = immediate = true;
          break;
        case "ink": {
          if (action.phase === "start") {
            const target = inkTarget(next);
            if (target) {
              ink.start(target, action.point);
              inkPage.current = { docId: target.docId, page: target.page };
            }
          } else if (action.phase === "move") {
            ink.addPoint(action.point);
          } else if (action.phase === "end") {
            const stroke = ink.liveStroke();
            ink.end();
            if (stroke && inkPage.current) mirrorPage.addStroke(inkPage.current.docId, inkPage.current.page, stroke);
          } else {
            ink.cancel();
          }
          break;
        }
        case "stylus": {
          // Apple Pencil : le casque montre où il vise (survol) ou écrit (posé).
          next = { ...next };
          if (action.contact) next.stylus = action.contact;
          else delete next.stylus;
          changed = true;
          immediate = immediate || action.contact !== "hover";
          break;
        }
        case "undo": {
          const target = inkTarget(next);
          const id = target ? ink.undo(target.docId, target.page) : null;
          if (target && id) mirrorPage.removeStroke(target.docId, target.page, id);
          break;
        }
        case "hold": {
          // Planche RTBA : appui long = entrer / sortir du réglage du slot T0.
          if (!current?.rtba || next.docId !== current.id) break;
          const slot = next.slot?.docId === current.id ? next.slot : { docId: current.id, digits: emptyDigits(), edit: null };
          const firstEmpty = slot.digits.findIndex((d) => d === EMPTY);
          next = { ...next, slot: { ...slot, edit: slot.edit === null ? Math.max(0, firstEmpty) : null } };
          changed = immediate = true;
          break;
        }
        case "favorite":
        case "document": {
          // Réglage du slot : ↕ change le chiffre, ↔ passe au suivant / précédent (fin : réglage terminé).
          const slot = next.slot;
          if (slot && slot.edit !== null && slot.docId === next.docId) {
            if (action.type === "favorite") {
              next = { ...next, slot: { ...slot, digits: stepDigit(slot.digits, slot.edit, action.delta) } };
            } else {
              const edit = slot.edit + action.delta;
              next = { ...next, slot: { ...slot, edit: edit >= SLOT_DIGITS ? null : Math.max(0, edit) } };
            }
            changed = immediate = true;
            break;
          }
          const stepped =
            action.type === "favorite"
              ? stepFavorite(next, documents, action.delta, pageMemory())
              : stepDocument(next, documents, action.delta, pageMemory());
          if (stepped) {
            next = stepped;
            changed = immediate = true;
          }
          break;
        }
        case "reset":
          next = { ...next, ...IDENTITY_VIEW };
          changed = immediate = true;
          break;
        case "end":
          end = true;
          // Doigts levés : le viewer peut rendre la zone zoomée en détail.
          if (next.touching) {
            next = { ...next };
            delete next.touching;
            changed = true;
          }
          break;
      }
    }

    if (changed) apply(next, immediate);
    if (end) flush();
  };

  const { zoom, panX, panY } = state;
  const mirrorView = useMemo(() => ({ zoom, panX, panY }), [zoom, panX, panY]);
  const mirror: MirrorPage | null =
    mirrorPage.doc && current
      ? {
          doc: mirrorPage.doc,
          page: Math.min(Math.max(1, state.page), current.pageCount),
          rotation: current.rotation,
          view: mirrorView,
          strokes: mirrorPage.strokes,
          liveStroke: ink.liveStroke,
          // Crayon au doigt : réticule / point là où il vise (le Pencil, lui, se voit).
          cursor: state.pen && !state.stylus ? (state.cursor ?? null) : null,
          cursorMode: state.inkArmed ? "ink" : "aim",
          touching: state.touching === true,
        }
      : null;

  if (mode === "flight") {
    return (
      <FlightMode
        getView={() => stateRef.current}
        onActions={handleGestures}
        device={device}
        onExit={exitFlight}
        pen={state.pen === true}
        status={status}
        cursorEnabled={cursorEnabled}
        onToggleCursor={() => setCursorPref(cursorEnabled ? null : "1")}
        night={state.night === true}
        onToggleNight={toggleNight}
        info={{
          docName: current?.name ?? null,
          page: state.page,
          pageCount: current?.pageCount ?? 1,
          zoom: state.zoom,
          favorites: favoriteInfo,
          slot: current?.rtba ? (state.slot?.docId === current.id ? state.slot : { docId: current.id, digits: emptyDigits(), edit: null }) : null,
        }}
        holdMode={current?.rtba ? "action" : "pen"}
        mirror={mirror}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {folders.length > 0 && (
          <Select
            label={t.activeFolder}
            value={activeFolderId ?? ""}
            onChange={(v) => changeFolder(v || null)}
            disabled={folderPending}
            className="w-full sm:w-64"
            options={folderOptions(folders, [{ value: "", label: tAll.common.folders.allDocuments }], tAll.common.folders.squadronGroup)}
          />
        )}
        <SyncStatus status={status} direct={direct} />
      </div>
      <PrepMode
        documents={documents}
        current={current}
        page={state.page}
        zoomed={state.zoom > 1.01}
        compact={device === "phone"}
        onSelect={(doc) => apply(selectDocument(state, doc, pageMemory()))}
        onStepPage={(delta) => apply(stepPageOrStart(state, delta))}
        onStepDocument={(delta) => apply(stepDocument(state, documents, delta, pageMemory()))}
        onResetZoom={() => apply({ ...state, ...IDENTITY_VIEW })}
        night={state.night === true}
        onToggleNight={toggleNight}
        onAnnotate={() => setEditing(true)}
      />
      {editing && current && (
        <InkEditor
          key={`${current.id}:${state.page}`}
          doc={current}
          page={state.page}
          sendInk={sendInk}
          onClose={() => setEditing(false)}
        />
      )}
    </div>
  );
}
