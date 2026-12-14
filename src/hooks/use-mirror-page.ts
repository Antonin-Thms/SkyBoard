"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getDocumentFileUrl } from "@/app/(app)/remote/actions";
import { parseStrokes, type Stroke } from "@/lib/annotations/model";
import type { RemoteDocument } from "@/lib/remote/types";
import { createClient } from "@/lib/supabase/client";
import type { ViewerDocument } from "@/lib/viewer/types";

/** Annotations d'une page : enregistrées, plus les traits faits / annulés en vol sur cette remote. */
interface PageInk {
  key: string;
  saved: Stroke[];
  added: Stroke[];
  removed: string[];
}

/**
 * Page affichée dans le casque, reproduite sur la remote en mode vol : URL
 * signée du fichier (renouvelée par document) et annotations de la page.
 * `doc` reste null tant que le fichier n'est pas accessible (document
 * partagé par un autre pilote, hors ligne…) : la remote garde alors son
 * écran d'informations.
 */
export function useMirrorPage(document: RemoteDocument | null, page: number, enabled: boolean) {
  const [urls, setUrls] = useState<Record<string, { url: string; at: number }>>({});
  const [ink, setInk] = useState<PageInk | null>(null);
  const docId = enabled ? (document?.id ?? null) : null;
  const key = docId ? `${docId}:${page}` : null;

  // URL signée (10 min côté serveur) : redemandée au retour sur un document après 8 min.
  const entry = docId ? urls[docId] : undefined;
  useEffect(() => {
    if (!docId || (entry && Date.now() - entry.at < 8 * 60_000)) return;
    let alive = true;
    void getDocumentFileUrl(docId)
      .then((res) => {
        if (alive && res.url) setUrls((u) => ({ ...u, [docId]: { url: res.url!, at: Date.now() } }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [docId, entry]);

  // Annotations enregistrées de la page.
  useEffect(() => {
    if (!docId) return;
    let alive = true;
    void createClient()
      .from("annotations")
      .select("strokes")
      .eq("document_id", docId)
      .eq("page", page)
      .maybeSingle()
      .then(({ data }) => {
        if (!alive) return;
        const saved = parseStrokes(data?.strokes);
        setInk((prev) =>
          prev?.key === `${docId}:${page}` ? { ...prev, saved } : { key: `${docId}:${page}`, saved, added: [], removed: [] },
        );
      });
    return () => {
      alive = false;
    };
  }, [docId, page]);

  const viewerDoc = useMemo<ViewerDocument | null>(() => {
    if (!document || !docId || !entry) return null;
    const { id, name, type, pageCount, rotation } = document;
    return { id, name, type, pageCount, rotation, url: entry.url };
  }, [document, docId, entry]);

  const strokes = useMemo(() => {
    if (!ink || ink.key !== key) return [];
    const removed = new Set(ink.removed);
    const ids = new Set(ink.saved.map((s) => s.id));
    return [...ink.saved, ...ink.added.filter((s) => !ids.has(s.id))].filter((s) => !removed.has(s.id));
  }, [ink, key]);

  /** Trait terminé en vol sur cette page. */
  const addStroke = useCallback(
    (docId: string, page: number, stroke: Stroke) =>
      setInk((prev) => {
        const k = `${docId}:${page}`;
        const base = prev?.key === k ? prev : { key: k, saved: [], added: [], removed: [] };
        return { ...base, added: [...base.added, stroke] };
      }),
    [],
  );

  /** Trait annulé (tap à deux doigts). */
  const removeStroke = useCallback(
    (docId: string, page: number, id: string) =>
      setInk((prev) => (prev?.key === `${docId}:${page}` ? { ...prev, removed: [...prev.removed, id] } : prev)),
    [],
  );

  return { doc: viewerDoc, strokes, addStroke, removeStroke };
}
