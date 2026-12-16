/**
 * 星屿纯代码厚涂水粉（Sunlit Impasto Gouache）程序化头像生成器
 *
 * 灵感源自海边手记（coast）、林间阅读（forest）与暖阳橘猫（port）三张基座插画：
 * 通过确定性 PRNG 将「氛围背景 × 角色/意象主体 × 配色/配饰 × 前景枝叶光斑 × 冷压纸纹」
 * 以受光裁剪 + 方向性扁头水粉笔触实时绘制到离屏 Canvas，零外链、零静态素材依赖。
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

/** 扁头厚涂水粉笔触（带微圆角与方向性，用于铺色与光影过渡）。 */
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

/** 柔和椭圆点笔（用于云朵、光斑、柔和受光）。 */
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

/** 绘制一片尖头水粉树叶（替代圆点，用于林间/藤蔓/叶影）。 */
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

/** 在指定路径内部铺满顺向厚涂笔触（严格裁剪在轮廓内，杜绝“斑点溢出”）。 */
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
  const rng = createRng(seed || "xingyu");
  const themes: GouacheTheme[] = ["coast", "forest", "terracotta", "sunset", "twilight", "meadow"];
  const subjects: GouacheSubject[] = ["traveler", "cat", "shiba", "lighthouse", "sailboat"];
  const theme = pick(rng, themes);
  let subject = pick(rng, subjects);
  if ((theme === "forest" || theme === "terracotta") && (subject === "sailboat" || subject === "lighthouse")) {
    subject = pick(rng, ["cat", "shiba", "traveler"] as const);
  }
  if (theme === "meadow" && subject === "sailboat") {
    subject = pick(rng, ["traveler", "shiba", "cat", "lighthouse"] as const);
  }
  return {
    theme,
    subject,
    paletteVariant: Math.floor(rng() * 5),
    accessory: Math.floor(rng() * 4),
    foliage: Math.floor(rng() * 3),
  };
}

/** SSR 首屏极速占位底色（与客户端绘制主色调一致，无闪烁）。 */
export function getGouachePlaceholderSvg(seed: string): string {
  const { theme } = getGouacheRecipe(seed);
  const stops: Record<GouacheTheme, [string, string]> = {
    coast: ["#2c84d6", "#b8e0f7"],
    forest: ["#4e6e38", "#d3df9d"],
    terracotta: ["#f3be96", "#fde2c4"],
    sunset: ["#df8662", "#f9d69c"],
    twilight: ["#1d315c", "#5b7ba8"],
    meadow: ["#5caee0", "#bedb94"],
  };
  const [a, b] = stops[theme];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${a}"/><stop offset="100%" stop-color="${b}"/></linearGradient></defs><rect width="64" height="64" rx="32" fill="url(#g)"/></svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}

/* ==================== 1. 氛围背景层（6 种厚涂水粉环境） ==================== */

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
    // 暗部蓝紫云底
    for (let i = 0; i < puffs; i++) {
      const ox = (i - puffs / 2) * range(rng, 10, 15);
      const oy = Math.abs(i - puffs / 2) * 2.6 + range(rng, 4, 11);
      softDab(ctx, cx + ox, cy + oy, range(rng, 18, 30), range(rng, 11, 18), range(rng, -0.12, 0.12), shiftHex(shadowHex, range(rng, -6, 6), range(rng, -6, 6), range(rng, -5, 5)), 0.72);
    }
    // 过渡中调
    for (let i = 0; i < puffs; i++) {
      const ox = (i - puffs / 2) * range(rng, 9, 14);
      const oy = -Math.cos(((i / puffs) - 0.5) * Math.PI) * range(rng, 6, 14) + range(rng, -2, 6);
      softDab(ctx, cx + ox, cy + oy, range(rng, 16, 28), range(rng, 12, 20), range(rng, -0.15, 0.15), midHex, 0.85);
    }
    // 暖白受光云冠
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

  // 水平扁头水粉海浪笔触
  for (let i = 0; i < 80; i++) {
    const y = range(rng, horizonY + 2, 252);
    const depth = (y - horizonY) / (256 - horizonY);
    const x = range(rng, -8, 264);
    const w = range(rng, 18, 42) * (0.55 + depth * 0.75);
    const h = range(rng, 2.2, 5.2) * (0.5 + depth * 0.7);
    const tone = rng() < 0.45 ? deepHex : midHex;
    flatStroke(ctx, x, y, w, h, range(rng, -0.04, 0.04), shiftHex(tone, range(rng, -10, 10), range(rng, -10, 12), range(rng, -8, 12)), 0.52);
  }
  // 浪花与波光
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

    // 远岛青黛剪影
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
    // 对应 forest-avatar.webp：深绿苔藓林荫 + 尖头受光叶片 + 斑驳金光
    const bg = ctx.createLinearGradient(0, 0, 256, 256);
    bg.addColorStop(0, "#3d592d");
    bg.addColorStop(0.5, "#59773d");
    bg.addColorStop(1, "#2f4623");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 256, 256);

    // 暗部叶片底层
    for (let i = 0; i < 65; i++) {
      paintLeaf(ctx, range(rng, -10, 266), range(rng, -10, 266), range(rng, 22, 44), range(rng, 9, 17), range(rng, 0, Math.PI), shiftHex("#2b4220", range(rng, -8, 14), range(rng, -8, 16), range(rng, -6, 10)), 0.72);
    }
    // 中调橄榄绿叶
    for (let i = 0; i < 60; i++) {
      paintLeaf(ctx, range(rng, -10, 266), range(rng, -10, 266), range(rng, 18, 36), range(rng, 7, 14), range(rng, 0, Math.PI), shiftHex("#6c8a42", range(rng, -12, 14), range(rng, -10, 14), range(rng, -8, 10)), 0.68);
    }
    // 阳光穿透的嫩黄高光叶与光斑
    for (let i = 0; i < 38; i++) {
      const col = rng() < 0.55 ? "#d8e08e" : "#fff1bd";
      paintLeaf(ctx, range(rng, 0, 256), range(rng, 0, 256), range(rng, 14, 28), range(rng, 6, 11), range(rng, 0, Math.PI), col, 0.58);
    }
    for (let i = 0; i < 16; i++) {
      softDab(ctx, range(rng, 16, 240), range(rng, 16, 240), range(rng, 8, 18), range(rng, 8, 18), 0, "#fff5cc", 0.24);
    }
  } else if (theme === "terracotta") {
    // 对应 port-avatar.webp：暖阳杏桃粉灰泥墙 + 清晰树叶投射暗影
    const wall = ctx.createLinearGradient(0, 0, 256, 256);
    wall.addColorStop(0, "#fcdac0");
    wall.addColorStop(0.55, "#f3be97");
    wall.addColorStop(1, "#e5a37c");
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, 256, 256);

    for (let i = 0; i < 55; i++) {
      flatStroke(ctx, range(rng, 0, 256), range(rng, 0, 256), range(rng, 28, 60), range(rng, 12, 22), range(rng, -0.4, 0.4), shiftHex("#f6caa5", range(rng, -12, 12), range(rng, -10, 10), range(rng, -8, 8)), 0.26);
    }
    // 投射在墙上的清晰叶影（紫灰暖影）
    for (let i = 0; i < 28; i++) {
      const x = rng() < 0.65 ? range(rng, -6, 110) : range(rng, 152, 260);
      const y = range(rng, -6, 175);
      paintLeaf(ctx, x, y, range(rng, 22, 42), range(rng, 8, 15), range(rng, -0.9, 0.9), "#a28180", 0.34);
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

/* ==================== 2. 主体意象层（严格轮廓裁剪 + 顺向笔触） ==================== */

/** 旅人背影：灵感源自 coast-avatar.webp，顺向亚麻衣褶、风吹发丝、帆布背包与暖阳轮廓光。 */
function paintTraveler(ctx: CanvasRenderingContext2D, rng: () => number, paletteVariant: number, accessory: number) {
  const shirts = [
    { base: "#f0e9dd", shade: "#cbc0ae", hi: "#fffcf6" }, // 亚麻白
    { base: "#d5e2ce", shade: "#a3b89b", hi: "#f2f7ed" }, // 鼠尾草绿
    { base: "#d4e0ec", shade: "#9db0c7", hi: "#eff6fc" }, // 浅丹宁蓝
    { base: "#eddac0", shade: "#c7ab85", hi: "#fdf4e4" }, // 燕麦针织
    { base: "#e6c7b4", shade: "#bc937d", hi: "#f9e6da" }, // 暖陶粉
  ];
  const hairs = [
    { dark: "#221c1a", mid: "#3d302b", hi: "#73584b" }, // 乌黑暖棕
    { dark: "#32221a", mid: "#5c3d2d", hi: "#9c6c4e" }, // 栗棕
    { dark: "#1d222c", mid: "#333d4e", hi: "#62738c" }, // 墨蓝黑
    { dark: "#4b2c1d", mid: "#7c4c31", hi: "#ba7d54" }, // 琥珀褐
    { dark: "#382c26", mid: "#5d4b3f", hi: "#9d836f" }, // 深亚麻棕
  ];
  const packs = ["#c49456", "#667e62", "#b86b52", "#516b85", "#9d7f63"];
  const shirt = shirts[paletteVariant % shirts.length]!;
  const hair = hairs[Math.floor(rng() * hairs.length)]!;
  const packHex = pick(rng, packs);

  // 脖颈（左暗右亮）
  const neckGrad = ctx.createLinearGradient(108, 128, 146, 128);
  neckGrad.addColorStop(0, "#c89672");
  neckGrad.addColorStop(0.55, "#e6b690");
  neckGrad.addColorStop(1, "#f9d6b2");
  ctx.fillStyle = neckGrad;
  ctx.beginPath();
  ctx.roundRect(109, 114, 34, 30, 12);
  ctx.fill();

  // 衬衫/毛衣肩膀（裁剪内部顺向笔触）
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

  // 翻领立体线条
  flatStroke(ctx, 127, 139, 54, 10, -0.02, shirt.hi, 0.92);
  flatStroke(ctx, 127, 145, 48, 4.5, -0.02, shirt.shade, 0.55);

  // 帆布背包或暖色围巾
  if (accessory % 2 === 0) {
    // 背包带（带阴影边缘）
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

    // 背包主体（裁剪内铺笔触）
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
    // 提手环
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

  // 微侧脸轮廓（右耳与暖阳下颌线）
  softDab(ctx, 139, 98, 20, 25, 0.08, "#ecb990", 0.98);
  softDab(ctx, 146, 98, 10, 18, 0.1, "#fad5b2", 0.72);

  // 蓬松微风发冠（裁剪内部顺向发丝笔触）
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

  // 向左微风飘扬的柔美发梢（贝塞尔弧线）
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
  // 右侧暖阳发丝轮廓光
  ctx.strokeStyle = "rgba(255,222,174,0.68)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(118, 86, 41, -0.95, 0.35);
  ctx.stroke();
}

/** 晒太阳的猫：灵感源自 port-avatar.webp，顺滑轮廓裁剪、柔和虎斑与温暖逆光。 */
function paintCat(ctx: CanvasRenderingContext2D, rng: () => number, paletteVariant: number, accessory: number) {
  const coats = [
    { base: "#df8a40", shade: "#b35c20", chest: "#fce5c6", ear: "#f2b8a0" }, // 暖橘虎斑
    { base: "#eadac6", shade: "#c29a72", chest: "#fff8ee", ear: "#f4c2b2" }, // 奶油拿铁
    { base: "#8b94a0", shade: "#5c6572", chest: "#eaeff5", ear: "#dfb5b0" }, // 蓝灰英短
    { base: "#f5efe7", shade: "#d9894c", chest: "#ffffff", ear: "#f5beb2" }, // 三花白橘
    { base: "#433f44", shade: "#262328", chest: "#f6f0e8", ear: "#d9a7a2" }, // 奶牛黑猫
  ];
  const coat = coats[paletteVariant % coats.length]!;

  // 优雅坐姿身体（严格轮廓裁剪 + 顺向毛发笔触）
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

  // 后耳 + 前耳（柔和圆润耳尖）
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

  // 微微仰起晒太阳的头部（裁剪内顺向柔和毛色）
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

  // 眯眼微笑弧线 + 粉鼻 + 暖阳胡须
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

  // 可选小丝巾与金色铃铛
  if (accessory % 2 === 1) {
    const bandHex = pick(rng, ["#d15f47", "#4881a8", "#65915b", "#e3aa42"]);
    flatStroke(ctx, 134, 137, 64, 9, 0.04, bandHex, 0.96);
    softDab(ctx, 150, 145, 5.5, 5.5, 0, "#f6cf6b", 0.98);
  }

  // 右侧暖阳轮廓光
  ctx.strokeStyle = "rgba(255,244,212,0.72)";
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.moveTo(152, 76);
  ctx.quadraticCurveTo(182, 92, 178, 118);
  ctx.stroke();
}

/** 阳光柴犬 / 林间小狐：轮廓裁剪、奶油颊部过渡与元气笑眼。 */
function paintShiba(ctx: CanvasRenderingContext2D, rng: () => number, paletteVariant: number, accessory: number) {
  const coats = [
    { fur: "#dc9348", dark: "#b06526", cream: "#fff4e2" }, // 赤柴
    { fur: "#cf6838", dark: "#983e1d", cream: "#fff5ea" }, // 红狐
    { fur: "#e5c38a", dark: "#ba945c", cream: "#fffaf0" }, // 奶油柴
    { fur: "#756a62", dark: "#4b433e", cream: "#f2e9df" }, // 黑柴
    { fur: "#d8814a", dark: "#a35224", cream: "#fdecd4" }, // 暖橘狐
  ];
  const coat = coats[paletteVariant % coats.length]!;

  // 身体（裁剪内顺向毛发）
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
  // 胸前蓬松奶油毛
  softDab(ctx, 128, 230, 38, 40, 0, coat.cream, 0.94);

  // 尖耳朵（圆润厚涂）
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

  // 圆润头部（裁剪内柔和涂色 + 奶油脸颊）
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

  // 经典柴犬奶油下半脸 + 豆豆眉 + 微微腮红
  softDab(ctx, 128, 148, 45, 28, 0, coat.cream, 0.96);
  softDab(ctx, 105, 116, 9, 6, -0.2, coat.cream, 0.9);
  softDab(ctx, 151, 116, 9, 6, 0.2, coat.cream, 0.9);
  softDab(ctx, 94, 144, 10, 6, 0, "#f2a494", 0.32);
  softDab(ctx, 162, 144, 10, 6, 0, "#f2a494", 0.32);

  // 笑眼 + 小鼻 + 微笑嘴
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

  // 小三角巾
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

/** 海角灯塔：草坡礁石上的白石灯塔，清晰明暗交界与温暖灯火。 */
function paintLighthouse(ctx: CanvasRenderingContext2D, rng: () => number, paletteVariant: number) {
  const roofs = ["#c94c38", "#356a99", "#d48f3b", "#4c7a5b", "#9e4959"];
  const roofHex = roofs[paletteVariant % roofs.length]!;

  // 草坡礁石基座（裁剪内铺厚涂草笔）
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

  // 灯室暖光光晕
  softDab(ctx, 128, 92, 36, 36, 0, "#fff0b3", 0.32);

  // 白石塔身（左冷右暖渐变 + 裁剪内条纹与石质笔触）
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

  // 廊台、灯室与尖顶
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

/** 夕阳/晴海白帆船：鼓风白帆、木质船身与水面波光倒影。 */
function paintSailboat(ctx: CanvasRenderingContext2D, rng: () => number, paletteVariant: number) {
  const hulls = ["#a65638", "#355d87", "#5c7d57", "#c47d3b", "#8a4b52"];
  const hullHex = hulls[paletteVariant % hulls.length]!;

  // 水面温暖倒影
  for (let i = 0; i < 20; i++) {
    const y = range(rng, 196, 242);
    flatStroke(ctx, 128 + range(rng, -32, 32), y, range(rng, 18, 42), range(rng, 2.2, 4.2), 0, rng() < 0.6 ? "#fff6e3" : hullHex, 0.34);
  }

  // 桅杆
  flatStroke(ctx, 126, 118, 3.6, 130, 0, "#694c37", 0.96);

  // 主帆（裁剪内受光）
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

  // 前三角帆
  ctx.fillStyle = "#e8e6e2";
  ctx.beginPath();
  ctx.moveTo(122, 74);
  ctx.quadraticCurveTo(78, 124, 72, 166);
  ctx.lineTo(122, 166);
  ctx.closePath();
  ctx.fill();

  // 桅顶小彩旗
  ctx.fillStyle = hullHex;
  ctx.beginPath();
  ctx.moveTo(126, 54);
  ctx.lineTo(152, 60);
  ctx.lineTo(126, 66);
  ctx.closePath();
  ctx.fill();

  // 木质船身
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

/* ==================== 3. 前景枝叶、光斑与冷压纸纹 ==================== */

function paintForegroundAtmosphere(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  theme: GouacheTheme,
  foliageMode: number,
) {
  // 左上或右上垂落的尖头水粉绿叶（对应 forest / port）
  if (theme === "forest" || theme === "terracotta" || foliageMode === 0) {
    const fromLeft = rng() < 0.55;
    const leafColors = ["#3a5928", "#587c36", "#84a846", "#c6d46c"];
    for (let i = 0; i < 15; i++) {
      const lx = fromLeft ? range(rng, -6, 82) : range(rng, 174, 262);
      const ly = range(rng, -6, 68);
      paintLeaf(ctx, lx, ly, range(rng, 18, 34), range(rng, 7, 13), range(rng, -1.1, 1.1), pick(rng, leafColors), 0.88);
    }
  }

  // 暖阳光斑 / 萤火虫
  const glowColor = theme === "twilight" ? "#ffe99e" : "#fff7dc";
  const count = theme === "forest" ? 16 : 9;
  for (let i = 0; i < count; i++) {
    const r = theme === "twilight" ? range(rng, 1.4, 3.2) : range(rng, 4, 11);
    softDab(ctx, range(rng, 16, 240), range(rng, 16, 240), r, r, 0, glowColor, theme === "twilight" ? 0.68 : 0.2);
  }

  // 统一暖阳柔光罩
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

  // 细微水粉纸纹颗粒
  for (let i = 0; i < 140; i++) {
    ctx.fillStyle = rng() < 0.5 ? "rgba(255,252,245,0.055)" : "rgba(42,32,24,0.04)";
    ctx.fillRect(range(rng, 0, 256), range(rng, 0, 256), range(rng, 1.2, 2.8), range(rng, 1.2, 2.8));
  }
}

/** 在给定 256×256 Canvas 上同步绘制一张完整厚涂水粉头像。 */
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

/** 获取指定 seed 的缓存 Data URL（浏览器端调用）。 */
export function renderGouacheAvatarDataUrl(seed: string): string {
  const key = seed || "xingyu";
  const cached = DATA_URL_CACHE.get(key);
  if (cached) return cached;
  if (typeof document === "undefined") return getGouachePlaceholderSvg(key);

  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) return getGouachePlaceholderSvg(key);

  paintGouacheAvatar(ctx, key);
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
