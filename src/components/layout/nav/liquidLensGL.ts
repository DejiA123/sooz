/**
 * The bottom bar's glass lens, drawn on the phone's graphics chip (WebGL).
 * Copied from the owner's other app (thepowerhouse, components/nav/liquidLensGL.ts, owner's
 * request: "the exact one"), with one change: `paintTabs` takes the bar's colours, so SOOZ's
 * dark bar (Home / Discover / the viewer) gets dark glass and its photo / badge are painted too.
 *
 * The first version bent a copy of the tabs with an SVG filter. Safari runs SVG filters in
 * software and redid it on every frame while the lens moved, so on iPhone the lens only moved
 * about 23 times a second (Dec 2026, the church's screen recording; the iOS 26 bar it copies
 * runs at 60). Here the tabs are painted once into a picture (`paintTabs`), and every frame is
 * a single draw: one small program that, for each point of the lens, works out the magnified,
 * rim-bent place to read from (red, green and blue a little apart for the colour fringes), plus
 * the lens's own shadow, hairline, bright top edge, inner shading and rainbow ends. Nothing on
 * the page is laid out or repainted while it moves.
 *
 * The maths is the same as the SVG version's, so it looks the same (checked side by side).
 */

/** How far (css px) the canvas reaches past the tab row on every side: the lens is taller than
 *  the bar and pokes past its ends a little, and its shadow reaches further */
export const LENS_PAD = 28;
/** How far the picture of the tabs reaches past the row (the rim reads from outside the lens) */
const TEX_PAD_X = 56;
const TEX_PAD_Y = 48;

export type LensFrame = {
  /** the lens's middle, in the row's own layout */
  x: number;
  /** the lens's size now */
  w: number;
  h: number;
  /** the full lens's size (the glass is drawn at this size and squeezed to the lens) */
  bw: number;
  bh: number;
  /** magnification of the tabs seen through it */
  k: number;
  /** how far in (0–1) it has faded */
  glass: number;
};

export type LensLook = { pull: number; spread: number; band: number };

const VERT = `
attribute vec2 aPos;
uniform vec2 uCanvas;
varying vec2 vPos;
void main() {
  vPos = (aPos * 0.5 + 0.5) * uCanvas;
  vPos.y = uCanvas.y - vPos.y;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG = `
precision highp float;
varying vec2 vPos;
uniform float uDpr;
uniform vec2 uC;
uniform vec2 uSize;
uniform vec2 uFull;
uniform float uK;
uniform vec2 uRowC;
uniform vec2 uTexOrigin;
uniform vec2 uTexSize;
uniform float uGlass;
uniform float uPull;
uniform float uSpread;
uniform float uBand;
uniform sampler2D uTex;

float stadium(vec2 q, vec2 size) {
  float r = size.y * 0.5;
  float dx = max(abs(q.x) - (size.x * 0.5 - r), 0.0);
  return length(vec2(dx, q.y)) - r;
}
float erfc1(float x) {
  float s = sign(x);
  float a = abs(x);
  float t = 1.0 + a * (0.278393 + a * (0.230389 + a * (0.000972 + a * 0.078108)));
  t *= t;
  float e = 1.0 - 1.0 / (t * t);
  return 1.0 - s * e;
}
// A CSS box-shadow edge with blur radius b, d css px outside its shape
float soft(float d, float b) {
  if (b < 0.01) return clamp(0.5 - d * uDpr, 0.0, 1.0);
  return 0.5 * erfc1(d / (b * 0.5 * 1.41421356));
}
vec4 over(vec4 top, vec4 under) { return top + under * (1.0 - top.a); }
vec2 uvAt(vec2 g, vec2 toRow) { return (uRowC + g * toRow - uTexOrigin) / uTexSize; }

void main() {
  vec2 q = vPos - uC;
  float d = stadium(q, uSize);
  float cover = clamp(0.5 - d * uDpr, 0.0, 1.0);

  // Its shadow, outside it only (box-shadow 0 5px 16px .13, 0 1px 3px .08)
  vec3 shc = vec3(15.0, 23.0, 42.0) / 255.0;
  float s1 = 0.13 * soft(stadium(q - vec2(0.0, 5.0), uSize), 16.0);
  float s2 = 0.08 * soft(stadium(q - vec2(0.0, 1.0), uSize), 3.0);
  float sa = 1.0 - (1.0 - s1) * (1.0 - s2);
  vec4 col = vec4(shc * sa, sa) * (1.0 - cover);

  if (cover > 0.0) {
    // The glass is the full lens squeezed to the lens's size now
    vec2 sq = uSize / uFull;
    vec2 g = q / sq;
    float R = uFull.y * 0.5;
    float cx = clamp(g.x, -(uFull.x * 0.5 - R), uFull.x * 0.5 - R);
    vec2 dv = vec2(g.x - cx, g.y);
    float qd = max(length(dv), 0.001);
    float inside = R - qd;
    vec2 off = vec2(0.0);
    if (inside > 0.0 && inside < uBand) {
      float t = 1.0 - inside / uBand;
      // A rounded glass edge bends the light inward: what's inside it is drawn
      // out towards the rim, magnified, then mirrored at the very edge
      off = -dv / qd * (uPull * (1.0 - sqrt(max(1.0 - t * t, 0.0)))) * vec2(1.0, 0.7);
    }
    vec2 toRow = sq / uK;
    vec3 c;
    c.r = texture2D(uTex, uvAt(g + off * (1.0 - uSpread), toRow)).r;
    c.g = texture2D(uTex, uvAt(g + off, toRow)).g;
    c.b = texture2D(uTex, uvAt(g + off * (1.0 + uSpread), toRow)).b;

    // The rim, painted bottom to top as CSS paints a list of inset shadows
    float depth = -d;
    c = mix(c, shc, 0.085 * soft(depth, 11.0));
    c = mix(c, vec3(1.0), 0.8 * soft(-stadium(q + vec2(0.0, 1.0), uSize), 1.0));
    c = mix(c, vec3(1.0), soft(-stadium(q - vec2(0.0, 1.5), uSize), 0.5));
    c = mix(c, vec3(0.0), 0.26 * clamp((0.85 - depth) * uDpr + 0.5, 0.0, 1.0));

    // A faint rainbow where the light catches its round ends (1.5px band, 70%)
    float u = clamp((q.x + uSize.x * 0.5) / uSize.x, 0.0, 1.0);
    vec4 a0 = vec4(1.0, 0.667, 0.235, 0.5);
    vec4 a1 = vec4(0.471, 0.745, 1.0, 0.45);
    vec4 a2 = vec4(1.0, 0.471, 0.784, 0.4);
    vec4 a3 = vec4(0.353, 0.667, 1.0, 0.5);
    vec4 rb = vec4(0.0);
    if (u < 0.04) rb = mix(vec4(a0.rgb * a0.a, a0.a), vec4(a1.rgb * a1.a, a1.a), u / 0.04);
    else if (u < 0.11) rb = mix(vec4(a1.rgb * a1.a, a1.a), vec4(0.0), (u - 0.04) / 0.07);
    else if (u > 0.96) rb = mix(vec4(a2.rgb * a2.a, a2.a), vec4(a3.rgb * a3.a, a3.a), (u - 0.96) / 0.04);
    else if (u > 0.89) rb = mix(vec4(0.0), vec4(a2.rgb * a2.a, a2.a), (u - 0.89) / 0.07);
    float band = clamp((1.5 - depth) * uDpr + 0.5, 0.0, 1.0) * 0.7;
    c = c * (1.0 - rb.a * band) + rb.rgb * band;

    col = over(vec4(c, 1.0) * cover, col);
  }
  gl_FragColor = col * uGlass;
}`;

export class LiquidLensGL {
  private gl: WebGLRenderingContext;
  private prog: WebGLProgram;
  private tex: WebGLTexture;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private texSize = { w: 1, h: 1 };
  private hasTex = false;
  private cssW = 1;
  private cssH = 1;
  private dpr = 2;
  private rowH = 64;
  private blank = true;
  lost = false;

  private constructor(private canvas: HTMLCanvasElement, gl: WebGLRenderingContext) {
    this.gl = gl;
    const shader = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'link');
    gl.useProgram(prog);
    this.prog = prog;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    for (const n of ['uCanvas', 'uDpr', 'uC', 'uSize', 'uFull', 'uK', 'uRowC', 'uTexOrigin', 'uTexSize', 'uGlass', 'uPull', 'uSpread', 'uBand', 'uTex'])
      this.u[n] = gl.getUniformLocation(prog, n);
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(this.u.uTex, 0);
    gl.clearColor(0, 0, 0, 0);
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.lost = true;
    });
  }

  /** null when the phone can't draw with WebGL (the bar then uses the plain glass) */
  static create(canvas: HTMLCanvasElement): LiquidLensGL | null {
    try {
      const opts = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false };
      const gl = (canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts)) as WebGLRenderingContext | null;
      if (!gl) return null;
      return new LiquidLensGL(canvas, gl);
    } catch {
      return null;
    }
  }

  /** The row's size changed (or the screen's sharpness) */
  resize(rowW: number, rowH: number) {
    this.dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 2));
    this.rowH = rowH;
    this.cssW = rowW + LENS_PAD * 2;
    this.cssH = rowH + LENS_PAD * 2;
    const c = this.canvas;
    c.style.width = `${this.cssW}px`;
    c.style.height = `${this.cssH}px`;
    const w = Math.round(this.cssW * this.dpr);
    const h = Math.round(this.cssH * this.dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
      this.blank = true;
    }
  }

  /** The picture of the tabs seen through the glass */
  setTabs(picture: HTMLCanvasElement, rowW: number, rowH: number) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    this.texSize = { w: rowW + TEX_PAD_X * 2, h: rowH + TEX_PAD_Y * 2 };
    this.hasTex = true;
  }

  get ready() {
    return this.hasTex && !this.lost;
  }

  draw(f: LensFrame, look: LensLook) {
    const gl = this.gl;
    if (this.lost) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    if (f.glass <= 0.001 || !this.hasTex) {
      if (!this.blank) {
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.blank = true;
      }
      return;
    }
    const u = this.u;
    gl.uniform2f(u.uCanvas, this.cssW, this.cssH);
    gl.uniform1f(u.uDpr, this.dpr);
    gl.uniform2f(u.uC, f.x + LENS_PAD, this.rowH / 2 + LENS_PAD);
    gl.uniform2f(u.uSize, f.w, f.h);
    gl.uniform2f(u.uFull, f.bw, f.bh);
    gl.uniform1f(u.uK, f.k);
    gl.uniform2f(u.uRowC, f.x, this.rowH / 2);
    gl.uniform2f(u.uTexOrigin, -TEX_PAD_X, -TEX_PAD_Y);
    gl.uniform2f(u.uTexSize, this.texSize.w, this.texSize.h);
    gl.uniform1f(u.uGlass, f.glass);
    gl.uniform1f(u.uPull, look.pull);
    gl.uniform1f(u.uSpread, look.spread);
    gl.uniform1f(u.uBand, look.band);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.blank = false;
  }
}

/** A stadium (a pill shape) as a path */
function stadiumPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const r = Math.min(h, w) / 2;
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + r, r, Math.PI / 2, (Math.PI * 3) / 2);
  ctx.closePath();
}

const num = (el: Element, name: string) => parseFloat(el.getAttribute(name) || '0') || 0;

/** An SVG icon's shapes (lucide: paths, circles, rects, lines) as canvas paths */
const ICON_SHAPES = 'path, circle, ellipse, rect, line, polyline, polygon';
function iconPaths(svg: SVGSVGElement): Path2D[] {
  const out: Path2D[] = [];
  svg.querySelectorAll(ICON_SHAPES).forEach((el) => {
    const tag = el.tagName.toLowerCase();
    let p: Path2D;
    if (tag === 'path') p = new Path2D(el.getAttribute('d') || '');
    else {
      p = new Path2D();
      if (tag === 'circle') p.arc(num(el, 'cx'), num(el, 'cy'), num(el, 'r'), 0, Math.PI * 2);
      else if (tag === 'ellipse') p.ellipse(num(el, 'cx'), num(el, 'cy'), num(el, 'rx'), num(el, 'ry'), 0, 0, Math.PI * 2);
      else if (tag === 'line') {
        p.moveTo(num(el, 'x1'), num(el, 'y1'));
        p.lineTo(num(el, 'x2'), num(el, 'y2'));
      } else if (tag === 'rect') {
        const x = num(el, 'x'), y = num(el, 'y'), w = num(el, 'width'), h = num(el, 'height');
        const r = Math.min(num(el, 'rx') || num(el, 'ry'), w / 2, h / 2);
        p.moveTo(x + r, y);
        p.arcTo(x + w, y, x + w, y + h, r);
        p.arcTo(x + w, y + h, x, y + h, r);
        p.arcTo(x, y + h, x, y, r);
        p.arcTo(x, y, x + w, y, r);
        p.closePath();
      } else {
        const pts = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(Number);
        for (let i = 0; i + 1 < pts.length; i += 2) (i ? p.lineTo : p.moveTo).call(p, pts[i], pts[i + 1]);
        if (tag === 'polygon') p.closePath();
      }
    }
    out.push(p);
  });
  return out;
}

/** The colours the glass is painted in (the bar's own: light pages white, Home / Discover dark) */
export type GlassColours = { bg: string; ink: string; dark: boolean };
const LIGHT: GlassColours = { bg: '#fff', ink: '#0f172a', dark: false }; // text-slate-900

/** Photos seen through the glass (the You tab's), loaded so the canvas may read them */
const photos = new Map<string, HTMLImageElement>();
function photo(src: string, onLoad: () => void): HTMLImageElement | null {
  let img = photos.get(src);
  if (!img) {
    img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = onLoad;
    img.src = src;
    photos.set(src, img);
  }
  return img.complete && img.naturalWidth ? img : null;
}

/**
 * Paints what the glass shows: the white capsule with its edge and the tabs as in the copy
 * the SVG version bent (every label bold, the icons' lines a little heavier), read from the
 * real tabs on screen so it matches them exactly.
 */
export function paintTabs(row: HTMLElement, tabs: (HTMLElement | null)[], colours: GlassColours = LIGHT, onPhoto: () => void = () => {}): HTMLCanvasElement | null {
  const INK = colours.ink;
  const rowW = row.offsetWidth;
  const rowH = row.offsetHeight;
  if (!rowW || !rowH) return null;
  const rect = row.getBoundingClientRect();
  const zoom = rect.width / rowW || 1; // the row is drawn swollen while pressed
  const S = Math.min(4, Math.max(2, (window.devicePixelRatio || 2) * 1.25));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((rowW + TEX_PAD_X * 2) * S);
  canvas.height = Math.round((rowH + TEX_PAD_Y * 2) * S);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(S, 0, 0, S, TEX_PAD_X * S, TEX_PAD_Y * S);
  ctx.fillStyle = colours.bg;
  ctx.fillRect(-TEX_PAD_X, -TEX_PAD_Y, rowW + TEX_PAD_X * 2, rowH + TEX_PAD_Y * 2);

  // The capsule's edge (the copy's .liquid-clone-edge): its outline and soft shadows outside it,
  // and a little shading inside its top. Canvas shadows aren't scaled by the transform: × S.
  const outside = () => {
    ctx.beginPath();
    ctx.rect(-TEX_PAD_X, -TEX_PAD_Y, rowW + TEX_PAD_X * 2, rowH + TEX_PAD_Y * 2);
    stadiumPath(ctx, 0, 0, rowW, rowH);
  };
  const shadowOutside = (dy: number, blur: number, color: string) => {
    ctx.save();
    outside();
    ctx.clip('evenodd');
    ctx.shadowColor = color;
    ctx.shadowBlur = blur * S;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = dy * S;
    ctx.beginPath();
    stadiumPath(ctx, 0, 0, rowW, rowH);
    ctx.fillStyle = colours.bg;
    ctx.fill();
    ctx.restore();
  };
  shadowOutside(6, 14, colours.dark ? 'rgba(0,0,0,0.45)' : 'rgba(15,23,42,0.12)');
  shadowOutside(-2, 5, colours.dark ? 'rgba(0,0,0,0.3)' : 'rgba(15,23,42,0.08)');
  ctx.save();
  ctx.beginPath();
  stadiumPath(ctx, 0, 0, rowW, rowH);
  ctx.clip();
  ctx.shadowColor = 'rgba(15,23,42,0.1)';
  ctx.shadowBlur = 4 * S;
  ctx.shadowOffsetY = 2 * S;
  outside();
  ctx.fillStyle = '#000';
  ctx.fill('evenodd');
  ctx.restore();
  ctx.beginPath();
  stadiumPath(ctx, -0.3, -0.3, rowW + 0.6, rowH + 0.6);
  ctx.lineWidth = 0.6;
  ctx.strokeStyle = colours.dark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.16)';
  ctx.stroke();

  const at = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: (r.left - rect.left) / zoom, y: (r.top - rect.top) / zoom, w: r.width / zoom, h: r.height / zoom };
  };
  for (const tab of tabs) {
    if (!tab) continue;
    // SOOZ: the You tab shows the person's photo (a ring round it when it's the open tab)
    const avatar = tab.querySelector('img[data-avatar]') as HTMLImageElement | null;
    if (avatar) {
      const box = at(avatar);
      const r = box.w / 2;
      const img = photo(avatar.currentSrc || avatar.src, onPhoto);
      ctx.save();
      ctx.beginPath();
      ctx.arc(box.x + r, box.y + r, r, 0, Math.PI * 2);
      ctx.clip();
      if (img) ctx.drawImage(img, box.x, box.y, box.w, box.h);
      else {
        ctx.fillStyle = colours.dark ? 'rgba(255,255,255,0.2)' : 'rgba(15,23,42,0.12)';
        ctx.fill();
      }
      ctx.restore();
      if (tab.getAttribute('aria-current') === 'page') {
        ctx.beginPath();
        ctx.arc(box.x + r, box.y + r, r + 1, 0, Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = INK;
        ctx.stroke();
      }
    }
    const svg = tab.querySelector('svg');
    if (svg) {
      const box = at(svg);
      const vb = svg.viewBox?.baseVal;
      const vw = vb && vb.width ? vb.width : 24;
      const sc = box.w / vw;
      ctx.save();
      ctx.translate(box.x, box.y);
      ctx.scale(sc, sc);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2; // a little heavier, as in the copy
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // Seen through the glass every icon is solid, like YouVersion's
      const solid = tab.querySelector('svg.tab-solid') as SVGSVGElement | null;
      if (solid) {
        ctx.fillStyle = INK;
        const shapes = solid.querySelectorAll(ICON_SHAPES);
        iconPaths(solid).forEach((p, i) => ctx.fill(p, shapes[i]?.getAttribute('fill-rule') === 'evenodd' ? 'evenodd' : 'nonzero'));
      } else for (const p of iconPaths(svg)) ctx.stroke(p);
      ctx.restore();
    }
    const label = tab.querySelector('[data-tab-label]') as HTMLElement | null;
    if (label?.textContent) {
      const box = at(label);
      const cs = getComputedStyle(label);
      const size = parseFloat(cs.fontSize) || 11.5;
      ctx.font = `600 ${size}px ${cs.fontFamily}`;
      ctx.fillStyle = INK;
      ctx.textAlign = 'center';
      const m = ctx.measureText(label.textContent);
      const asc = m.fontBoundingBoxAscent;
      const desc = m.fontBoundingBoxDescent;
      const lh = parseFloat(cs.lineHeight) || size;
      if (asc && desc) {
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(label.textContent, box.x + box.w / 2, box.y + (lh - (asc + desc)) / 2 + asc);
      } else {
        ctx.textBaseline = 'middle';
        ctx.fillText(label.textContent, box.x + box.w / 2, box.y + box.h / 2);
      }
    }
    // The unread count on Inbox, in its own colours
    const badge = tab.querySelector('[data-testid="count-badge"]') as HTMLElement | null;
    if (badge?.textContent) {
      const b = at(badge);
      const bcs = getComputedStyle(badge);
      ctx.beginPath();
      stadiumPath(ctx, b.x - 2, b.y - 2, b.w + 4, b.h + 4);
      ctx.fillStyle = colours.bg;
      ctx.fill();
      ctx.beginPath();
      stadiumPath(ctx, b.x, b.y, b.w, b.h);
      ctx.fillStyle = bcs.backgroundColor || '#ef4444';
      ctx.fill();
      ctx.font = `700 ${parseFloat(bcs.fontSize) || 11.5}px ${bcs.fontFamily}`;
      ctx.fillStyle = bcs.color || '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badge.textContent, b.x + b.w / 2, b.y + b.h / 2 + 0.5);
    }
  }
  return canvas;
}
