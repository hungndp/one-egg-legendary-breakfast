// One Egg, One Legendary Breakfast — entry image generator.
// Draws the plate procedurally (no assets, no network) and writes a
// deterministic 1024x1024 PNG to $MAKEFUN_OUTPUT_DIR/entry.png.
// Node 22, stdlib only. Run: node main.ts

import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

const W = 1024;
const H = 1024;

// ---------------------------------------------------------------- PRNG
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261206);

// ---------------------------------------------------------------- canvas
type RGB = [number, number, number];
const px = new Uint8Array(W * H * 3);

function set(x: number, y: number, c: RGB): void {
  const xi = x | 0, yi = y | 0;
  if (xi < 0 || yi < 0 || xi >= W || yi >= H) return;
  const i = (yi * W + xi) * 3;
  px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2];
}
function blend(x: number, y: number, c: RGB, a: number): void {
  const xi = x | 0, yi = y | 0;
  if (xi < 0 || yi < 0 || xi >= W || yi >= H) return;
  const i = (yi * W + xi) * 3;
  px[i] = px[i] + (c[0] - px[i]) * a;
  px[i + 1] = px[i + 1] + (c[1] - px[i + 1]) * a;
  px[i + 2] = px[i + 2] + (c[2] - px[i + 2]) * a;
}
function lerp(a: number, b: number, t: number): number { return a + (b - a) * t; }
function mix(c1: RGB, c2: RGB, t: number): RGB {
  return [lerp(c1[0], c2[0], t) | 0, lerp(c1[1], c2[1], t) | 0, lerp(c1[2], c2[2], t) | 0];
}
function fillRect(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
  for (let y = y0 | 0; y < y1; y++) for (let x = x0 | 0; x < x1; x++) set(x, y, c);
}
// vertical gradient over the whole canvas
function vgrad(top: RGB, bottom: RGB): void {
  for (let y = 0; y < H; y++) {
    const c = mix(top, bottom, y / (H - 1));
    for (let x = 0; x < W; x++) set(x, y, c);
  }
}
// soft disc with a radial light falloff (t=0 centre -> t=1 edge)
function disc(cx: number, cy: number, r: number, inner: RGB, outer: RGB): void {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      const dx = x - cx, dy = y - cy;
      const d = Math.sqrt(dx * dx + dy * dy) / r;
      if (d <= 1) set(x, y, mix(inner, outer, d * d));
    }
  }
}
// soft ellipse (same radial shading)
function ellipse(cx: number, cy: number, rx: number, ry: number, inner: RGB, outer: RGB): void {
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d <= 1) set(x, y, mix(inner, outer, d * d));
    }
  }
}
function discBlend(cx: number, cy: number, r: number, c: RGB, a: number): void {
  for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
    for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy <= r * r) blend(x, y, c, a);
    }
  }
}
// soft ambient-occlusion shadow: dark ellipse whose alpha falls off
// smoothly (linear in d^2) from the centre, so food lifts off the plate
// without a hard outline. The ellipse is drawn ~20% larger than the item
// it grounds, so the visible halo just outside the food still carries
// real alpha instead of fading to nothing at the food's edge.
function softShadow(cx: number, cy: number, rx: number, ry: number, a: number): void {
  const SHADOW: RGB = [38, 26, 14];
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      const d2 = dx * dx + dy * dy;
      if (d2 <= 1) blend(x, y, SHADOW, a * (1 - d2));
    }
  }
}
// crisp rotated ellipse blend (hard edge, uniform alpha) — specular glints
function ellipseBlend(cx: number, cy: number, rx: number, ry: number, rot: number, c: RGB, a: number): void {
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const ext = rx + ry;
  for (let y = Math.floor(cy - ext); y <= Math.ceil(cy + ext); y++) {
    for (let x = Math.floor(cx - ext); x <= Math.ceil(cx + ext); x++) {
      const dx = x - cx, dy = y - cy;
      const u = (dx * cos + dy * sin) / rx;
      const v = (-dx * sin + dy * cos) / ry;
      if (u * u + v * v <= 1) blend(x, y, c, a);
    }
  }
}
function ring(cx: number, cy: number, r0: number, r1: number, c: RGB, a: number): void {
  for (let y = Math.floor(cy - r1); y <= Math.ceil(cy + r1); y++) {
    for (let x = Math.floor(cx - r1); x <= Math.ceil(cx + r1); x++) {
      const dx = x - cx, dy = y - cy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= r0 && d <= r1) blend(x, y, c, a);
    }
  }
}
// filled polygon (scanline)
function fillPoly(pts: Array<[number, number]>, c: RGB): void {
  let minY = Infinity, maxY = -Infinity;
  for (const p of pts) { minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
  for (let y = Math.ceil(minY); y <= Math.floor(maxY); y++) {
    const xs: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
        xs.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.ceil(xs[k]); x <= Math.floor(xs[k + 1]); x++) set(x, y, c);
    }
  }
}
function polyBlend(pts: Array<[number, number]>, c: RGB, a: number): void {
  // cheap soft shading: draw the same polygon slightly inset in a lighter tone
  fillPoly(pts, c);
  void a;
}
function line(x0: number, y0: number, x1: number, y1: number, c: RGB, a: number): void {
  const steps = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))) || 1;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    blend(lerp(x0, x1, t), lerp(y0, y1, t), c, a);
  }
}
function thickLine(x0: number, y0: number, x1: number, y1: number, w: number, c: RGB, a: number): void {
  const steps = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))) || 1;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    discBlend(lerp(x0, x1, t), lerp(y0, y1, t), w / 2, c, a);
  }
}

// ---------------------------------------------------------------- bitmap font (5x7)
const GLYPHS: Record<string, number[]> = {
  "O": [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  "N": [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  "E": [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  "G": [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  "S": [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  "U": [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  "R": [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  "I": [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  "P": [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  "L": [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  "M": [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  "A": [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  "T": [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  " ": [0, 0, 0, 0, 0, 0, 0],
  "-": [0, 0, 0, 0x1f, 0, 0, 0],
  ".": [0, 0, 0, 0, 0, 0x0c, 0x0c],
};
function drawText(x: number, y: number, s: number, text: string, c: RGB): void {
  let cx = x;
  for (const ch of text) {
    const g = GLYPHS[ch] ?? GLYPHS[" "];
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if ((g[row] >> (4 - col)) & 1) {
          for (let dy = 0; dy < s; dy++)
            for (let dx = 0; dx < s; dx++) set(cx + col * s + dx, y + row * s + dy, c);
        }
      }
    }
    cx += 6 * s;
  }
}
function textWidth(s: number, text: string): number { return text.length * 6 * s - s; }

// ---------------------------------------------------------------- scene
const CREAM: RGB = [250, 244, 230];
const PLATE: RGB = [252, 250, 246];
const PLATE_RIM: RGB = [226, 220, 208];
const YOLK_HI: RGB = [255, 176, 32];
const YOLK_LO: RGB = [232, 122, 0];
const EGG_WHITE: RGB = [255, 251, 238];
const EGG_EDGE: RGB = [238, 214, 170];

function drawTable(): void {
  vgrad([122, 78, 44], [84, 52, 28]);
  // plank seams + warm vignette light from upper left
  for (let i = 1; i < 6; i++) {
    const y = i * 170 + 40;
    for (let x = 0; x < W; x++) blend(x, y, [52, 30, 15], 0.35);
    for (let x = 0; x < W; x++) blend(x, y + 1, [150, 100, 60], 0.25);
  }
  for (let i = 0; i < 9000; i++) {
    const x = Math.floor(rand() * W), y = Math.floor(rand() * H);
    blend(x, y, rand() > 0.5 ? [160, 110, 66] : [60, 36, 18], 0.10);
  }
  // soft window light, upper left
  for (let y = 0; y < 500; y++)
    for (let x = 0; x < 500; x++) {
      const d = Math.sqrt(x * x + y * y) / 700;
      if (d < 1) blend(x, y, [255, 226, 170], 0.10 * (1 - d));
    }
}

function drawPlacemat(): void {
  disc(512, 560, 472, [214, 186, 140], [178, 146, 102]);
  ring(512, 560, 452, 468, [120, 92, 58], 0.5);
  // woven rings
  for (let r = 120; r < 460; r += 26) ring(512, 560, r, r + 2, [150, 118, 78], 0.28);
}

function drawPlate(): void {
  disc(512, 540, 352, [255, 255, 255], [214, 206, 192]);
  ring(512, 540, 322, 348, [196, 188, 172], 0.55);
  ring(512, 540, 296, 306, [232, 226, 214], 0.6);
  // inner shadow at the bottom of the well, highlight at the top
  ring(512, 540, 300, 322, [120, 110, 96], 0.10);
  // soft light pooling at the top of the well, clear of the egg
  discBlend(512, 280, 95, [255, 255, 255], 0.07);
}

// soft ambient-occlusion shadows under every food item, drawn on the
// bare plate (before any food) so each item lifts off the surface
// instead of reading flat. Shadows sit slightly down-right of each item,
// as if lit from the upper left.
function drawContactShadows(): void {
  // fried egg white (spans roughly +/-190 x, +/-140 y around 478, 492)
  softShadow(490, 510, 225, 190, 0.30);
  // toast soldiers (centres 690/478, 716/528, 728/580)
  softShadow(702, 494, 40, 92, 0.28);
  softShadow(728, 544, 40, 92, 0.28);
  softShadow(740, 596, 40, 92, 0.28);
  // potato wedges
  const pots: Array<[number, number, number]> = [
    [330, 640, 52], [400, 678, 46], [300, 700, 40],
    [380, 600, 38], [470, 725, 44], [545, 758, 38],
  ];
  for (const [cx, cy, r] of pots) softShadow(cx + 8, cy + 10, r * 1.25, r * 1.15, 0.28);
  // greens
  const leaves: Array<[number, number, number]> = [
    [630, 700, 74], [700, 752, 66], [560, 798, 60], [722, 688, 58],
  ];
  for (const [cx, cy, len] of leaves) softShadow(cx + 5, cy + 7, len / 2 + 10, 22, 0.24);
}

// fried egg: wavy white, one big glossy yolk, runny cut spilling down-right
function drawEgg(): void {
  const cx = 478, cy = 492;
  // wavy white outline
  for (let y = cy - 165; y <= cy + 165; y++) {
    for (let x = cx - 190; x <= cx + 190; x++) {
      const dx = x - cx, dy = y - cy;
      const th = Math.atan2(dy, dx);
      const rr = 148 * (1 + 0.10 * Math.sin(3 * th + 1.2) + 0.07 * Math.sin(5 * th + 0.4) + 0.05 * Math.sin(8 * th));
      const d = Math.sqrt(dx * dx + dy * dy * 1.15);
      if (d <= rr) {
        const t = d / rr;
        set(x, y, mix(EGG_WHITE, EGG_EDGE, Math.pow(t, 3) * 0.9));
      }
    }
  }
  // lightly crisped, golden edge
  for (let y = cy - 165; y <= cy + 165; y++) {
    for (let x = cx - 190; x <= cx + 190; x++) {
      const dx = x - cx, dy = y - cy;
      const th = Math.atan2(dy, dx);
      const rr = 148 * (1 + 0.10 * Math.sin(3 * th + 1.2) + 0.07 * Math.sin(5 * th + 0.4) + 0.05 * Math.sin(8 * th));
      const d = Math.sqrt(dx * dx + dy * dy * 1.15);
      if (d > rr - 14 && d <= rr) blend(x, y, [214, 158, 74], 0.45);
    }
  }
  // yolk: glossy dome
  disc(478, 492, 88, [255, 196, 70], [226, 112, 0]);
  discBlend(478, 492, 88, [255, 120, 0], 0.12);
  // yolk highlight (window reflection)
  ellipse(448, 452, 34, 20, [255, 240, 190], [255, 196, 80]);
  discBlend(448, 452, 26, [255, 244, 205], 0.55);
  // the cut: yolk sliced open, golden river running down-right
  ellipse(540, 560, 66, 30, [255, 176, 40], [238, 128, 0]);
  ellipse(588, 592, 44, 20, [255, 188, 60], [240, 138, 0]);
  discBlend(588, 592, 30, [255, 210, 110], 0.35);
  ellipse(512, 522, 26, 12, [255, 220, 130], [255, 180, 50]);
  // yolk gloss streaks on the spill
  thickLine(520, 548, 580, 586, 5, [255, 226, 150], 0.7);
  thickLine(500, 540, 545, 572, 4, [255, 226, 150], 0.5);
  // crisp specular glints on the open yolk spill — liquid sheen, not a
  // sparkle field: one bright streak on the main spill plus a small dot
  // on the lower pool, each with a faint halo underneath
  ellipseBlend(552, 566, 20, 7, 0.83, [255, 255, 255], 0.22);
  ellipseBlend(552, 566, 13, 4, 0.83, [255, 255, 255], 0.95);
  ellipseBlend(598, 600, 8, 3, 0.83, [255, 255, 255], 0.9);
}

// toast soldiers, buttered, leaning at the plate's right edge
function drawToast(): void {
  const soldiers: Array<{ x: number; y: number; a: number }> = [
    { x: 690, y: 478, a: -0.42 },
    { x: 716, y: 528, a: -0.28 },
    { x: 728, y: 580, a: -0.12 },
  ];
  for (const s of soldiers) {
    const w = 46, h = 150;
    const cos = Math.cos(s.a), sin = Math.sin(s.a);
    const corner = (dx: number, dy: number): [number, number] => [
      s.x + dx * cos - dy * sin, s.y + dx * sin + dy * cos,
    ];
    const pts: Array<[number, number]> = [
      corner(-w / 2, -h / 2), corner(w / 2, -h / 2),
      corner(w / 2, h / 2), corner(-w / 2, h / 2),
    ];
    fillPoly(pts, [196, 128, 52]); // crust
    const inner: Array<[number, number]> = [
      corner(-w / 2 + 7, -h / 2 + 7), corner(w / 2 - 7, -h / 2 + 7),
      corner(w / 2 - 7, h / 2 - 7), corner(-w / 2 + 7, h / 2 - 7),
    ];
    fillPoly(inner, [244, 205, 130]); // golden crumb
    // butter gloss stripe down the middle
    const mid: Array<[number, number]> = [
      corner(-7, -h / 2 + 10), corner(7, -h / 2 + 10),
      corner(7, h / 2 - 10), corner(-7, h / 2 - 10),
    ];
    fillPoly(mid, [255, 232, 160]);
  }
}

// herbed roast potato wedges, bottom-left of the plate
function drawPotatoes(): void {
  const wedges: Array<{ cx: number; cy: number; r: number; rot: number }> = [
    { cx: 330, cy: 640, r: 52, rot: 0.3 },
    { cx: 400, cy: 678, r: 46, rot: -0.2 },
    { cx: 300, cy: 700, r: 40, rot: 0.9 },
    { cx: 380, cy: 600, r: 38, rot: 0.5 },
    { cx: 470, cy: 725, r: 44, rot: 0.1 },
    { cx: 545, cy: 758, r: 38, rot: -0.6 },
  ];
  for (const w of wedges) {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < 5; i++) {
      const a = w.rot + (i / 5) * Math.PI * 2;
      const rr = w.r * (0.85 + 0.15 * Math.sin(i * 2.4));
      pts.push([w.cx + Math.cos(a) * rr, w.cy + Math.sin(a) * rr * 0.85]);
    }
    fillPoly(pts, [196, 132, 44]);
    const inner: Array<[number, number]> = pts.map(([x, y]) => [
      w.cx + (x - w.cx) * 0.78, w.cy + (y - w.cy) * 0.78,
    ]);
    fillPoly(inner, [240, 186, 92]);
    // herb flecks
    for (let i = 0; i < 7; i++) {
      const a = rand() * Math.PI * 2, d = rand() * w.r * 0.55;
      discBlend(w.cx + Math.cos(a) * d, w.cy + Math.sin(a) * d, 2.5, [46, 110, 44], 0.9);
    }
  }
}

// roasted tomato wedges, top-right of the plate
function drawTomatoes(): void {
  const wedges: Array<{ cx: number; cy: number; rot: number }> = [
    { cx: 640, cy: 330, rot: -0.5 },
    { cx: 700, cy: 380, rot: 0.4 },
    { cx: 440, cy: 790, rot: -2.4 },
  ];
  for (const w of wedges) {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= 10; i++) {
      const a = w.rot + (i / 10) * 1.5;
      pts.push([w.cx + Math.cos(a) * 74, w.cy + Math.sin(a) * 74]);
    }
    pts.push([w.cx, w.cy]);
    fillPoly(pts, [198, 52, 32]);
    const inner: Array<[number, number]> = [];
    for (let i = 0; i <= 10; i++) {
      const a = w.rot + (i / 10) * 1.5;
      inner.push([w.cx + Math.cos(a) * 56, w.cy + Math.sin(a) * 56]);
    }
    inner.push([w.cx, w.cy]);
    fillPoly(inner, [232, 88, 52]);
    // juicy seeds
    for (let i = 0; i < 5; i++) {
      const a = w.rot + 0.2 + (i / 5) * 1.1;
      discBlend(w.cx + Math.cos(a) * 34, w.cy + Math.sin(a) * 34, 4, [255, 170, 120], 0.8);
    }
    // crisp specular glint on the glossy flesh — moisture sheen, one per
    // wedge: a bright streak with a faint halo, on the inner flesh
    const ga = w.rot + 0.75;
    const gx = w.cx + Math.cos(ga) * 36, gy = w.cy + Math.sin(ga) * 36;
    ellipseBlend(gx, gy, 13, 4, ga + 0.5, [255, 255, 255], 0.25);
    ellipseBlend(gx, gy, 9, 3, ga + 0.5, [255, 255, 255], 0.9);
  }
}

// a small tangle of greens + a fork on the placemat
function drawGreensAndFork(): void {
  const leaves: Array<{ cx: number; cy: number; a: number; len: number }> = [
    { cx: 630, cy: 700, a: 0.5, len: 74 },
    { cx: 700, cy: 752, a: 0.9, len: 66 },
    { cx: 560, cy: 798, a: 0.2, len: 60 },
    { cx: 722, cy: 688, a: 1.2, len: 58 },
  ];
  for (const l of leaves) {
    ellipse(l.cx, l.cy, l.len / 2, 13, [74, 138, 58], [38, 88, 34]);
    line(l.cx - Math.cos(l.a) * l.len / 2, l.cy - Math.sin(l.a) * l.len / 2,
      l.cx + Math.cos(l.a) * l.len / 2, l.cy + Math.sin(l.a) * l.len / 2, [30, 70, 26], 0.7);
  }
  // fork, right of the plate on the placemat
  const fx = 906;
  fillRect(fx - 7, 430, fx + 7, 700, [196, 198, 202]);
  fillRect(fx - 7, 430, fx + 7, 448, [168, 170, 176]);
  for (let t = -1; t <= 1; t++) fillRect(fx + t * 10 - 3, 380, fx + t * 10 + 3, 432, [196, 198, 202]);
  discBlend(fx, 560, 8, [255, 255, 255], 0.25);
}

// second scene pass: steam rising off the hot plate, drawn as soft
// translucent wisps so the breakfast reads freshly cooked
function drawSteam(): void {
  const wisps = [
    { x: 430, y0: 300, y1: 150, ph: 0.0 },
    { x: 520, y0: 290, y1: 120, ph: 1.7 },
    { x: 610, y0: 310, y1: 160, ph: 3.4 },
  ];
  for (const w of wisps) {
    for (let y = w.y0; y >= w.y1; y -= 3) {
      const t = (w.y0 - y) / (w.y0 - w.y1);
      const sway = Math.sin(t * 7 + w.ph) * 16 * t;
      const r = 10 + t * 16;
      discBlend(w.x + sway, y, r, [255, 255, 255], 0.05 + 0.05 * (1 - t));
    }
  }
}

// hand-written menu card, bottom-left on the table
function drawMenuCard(): void {
  const x0 = 56, y0 = 838, w = 330, h = 138;
  // soft shadow, then the cream card
  for (let i = 0; i < 10; i++) {
    fillRect(x0 + 4 + i, y0 + 6 + i, x0 + w + 4, y0 + h + 4, [40, 24, 12]);
  }
  fillRect(x0, y0, x0 + w, y0 + h, [252, 246, 232]);
  // ruled lines
  for (let y = y0 + 46; y < y0 + h - 12; y += 26) {
    for (let x = x0 + 18; x < x0 + w - 18; x++) blend(x, y, [180, 160, 120], 0.5);
  }
  drawText(x0 + 20, y0 + 14, 3, "ONE EGG", [58, 38, 20]);
  drawText(x0 + 20, y0 + 52, 2, "SUNRISE PLATE", [120, 70, 20]);
  drawText(x0 + 20, y0 + 82, 2, "1 EGG - TOAST - POTATO", [90, 60, 30]);
  drawText(x0 + 20, y0 + 108, 2, "TOMATO - GREENS", [90, 60, 30]);
  // tiny hand-drawn egg doodle on the card
  ellipse(x0 + w - 44, y0 + 26, 22, 15, [255, 251, 238], [240, 224, 196]);
  disc(x0 + w - 44, y0 + 26, 9, [255, 176, 32], [232, 122, 0]);
}

// garnish pass: chive sprinkles and cracked pepper on the egg white,
// plus sparkle highlights that make the yolk and tomatoes look wet
function drawGarnish(): void {
  for (let i = 0; i < 26; i++) {
    const a = rand() * Math.PI * 2;
    const d = 95 + rand() * 55;
    const x = 478 + Math.cos(a) * d;
    const y = 492 + Math.sin(a) * d * 0.9;
    const g = rand();
    if (g < 0.6) {
      // chive: short green dash
      const ang = rand() * Math.PI;
      thickLine(x - Math.cos(ang) * 5, y - Math.sin(ang) * 5,
        x + Math.cos(ang) * 5, y + Math.sin(ang) * 5, 3, [40, 120, 44], 0.95);
    } else {
      // cracked black pepper
      discBlend(x, y, 2, [30, 24, 20], 0.9);
    }
  }
  // sparkle highlights on yolk spill and tomatoes
  discBlend(566, 578, 6, [255, 255, 255], 0.5);
  discBlend(648, 336, 5, [255, 255, 255], 0.45);
  discBlend(706, 384, 4, [255, 255, 255], 0.4);
  // a pinch of flaky salt on the toast
  for (let i = 0; i < 10; i++) {
    discBlend(700 + rand() * 40, 480 + rand() * 130, 1.6, [255, 255, 255], 0.8);
  }
}

// ---------------------------------------------------------------- PNG encoder
const CRC_TABLE: number[] = (() => {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t.push(c >>> 0);
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function encodePNG(): Buffer {
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    raw[y * (1 + W * 3)] = 0; // filter: none
    raw.set(px.subarray(y * W * 3, (y + 1) * W * 3), y * (1 + W * 3) + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// output guard: the gate refuses anything that is not a whole PNG,
// at most 1 MiB and at most 1024x1024 — fail loudly instead of shipping one
function verifyOutput(outPath: string, png: Buffer): void {
  if (!fs.existsSync(outPath)) throw new Error(`missing output: ${outPath}`);
  const stat = fs.statSync(outPath);
  if (stat.size !== png.length) throw new Error("output size mismatch");
  if (png.length > 1048576) throw new Error(`output too large: ${png.length} bytes`);
  if (png[0] !== 0x89 || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) {
    throw new Error("output is not a PNG");
  }
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  if (w !== W || h !== H) throw new Error(`unexpected dimensions: ${w}x${h}`);
  if (png[24] !== 8 || png[25] !== 2) throw new Error("unexpected PNG colour format");
}

// ---------------------------------------------------------------- main
function main(): void {
  drawTable();
  drawPlacemat();
  drawPlate();
  drawContactShadows();
  drawPotatoes();
  drawTomatoes();
  drawToast();
  drawEgg();
  drawSteam();
  drawGarnish();
  drawGreensAndFork();
  drawMenuCard();

  const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "entry.png");
  const png = encodePNG();
  fs.writeFileSync(outPath, png);
  verifyOutput(outPath, png);
  console.log(`wrote ${outPath} (${png.length} bytes, ${W}x${H})`);
}

main();
