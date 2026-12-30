/**
 * Procedural Sunlit Impasto Gouache avatar generator for Xingyu.
 *
 * Inspired by three base illustrations: seaside notes (coast), forest reading (forest),
 * and sunlit orange cat (port). Uses a deterministic PRNG to layer atmosphere backdrop,
 * subject motif, palette/accessory, foreground foliage/dappled light, and cold-press
 * paper grain onto an offscreen Canvas via lit clipping and directional flat gouache
 * strokes, with zero external links or static asset dependencies.
 */

export type GouacheTheme = "coast" | "forest" | "terracotta" | "sunset" | "twilight" | "meadow";
export type GouacheSubject = "traveler" | "cat" | "shiba" | "lighthouse" | "sailboat";

export interface GouacheRecipe {
  theme: GouacheTheme;
  subject: GouacheSubject;
  paletteVariant: number;
  accessory: number;
  foliage: number;
}

const DATA_URL_CACHE = new Map<string, string>();
const MAX_CACHE = 160;

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seed: string) {
  let a = hashString(seed || "xingyu") || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

function range(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

function shiftHex(hex: string, dr: number, dg: number, db: number, alpha = 1): string {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, ((n >> 16) & 255) + Math.round(dr)));
  const g = Math.max(0, Math.min(255, ((n >> 8) & 255) + Math.round(dg)));
  const b = Math.max(0, Math.min(255, (n & 255) + Math.round(db)));
  return alpha >= 0.999 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
}

/** Flat impasto gouache stroke (slightly rounded and directional, for color blocking and light transitions). */
function flatStroke(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  len: number,
  thick: number,
  angle: number,
  color: string,
  alpha = 0.75,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(-len * 0.5, -thick * 0.5, Math.max(1.2, len), Math.max(1, thick), Math.min(len, thick) * 0.42);
  ctx.fill();
  ctx.restore();
}

/** Soft elliptical dab (for clouds, light spots, and gentle illumination). */
function softDab(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  angle: number,
  color: string,
  alpha = 0.8,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(0, 0, Math.max(0.8, rx), Math.max(0.6, ry), 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/** Draws a pointed gouache leaf (instead of dots, for woods, vines, and leaf shadows). */
function paintLeaf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  len: number,
  wid: number,
  angle: number,
  color: string,
  alpha = 0.85,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-len * 0.5, 0);
  ctx.quadraticCurveTo(0, -wid, len * 0.5, 0);
  ctx.quadraticCurveTo(0, wid, -len * 0.5, 0);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Fills the given path with directional impasto strokes (strictly clipped to the contour to prevent spillover). */
function fillClippedImpasto(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  buildPath: () => void,
  baseFill: string | CanvasGradient,
  strokes: Array<{ x: number; y: number; len: number; thick: number; angle: number; color: string; alpha: number }>,
) {
  ctx.save();
  buildPath();
  ctx.fillStyle = baseFill;
  ctx.fill();
  ctx.clip();
  for (const s of strokes) {
    flatStroke(ctx, s.x, s.y, s.len, s.thick, s.angle, s.color, s.alpha);
  }
  ctx.restore();
}

export function getGouacheRecipe(seed: string): GouacheRecipe {
  const rng = createRng("v2::" + (seed || "xingyu"));
  // Keep every avatar in the unified warm sunlit plaster + back-view traveler gouache style.
  return {
    theme: "terracotta",
    subject: "traveler",
    paletteVariant: Math.floor(rng() * 5),
    accessory: rng() < 0.72 ? 1 : 0,
    foliage: 0,
  };
}

/** Fast SSR placeholder gradient matching the unified warm plaster gouache palette. */
export function getGouachePlaceholderSvg(seed: string): string {
  const { paletteVariant } = getGouacheRecipe(seed);
  const stops: ReadonlyArray<[string, string]> = [
    ["#fcdac0", "#e5a37c"],
    ["#fdf1d8", "#e4c190"],
    ["#f9dcd4", "#d89f96"],
    ["#e8f0de", "#b7c8a6"],
    ["#f5ece0", "#d2bca3"],
  ];
  const [a, b] = stops[paletteVariant % stops.length]!;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${a}"/><stop offset="100%" stop-color="${b}"/></linearGradient></defs><rect width="64" height="64" rx="32" fill="url(#g)"/></svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}

/* ==================== 1. Atmosphere Backdrop Layer (6 Impasto Gouache Environments) ==================== */

function paintClouds(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  yBase: number,
  litHex: string,
  midHex: string,
  shadowHex: string,
  count: number,
) {
  for (let c = 0; c < count; c++) {
    const cx = range(rng, 22, 234);
    const cy = yBase + range(rng, -22, 16);
    const puffs = Math.floor(range(rng, 5, 8));
    // Shaded blue-violet cloud underside
    for (let i = 0; i < puffs; i++) {
      const ox = (i - puffs / 2) * range(rng, 10, 15);
      const oy = Math.abs(i - puffs / 2) * 2.6 + range(rng, 4, 11);
      softDab(ctx, cx + ox, cy + oy, range(rng, 18, 30), range(rng, 11, 18), range(rng, -0.12, 0.12), shiftHex(shadowHex, range(rng, -6, 6), range(rng, -6, 6), range(rng, -5, 5)), 0.72);
    }
    // Transitional midtone
    for (let i = 0; i < puffs; i++) {
      const ox = (i - puffs / 2) * range(rng, 9, 14);
      const oy = -Math.cos(((i / puffs) - 0.5) * Math.PI) * range(rng, 6, 14) + range(rng, -2, 6);
      softDab(ctx, cx + ox, cy + oy, range(rng, 16, 28), range(rng, 12, 20), range(rng, -0.15, 0.15), midHex, 0.85);
    }
    // Warm white sunlit cloud crown
    for (let i = 0; i < puffs + 1; i++) {
      const ox = (i - puffs / 2) * range(rng, 8, 13) + 3;
      const oy = -Math.cos(((i / puffs) - 0.5) * Math.PI) * range(rng, 10, 20) + range(rng, -5, 2);
      softDab(ctx, cx + ox, cy + oy, range(rng, 13, 24), range(rng, 10, 18), range(rng, -0.18, 0.18), litHex, 0.94);
    }
  }
}

function paintSea(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  horizonY: number,
  deepHex: string,
  midHex: string,
  foamHex: string,
  sparkleHex: string,
) {
  const g = ctx.createLinearGradient(0, horizonY, 0, 256);
  g.addColorStop(0, deepHex);
  g.addColorStop(0.55, midHex);
  g.addColorStop(1, shiftHex(midHex, 14, 24, 20));
  ctx.fillStyle = g;
  ctx.fillRect(0, horizonY, 256, 256 - horizonY);

  // Horizontal flat gouache wave strokes
  for (let i = 0; i < 80; i++) {
    const y = range(rng, horizonY + 2, 252);
    const depth = (y - horizonY) / (256 - horizonY);
    const x = range(rng, -8, 264);
    const w = range(rng, 18, 42) * (0.55 + depth * 0.75);
    const h = range(rng, 2.2, 5.2) * (0.5 + depth * 0.7);
    const tone = rng() < 0.45 ? deepHex : midHex;
    flatStroke(ctx, x, y, w, h, range(rng, -0.04, 0.04), shiftHex(tone, range(rng, -10, 10), range(rng, -10, 12), range(rng, -8, 12)), 0.52);
  }
  // Sea foam and sunlit sparkles
  for (let i = 0; i < 32; i++) {
    const y = range(rng, horizonY + 8, 248);
    const depth = (y - horizonY) / (256 - horizonY);
    const x = range(rng, 8, 248);
    const col = rng() < 0.62 ? foamHex : sparkleHex;
    flatStroke(ctx, x, y, range(rng, 10, 24) * (0.45 + depth * 0.7), range(rng, 1.8, 3.4), range(rng, -0.04, 0.04), col, range(rng, 0.46, 0.84));
  }
}

function paintBackdrop(ctx: CanvasRenderingContext2D, rng: () => number, theme: GouacheTheme) {
  if (theme === "coast") {
    const sky = ctx.createLinearGradient(0, 0, 0, 152);
    sky.addColorStop(0, "#1d73c9");
    sky.addColorStop(0.62, "#54aae6");
    sky.addColorStop(1, "#bfe2f6");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 256, 256);

    for (let i = 0; i < 36; i++) {
      flatStroke(ctx, range(rng, 0, 256), range(rng, 0, 124), range(rng, 34, 68), range(rng, 10, 18), range(rng, -0.2, 0.2), shiftHex("#459be0", range(rng, -14, 14), range(rng, -10, 14), range(rng, -8, 14)), 0.22);
    }
    paintClouds(ctx, rng, 96, "#fffdf7", "#eef3fa", "#9bb8de", 3);

    // Distant indigo-slate island silhouette
    const rightSide = rng() < 0.5;
    ctx.fillStyle = "#56798c";
    ctx.beginPath();
    if (rightSide) {
      ctx.moveTo(148, 146);
      ctx.quadraticCurveTo(192, 124, 232, 134);
      ctx.lineTo(256, 129);
      ctx.lineTo(256, 148);
    } else {
      ctx.moveTo(0, 130);
      ctx.quadraticCurveTo(54, 123, 108, 146);
      ctx.lineTo(0, 148);
    }
    ctx.closePath();
    ctx.fill();

    paintSea(ctx, rng, 145, "#195c94", "#2286ad", "#f4fbff", "#fff3cf");
  } else if (theme === "forest") {
    // Matches forest-avatar.webp: deep mossy canopy + pointed sunlit leaves + dappled golden light
    const bg = ctx.createLinearGradient(0, 0, 256, 256);
    bg.addColorStop(0, "#3d592d");
    bg.addColorStop(0.5, "#59773d");
    bg.addColorStop(1, "#2f4623");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 256, 256);

    // Shaded leaf underlayer
    for (let i = 0; i < 65; i++) {
      paintLeaf(ctx, range(rng, -10, 266), range(rng, -10, 266), range(rng, 22, 44), range(rng, 9, 17), range(rng, 0, Math.PI), shiftHex("#2b4220", range(rng, -8, 14), range(rng, -8, 16), range(rng, -6, 10)), 0.72);
    }
    // Midtone olive-green leaves
    for (let i = 0; i < 60; i++) {
      paintLeaf(ctx, range(rng, -10, 266), range(rng, -10, 266), range(rng, 18, 36), range(rng, 7, 14), range(rng, 0, Math.PI), shiftHex("#6c8a42", range(rng, -12, 14), range(rng, -10, 14), range(rng, -8, 10)), 0.68);
    }
    // Sunlit pale-yellow highlight leaves and dappled light
    for (let i = 0; i < 38; i++) {
      const col = rng() < 0.55 ? "#d8e08e" : "#fff1bd";
      paintLeaf(ctx, range(rng, 0, 256), range(rng, 0, 256), range(rng, 14, 28), range(rng, 6, 11), range(rng, 0, Math.PI), col, 0.58);
    }
    for (let i = 0; i < 16; i++) {
      softDab(ctx, range(rng, 16, 240), range(rng, 16, 240), range(rng, 8, 18), range(rng, 8, 18), 0, "#fff5cc", 0.24);
    }
  } else if (theme === "terracotta") {
    // Unified warm sunlit plaster wall + cast leaf shadows (5 soft pastel palettes).
    const walls: ReadonlyArray<[string, string, string, string, string]> = [
      ["#fcdac0", "#f3be97", "#e5a37c", "#f6caa5", "#a28180"], // apricot peach
      ["#fdf1d8", "#f4dcb2", "#e4c190", "#fae4c0", "#a68e74"], // warm buttercream
      ["#f9dcd4", "#eabfb5", "#d89f96", "#f2cbc2", "#9e7a7e"], // dusty rose clay
      ["#e8f0de", "#d1dec3", "#b7c8a6", "#dae6cc", "#7b8a72"], // sunlit sage plaster
      ["#f5ece0", "#e6d5c0", "#d2bca3", "#ede0cf", "#988674"], // soft sand linen
    ];
    const [top, mid, bot, brush, leafShadow] = walls[Math.floor(rng() * walls.length)]!;
    const wall = ctx.createLinearGradient(0, 0, 256, 256);
    wall.addColorStop(0, top);
    wall.addColorStop(0.55, mid);
    wall.addColorStop(1, bot);
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, 256, 256);

    for (let i = 0; i < 55; i++) {
      flatStroke(ctx, range(rng, 0, 256), range(rng, 0, 256), range(rng, 28, 60), range(rng, 12, 22), range(rng, -0.4, 0.4), shiftHex(brush, range(rng, -12, 12), range(rng, -10, 10), range(rng, -8, 8)), 0.26);
    }
    for (let i = 0; i < 28; i++) {
      const x = rng() < 0.65 ? range(rng, -6, 110) : range(rng, 152, 260);
      const y = range(rng, -6, 175);
      paintLeaf(ctx, x, y, range(rng, 22, 42), range(rng, 8, 15), range(rng, -0.9, 0.9), leafShadow, 0.34);
    }
  } else if (theme === "sunset") {
    const sky = ctx.createLinearGradient(0, 0, 0, 156);
    sky.addColorStop(0, "#55689e");
    sky.addColorStop(0.45, "#df8a68");
    sky.addColorStop(0.84, "#f7c785");
    sky.addColorStop(1, "#ffebb8");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 256, 256);

    const sunX = range(rng, 76, 180);
    const sunY = range(rng, 106, 134);
    softDab(ctx, sunX, sunY, 38, 38, 0, "#fff4cf", 0.3);
    softDab(ctx, sunX, sunY, 20, 20, 0, "#fff9e2", 0.78);
    paintClouds(ctx, rng, 82, "#ffebd0", "#f3be98", "#b47278", 3);
    paintSea(ctx, rng, 148, "#4b5a82", "#9c6a74", "#ffdca2", "#fff5d2");
  } else if (theme === "twilight") {
    const sky = ctx.createLinearGradient(0, 0, 0, 158);
    sky.addColorStop(0, "#152142");
    sky.addColorStop(0.58, "#2b4576");
    sky.addColorStop(1, "#6080a6");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 256, 256);

    for (let i = 0; i < 28; i++) {
      flatStroke(ctx, range(rng, 0, 256), range(rng, 0, 132), range(rng, 32, 64), range(rng, 10, 18), range(rng, -0.18, 0.18), shiftHex("#263e6c", range(rng, -10, 14), range(rng, -10, 14), range(rng, -8, 16)), 0.28);
    }
    const mx = range(rng, 44, 212);
    const my = range(rng, 34, 70);
    softDab(ctx, mx, my, 24, 24, 0, "#ffe8b3", 0.22);
    softDab(ctx, mx, my, 11.5, 11.5, 0, "#fff6d8", 0.94);
    for (let i = 0; i < 26; i++) {
      const r = range(rng, 1.0, 2.2);
      softDab(ctx, range(rng, 16, 240), range(rng, 14, 126), r, r, 0, "#fff7df", range(rng, 0.45, 0.92));
    }
    paintSea(ctx, rng, 152, "#192d52", "#264973", "#8db0cc", "#ffe9ad");
  } else {
    const sky = ctx.createLinearGradient(0, 0, 0, 160);
    sky.addColorStop(0, "#499fd6");
    sky.addColorStop(0.68, "#9ad2ed");
    sky.addColorStop(1, "#e6f5ea");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 256, 256);
    paintClouds(ctx, rng, 84, "#fffdf8", "#eef5f9", "#a4c4da", 3);

    ctx.fillStyle = "#7ba668";
    ctx.beginPath();
    ctx.moveTo(0, 158);
    ctx.quadraticCurveTo(92, 126, 256, 154);
    ctx.lineTo(256, 256);
    ctx.lineTo(0, 256);
    ctx.closePath();
    ctx.fill();

    const hillGrad = ctx.createLinearGradient(0, 150, 0, 256);
    hillGrad.addColorStop(0, "#6e9b59");
    hillGrad.addColorStop(1, "#4e7a41");
    ctx.fillStyle = hillGrad;
    ctx.beginPath();
    ctx.moveTo(0, 178);
    ctx.quadraticCurveTo(164, 148, 256, 184);
    ctx.lineTo(256, 256);
    ctx.lineTo(0, 256);
    ctx.closePath();
    ctx.fill();

    for (let i = 0; i < 42; i++) {
      flatStroke(ctx, range(rng, 0, 256), range(rng, 156, 254), range(rng, 22, 46), range(rng, 6, 12), range(rng, -0.18, 0.18), shiftHex(rng() < 0.5 ? "#7da864" : "#95ba6d", range(rng, -10, 10), range(rng, -10, 10), range(rng, -8, 8)), 0.42);
    }
    for (let i = 0; i < 16; i++) {
      softDab(ctx, range(rng, 16, 240), range(rng, 178, 246), range(rng, 2.2, 3.8), range(rng, 2.0, 3.5), 0, rng() < 0.5 ? "#fff6cc" : "#ffffff", 0.86);
    }
  }
}

/* ==================== 2. Subject Motif Layer (Strict Contour Clipping + Directional Strokes) ==================== */

/** Back-view traveler: inspired by coast-avatar.webp, with directional linen folds, windswept hair, canvas pack, and warm rim light. */
function paintTraveler(ctx: CanvasRenderingContext2D, rng: () => number, paletteVariant: number, accessory: number) {
  const shirts = [
    { base: "#f0e9dd", shade: "#cbc0ae", hi: "#fffcf6" }, // linen white
    { base: "#d5e2ce", shade: "#a3b89b", hi: "#f2f7ed" }, // sage green
    { base: "#d4e0ec", shade: "#9db0c7", hi: "#eff6fc" }, // light denim blue
    { base: "#eddac0", shade: "#c7ab85", hi: "#fdf4e4" }, // oatmeal knit
    { base: "#e6c7b4", shade: "#bc937d", hi: "#f9e6da" }, // warm terracotta pink
  ];
  const hairs = [
    { dark: "#221c1a", mid: "#3d302b", hi: "#73584b" }, // jet warm brown
    { dark: "#32221a", mid: "#5c3d2d", hi: "#9c6c4e" }, // chestnut brown
    { dark: "#1d222c", mid: "#333d4e", hi: "#62738c" }, // ink blue-black
    { dark: "#4b2c1d", mid: "#7c4c31", hi: "#ba7d54" }, // amber brown
    { dark: "#382c26", mid: "#5d4b3f", hi: "#9d836f" }, // dark flax brown
  ];
  const packs = ["#c49456", "#667e62", "#b86b52", "#516b85", "#9d7f63"];
  const shirt = shirts[paletteVariant % shirts.length]!;
  const hair = hairs[Math.floor(rng() * hairs.length)]!;
  const packHex = pick(rng, packs);

  // Neck (shaded left, lit right)
  const neckGrad = ctx.createLinearGradient(108, 128, 146, 128);
  neckGrad.addColorStop(0, "#c89672");
  neckGrad.addColorStop(0.55, "#e6b690");
  neckGrad.addColorStop(1, "#f9d6b2");
  ctx.fillStyle = neckGrad;
  ctx.beginPath();
  ctx.roundRect(109, 114, 34, 30, 12);
  ctx.fill();

  // Shirt/sweater shoulders (directional strokes clipped inside)
  const shirtGrad = ctx.createLinearGradient(44, 150, 212, 230);
  shirtGrad.addColorStop(0, shirt.shade);
  shirtGrad.addColorStop(0.45, shirt.base);
  shirtGrad.addColorStop(1, shirt.hi);

  const shirtStrokes = Array.from({ length: 65 }, () => {
    const x = range(rng, 40, 218);
    const y = range(rng, 138, 256);
    const lit = x > 134;
    const col = lit ? (rng() < 0.6 ? shirt.hi : shirt.base) : (rng() < 0.55 ? shirt.shade : shirt.base);
    return {
      x,
      y,
      len: range(rng, 18, 40),
      thick: range(rng, 5, 11),
      angle: lit ? range(rng, 0.35, 0.95) : range(rng, -0.95, -0.35),
      color: shiftHex(col, range(rng, -6, 6), range(rng, -6, 6), range(rng, -5, 5)),
      alpha: 0.55,
    };
  });

  fillClippedImpasto(
    ctx,
    rng,
    () => {
      ctx.beginPath();
      ctx.moveTo(32, 256);
      ctx.quadraticCurveTo(40, 166, 86, 146);
      ctx.lineTo(106, 134);
      ctx.lineTo(148, 134);
      ctx.lineTo(172, 148);
      ctx.quadraticCurveTo(216, 168, 226, 256);
      ctx.closePath();
    },
    shirtGrad,
    shirtStrokes,
  );

  // Collar dimensional lines
  flatStroke(ctx, 127, 139, 54, 10, -0.02, shirt.hi, 0.92);
  flatStroke(ctx, 127, 145, 48, 4.5, -0.02, shirt.shade, 0.55);

  // Canvas backpack or warm scarf
  if (accessory % 2 === 0) {
    // Backpack straps (with shaded edges)
    ctx.lineCap = "round";
    ctx.strokeStyle = shiftHex(packHex, -28, -24, -20);
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.moveTo(86, 145);
    ctx.quadraticCurveTo(72, 184, 62, 226);
    ctx.moveTo(166, 147);
    ctx.quadraticCurveTo(142, 180, 124, 218);
    ctx.stroke();

    ctx.strokeStyle = packHex;
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(86, 145);
    ctx.quadraticCurveTo(72, 184, 62, 226);
    ctx.moveTo(166, 147);
    ctx.quadraticCurveTo(142, 180, 124, 218);
    ctx.stroke();

    // Backpack body (clipped interior strokes)
    const packGrad = ctx.createLinearGradient(28, 190, 136, 250);
    packGrad.addColorStop(0, shiftHex(packHex, -18, -16, -12));
    packGrad.addColorStop(0.6, packHex);
    packGrad.addColorStop(1, shiftHex(packHex, 24, 20, 14));
    const packStrokes = Array.from({ length: 28 }, () => ({
      x: range(rng, 28, 136),
      y: range(rng, 188, 256),
      len: range(rng, 14, 30),
      thick: range(rng, 5, 10),
      angle: range(rng, -0.4, 0.4),
      color: shiftHex(packHex, range(rng, -16, 18), range(rng, -14, 16), range(rng, -10, 12)),
      alpha: 0.52,
    }));
    fillClippedImpasto(
      ctx,
      rng,
      () => {
        ctx.beginPath();
        ctx.moveTo(20, 256);
        ctx.quadraticCurveTo(34, 196, 74, 186);
        ctx.quadraticCurveTo(116, 184, 134, 226);
        ctx.lineTo(142, 256);
        ctx.closePath();
      },
      packGrad,
      packStrokes,
    );
    // Top handle loop
    ctx.strokeStyle = shiftHex(packHex, -42, -36, -28);
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.arc(82, 187, 13, Math.PI, 0);
    ctx.stroke();
  } else {
    const scarfHex = pick(rng, ["#d1644b", "#e3a749", "#4f7fa3", "#678c62"]);
    flatStroke(ctx, 128, 143, 76, 15, 0.02, scarfHex, 0.96);
    flatStroke(ctx, 162, 178, 18, 66, -0.26, shiftHex(scarfHex, 14, 10, 8), 0.94);
    flatStroke(ctx, 128, 141, 68, 5, 0.02, shiftHex(scarfHex, 26, 22, 18), 0.5);
  }

  // Slight profile contour (right ear and sunlit jawline)
  softDab(ctx, 139, 98, 20, 25, 0.08, "#ecb990", 0.98);
  softDab(ctx, 146, 98, 10, 18, 0.1, "#fad5b2", 0.72);

  // Full windswept hair crown (directional hair strokes clipped inside)
  const hairGrad = ctx.createLinearGradient(80, 52, 158, 124);
  hairGrad.addColorStop(0, hair.dark);
  hairGrad.addColorStop(0.65, hair.mid);
  hairGrad.addColorStop(1, hair.hi);
  const hairStrokes = Array.from({ length: 52 }, () => {
    const x = range(rng, 72, 158);
    const y = range(rng, 44, 128);
    const isTopLit = y < 86 && x > 112;
    return {
      x,
      y,
      len: range(rng, 16, 34),
      thick: range(rng, 4, 8),
      angle: range(rng, -0.7, 0.5),
      color: isTopLit ? hair.hi : rng() < 0.45 ? hair.mid : hair.dark,
      alpha: 0.72,
    };
  });
  fillClippedImpasto(
    ctx,
    rng,
    () => {
      ctx.beginPath();
      ctx.ellipse(116, 85, 43, 41, -0.1, 0, Math.PI * 2);
    },
    hairGrad,
    hairStrokes,
  );

  // Soft hair tips drifting left in the breeze (Bezier curves)
  ctx.lineCap = "round";
  for (let i = 0; i < 8; i++) {
    const sy = 56 + i * 6.5;
    ctx.strokeStyle = i % 3 === 0 ? hair.hi : hair.dark;
    ctx.lineWidth = range(rng, 2.2, 4.2);
    ctx.beginPath();
    ctx.moveTo(86, sy);
    ctx.quadraticCurveTo(range(rng, 64, 76), sy - range(rng, 4, 14), range(rng, 48, 68), sy + range(rng, -10, 8));
    ctx.stroke();
  }
  // Warm sunlit hair rim light on the right
  ctx.strokeStyle = "rgba(255,222,174,0.68)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(118, 86, 41, -0.95, 0.35);
  ctx.stroke();
}

/** Sunbathing cat: inspired by port-avatar.webp, with smooth contour clipping, soft tabby strokes, and warm backlighting. */
function paintCat(ctx: CanvasRenderingContext2D, rng: () => number, paletteVariant: number, accessory: number) {
  const coats = [
    { base: "#df8a40", shade: "#b35c20", chest: "#fce5c6", ear: "#f2b8a0" }, // warm orange tabby
    { base: "#eadac6", shade: "#c29a72", chest: "#fff8ee", ear: "#f4c2b2" }, // cream latte
    { base: "#8b94a0", shade: "#5c6572", chest: "#eaeff5", ear: "#dfb5b0" }, // blue-gray British Shorthair
    { base: "#f5efe7", shade: "#d9894c", chest: "#ffffff", ear: "#f5beb2" }, // white-and-orange calico
    { base: "#433f44", shade: "#262328", chest: "#f6f0e8", ear: "#d9a7a2" }, // tuxedo black cat
  ];
  const coat = coats[paletteVariant % coats.length]!;

  // Seated body (strict contour clipping + directional fur strokes)
  const bodyGrad = ctx.createLinearGradient(54, 156, 178, 224);
  bodyGrad.addColorStop(0, coat.shade);
  bodyGrad.addColorStop(0.5, coat.base);
  bodyGrad.addColorStop(1, coat.chest);

  const bodyStrokes = Array.from({ length: 65 }, () => {
    const x = range(rng, 48, 182);
    const y = range(rng, 130, 256);
    const isChest = x > 130;
    const col = isChest ? coat.chest : rng() < 0.34 ? coat.shade : coat.base;
    return {
      x,
      y,
      len: range(rng, 14, 28),
      thick: range(rng, 4, 8),
      angle: isChest ? range(rng, 0.5, 1.1) : range(rng, 0.8, 1.45),
      color: shiftHex(col, range(rng, -8, 8), range(rng, -7, 7), range(rng, -6, 6)),
      alpha: isChest ? 0.65 : 0.52,
    };
  });

  fillClippedImpasto(
    ctx,
    rng,
    () => {
      ctx.beginPath();
      ctx.moveTo(46, 256);
      ctx.quadraticCurveTo(54, 154, 100, 128);
      ctx.quadraticCurveTo(148, 126, 168, 182);
      ctx.quadraticCurveTo(180, 222, 184, 256);
      ctx.closePath();
    },
    bodyGrad,
    bodyStrokes,
  );

  // Back ear + front ear (softly rounded tips)
  ctx.fillStyle = coat.shade;
  ctx.beginPath();
  ctx.moveTo(132, 86);
  ctx.quadraticCurveTo(145, 50, 150, 56);
  ctx.lineTo(156, 86);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = coat.base;
  ctx.beginPath();
  ctx.moveTo(88, 106);
  ctx.quadraticCurveTo(90, 46, 98, 49);
  ctx.lineTo(126, 80);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = coat.ear;
  ctx.beginPath();
  ctx.moveTo(96, 96);
  ctx.quadraticCurveTo(98, 60, 102, 62);
  ctx.lineTo(118, 82);
  ctx.closePath();
  ctx.fill();

  // Slightly raised head basking in the sun (soft clipped directional coat)
  const headGrad = ctx.createLinearGradient(94, 82, 176, 118);
  headGrad.addColorStop(0, coat.base);
  headGrad.addColorStop(0.68, coat.base);
  headGrad.addColorStop(1, coat.chest);
  const headStrokes = Array.from({ length: 34 }, () => {
    const x = range(rng, 92, 176);
    const y = range(rng, 72, 134);
    const col = y < 94 && x < 142 && rng() < 0.45 ? coat.shade : x > 142 ? coat.chest : coat.base;
    return {
      x,
      y,
      len: range(rng, 12, 22),
      thick: range(rng, 3.5, 6.5),
      angle: range(rng, -0.35, 0.35),
      color: shiftHex(col, range(rng, -6, 6), range(rng, -6, 6), range(rng, -5, 5)),
      alpha: 0.54,
    };
  });
  fillClippedImpasto(
    ctx,
    rng,
    () => {
      ctx.beginPath();
      ctx.ellipse(134, 104, 42, 33, -0.12, 0, Math.PI * 2);
      ctx.ellipse(164, 106, 18, 14, -0.08, 0, Math.PI * 2);
    },
    headGrad,
    headStrokes,
  );

  // Squinting smile arc + pink nose + sunlit whiskers
  ctx.strokeStyle = "#4b2c1d";
  ctx.lineWidth = 2.8;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(138, 95);
  ctx.quadraticCurveTo(150, 89, 161, 95);
  ctx.stroke();

  softDab(ctx, 179, 102, 4.2, 3.4, 0.1, "#e28882", 0.96);
  ctx.strokeStyle = "#6e4230";
  ctx.lineWidth = 2.1;
  ctx.beginPath();
  ctx.moveTo(157, 114);
  ctx.quadraticCurveTo(169, 117, 178, 109);
  ctx.stroke();

  ctx.strokeStyle = "rgba(255,250,238,0.8)";
  ctx.lineWidth = 1.3;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(166, 108 + i * 3);
    ctx.quadraticCurveTo(192, 104 + i * 5, 214, 112 + i * 7);
    ctx.stroke();
  }

  // Optional small neckerchief and gold bell
  if (accessory % 2 === 1) {
    const bandHex = pick(rng, ["#d15f47", "#4881a8", "#65915b", "#e3aa42"]);
    flatStroke(ctx, 134, 137, 64, 9, 0.04, bandHex, 0.96);
    softDab(ctx, 150, 145, 5.5, 5.5, 0, "#f6cf6b", 0.98);
  }

  // Warm sunlit rim light on the right
  ctx.strokeStyle = "rgba(255,244,212,0.72)";
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.moveTo(152, 76);
  ctx.quadraticCurveTo(182, 92, 178, 118);
  ctx.stroke();
}

/** Sunny Shiba / forest fox: contour clipping, cream cheek blend, and cheerful smiling eyes. */
function paintShiba(ctx: CanvasRenderingContext2D, rng: () => number, paletteVariant: number, accessory: number) {
  const coats = [
    { fur: "#dc9348", dark: "#b06526", cream: "#fff4e2" }, // red Shiba
    { fur: "#cf6838", dark: "#983e1d", cream: "#fff5ea" }, // red fox
    { fur: "#e5c38a", dark: "#ba945c", cream: "#fffaf0" }, // cream Shiba
    { fur: "#756a62", dark: "#4b433e", cream: "#f2e9df" }, // black Shiba
    { fur: "#d8814a", dark: "#a35224", cream: "#fdecd4" }, // warm orange fox
  ];
  const coat = coats[paletteVariant % coats.length]!;

  // Body (clipped directional fur)
  const bodyGrad = ctx.createLinearGradient(70, 185, 186, 240);
  bodyGrad.addColorStop(0, coat.dark);
  bodyGrad.addColorStop(0.45, coat.fur);
  bodyGrad.addColorStop(1, shiftHex(coat.fur, 18, 14, 10));
  const bodyStrokes = Array.from({ length: 38 }, () => ({
    x: range(rng, 66, 190),
    y: range(rng, 174, 256),
    len: range(rng, 14, 26),
    thick: range(rng, 4.5, 8.5),
    angle: range(rng, 1.1, 2.0),
    color: shiftHex(coat.fur, range(rng, -12, 14), range(rng, -10, 12), range(rng, -8, 10)),
    alpha: 0.45,
  }));
  fillClippedImpasto(
    ctx,
    rng,
    () => {
      ctx.beginPath();
      ctx.ellipse(128, 228, 66, 54, 0, 0, Math.PI * 2);
    },
    bodyGrad,
    bodyStrokes,
  );
  // Fluffy cream chest fur
  softDab(ctx, 128, 230, 38, 40, 0, coat.cream, 0.94);

  // Pointed ears (rounded impasto)
  for (const dir of [-1, 1]) {
    ctx.fillStyle = coat.fur;
    ctx.beginPath();
    ctx.moveTo(128 + dir * 24, 96);
    ctx.quadraticCurveTo(128 + dir * 56, 48, 128 + dir * 58, 56);
    ctx.lineTo(128 + dir * 60, 114);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = coat.cream;
    ctx.beginPath();
    ctx.moveTo(128 + dir * 32, 96);
    ctx.quadraticCurveTo(128 + dir * 50, 64, 128 + dir * 52, 69);
    ctx.lineTo(128 + dir * 52, 106);
    ctx.closePath();
    ctx.fill();
  }

  // Rounded head (soft clipped shading + cream cheeks)
  const headGrad = ctx.createLinearGradient(78, 92, 178, 168);
  headGrad.addColorStop(0, coat.dark);
  headGrad.addColorStop(0.35, coat.fur);
  headGrad.addColorStop(1, shiftHex(coat.fur, 16, 12, 8));
  const headStrokes = Array.from({ length: 36 }, () => ({
    x: range(rng, 76, 180),
    y: range(rng, 84, 176),
    len: range(rng, 12, 22),
    thick: range(rng, 4, 7),
    angle: range(rng, -0.4, 0.4),
    color: shiftHex(coat.fur, range(rng, -10, 12), range(rng, -8, 10), range(rng, -8, 8)),
    alpha: 0.42,
  }));
  fillClippedImpasto(
    ctx,
    rng,
    () => {
      ctx.beginPath();
      ctx.ellipse(128, 130, 56, 48, 0, 0, Math.PI * 2);
    },
    headGrad,
    headStrokes,
  );

  // Classic Shiba cream lower face + dot eyebrows + subtle blush
  softDab(ctx, 128, 148, 45, 28, 0, coat.cream, 0.96);
  softDab(ctx, 105, 116, 9, 6, -0.2, coat.cream, 0.9);
  softDab(ctx, 151, 116, 9, 6, 0.2, coat.cream, 0.9);
  softDab(ctx, 94, 144, 10, 6, 0, "#f2a494", 0.32);
  softDab(ctx, 162, 144, 10, 6, 0, "#f2a494", 0.32);

  // Smiling eyes + small nose + smiling mouth
  ctx.strokeStyle = "#362218";
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  for (const cx of [104, 152]) {
    ctx.beginPath();
    ctx.arc(cx, 130, 8, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();
  }
  softDab(ctx, 128, 143, 6.2, 4.6, 0, "#33221c", 0.96);
  ctx.lineWidth = 2.3;
  ctx.beginPath();
  ctx.moveTo(118, 153);
  ctx.quadraticCurveTo(123, 158, 128, 152);
  ctx.quadraticCurveTo(133, 158, 138, 153);
  ctx.stroke();

  // Small bandana
  if (accessory % 2 === 0) {
    const scarf = pick(rng, ["#cf5b46", "#3e7ba3", "#5f8c58", "#e2a23b"]);
    ctx.fillStyle = scarf;
    ctx.beginPath();
    ctx.moveTo(92, 174);
    ctx.lineTo(164, 174);
    ctx.lineTo(128, 208);
    ctx.closePath();
    ctx.fill();
    flatStroke(ctx, 128, 177, 70, 7, 0, shiftHex(scarf, 18, 14, 10), 0.72);
  }
}

/** Headland lighthouse: white stone lighthouse on a grassy cliff with crisp light-shadow split and warm beacon. */
function paintLighthouse(ctx: CanvasRenderingContext2D, rng: () => number, paletteVariant: number) {
  const roofs = ["#c94c38", "#356a99", "#d48f3b", "#4c7a5b", "#9e4959"];
  const roofHex = roofs[paletteVariant % roofs.length]!;

  // Grassy cliff base (clipped impasto grass strokes)
  const cliffGrad = ctx.createLinearGradient(20, 180, 236, 256);
  cliffGrad.addColorStop(0, "#4c6d39");
  cliffGrad.addColorStop(0.55, "#678c4b");
  cliffGrad.addColorStop(1, "#82a659");
  const cliffStrokes = Array.from({ length: 36 }, () => ({
    x: range(rng, 20, 236),
    y: range(rng, 184, 256),
    len: range(rng, 16, 32),
    thick: range(rng, 5, 10),
    angle: range(rng, -0.3, 0.3),
    color: shiftHex(rng() < 0.5 ? "#7da157" : "#496938", range(rng, -10, 10), range(rng, -10, 10), range(rng, -8, 8)),
    alpha: 0.52,
  }));
  fillClippedImpasto(
    ctx,
    rng,
    () => {
      ctx.beginPath();
      ctx.moveTo(12, 256);
      ctx.quadraticCurveTo(86, 176, 158, 196);
      ctx.quadraticCurveTo(212, 212, 246, 256);
      ctx.closePath();
    },
    cliffGrad,
    cliffStrokes,
  );

  // Warm beacon glow
  softDab(ctx, 128, 92, 36, 36, 0, "#fff0b3", 0.32);

  // White stone tower (cool-left/warm-right gradient + clipped stripe and stone strokes)
  const towerGrad = ctx.createLinearGradient(100, 150, 156, 150);
  towerGrad.addColorStop(0, "#c8cfd6");
  towerGrad.addColorStop(0.45, "#f2ede2");
  towerGrad.addColorStop(1, "#fffcf5");

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(100, 198);
  ctx.lineTo(110, 102);
  ctx.lineTo(146, 102);
  ctx.lineTo(156, 198);
  ctx.closePath();
  ctx.fillStyle = towerGrad;
  ctx.fill();
  ctx.clip();
  for (let i = 0; i < 24; i++) {
    flatStroke(ctx, range(rng, 100, 156), range(rng, 106, 194), range(rng, 10, 22), range(rng, 4, 7), 0, rng() < 0.45 ? "#d8dce0" : "#fffcf4", 0.45);
  }
  ctx.fillStyle = roofHex;
  ctx.fillRect(98, 130, 62, 16);
  ctx.restore();

  // Gallery deck, lantern room, and spire
  flatStroke(ctx, 128, 102, 54, 6.5, 0, "#384452", 0.96);
  ctx.fillStyle = "#ffe58f";
  ctx.fillRect(114, 80, 28, 20);
  ctx.fillStyle = roofHex;
  ctx.beginPath();
  ctx.moveTo(105, 82);
  ctx.lineTo(128, 52);
  ctx.lineTo(151, 82);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#344659";
  ctx.beginPath();
  ctx.roundRect(123, 158, 10, 16, 4);
  ctx.fill();
}

/** Sunset/clear-sea sailboat: billowing white sails, wooden hull, and shimmering water reflection. */
function paintSailboat(ctx: CanvasRenderingContext2D, rng: () => number, paletteVariant: number) {
  const hulls = ["#a65638", "#355d87", "#5c7d57", "#c47d3b", "#8a4b52"];
  const hullHex = hulls[paletteVariant % hulls.length]!;

  // Warm reflection on the water
  for (let i = 0; i < 20; i++) {
    const y = range(rng, 196, 242);
    flatStroke(ctx, 128 + range(rng, -32, 32), y, range(rng, 18, 42), range(rng, 2.2, 4.2), 0, rng() < 0.6 ? "#fff6e3" : hullHex, 0.34);
  }

  // Mast
  flatStroke(ctx, 126, 118, 3.6, 130, 0, "#694c37", 0.96);

  // Mainsail (clipped lighting)
  const sailGrad = ctx.createLinearGradient(128, 60, 188, 168);
  sailGrad.addColorStop(0, "#fffdf7");
  sailGrad.addColorStop(1, "#f2e9db");
  fillClippedImpasto(
    ctx,
    rng,
    () => {
      ctx.beginPath();
      ctx.moveTo(129, 60);
      ctx.quadraticCurveTo(192, 118, 184, 168);
      ctx.lineTo(129, 170);
      ctx.closePath();
    },
    sailGrad,
    Array.from({ length: 18 }, () => ({
      x: range(rng, 130, 184),
      y: range(rng, 76, 166),
      len: range(rng, 14, 28),
      thick: range(rng, 4, 8),
      angle: range(rng, 0.4, 0.9),
      color: rng() < 0.5 ? "#fffcf4" : "#e9e2d5",
      alpha: 0.45,
    })),
  );

  // Jib sail
  ctx.fillStyle = "#e8e6e2";
  ctx.beginPath();
  ctx.moveTo(122, 74);
  ctx.quadraticCurveTo(78, 124, 72, 166);
  ctx.lineTo(122, 166);
  ctx.closePath();
  ctx.fill();

  // Masthead pennant
  ctx.fillStyle = hullHex;
  ctx.beginPath();
  ctx.moveTo(126, 54);
  ctx.lineTo(152, 60);
  ctx.lineTo(126, 66);
  ctx.closePath();
  ctx.fill();

  // Wooden hull
  ctx.fillStyle = hullHex;
  ctx.beginPath();
  ctx.moveTo(58, 174);
  ctx.quadraticCurveTo(128, 184, 198, 172);
  ctx.lineTo(182, 198);
  ctx.quadraticCurveTo(128, 204, 74, 198);
  ctx.closePath();
  ctx.fill();
  flatStroke(ctx, 128, 178, 130, 4, 0, "#fff8ea", 0.9);
}

/* ==================== 3. Foreground Foliage, Dappled Light, and Cold-Press Paper Grain ==================== */

function paintForegroundAtmosphere(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  theme: GouacheTheme,
  foliageMode: number,
) {
  // Pointed gouache leaves draping from top-left or top-right (matching forest / port)
  if (theme === "forest" || theme === "terracotta" || foliageMode === 0) {
    const fromLeft = rng() < 0.55;
    const leafColors = ["#3a5928", "#587c36", "#84a846", "#c6d46c"];
    for (let i = 0; i < 15; i++) {
      const lx = fromLeft ? range(rng, -6, 82) : range(rng, 174, 262);
      const ly = range(rng, -6, 68);
      paintLeaf(ctx, lx, ly, range(rng, 18, 34), range(rng, 7, 13), range(rng, -1.1, 1.1), pick(rng, leafColors), 0.88);
    }
  }

  // Warm dappled light / fireflies
  const glowColor = theme === "twilight" ? "#ffe99e" : "#fff7dc";
  const count = theme === "forest" ? 16 : 9;
  for (let i = 0; i < count; i++) {
    const r = theme === "twilight" ? range(rng, 1.4, 3.2) : range(rng, 4, 11);
    softDab(ctx, range(rng, 16, 240), range(rng, 16, 240), r, r, 0, glowColor, theme === "twilight" ? 0.68 : 0.2);
  }

  // Unified warm sunlit veil
  const sunGlow = ctx.createRadialGradient(220, 24, 12, 160, 90, 240);
  if (theme === "twilight") {
    sunGlow.addColorStop(0, "rgba(255,232,175,0.14)");
    sunGlow.addColorStop(1, "rgba(18,28,58,0.12)");
  } else {
    sunGlow.addColorStop(0, "rgba(255,244,208,0.22)");
    sunGlow.addColorStop(1, "rgba(255,220,180,0.0)");
  }
  ctx.fillStyle = sunGlow;
  ctx.fillRect(0, 0, 256, 256);

  // Fine gouache paper grain
  for (let i = 0; i < 140; i++) {
    ctx.fillStyle = rng() < 0.5 ? "rgba(255,252,245,0.055)" : "rgba(42,32,24,0.04)";
    ctx.fillRect(range(rng, 0, 256), range(rng, 0, 256), range(rng, 1.2, 2.8), range(rng, 1.2, 2.8));
  }
}

/** Synchronously paints a complete impasto gouache avatar onto the given 256×256 Canvas. */
export function paintGouacheAvatar(ctx: CanvasRenderingContext2D, seed: string): GouacheRecipe {
  const recipe = getGouacheRecipe(seed);
  const rng = createRng(seed + "::paint");

  ctx.save();
  ctx.clearRect(0, 0, 256, 256);
  paintBackdrop(ctx, rng, recipe.theme);

  switch (recipe.subject) {
    case "traveler":
      paintTraveler(ctx, rng, recipe.paletteVariant, recipe.accessory);
      break;
    case "cat":
      paintCat(ctx, rng, recipe.paletteVariant, recipe.accessory);
      break;
    case "shiba":
      paintShiba(ctx, rng, recipe.paletteVariant, recipe.accessory);
      break;
    case "lighthouse":
      paintLighthouse(ctx, rng, recipe.paletteVariant);
      break;
    case "sailboat":
      paintSailboat(ctx, rng, recipe.paletteVariant);
      break;
  }

  paintForegroundAtmosphere(ctx, rng, recipe.theme, recipe.foliage);
  ctx.restore();
  return recipe;
}

/** Cached Data URL renderer keyed by v2 seed to reflect the unified warm plaster style. */
export function renderGouacheAvatarDataUrl(seed: string): string {
  const key = "v2::" + (seed || "xingyu");
  const cached = DATA_URL_CACHE.get(key);
  if (cached) return cached;
  if (typeof document === "undefined") return getGouachePlaceholderSvg(seed);

  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) return getGouachePlaceholderSvg(seed);

  paintGouacheAvatar(ctx, seed);
  let url: string;
  try {
    url = canvas.toDataURL("image/webp", 0.9);
    if (!url.startsWith("data:image/webp")) url = canvas.toDataURL("image/png");
  } catch {
    url = canvas.toDataURL("image/png");
  }
  if (DATA_URL_CACHE.size >= MAX_CACHE) {
    const first = DATA_URL_CACHE.keys().next().value;
    if (first !== undefined) DATA_URL_CACHE.delete(first);
  }
  DATA_URL_CACHE.set(key, url);
  return url;
}
