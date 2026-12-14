"use client";

/**
 * 9-line JTAC (Close Air Support brief) : formulaire vierge à remplir au
 * crayon / Apple Pencil en vol. Contenu de la fiche CAS de l'escadron, au
 * style des fiches tactiques (bandeaux de section, en-têtes gris foncé,
 * libellés gris clair). Les intitulés restent en anglais (phraséologie).
 */

import { INK, newPage, PAGE, toFile } from "./generate";

const SIDE = 30;
const BAND = 44;
const X0 = SIDE + BAND;
const WIDTH = PAGE.width - SIDE - X0;
const TOP = 30;
const BOTTOM = PAGE.height - 30;

const C = {
  band: "#404040",
  head: "#404040",
  label: "#d9d9d9",
  zebra: "#efefef",
  line: "#262626",
  number: "#fff2cc",
};

/** Case d'une ligne : largeur en fraction de la page, texte et style. */
interface Cell {
  w: number;
  text?: string;
  fill?: string;
  color?: string;
  size?: number;
  weight?: number;
  align?: "left" | "center";
}

/** Ligne du formulaire : hauteur fixe, ou part de la place restante (`flex`). */
interface Row {
  h?: number;
  flex?: number;
  cells: Cell[];
}

interface Section {
  band: string;
  rows: Row[];
}

const label = (w: number, text: string, size = 17): Cell => ({ w, text, fill: C.label, size, weight: 700 });
const blank = (w: number): Cell => ({ w });
const say = (text: string): Row => ({
  h: 36,
  cells: [{ w: 1, text, fill: C.zebra, size: 17, weight: 700, align: "center" }],
});

/** Ligne numérotée du 9-line : numéro, intitulé, puis cases à remplir. */
function line(n: number, title: string, rest: Cell[] = [blank(0.72)]): Row {
  return {
    flex: 1,
    cells: [
      { w: 0.06, text: String(n), fill: C.head, color: "#ffffff", size: 30, weight: 700, align: "center" },
      label(0.22, title),
      ...rest,
    ],
  };
}

const SECTIONS: Section[] = [
  {
    band: "Check-in",
    rows: [
      say('FAC : "________________, this is ________________, standing by for aircraft check-in"'),
      ...[
        "Pilot Callsign / Mission #",
        "Number and type of aircraft",
        "Position and altitude",
        "Ordnance",
        "Time on station",
        "Abort Code",
        "Additional Remarks",
      ].map((t): Row => ({ h: 54, cells: [label(0.34, t), blank(0.66)] })),
      say("Provide friendly, enemy situation and game plan to pilot"),
      say('FAC : "Stand by for 9 line, I am not a JTAC"'),
    ],
  },
  {
    band: "9 line",
    rows: [
      line(1, "IP / BP"),
      line(2, "Heading", [blank(0.42), ...["Offset", "Left", "Right"].map((t): Cell => ({ ...label(0.1, t), align: "center" }))]),
      line(3, "Distance"),
      line(4, "Target Elevation"),
      line(5, "Target Description"),
      line(6, "Target Location"),
      line(7, "Type Mark", [blank(0.4), label(0.16, "LASER CODE"), blank(0.16)]),
      line(8, "Friendlies"),
      line(9, "Egress"),
    ],
  },
  {
    band: "Remarks",
    rows: [
      say('FAC : "Say when ready to copy remarks"'),
      { h: 76, cells: [label(0.24, "Remarks"), blank(0.76)] },
      { h: 62, cells: [label(0.24, "Final Attack Heading"), blank(0.26), label(0.2, "Laser Target Line"), blank(0.3)] },
      { h: 76, cells: [label(0.24, "Threats"), blank(0.76)] },
      {
        h: 62,
        cells: [
          label(0.24, "Active Gun Target Line"),
          blank(0.26),
          label(0.12, "TOT / TTT"),
          blank(0.22),
          label(0.16, 'or "PUSH ASAP"', 15),
        ],
      },
      say('FAC : "Say when ready for amplifying information" · Talk-on to TGT, big to small'),
    ],
  },
];

const TITLE_H = 52;
const GAP = 8;

function text(ctx: CanvasRenderingContext2D, c: Cell, x: number, y: number, w: number, h: number) {
  if (!c.text) return;
  const align = c.align ?? "left";
  let size = c.size ?? 17;
  const room = w - 16;
  ctx.font = `${c.weight ?? 700} ${size}px sans-serif`;
  const width = ctx.measureText(c.text).width;
  // Trop long : police réduite plutôt que texte compressé.
  if (width > room) {
    size = Math.max(10, size * (room / width));
    ctx.font = `${c.weight ?? 700} ${Math.floor(size)}px sans-serif`;
  }
  ctx.fillStyle = c.color ?? INK;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.fillText(c.text, align === "center" ? x + w / 2 : x + 8, y + h / 2 + 1);
}

function band(ctx: CanvasRenderingContext2D, y: number, h: number, title: string) {
  ctx.fillStyle = C.band;
  ctx.fillRect(SIDE, y, BAND - 4, h);
  ctx.save();
  ctx.translate(SIDE + (BAND - 4) / 2, y + h / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 15px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(title.toLocaleUpperCase(), 0, 1);
  ctx.restore();
}

/** Hauteurs des lignes : fixes, et la place restante partagée entre les lignes 1 à 9. */
export function nineLineHeights(): number[][] {
  const available = BOTTOM - TOP - TITLE_H - GAP * SECTIONS.length;
  const rows = SECTIONS.flatMap((s) => s.rows);
  const fixed = rows.reduce((sum, r) => sum + (r.h ?? 0), 0);
  const flex = rows.reduce((sum, r) => sum + (r.flex ?? 0), 0);
  const unit = Math.floor((available - fixed) / flex);
  return SECTIONS.map((s) => s.rows.map((r) => r.h ?? (r.flex ?? 0) * unit));
}

export async function renderNineLine(name: string, scale = 1): Promise<File> {
  const { canvas, ctx } = newPage(scale);
  const heights = nineLineHeights();

  // Titre : bandeau gris foncé sur toute la largeur.
  ctx.fillStyle = C.head;
  ctx.fillRect(SIDE, TOP, PAGE.width - 2 * SIDE, TITLE_H);
  text(
    ctx,
    { w: 1, text: "9 LINES CLOSE AIR SUPPORT BRIEF", color: "#ffffff", size: 26, align: "center" },
    SIDE,
    TOP,
    PAGE.width - 2 * SIDE,
    TITLE_H,
  );

  let y = TOP + TITLE_H + GAP;
  SECTIONS.forEach((section, si) => {
    const top = y;
    section.rows.forEach((row, ri) => {
      const h = heights[si][ri];
      let x = X0;
      for (const cell of row.cells) {
        const w = cell.w * WIDTH;
        if (cell.fill) {
          ctx.fillStyle = cell.fill;
          ctx.fillRect(x, y, w, h);
        }
        text(ctx, cell, x, y, w, h);
        ctx.strokeStyle = C.line;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x, y, w, h);
        x += w;
      }
      y += h;
    });
    band(ctx, top, y - top, section.band);
    y += GAP;
  });

  return toFile(canvas, name);
}
