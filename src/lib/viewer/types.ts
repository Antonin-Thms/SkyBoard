import type { DocumentMimeType, Rotation } from "@/lib/database.types";
import type { Stroke } from "@/lib/annotations/model";
import type { ViewState } from "@/lib/sync/protocol";

export interface ViewerDocument {
  id: string;
  name: string;
  type: DocumentMimeType;
  pageCount: number;
  /** Rotation mémorisée du document */
  rotation: Rotation;
  /** URL signée à durée limitée (voir expiresAt) */
  url: string;
  /** En favori (parcouru en vol par swipe vertical) : pré-rendu par le viewer */
  favorite?: boolean;
  /** Planche RTBA : waypoints et T+ (le viewer y écrit slot et heures de passage) */
  rtba?: { wp: string; offset: string }[];
}

/** Réponse de GET /api/viewer/[token]. */
export interface ViewerPayload {
  cockpit: { name: string };
  /** Dossier actif (null : tous les documents) */
  folder: { name: string } | null;
  /** Nom du canal Realtime à rejoindre */
  channel: string;
  /** Dernier état persisté (viewer qui démarre seul) */
  lastState: ViewState | null;
  documents: ViewerDocument[];
  /** Annotations par page (clé « docId:page »), traits dans le repère du document */
  annotations: Record<string, Stroke[]>;
  /** Expiration des URLs signées (ms epoch) */
  expiresAt: number;
}
