import { Fragment, lazy, startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type SVGProps } from "react";
import { MessageCircle, PlusSquare, Search, CircleUserRound, type LucideIcon } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { fetchChatList, isChatVisible, isMuted } from "@/services/api/chat";
import { setIconBadge } from "@/lib/push";
import { LENS_PAD, LiquidLensGL, paintTabs, type GlassColours } from "./nav/liquidLensGL";
import { HomeOutline, SOLID_TAB_ICONS } from "./nav/TabIcons";

// The create flow is heavy (camera, uploads, live studio) — only download it when opened.
const CreateModal = lazy(() => import("@/components/create/CreateModal").then((m) => ({ default: m.CreateModal })));

type Tab = {
  key: string;
  label: string;
  path?: string;
  icon: LucideIcon | ((p: SVGProps<SVGSVGElement>) => JSX.Element);
  match?: (pathname: string) => boolean;
};

const TABS: Tab[] = [
  { key: "home", label: "Home", path: "/", icon: HomeOutline, match: (p) => p === "/" || p === "/index" },
  { key: "discover", label: "Discover", path: "/discover", icon: Search, match: (p) => p.startsWith("/discover") || p.startsWith("/archive") },
  { key: "create", label: "Create", icon: PlusSquare },
  { key: "inbox", label: "Inbox", path: "/chat", icon: MessageCircle, match: (p) => p.startsWith("/chat") },
  { key: "you", label: "You", path: "/profile/me", icon: CircleUserRound, match: (p) => p.startsWith("/profile/me") || p.startsWith("/settings") },
];

/**
 * The bottom bar: iOS 26's "liquid glass" tab bar, copied exactly from the owner's other app
 * (thepowerhouse, components/BottomNavigation.tsx — owner's request, Dec 2026: "the exact one").
 * At rest the open tab sits on a soft grey pill with its icon solid. A press inflates the pill into
 * a clear glass lens (about 1.24 tabs wide, a little taller than the bar, in ~0.1 s with a slight
 * overshoot); the whole bar brightens and swells ~3%, and bulges where the lens reaches its end.
 * The lens follows the finger, wider and flatter the faster it moves and wobbling like a bubble as
 * it slows; inside it the tabs are magnified (~1.12x) and at its rim what's inside is drawn out
 * and mirrored, with blue/orange fringes. That's drawn with WebGL (nav/liquidLensGL.ts) from a
 * picture of the tabs, so a frame costs one small draw on the graphics chip; an SVG-filter lens
 * stays only for phones without WebGL. Let go and it settles on that tab, shrinking back into the
 * grey pill as the tab opens. Every movement is a spring run each frame in `tick`, never a CSS
 * transition. Keyboards use the links.
 * SOOZ's own: its five tabs (Create opens the camera over the page, so the lens goes back to the
 * page's tab; re-tapping Home scrolls the feed to the top), the photo on You, the unread count on
 * Inbox, and a dark bar on Home / Discover / the full-screen viewer (white on every other page).
 */
const MOVE = { k: 480, z: 0.62 }; // where the lens is: a little behind the finger, overshooting where it stops
const PRESS = { k: 820, z: 0.46 }; // how inflated it is (0 = the pill, 1 = the lens): pops, overshoots and settles
// Its shape, like a drop of liquid: moving, it stretches wide and flat, and when it slows it
// springs back past round into tall and narrow, wobbling once or twice before it settles
const JELLY = { k: 300, z: 0.3 };
const STRETCH_PER_TAB = 0.024; // stretch for each tab a second it moves
const STRETCH_MAX = 0.28;
const OVERSHOOT = 9; // how far (px) past its usual place at an end tab the lens can be carried; the bar bulges with it
const ROW_PAD = 9.5; // the row's inset, so the pill at an end tab sits evenly in the bar's rounded end
const damp = (s: { k: number; z: number }) => 2 * Math.sqrt(s.k) * s.z;
const LENS_W = 1.24; // the lens, in tab widths
const LENS_H = 72; // the lens's height (the bar is 64)
const PILL_H = 51; // the grey pill at rest
const MAGNIFY = 1.12; // the tabs seen through the lens
const BAR_SWELL = 0.03; // the bar while pressed
const MARGIN = 26; // room around the lens for the rim to pull content in from outside
const RIM_PULL = 16; // how far (px) the very edge of the rim reaches in (it mirrors what lies inside)
const SPREAD = 0.12; // colour fringes: red and blue bent this much less/more than green
const RIM_BAND = 0.38; // the rim band, as a share of the lens's half-height
const LOOK = { pull: RIM_PULL, spread: SPREAD, band: (LENS_H / 2) * RIM_BAND };

// The glass's colours: white on light pages, dark glass on Home / Discover / the viewer
const LIGHT_GLASS: GlassColours = { bg: "#fff", ink: "#0f172a", dark: false };
const DARK_GLASS: GlassColours = { bg: "rgb(58, 59, 66)", ink: "#fff", dark: true };

/** The lens's rim as a displacement map (only for phones without WebGL): inside the rim band,
 *  each point shows what lies further in, more and more steeply towards the edge. The same sums
 *  as the WebGL glass (liquidLensGL.ts). */
function rimMap(W: number, H: number, scale: number) {
  const R = Math.min(3, Math.max(2, Math.round(window.devicePixelRatio || 2))); // the screen's own pixels, so the map isn't resampled
  const fw = W + MARGIN * 2;
  const fh = H + MARGIN * 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(fw * R);
  canvas.height = Math.round(fh * R);
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const img = ctx.createImageData(canvas.width, canvas.height);
  const r = H / 2;
  const band = r * RIM_BAND;
  for (let py = 0; py < canvas.height; py++) {
    for (let px = 0; px < canvas.width; px++) {
      const lx = px / R - MARGIN;
      const ly = py / R - MARGIN;
      const cx = Math.min(W - r, Math.max(r, lx));
      const dx = lx - cx;
      const dy = ly - r;
      const q = Math.hypot(dx, dy) || 1;
      const inside = r - q;
      let ox = 0;
      let oy = 0;
      if (inside > 0 && inside < band) {
        const t = 1 - inside / band;
        const m = -RIM_PULL * (1 - Math.sqrt(Math.max(0, 1 - t * t)));
        ox = (dx / q) * m;
        oy = (dy / q) * m * 0.7; // the long top and bottom edges bend less than the round ends
      }
      const i = (py * canvas.width + px) * 4;
      img.data[i] = Math.round(Math.max(0, Math.min(255, (0.5 + ox / scale) * 255)));
      img.data[i + 1] = Math.round(Math.max(0, Math.min(255, (0.5 + oy / scale) * 255)));
      img.data[i + 2] = 128;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

/** Light bar on white pages; dark on Home / Discover and over the full-screen viewer */
const lightBar = (isFeed: boolean) =>
  typeof document !== "undefined" && !isFeed && document.body.classList.contains("light-page") && !document.body.classList.contains("reels-viewer-open");

export const BottomNav = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [showCreate, setShowCreate] = useState(false);
  const isFeed = location.pathname === "/" || location.pathname === "/index";

  // Unread chats, like WhatsApp's badge (same cached list the Messages screen uses).
  const { data: chatList } = useQuery({ queryKey: ["chats", user?.id ?? ""], queryFn: fetchChatList, enabled: !!user, staleTime: 30_000 });
  const unreadChats = (chatList ?? []).filter((c) => !c.archived && isChatVisible(c) && !isMuted(c.mutedUntil) && (c.unread > 0 || c.markedUnread)).length;
  // …and on SOOZ's Home Screen icon, like WhatsApp (where the phone supports it).
  useEffect(() => { setIconBadge(unreadChats); }, [unreadChats]);

  const { data: me } = useQuery({
    queryKey: ["nav-profile", user?.id],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("avatar_url, username").eq("id", user!.id).maybeSingle();
      return data;
    },
    enabled: !!user,
    staleTime: 1000 * 60 * 10,
  });

  // Own profile counts as "You" whether reached via /profile/me or /profile/<my username>.
  const active = TABS.findIndex((t) =>
    t.match?.(location.pathname) || (t.key === "you" && !!me?.username && location.pathname === `/profile/${me.username}`)
  );
  // Pages with no tab of their own (Activity, Settings' sub-pages…) show no pill
  const noTabRef = useRef(active < 0);
  noTabRef.current = active < 0;

  // The bar's colours follow the page (body.light-page is set by App's <StatusStrip />)
  const [light, setLight] = useState(() => lightBar(isFeed));
  const lightRef = useRef(light);
  lightRef.current = light;
  useLayoutEffect(() => {
    const update = () => setLight(lightBar(isFeed));
    update();
    const mo = new MutationObserver(update);
    mo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, [isFeed]);

  const rowRef = useRef<HTMLDivElement>(null);
  const lensRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLElement | null)[]>([]);

  // ── The lens: springs for its place and for how inflated it is ──────
  const capsuleRef = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const refractRef = useRef<HTMLDivElement>(null);
  const cloneRef = useRef<HTMLDivElement>(null);
  // The glass drawn with WebGL; the SVG-filter lens only if the phone can't
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<LiquidLensGL | null>(null);
  const [glFailed, setGlFailed] = useState(false);
  const shown = useRef({ pill: "", lens: "", bg: "", canvas: false });
  const drag = useRef<{ id: number; startX: number; moved: boolean; held: boolean; lastX: number } | null>(null);
  const handled = useRef(false);
  const spring = useRef({ x: 0, v: 0, target: 0, p: 0, pv: 0, pTarget: 0, s: 0, sv: 0, last: 0, frame: 0, ready: false });
  const reduced = typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  // The lens's size at rest (it depends on the tab width), and its rim's displacement map
  const [base, setBase] = useState({ w: 90, slot: 72, rowW: 360, rowH: 64 });
  const baseRef = useRef(base);
  baseRef.current = base;
  const mapScale = RIM_PULL * 2 * (1 + SPREAD) + 4;
  const map = useMemo(() => (typeof document === "undefined" || !glFailed ? "" : rimMap(base.w, LENS_H, mapScale)), [base.w, mapScale, glFailed]);
  const filterId = "liquid-refract";

  /** Where each tab's middle is, in the row (its own layout, not the swollen drawing) */
  const centres = () => tabRefs.current.map((t) => (t ? t.offsetLeft + t.offsetWidth / 2 : 0));
  const nearest = (x: number) => {
    const c = centres();
    let best = 0;
    c.forEach((cx, i) => Math.abs(cx - x) < Math.abs(c[best] - x) && (best = i));
    return best;
  };

  const measureBase = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    const slot = (row.clientWidth - ROW_PAD * 2) / TABS.length;
    const next = { w: Math.round(slot * LENS_W), slot, rowW: row.clientWidth, rowH: row.clientHeight };
    const b = baseRef.current;
    if (next.w !== b.w || next.rowW !== b.rowW || next.rowH !== b.rowH) setBase(next);
  }, []);

  const draw = useCallback(() => {
    const sp = spring.current;
    const b = baseRef.current;
    const lens = lensRef.current;
    const pill = pillRef.current;
    if (!pill) return;
    const p = sp.p;
    const pc = Math.max(0, Math.min(1, p));
    // The pill's size at rest, the lens's when pressed (in between while it inflates; past it as it pops)
    const pillW = b.slot + 6;
    let w = pillW + (b.w - pillW) * p;
    let h = PILL_H + (LENS_H - PILL_H) * p;
    // Its jelly shape: wide and flat while it moves, tall and narrow as it springs back
    if (!reduced) {
      const s = Math.max(-0.12, Math.min(0.32, sp.s));
      w *= 1 + s;
      h *= 1 - s * 0.45;
    }
    // At the end tabs it can be carried a little past the bar's end (the bar bulges with it);
    // past that it's squashed against the end
    const lo = w / 2 - 3;
    const hi = b.rowW - w / 2 + 3;
    let x = sp.x;
    if (x < lo) x = lo - OVERSHOOT * Math.tanh((lo - x) / OVERSHOOT);
    else if (x > hi) x = hi + OVERSHOOT * Math.tanh((x - hi) / OVERSHOOT);
    const over = Math.abs(sp.x - x) * pc;
    if (over > 0.01) {
      const squash = Math.min(0.14, (over / Math.max(1, w)) * 0.9);
      x += ((x < b.rowW / 2 ? 1 : -1) * (w * squash)) / 2;
      w *= 1 - squash;
      h *= 1 + squash * 0.5;
    }
    const left = x - w / 2;
    // Clear glass from early in the press until it has nearly shrunk back
    const glass = Math.max(0, Math.min(1, (p - 0.08) * 4));
    const gl = glRef.current;
    const useGl = !!gl && gl.ready;
    // SOOZ: on a page with no tab of its own the pill only shows while the bar is pressed
    const pillShow = noTabRef.current && !drag.current ? Math.min(1, pc * 6) : 1;
    // Only what changed is written: every style written can cost Safari a layout or a repaint
    const shape = `${w.toFixed(2)}|${h.toFixed(2)}|${left.toFixed(2)}`;
    const pillOn = glass < 0.999 && pillShow > 0.001;
    const pillKey = pillOn ? `${shape}|${((1 - glass) * pillShow).toFixed(3)}` : "off";
    if (pillKey !== shown.current.pill) {
      shown.current.pill = pillKey;
      pill.style.visibility = pillOn ? "visible" : "hidden";
      if (pillOn) {
        pill.style.width = `${w}px`;
        pill.style.height = `${h}px`;
        pill.style.transform = `translate3d(${left}px, -50%, 0)`;
        pill.style.opacity = String((1 - glass) * pillShow);
      }
    }
    const lensOn = glass > 0.001 && !useGl;
    const lensKey = lensOn ? `${shape}|${glass.toFixed(3)}` : "off";
    if (lens && lensKey !== shown.current.lens) {
      shown.current.lens = lensKey;
      lens.style.visibility = lensOn ? "visible" : "hidden";
      lens.style.opacity = lensOn ? String(glass) : "0";
      if (lensOn) {
        lens.style.width = `${w}px`;
        lens.style.height = `${h}px`;
        lens.style.transform = `translate3d(${left}px, -50%, 0)`;
      }
    }
    // The bar swells and brightens while pressed, and bulges where the lens reaches its end
    const cap = capsuleRef.current;
    const bg = bgRef.current;
    // Pressed, the open tab's solid icon goes back to its outline (the glass shows them solid)
    const row = rowRef.current;
    const pressed = glass > 0.5;
    if (row && (row.dataset.pressed === "true") !== pressed) {
      if (pressed) row.dataset.pressed = "true";
      else delete row.dataset.pressed;
    }
    if (cap) cap.style.transform = pc > 0.001 || p > 0.001 ? `scale(${1 + BAR_SWELL * p})` : "";
    if (bg) {
      const out = Math.max(0, -(left - 1)) * pc;
      const outR = Math.max(0, left + w + 1 - b.rowW) * pc;
      const lightNow = lightRef.current;
      const key = `${out.toFixed(2)}|${outR.toFixed(2)}|${pc.toFixed(3)}|${lightNow}`;
      if (key !== shown.current.bg) {
        shown.current.bg = key;
        bg.style.left = `${-out}px`;
        bg.style.right = `${-outR}px`;
        bg.style.backgroundColor = lightNow ? `rgba(255, 255, 255, ${0.8 + 0.18 * pc})` : `rgba(22, 22, 28, ${0.55 + 0.3 * pc})`;
      }
    }
    const canvas = canvasRef.current;
    if (useGl && gl && canvas) {
      const on = glass > 0.001;
      gl.draw({ x, w, h, bw: b.w, bh: LENS_H, k: 1 + (MAGNIFY - 1) * pc, glass }, LOOK);
      if (on !== shown.current.canvas) {
        shown.current.canvas = on;
        canvas.style.visibility = on ? "visible" : "hidden";
      }
      return;
    }
    if (glass <= 0.001) return;
    // The glass: a copy of the tabs, magnified around the lens's middle and bent at the rim
    const refract = refractRef.current;
    const clone = cloneRef.current;
    // (the glass is drawn at the full lens's size and squeezed to the lens as it is now, so its
    // rim stays at the edge; the tabs inside are un-squeezed, so they're never shrunk)
    const sx = w / b.w;
    const sy = h / LENS_H;
    if (refract) refract.style.transform = `translate(-50%, -50%) scale(${sx}, ${sy})`;
    if (clone) {
      const k = 1 + (MAGNIFY - 1) * pc;
      const kx = k / sx;
      const ky = k / sy;
      const cx = b.w / 2 + MARGIN;
      const cy = LENS_H / 2 + MARGIN;
      clone.style.transform = `translate(${cx - x * kx}px, ${cy - (b.rowH / 2) * ky}px) scale(${kx}, ${ky})`;
    }
  }, [reduced]);

  const tick = useCallback((t: number) => {
    const sp = spring.current;
    const dt = Math.min(0.032, Math.max(0.001, (t - (sp.last || t)) / 1000) || 0.016);
    sp.last = t;
    if (reduced) {
      sp.x = sp.target;
      sp.v = 0;
      sp.p = sp.pTarget;
      sp.pv = 0;
      sp.s = 0;
      sp.sv = 0;
    } else {
      // Small steps, so the stiff press spring stays exact at any frame rate
      const steps = Math.ceil(dt / 0.004);
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        sp.v += (MOVE.k * (sp.target - sp.x) - damp(MOVE) * sp.v) * h;
        sp.x += sp.v * h;
        sp.pv += (PRESS.k * (sp.pTarget - sp.p) - damp(PRESS) * sp.pv) * h;
        sp.p += sp.pv * h;
        // The stretch follows the speed, as a spring of its own, so it wobbles
        const pc = Math.max(0, Math.min(1, sp.p));
        const sTarget = Math.min(STRETCH_MAX, (Math.abs(sp.v) / Math.max(1, baseRef.current.slot)) * STRETCH_PER_TAB) * pc;
        sp.sv += (JELLY.k * (sTarget - sp.s) - damp(JELLY) * sp.sv) * h;
        sp.s += sp.sv * h;
      }
    }
    const settled = Math.abs(sp.target - sp.x) < 0.25 && Math.abs(sp.v) < 4 && Math.abs(sp.pTarget - sp.p) < 0.002 && Math.abs(sp.pv) < 0.02 && Math.abs(sp.s) < 0.002 && Math.abs(sp.sv) < 0.02;
    if (settled && !drag.current) {
      sp.x = sp.target;
      sp.v = 0;
      sp.p = sp.pTarget;
      sp.pv = 0;
      sp.s = 0;
      sp.sv = 0;
    }
    draw();
    if (settled && !drag.current) {
      sp.frame = 0;
      sp.last = 0;
    } else sp.frame = requestAnimationFrame(tick);
  }, [draw, reduced]);

  const run = useCallback(() => {
    const sp = spring.current;
    if (!sp.frame) sp.frame = requestAnimationFrame(tick);
  }, [tick]);
  useEffect(() => () => cancelAnimationFrame(spring.current.frame), []);

  // At rest: on the open tab (glides there when it changes; placed straight there the first time)
  useLayoutEffect(() => {
    measureBase();
    if (drag.current) return;
    const sp = spring.current;
    if (active < 0) {
      // No tab of its own: the pill fades out where it is
      draw();
      return;
    }
    const x = centres()[active] ?? 0;
    sp.target = x;
    if (!sp.ready) {
      sp.ready = true;
      sp.x = x;
      draw();
      return;
    }
    run();
  }, [active, draw, run, measureBase]);
  useLayoutEffect(() => {
    shown.current.bg = "";
    draw();
  }, [base, light, draw]);

  // The WebGL glass: made once; the picture of the tabs painted again when the row's size, the
  // colours, the unread count, the photo or the fonts change
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || glFailed) return;
    const gl = LiquidLensGL.create(canvas);
    if (!gl) {
      setGlFailed(true);
      return;
    }
    glRef.current = gl;
    const onLost = () => {
      glRef.current = null;
      setGlFailed(true);
    };
    canvas.addEventListener("webglcontextlost", onLost);
    return () => {
      canvas.removeEventListener("webglcontextlost", onLost);
      glRef.current = null;
    };
  }, [glFailed]);
  const paintGlass = useCallback(() => {
    const gl = glRef.current;
    const row = rowRef.current;
    if (!gl || !row) return;
    const picture = paintTabs(row, tabRefs.current, lightRef.current ? LIGHT_GLASS : DARK_GLASS, () => paintGlassRef.current());
    if (!picture) return;
    gl.resize(row.offsetWidth, row.offsetHeight);
    gl.setTabs(picture, row.offsetWidth, row.offsetHeight);
    shown.current.canvas = false;
    draw();
  }, [draw]);
  const paintGlassRef = useRef(paintGlass);
  paintGlassRef.current = paintGlass;
  useEffect(() => {
    paintGlass();
  }, [paintGlass, base, unreadChats, glFailed, light, active, me?.avatar_url]);
  useEffect(() => {
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    if (!fonts) return;
    let gone = false;
    fonts.ready.then(() => !gone && paintGlass());
    const onLoad = () => paintGlass();
    fonts.addEventListener?.("loadingdone", onLoad);
    return () => {
      gone = true;
      fonts.removeEventListener?.("loadingdone", onLoad);
    };
  }, [paintGlass]);
  useLayoutEffect(() => {
    const onResize = () => {
      measureBase();
      if (drag.current) return;
      const sp = spring.current;
      if (active >= 0) sp.x = sp.target = centres()[active] ?? 0;
      draw();
    };
    window.addEventListener("resize", onResize);
    const row = rowRef.current;
    const observer = row ? new ResizeObserver(onResize) : null;
    if (row) observer?.observe(row);
    return () => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [active, draw, measureBase]);

  /** The finger's place in the row's own layout (the row is drawn swollen while pressed) */
  const xIn = (clientX: number) => {
    const row = rowRef.current;
    const c = centres();
    if (!row) return 0;
    const rect = row.getBoundingClientRect();
    const scale = rect.width / Math.max(1, row.offsetWidth);
    const x = (clientX - (rect.left + rect.width / 2)) / scale + row.offsetWidth / 2;
    // Past the end tabs the lens follows with resistance, like a rubber band
    const first = c[0] ?? x;
    const last = c[c.length - 1] ?? x;
    if (x < first) return first - 14 * Math.tanh((first - x) / 50);
    if (x > last) return last + 14 * Math.tanh((x - last) / 50);
    return x;
  };

  const openCreate = useCallback(() => {
    if (!user) { navigate("/auth"); return; }
    setShowCreate((v) => !v);
  }, [user, navigate]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !rowRef.current) return;
    rowRef.current.setPointerCapture?.(e.pointerId);
    const d = { id: e.pointerId, startX: e.clientX, moved: false, held: true, lastX: xIn(e.clientX) };
    drag.current = d;
    handled.current = true;
    // Like iOS 26: the pill inflates into the glass lens at once and heads for the finger
    if ("vibrate" in navigator) navigator.vibrate?.(6);
    const sp = spring.current;
    // SOOZ: on a page with no tab of its own, the lens rises where the finger is
    if (active < 0 && sp.p < 0.05) { sp.x = d.lastX; sp.v = 0; }
    sp.pTarget = 1;
    sp.target = d.lastX;
    run();
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    d.lastX = xIn(e.clientX);
    if (Math.abs(e.clientX - d.startX) > 6) d.moved = true;
    // The lens follows the finger (a little behind it, like liquid)
    spring.current.target = d.lastX;
    run();
  };

  const finish = (e: React.PointerEvent, cancelled = false) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    const picked = cancelled ? active : nearest(d.lastX);
    const tab = picked >= 0 ? TABS[picked] : null;
    // Create opens the camera over the page: the lens goes back to the page's own tab
    const home = tab && tab.key !== "create" ? picked : active;
    const sp = spring.current;
    sp.target = home >= 0 ? centres()[home] ?? sp.target : sp.x;
    sp.pTarget = 0;
    run();
    setTimeout(() => (handled.current = false), 400); // the click that follows a pointer press has already been handled
    if (cancelled || !tab) return;
    if ("vibrate" in navigator && picked !== active) navigator.vibrate?.(8);
    if (tab.key === "create") { openCreate(); return; }
    if (picked === active) {
      // Re-tapping Home scrolls the feed back to the top instead of doing nothing.
      if (tab.key === "home") window.dispatchEvent(new CustomEvent("sooz:feed-top"));
      return;
    }
    // As a transition, so React draws the new page in slices and the lens keeps moving meanwhile
    if (tab.path) startTransition(() => navigate(tab.path!));
  };

  /** One tab's icon and label (the real ones, and the copy seen through the glass) */
  const tabFace = (tab: Tab, i: number, inLens: boolean) => {
    const Icon = tab.icon;
    const isActive = i === active;
    // The open tab's icon is solid at rest, and every icon is solid seen through the glass (the
    // outline stays for paintTabs to measure its place)
    const Solid = SOLID_TAB_ICONS[tab.key];
    const avatar = tab.key === "you" ? me?.avatar_url : null;
    return (
      <span className="relative flex flex-col items-center gap-[3px]">
        <span className="relative flex h-7 items-center justify-center">
          {tab.key === "inbox" && unreadChats > 0 && (
            <span data-testid="count-badge" className="absolute -right-3 -top-1.5 z-[1] flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-amber-400 px-1 text-[10.5px] font-bold leading-none text-[#1a1204]">
              {unreadChats > 99 ? "99+" : unreadChats}
            </span>
          )}
          {avatar ? (
            <img
              data-avatar
              src={avatar}
              alt=""
              draggable={false}
              decoding="async"
              className={cn("h-[25px] w-[25px] rounded-full object-cover ring-2", isActive ? "ring-current" : "ring-transparent")}
            />
          ) : (
            <>
              <Icon
                className={cn("tab-outline h-[23px] w-[23px]", inLens && Solid && "opacity-0", tab.key === "create" && showCreate && !inLens && "rotate-45")}
                strokeWidth={inLens ? 2 : 1.8}
              />
              {Solid && <Solid className={cn("tab-solid absolute inset-0 m-auto h-[23px] w-[23px]", inLens && "tab-solid-on")} />}
            </>
          )}
        </span>
        <span data-tab-label className={cn("text-[10.5px] leading-none", inLens ? "font-semibold" : "font-medium")}>{tab.label}</span>
      </span>
    );
  };

  const tabRow = () =>
    TABS.map((tab, i) => {
      const cls = "relative z-10 flex h-full min-w-0 flex-1 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-primary/50";
      if (!tab.path) {
        return (
          <button
            key={tab.key}
            ref={(el) => (tabRefs.current[i] = el)}
            type="button"
            aria-label="Create post"
            aria-expanded={showCreate}
            className={cls}
            onClick={() => {
              // Taps and slides are handled on lifting the finger; keyboards come through here
              if (!handled.current) openCreate();
            }}
          >
            {tabFace(tab, i, false)}
          </button>
        );
      }
      return (
        <Link
          key={tab.key}
          ref={(el) => (tabRefs.current[i] = el)}
          to={tab.path}
          aria-label={tab.label}
          aria-current={i === active ? "page" : undefined}
          className={cls}
          draggable="false"
          onClick={(e) => {
            // Taps and slides are opened on lifting the finger; keyboards come through here
            if (handled.current) { e.preventDefault(); return; }
            if (i === active && tab.key === "home") { e.preventDefault(); window.dispatchEvent(new CustomEvent("sooz:feed-top")); }
          }}
        >
          {tabFace(tab, i, false)}
        </Link>
      );
    });

  const fw = base.w + MARGIN * 2;
  const fh = LENS_H + MARGIN * 2;
  return (
    <>
      <nav
        aria-label="Main navigation"
        className="mobile-bottom-nav md:hidden select-none [-webkit-touch-callout:none]"
        data-immersive={isFeed ? "true" : undefined}
        data-bar={light ? "light" : "dark"}
        draggable="false"
      >
        {/* The rim of the glass (phones without WebGL only): what's inside is drawn out and bent,
            a little more for blue than for red, which makes the colour fringes */}
        {glFailed && (
          <svg aria-hidden width="0" height="0" className="absolute" style={{ position: "absolute" }}>
            {/* The region is the element's own box (objectBoundingBox): Safari places a userSpaceOnUse
                region relative to the page, not the element. Distances (the displacement scale) stay in px. */}
            <filter id={filterId} x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
              <feImage href={map} xlinkHref={map} preserveAspectRatio="none" result="map" />
              {(["r", "g", "b"] as const).map((c, i) => (
                <Fragment key={c}>
                  <feDisplacementMap in="SourceGraphic" in2="map" scale={mapScale * (1 + (i - 1) * SPREAD)} xChannelSelector="R" yChannelSelector="G" result={`d${c}`} />
                  <feColorMatrix
                    in={`d${c}`}
                    type="matrix"
                    values={i === 0 ? "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" : i === 1 ? "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" : "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"}
                    result={c}
                  />
                </Fragment>
              ))}
              <feComposite in="r" in2="g" operator="arithmetic" k1="0" k2="1" k3="1" k4="0" result="rg" />
              <feComposite in="rg" in2="b" operator="arithmetic" k1="0" k2="1" k3="1" k4="0" />
            </filter>
          </svg>
        )}
        <div ref={capsuleRef} className="liquid-capsule pointer-events-auto relative mx-auto h-[var(--bottom-nav-row-height)] w-full max-w-[560px]">
          <div ref={bgRef} aria-hidden className="liquid-capsule-bg absolute inset-y-0 left-0 right-0 rounded-full" />
          <div
            ref={rowRef}
            className="liquid-row relative flex h-full w-full touch-none items-stretch"
            style={{ paddingLeft: ROW_PAD, paddingRight: ROW_PAD }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(e) => finish(e)}
            onPointerCancel={(e) => finish(e, true)}
            onLostPointerCapture={(e) => drag.current && finish(e)}
            onContextMenu={(e) => e.preventDefault()}
          >
            {/* The grey pill under the open tab */}
            <div ref={pillRef} aria-hidden className="liquid-pill pointer-events-none absolute left-0 top-1/2 rounded-full" style={{ visibility: "hidden" }} />
            {tabRow()}
            {/* The clear glass lens, above the tabs while pressed: drawn with WebGL */}
            <canvas ref={canvasRef} aria-hidden className="liquid-canvas pointer-events-none absolute z-20" style={{ left: -LENS_PAD, top: -LENS_PAD, visibility: "hidden" }} />
            {/* …or, on a phone without WebGL, made of page elements bent by the SVG filter */}
            {glFailed && (
              <div ref={lensRef} aria-hidden className="liquid-lens pointer-events-none absolute left-0 top-1/2 z-20 rounded-full" style={{ visibility: "hidden", opacity: 0 }}>
                <div className="liquid-glass absolute inset-0 overflow-hidden rounded-full">
                  <div ref={refractRef} className="absolute left-1/2 top-1/2" style={{ width: fw, height: fh, filter: `url(#${filterId})` }}>
                    <div ref={cloneRef} className="absolute left-0 top-0 origin-top-left" style={{ width: base.rowW, height: base.rowH }}>
                      <div className="liquid-clone-capsule absolute rounded-full" style={{ inset: `-${MARGIN * 2}px -${MARGIN * 3}px` }} />
                      <div className="liquid-clone-edge absolute inset-0 rounded-full" />
                      <div className="relative flex h-full w-full items-stretch" style={{ paddingLeft: ROW_PAD, paddingRight: ROW_PAD }}>
                        {TABS.map((tab, i) => (
                          <span key={tab.key} className="flex h-full min-w-0 flex-1 items-center justify-center">
                            {tabFace(tab, i, true)}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
                <div className="liquid-rim pointer-events-none absolute inset-0 rounded-full" />
              </div>
            )}
          </div>
        </div>
      </nav>

      {showCreate && (
        <Suspense fallback={null}>
          <CreateModal
            isOpen
            onClose={() => setShowCreate(false)}
            onPostCreated={() => {
              setShowCreate(false);
              queryClient.invalidateQueries();
              navigate("/");
            }}
          />
        </Suspense>
      )}
    </>
  );
};
