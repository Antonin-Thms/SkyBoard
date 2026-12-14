import { describe, expect, it } from "vitest";
import { GESTURE_CONFIG } from "./constants";
import { GestureRecognizer, type GestureAction } from "./recognizer";
import { IDENTITY_VIEW, screenToPage, type ViewTransform } from "./transform";

const W = 1000;
const H = 800;

/** Simule la remote : applique les actions de vue, collecte les autres. */
function setup(initial: ViewTransform = IDENTITY_VIEW) {
  let view = { ...initial };
  const events: GestureAction[] = [];
  const r = new GestureRecognizer({ width: W, height: H }, () => view);
  const run = (actions: GestureAction[]) => {
    for (const a of actions) {
      if (a.type === "view") view = a.view;
      else if (a.type === "reset") view = { ...IDENTITY_VIEW };
      events.push(a);
    }
  };
  let t = 0;
  return {
    r,
    run,
    get view() {
      return view;
    },
    /** Actions autres que vue et curseur */
    commands: () => events.filter((e) => e.type !== "view" && e.type !== "cursor"),
    events,
    tick: (ms: number) => (t += ms),
    down: (id: number, x: number, y: number) => run(r.down(id, x, y, t)),
    move: (id: number, x: number, y: number) => run(r.move(id, x, y, t)),
    up: (id: number, x: number, y: number) => run(r.up(id, x, y, t)),
    poll: () => run(r.poll(t)),
    /** Glissé d'un doigt en n étapes */
    drag(id: number, from: [number, number], to: [number, number], ms = 200, steps = 10) {
      this.down(id, ...from);
      for (let i = 1; i <= steps; i++) {
        this.tick(ms / steps);
        this.move(id, from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps);
      }
      this.up(id, ...to);
    },
  };
}

describe("swipe de document (zoom = 1)", () => {
  it("swipe vers la gauche = document suivant, vers la droite = précédent", () => {
    const g = setup();
    g.drag(1, [600, 400], [400, 410]);
    g.tick(500);
    g.drag(1, [400, 400], [650, 380]);
    expect(g.commands().filter((c) => c.type === "document")).toEqual([
      { type: "document", delta: 1 },
      { type: "document", delta: -1 },
    ]);
  });

  it("ignore un glissé trop court, trop lent ou trop vertical", () => {
    const g = setup();
    g.drag(1, [500, 400], [470, 400]);
    g.tick(500);
    g.drag(1, [600, 400], [400, 400], 1500);
    g.tick(500);
    g.drag(1, [500, 200], [420, 500]);
    expect(g.commands().filter((c) => c.type === "document")).toEqual([]);
  });

  it("pas de swipe de document quand la page est zoomée : le doigt déplace la page", () => {
    const g = setup({ zoom: 3, panX: 0, panY: 0 });
    g.drag(1, [600, 400], [400, 400]);
    expect(g.commands().filter((c) => c.type === "document")).toEqual([]);
    // le contenu suit le doigt vers la gauche
    expect(g.view.panX).toBeCloseTo(-200 / W / 3);
  });
});

describe("swipe vertical : favoris", () => {
  it("vers le haut = favori suivant, vers le bas = précédent, n'importe où sur l'écran", () => {
    const g = setup();
    g.drag(1, [500, 600], [505, 300]);
    g.tick(500);
    g.drag(1, [20, 200], [25, 450]);
    expect(g.commands().filter((c) => c.type === "favorite")).toEqual([
      { type: "favorite", delta: 1 },
      { type: "favorite", delta: -1 },
    ]);
  });

  it("plus de changement de page au doigt", () => {
    const g = setup();
    g.drag(1, [20, 200], [25, 450]);
    g.tick(500);
    g.drag(1, [W - 20, 600], [W - 30, 300]);
    expect(g.commands().some((c) => (c.type as string) === "page")).toBe(false);
  });

  it("un swipe en diagonale ne fait rien", () => {
    const g = setup();
    g.drag(1, [300, 300], [450, 450]);
    expect(g.commands().filter((c) => c.type === "favorite" || c.type === "document")).toEqual([]);
  });

  it("pas de favori quand la page est zoomée : le doigt déplace la page", () => {
    const g = setup({ zoom: 3, panX: 0, panY: 0 });
    g.drag(1, [500, 600], [500, 300]);
    expect(g.commands().filter((c) => c.type === "favorite")).toEqual([]);
  });

  it("crayon actif : un swipe vertical dessine au lieu de changer de favori", () => {
    const g = setup();
    g.r.setPen(true);
    g.drag(1, [500, 600], [500, 300]);
    expect(g.commands().filter((c) => c.type === "favorite")).toEqual([]);
  });
});

describe("double tap", () => {
  it("réinitialise zoom et position", () => {
    const g = setup({ zoom: 4, panX: 0.2, panY: -0.1 });
    g.down(1, 500, 400);
    g.tick(80);
    g.up(1, 502, 401);
    g.tick(150);
    g.down(1, 510, 395);
    g.tick(80);
    g.up(1, 510, 395);
    expect(g.commands().some((c) => c.type === "reset")).toBe(true);
    expect(g.view).toEqual(IDENTITY_VIEW);
  });

  it("deux taps trop espacés ne réinitialisent pas", () => {
    const g = setup({ zoom: 2, panX: 0, panY: 0 });
    g.down(1, 500, 400);
    g.tick(80);
    g.up(1, 500, 400);
    g.tick(GESTURE_CONFIG.doubleTapMs + 200);
    g.down(1, 500, 400);
    g.tick(80);
    g.up(1, 500, 400);
    expect(g.commands().some((c) => c.type === "reset")).toBe(false);
  });
});

describe("pincement", () => {
  it("zoome autour du point focal", () => {
    const g = setup();
    const focal = { x: 700 / W, y: 300 / H };
    const pageUnderFocal = screenToPage(g.view, focal);
    g.down(1, 650, 300);
    g.down(2, 750, 300);
    for (let i = 1; i <= 10; i++) {
      g.move(1, 650 - i * 5, 300);
      g.move(2, 750 + i * 5, 300);
    }
    // écart 100 → 200 : zoom ×2
    expect(g.view.zoom).toBeCloseTo(2);
    const after = screenToPage(g.view, focal);
    expect(after.x).toBeCloseTo(pageUnderFocal.x);
    expect(after.y).toBeCloseTo(pageUnderFocal.y);
    g.up(1, 600, 300);
    g.up(2, 800, 300);
    // aucun tap / swipe parasite
    expect(g.commands()).toEqual([{ type: "end" }]);
  });

  it("respecte le zoom max et min", () => {
    const g = setup();
    g.down(1, 490, 400);
    g.down(2, 510, 400);
    g.move(1, 0, 400);
    g.move(2, 1000, 400); // ×50
    expect(g.view.zoom).toBe(GESTURE_CONFIG.zoomMax);
    g.move(1, 499, 400);
    g.move(2, 501, 400); // très petit écart
    expect(g.view.zoom).toBe(GESTURE_CONFIG.zoomMin);
    expect(g.view.panX).toBe(0);
  });

  it("glisser à deux doigts déplace la page zoomée", () => {
    const g = setup({ zoom: 2, panX: 0, panY: 0 });
    g.down(1, 400, 400);
    g.down(2, 600, 400);
    g.move(1, 400, 480);
    g.move(2, 600, 480);
    expect(g.view.zoom).toBeCloseTo(2);
    expect(g.view.panY).toBeGreaterThan(0);
  });

  it("après le pincement, le doigt restant continue de déplacer la page", () => {
    const g = setup();
    g.down(1, 450, 400);
    g.down(2, 550, 400);
    g.move(1, 350, 400);
    g.move(2, 650, 400); // zoom ×3
    g.up(2, 650, 400);
    const before = g.view.panX;
    g.move(1, 300, 400);
    expect(g.view.panX).toBeLessThan(before);
    g.up(1, 300, 400);
    expect(g.commands().filter((c) => c.type === "document")).toEqual([]);
  });
});

describe("fin de geste et curseur", () => {
  it("émet le curseur pendant le geste puis null et end", () => {
    const g = setup();
    g.drag(1, [500, 400], [520, 400]);
    const cursors = g.events.filter((e) => e.type === "cursor");
    expect(cursors[0]).toEqual({ type: "cursor", point: { x: 0.5, y: 0.5 } });
    expect(cursors.at(-1)).toEqual({ type: "cursor", point: null });
    expect(g.events.at(-1)).toEqual({ type: "end" });
  });

  it("le curseur désigne le point de la page sous le doigt", () => {
    const g = setup({ zoom: 2, panX: 0.1, panY: 0 });
    g.down(1, 500, 400);
    const cursor = g.events.find((e) => e.type === "cursor");
    expect(cursor).toEqual({ type: "cursor", point: { x: 0.4, y: 0.5 } });
  });
});

describe("crayon", () => {
  const hold = GESTURE_CONFIG.penHoldMs;
  const ink = (g: ReturnType<typeof setup>) =>
    g.commands().filter((c) => c.type === "ink" || c.type === "undo" || c.type === "pen");

  /** Appui long immobile n'importe où : bascule le crayon. */
  function longPress(g: ReturnType<typeof setup>, x = 500, y = 400) {
    g.down(1, x, y);
    g.tick(hold / 2);
    g.move(1, x + 3, y - 2); // léger tremblement toléré
    g.poll(); // trop tôt : rien
    g.tick(hold / 2 + 10);
    g.poll();
    g.up(1, x + 3, y - 2);
  }

  it("un appui long active puis désactive le crayon, sans autre action", () => {
    const g = setup();
    longPress(g);
    expect(g.r.pen).toBe(true);
    longPress(g, 900, 100);
    expect(g.r.pen).toBe(false);
    // (Crayon actif : la pointe se pose pendant l'appui, puis se relève avec la désactivation.)
    expect(g.commands().filter((c) => c.type !== "end" && c.type !== "inkArmed")).toEqual([
      { type: "pen", on: true },
      { type: "pen", on: false },
    ]);
  });

  it("un appui qui bouge n'active pas le crayon", () => {
    const g = setup();
    g.down(1, 500, 400);
    g.tick(hold / 2);
    g.move(1, 560, 400);
    g.tick(hold);
    g.poll();
    g.up(1, 560, 400);
    expect(g.r.pen).toBe(false);
  });

  const arm = GESTURE_CONFIG.inkArmMs;
  /** Minuteur de l'interface : poll toutes les 50 ms pendant `ms`. */
  const wait = (g: ReturnType<typeof setup>, ms: number) => {
    for (let k = 0; k < ms; k += 50) {
      g.tick(50);
      g.poll();
    }
  };

  it("crayon actif : glisser sans s'arrêter vise seulement (curseur, aucun trait, pas de swipe)", () => {
    const g = setup();
    g.r.setPen(true);
    g.drag(1, [600, 400], [300, 400]);
    expect(ink(g)).toEqual([]);
    expect(g.events.some((e) => e.type === "cursor" && e.point !== null)).toBe(true);
    expect(g.commands().some((c) => c.type === "document")).toBe(false);
  });

  it("crayon actif : viser, s'arrêter = pointe posée, puis le trait part de l'endroit visé", () => {
    const g = setup();
    g.r.setPen(true);
    g.down(1, 200, 200);
    // On vise : le doigt glisse jusqu'à la case, sans écrire.
    for (let i = 1; i <= 10; i++) {
      g.tick(20);
      g.move(1, 200 + 30 * i, 200 + 20 * i);
      g.poll();
    }
    expect(ink(g)).toEqual([]);
    wait(g, arm + 50);
    expect(g.commands().filter((c) => c.type === "inkArmed")).toEqual([{ type: "inkArmed", armed: true }]);
    // Le ✓ : départ exactement au point visé.
    g.move(1, 520, 420);
    g.move(1, 560, 360);
    g.up(1, 560, 360);
    const actions = ink(g);
    expect(actions[0]).toEqual({ type: "ink", phase: "start", point: screenToPage(IDENTITY_VIEW, { x: 0.5, y: 0.5 }) });
    expect(actions.at(-1)).toEqual({ type: "ink", phase: "end" });
    expect(g.commands().filter((c) => c.type === "inkArmed").at(-1)).toEqual({ type: "inkArmed", armed: false });
  });

  it("crayon actif : un léger tremblement pendant l'arrêt pose quand même la pointe", () => {
    const g = setup();
    g.r.setPen(true);
    g.down(1, 500, 400);
    g.move(1, 560, 400);
    for (let k = 0; k < arm + 50; k += 50) {
      g.tick(50);
      g.move(1, 560 + (k % 100 ? 2 : -2), 401);
      g.poll();
    }
    expect(g.commands().some((c) => c.type === "inkArmed" && c.armed)).toBe(true);
  });

  it("crayon actif : pointe posée puis levée sans bouger = un point ; tap rapide = rien", () => {
    const g = setup();
    g.r.setPen(true);
    g.down(1, 500, 400);
    g.tick(80);
    g.up(1, 501, 400);
    expect(ink(g)).toEqual([]);

    g.tick(500);
    g.down(1, 500, 400);
    wait(g, arm + 50);
    g.up(1, 501, 400);
    expect(ink(g)).toEqual([
      { type: "ink", phase: "start", point: { x: 0.5, y: 0.5 } },
      { type: "ink", phase: "end" },
    ]);
  });

  it("crayon actif : rester immobile jusqu'à l'appui long désactive le crayon, sans point", () => {
    const g = setup();
    g.r.setPen(true);
    g.down(1, 500, 400);
    wait(g, hold + 50);
    g.up(1, 500, 400);
    expect(g.r.pen).toBe(false);
    expect(ink(g)).toEqual([{ type: "pen", on: false }]);
    expect(g.commands().filter((c) => c.type === "inkArmed")).toEqual([
      { type: "inkArmed", armed: true },
      { type: "inkArmed", armed: false },
    ]);
  });

  it("crayon actif : tap à deux doigts = annuler, pincement = zoom sans trait", () => {
    const g = setup();
    g.r.setPen(true);
    g.down(1, 400, 400);
    g.down(2, 600, 400);
    g.tick(120);
    g.up(2, 600, 400);
    g.up(1, 400, 400);
    expect(ink(g)).toEqual([{ type: "undo" }]);

    const z = setup();
    z.r.setPen(true);
    z.down(1, 450, 400);
    z.down(2, 550, 400);
    z.move(1, 350, 400);
    z.move(2, 650, 400);
    z.tick(400);
    z.up(2, 650, 400);
    z.up(1, 350, 400);
    expect(z.view.zoom).toBeGreaterThan(2);
    expect(ink(z)).toEqual([]);
  });

  it("un second doigt pendant un trait l'abandonne", () => {
    const g = setup();
    g.r.setPen(true);
    g.down(1, 500, 400);
    wait(g, arm + 50);
    g.move(1, 540, 400);
    g.down(2, 700, 400);
    expect(ink(g).map((a) => (a.type === "ink" ? a.phase : a.type))).toEqual(["start", "move", "cancel"]);
  });
});

describe("appui long en mode action (planche RTBA)", () => {
  it("émet hold sans activer le crayon ; les swipes restent disponibles", () => {
    const g = setup();
    g.r.setHoldMode("action");
    g.down(1, 500, 400);
    for (let k = 0; k < GESTURE_CONFIG.penHoldMs + 100; k += 50) {
      g.tick(50);
      g.poll();
    }
    g.up(1, 500, 400);
    expect(g.r.pen).toBe(false);
    expect(g.commands().filter((c) => c.type === "hold" || c.type === "pen")).toEqual([{ type: "hold" }]);
    g.tick(500);
    g.drag(1, [500, 600], [505, 300]);
    expect(g.commands().filter((c) => c.type === "favorite")).toEqual([{ type: "favorite", delta: 1 }]);
  });
});

describe("Apple Pencil", () => {
  const strokeOf = (events: GestureAction[]) =>
    events.filter((e) => e.type === "ink" || e.type === "stylus").map((e) => ("phase" in e ? e.phase : `stylus:${e.contact}`));

  it("écrit dès qu'il touche, sans activer le crayon", () => {
    const g = setup();
    g.run(g.r.stylusDown(9, 100, 100));
    g.run(g.r.stylusMove(9, 150, 120));
    g.run(g.r.stylusUp(9, 200, 140));
    expect(strokeOf(g.events)).toEqual(["stylus:down", "start", "move", "move", "end", "stylus:null"]);
    expect(g.r.pen).toBe(false);
    expect(g.events.at(-1)).toEqual({ type: "end" });
  });

  it("survol : curseur sans trait, masqué quand il s'éloigne", () => {
    const g = setup();
    g.run(g.r.stylusMove(9, 100, 100));
    g.run(g.r.stylusMove(9, 120, 100));
    expect(strokeOf(g.events)).toEqual(["stylus:hover"]);
    expect(g.events.filter((e) => e.type === "cursor")).toHaveLength(2);
    g.run(g.r.stylusCancel(9));
    expect(strokeOf(g.events)).toEqual(["stylus:hover", "stylus:null"]);
  });

  it("ignore la paume posée pendant qu'il écrit, et l'abandonne s'il arrive après", () => {
    const g = setup();
    g.down(1, 500, 600); // paume
    g.run(g.r.stylusDown(9, 100, 100));
    g.move(1, 520, 650);
    g.down(2, 700, 600);
    g.run(g.r.stylusMove(9, 150, 100));
    g.run(g.r.stylusUp(9, 150, 100));
    g.up(1, 520, 650);
    g.up(2, 700, 600);
    expect(g.commands().filter((c) => c.type === "document" || c.type === "favorite" || c.type === "reset")).toEqual([]);
    expect(strokeOf(g.events)).toEqual(["stylus:down", "start", "move", "move", "end", "stylus:null"]);
  });

  it("les doigts zooment toujours, et le tap à deux doigts annule son dernier trait", () => {
    const g = setup();
    g.run(g.r.stylusDown(9, 100, 100));
    g.run(g.r.stylusUp(9, 120, 100));
    g.down(1, 400, 400);
    g.down(2, 600, 400);
    g.tick(100);
    g.up(1, 400, 400);
    g.up(2, 600, 400);
    expect(g.commands().filter((c) => c.type === "undo")).toEqual([{ type: "undo" }]);
  });
});
