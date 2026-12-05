import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type SVGProps } from "react";
import { MessageCircle, PlusSquare, Search, CircleUserRound, type LucideIcon } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { fetchChatList, isChatVisible, isMuted } from "@/services/api/chat";
import { setIconBadge } from "@/lib/push";

// The create flow is heavy (camera, uploads, live studio) — only download it when opened.
const CreateModal = lazy(() => import("@/components/create/CreateModal").then((m) => ({ default: m.CreateModal })));

/** Outline house matching lucide's stroke style. */
const HomeOutline = (props: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M3.5 10.4a2 2 0 0 1 .7-1.5l6.5-5.6a2 2 0 0 1 2.6 0l6.5 5.6a2 2 0 0 1 .7 1.5V19a2 2 0 0 1-2 2h-3.5v-5.5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1V21H5.5a2 2 0 0 1-2-2z" />
  </svg>
);
/** Filled house with the door cut out, like the active Home tab in iOS apps. */
const HomeFilled = (props: SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path d="M10.7 2.55a2 2 0 0 1 2.6 0l6.9 5.95c.5.43.8 1.06.8 1.72V19a2.5 2.5 0 0 1-2.5 2.5h-3.6v-6a1 1 0 0 0-1-1H10.1a1 1 0 0 0-1 1v6H5.5A2.5 2.5 0 0 1 3 19v-8.78c0-.66.29-1.29.8-1.72z" />
  </svg>
);

type Tab = {
  key: string;
  label: string;
  path?: string;
  icon: LucideIcon | ((p: SVGProps<SVGSVGElement>) => JSX.Element);
  activeIcon?: (p: SVGProps<SVGSVGElement>) => JSX.Element;
  fillWhenActive?: boolean;
  match?: (pathname: string) => boolean;
};

const TABS: Tab[] = [
  { key: "home", label: "Home", path: "/", icon: HomeOutline, activeIcon: HomeFilled, match: (p) => p === "/" || p === "/index" },
  { key: "discover", label: "Discover", path: "/discover", icon: Search, match: (p) => p.startsWith("/discover") || p.startsWith("/archive") },
  { key: "create", label: "Create", icon: PlusSquare },
  { key: "inbox", label: "Inbox", path: "/chat", icon: MessageCircle, fillWhenActive: true, match: (p) => p.startsWith("/chat") },
  { key: "you", label: "You", path: "/profile/me", icon: CircleUserRound, match: (p) => p.startsWith("/profile/me") || p.startsWith("/settings") },
];

/*
 * Liquid-glass tab bar, like the iPhone's own (iOS 26) tab bars:
 * - at rest the current tab sits on a soft grey pill;
 * - touching the bar lifts the pill into a clear glass lens — bigger than the pill, standing out of the
 *   bar — and the whole bar swells a little; what's under the lens is magnified, and near its rim it
 *   bends with rainbow fringes (refraction);
 * - the lens follows the finger, stretching while it moves fast; letting go springs it onto the nearest
 *   tab and it melts back into the grey pill. A tap does the same in one go (lift, slide, land).
 * Web pages can't refract what's behind them on iPhone (Safari has no backdrop SVG filters), so the lens
 * draws its own magnified copies of the tabs, clipped to its shape: a sharp one in the middle and, near
 * the rim, a more magnified dark copy with red / blue copies beside it.
 */
const INSET = 4; // gap between the pill and the bar's edge
const LIFT_W = 0.42; // the lens is 42% wider than the pill…
const LIFT_H = 0.38; // …and 38% taller, so it stands out of the bar (a wide capsule, like the iPhone's)
const MAG = 0.12; // magnification in the lens' middle
const MAG_EDGE = 0.34; // stronger near its rim (the bend)
const BAR_SWELL_X = 0.035, BAR_SWELL_Y = 0.03;
type Spring = { k: number; d: number; m: number };
// Timed against a screen recording of the iPhone's own bar: lifts in ~50ms, crosses two tabs in ~180ms
// with a hint of overshoot, melts back into the pill in ~100ms.
const LIFT: Spring = { k: 620, d: 34, m: 0.6 };
const SLIDE: Spring = { k: 600, d: 31, m: 0.7 };
const LAND: Spring = { k: 800, d: 38, m: 0.5 };
const STRETCH: Spring = { k: 380, d: 30, m: 1 };
const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Lens state: centre (bar pixels), lift (0 = grey pill, 1 = glass lens), stretch — with velocities. */
type LensState = { c: number; vc: number; l: number; vl: number; st: number; vst: number };
const H = 1 / 240; // physics step
/** Moves (x, v) towards target for dt seconds. */
const spring = (x: number, v: number, target: number, sp: Spring, dt: number): [number, number] => {
  for (let t = 0; t < dt - 1e-9; t += H) {
    const h = Math.min(H, dt - t);
    v += ((-sp.k * (x - target) - sp.d * v) / sp.m) * h;
    x += v * h;
  }
  return [x, v];
};
const stretchFor = (vc: number) => Math.min(Math.abs(vc) / 1600, 1) * 0.26;
const clamp01 = (x: number) => Math.min(Math.max(x, 0), 1);
const smooth = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
/** After the browser has drawn the next frame (so animations started now are already running on the
 *  phone's graphics chip before a heavy page render takes the main thread). */
const afterFrame = (fn: () => void) => requestAnimationFrame(() => window.setTimeout(fn, 0));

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
  const activeIndex = TABS.findIndex((t) =>
    t.match?.(location.pathname) || (t.key === "you" && !!me?.username && location.pathname === `/profile/${me.username}`)
  );

  // ── Geometry ───────────────────────────────────────────────────────
  const rowRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const lensRef = useRef<HTMLSpanElement>(null);
  const midRef = useRef<HTMLSpanElement>(null);
  const edgeRef = useRef<HTMLSpanElement>(null);
  const redRef = useRef<HTMLSpanElement>(null);
  const blueRef = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const colW = size.w / TABS.length;
  const pillW = Math.max(colW + 2, 0); // a capsule a touch wider than its tab, like the iPhone's
  const pillH = Math.max(size.h - INSET * 2, 0);
  // The lens is drawn once at its lifted size and scaled, the pill once at its resting size: everything
  // moves by transform only, so the phone's graphics chip does it without re-laying out the page.
  const baseW = pillW * (1 + LIFT_W), baseH = pillH * (1 + LIFT_H);
  const geom = useRef({ w: 0, h: 0, colW: 0, pillW: 0, pillH: 0, baseW: 0, baseH: 0, noTab: false });
  geom.current = { w: size.w, h: size.h, colW, pillW, pillH, baseW, baseH, noTab: activeIndex < 0 };

  const S = useRef<LensState>({ c: 0, vc: 0, l: 0, vl: 0, st: 0, vst: 0 });

  /** The transforms / opacities of every moving part for one lens state. */
  const styleFor = useCallback((s: LensState) => {
    const G = geom.current;
    const bw = G.baseW || 1, bh = G.baseH || 1;
    const w = G.pillW * (1 + LIFT_W * s.l) * (1 + s.st);
    const h = G.pillH * (1 + LIFT_H * s.l) * (1 - s.st * 0.22);
    // At rest the pill stays inside the bar (end tabs keep the same gap as the top and bottom); the
    // lifted lens may stand out past the bar's ends, like the real one.
    const raw = s.c - w / 2;
    const inside = Math.min(Math.max(raw, INSET), G.w - INSET - w);
    const x = inside + (raw - inside) * clamp01(s.l);
    const y = G.h / 2 - h / 2;
    const cc = x + w / 2; // the lens' real centre (not the target: the pill is kept inside at the ends)
    // Magnification is fully gone before the glass starts fading, so the copies sit exactly on the real
    // tabs while they cross-fade (no doubled labels on landing).
    const zoom = smooth(0.3, 1, s.l);
    const copy = (mag: number, dx = 0) => {
      const m = 1 + mag * zoom;
      return `scale(${bw / w}, ${bh / h}) translate3d(${w / 2 - m * cc + dx}px, ${h / 2 - (m * G.h) / 2}px, 0) scale(${m})`;
    };
    return {
      bar: `scale(${1 + BAR_SWELL_X * s.l}, ${1 + BAR_SWELL_Y * s.l})`,
      pill: `translate3d(${x}px, ${y}px, 0) scale(${w / (G.pillW || 1)}, ${h / (G.pillH || 1)})`,
      pillOp: G.noTab ? 0 : clamp01(1 - s.l / 0.55),
      lens: `translate3d(${x}px, ${y}px, 0) scale(${w / bw}, ${h / bh})`,
      lensOp: clamp01(s.l / 0.3),
      mid: copy(MAG),
      edge: copy(MAG_EDGE),
      red: copy(MAG_EDGE + 0.03, -1),
      blue: copy(MAG_EDGE - 0.03, 1),
    };
  }, []);
  type Frame = ReturnType<typeof styleFor>;
  const targets = (f: Frame): [HTMLElement | null, Keyframe][] => [
    [rowRef.current, { transform: f.bar }],
    [pillRef.current, { transform: f.pill, opacity: f.pillOp }],
    [lensRef.current, { transform: f.lens, opacity: f.lensOp }],
    [midRef.current, { transform: f.mid }],
    [edgeRef.current, { transform: f.edge }],
    [redRef.current, { transform: f.red }],
    [blueRef.current, { transform: f.blue }],
  ];
  /** Draws a lens state straight away. */
  const apply = useCallback((s: LensState) => {
    for (const [el, k] of targets(styleFor(s))) {
      if (!el) continue;
      el.style.transform = k.transform as string;
      if (k.opacity != null) el.style.opacity = String(k.opacity);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styleFor]);

  // ── Flights: precomputed and handed to the browser as animations ───────────────────────────────────
  // A tap (or a page change) starts a new page rendering, which can hold the main thread for 100ms+ on
  // a phone; animations driven from JavaScript froze mid-way then (owner's report). So the whole
  // slide-and-land is simulated up front and played with the Web Animations API on transform / opacity
  // only, which the phone runs on its graphics chip whatever the page is doing.
  const flight = useRef<{ anims: Animation[]; states: LensState[]; step: number; target: number } | null>(null);
  /** Stops a running flight where it is now, and returns to drawing by hand. */
  const stopFlight = useCallback(() => {
    const f = flight.current;
    if (!f) return;
    flight.current = null;
    const t = Number(f.anims[0]?.currentTime ?? 0) / 1000;
    const i = Math.min(Math.max(t / f.step, 0), f.states.length - 1);
    const a = f.states[Math.floor(i)], b = f.states[Math.ceil(i)], u = i - Math.floor(i);
    const mix = (k: keyof LensState) => a[k] + (b[k] - a[k]) * u;
    S.current = { c: mix("c"), vc: mix("vc"), l: mix("l"), vl: mix("vl"), st: mix("st"), vst: mix("vst") };
    apply(S.current);
    f.anims.forEach((an) => an.cancel());
  }, [apply]);

  /** Glides the lens to `target`: lifted (if `lift`) at least `hold` ms, then lands and melts into the pill. */
  const fly = useCallback((target: number, lift: boolean, hold = 0) => {
    stopFlight();
    const G = geom.current;
    if (reducedMotion() || !G.colW) {
      S.current = { c: target, vc: 0, l: 0, vl: 0, st: 0, vst: 0 };
      apply(S.current);
      return;
    }
    const step = 1 / 120;
    let { c, vc, l, vl, st, vst } = S.current;
    const states: LensState[] = [{ c, vc, l, vl, st, vst }];
    let landing = !lift;
    for (let t = step; t < 2; t += step) {
      [c, vc] = spring(c, vc, target, SLIDE, step);
      if (!landing && ((t * 1000 >= hold && Math.abs(c - target) < G.colW * 0.12) || t > 0.6)) landing = true;
      [l, vl] = spring(l, vl, landing ? 0 : 1, landing ? LAND : LIFT, step);
      [st, vst] = spring(st, vst, stretchFor(vc), STRETCH, step);
      const done = landing && Math.abs(l) < 0.002 && Math.abs(vl) < 0.05 && Math.abs(c - target) < 0.15 && Math.abs(vc) < 4 && st < 0.002;
      if (done) { states.push({ c: target, vc: 0, l: 0, vl: 0, st: 0, vst: 0 }); break; }
      states.push({ c, vc, l, vl, st, vst });
    }
    const last = states[states.length - 1];
    const frames = states.map(styleFor);
    const duration = (states.length - 1) * step * 1000;
    const anims: Animation[] = [];
    targets(frames[0]).forEach(([el], n) => {
      if (!el || typeof el.animate !== "function") return;
      anims.push(el.animate(frames.map((f) => targets(f)[n][1]), { duration, easing: "linear", fill: "forwards" }));
    });
    S.current = last; // where it ends (stopFlight reads the real position if interrupted)
    if (!anims.length) { apply(last); return; }
    const mine = { anims, states, step, target };
    flight.current = mine;
    anims[0].finished.then(() => {
      if (flight.current !== mine) return;
      flight.current = null;
      apply(last);
      anims.forEach((an) => an.cancel());
    }).catch(() => { /* cancelled */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apply, stopFlight, styleFor]);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const measure = () => setSize({ w: row.clientWidth, h: row.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    return () => ro.disconnect();
  }, []);

  const centerOf = useCallback((i: number) => i * colW + colW / 2, [colW]);

  // The press: where it started, and the bar's centre then (so moves need no layout reads).
  const press = useRef<{ id: number; startX: number; moved: boolean; startIndex: number; mid: number; at: number } | null>(null);
  const aim = useRef(0); // where the lens is heading (while pressed, not dragged)
  const finger = useRef<number | null>(null); // where the finger is (while dragged)
  const loop = useRef(0);

  // New size (first measure, rotation): put the pill on the current tab.
  const placed = useRef(false);
  const shownIndex = useRef(activeIndex);
  useLayoutEffect(() => {
    if (!colW || press.current) return;
    stopFlight();
    if (activeIndex >= 0) S.current = { c: centerOf(activeIndex), vc: 0, l: 0, vl: 0, st: 0, vst: 0 };
    placed.current = activeIndex >= 0;
    shownIndex.current = activeIndex;
    aim.current = S.current.c;
    apply(S.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.w, size.h]);

  // Follow the page: glide (lifted) when the tab changes from elsewhere (back button, a link).
  useEffect(() => {
    if (!colW || press.current) return;
    if (activeIndex < 0) { if (!flight.current) apply(S.current); return; }
    const to = centerOf(activeIndex);
    if (!placed.current) { stopFlight(); S.current = { ...S.current, c: to, l: 0 }; placed.current = true; shownIndex.current = activeIndex; aim.current = to; apply(S.current); return; }
    if (Math.abs(aim.current - to) < 0.5) { if (!flight.current) apply(S.current); return; } // already going there (a tap)
    const far = shownIndex.current !== activeIndex;
    shownIndex.current = activeIndex;
    aim.current = to;
    fly(to, far);
  }, [activeIndex, colW, centerOf, apply, fly, stopFlight]);

  useEffect(() => () => cancelAnimationFrame(loop.current), []);

  const openCreate = useCallback(() => {
    if (!user) { navigate("/auth"); return; }
    setShowCreate((v) => !v);
  }, [user, navigate]);

  const select = (i: number) => {
    const tab = TABS[i];
    if (tab.key === "create") { openCreate(); return; }
    if (i === activeIndex) {
      // Re-tapping Home scrolls the feed back to the top instead of doing nothing.
      if (tab.key === "home") window.dispatchEvent(new CustomEvent("sooz:feed-top"));
      return;
    }
    if (tab.path) navigate(tab.path);
  };

  /** Finger position in the bar's own pixels (the bar is scaled around its centre while pressed). */
  const localX = (clientX: number, mid = press.current?.mid) => {
    if (mid == null) {
      const rect = rowRef.current!.getBoundingClientRect();
      mid = rect.left + rect.width / 2;
    }
    return (clientX - mid) / (1 + BAR_SWELL_X * S.current.l) + size.w / 2;
  };
  const nearest = (x: number) => Math.min(TABS.length - 1, Math.max(0, Math.floor(x / Math.max(colW, 1))));
  /** Where the lens goes for a finger at x: under the finger, with a soft pull back past the ends. */
  const lensTarget = (x: number) => {
    const lo = centerOf(0), hi = centerOf(TABS.length - 1);
    if (x < lo) return lo - (lo - x) * 0.22;
    if (x > hi) return hi + (x - hi) * 0.22;
    return x;
  };

  /** While a finger is on the bar: lift, and go where it points (drawn every frame by hand — the page
   *  isn't changing while the finger is down, so nothing holds up the main thread). */
  const runPress = () => {
    cancelAnimationFrame(loop.current);
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(Math.max((now - last) / 1000, 1 / 240), 1 / 30);
      last = now;
      const s = S.current;
      if (!reducedMotion()) [s.l, s.vl] = spring(s.l, s.vl, 1, LIFT, dt);
      if (finger.current != null) {
        // Right under the finger, every frame — no trailing spring (that read as lag).
        s.vc = s.vc * 0.5 + ((finger.current - s.c) / dt) * 0.5;
        s.c = finger.current;
      } else if (reducedMotion()) {
        s.c = aim.current; s.vc = 0;
      } else {
        [s.c, s.vc] = spring(s.c, s.vc, aim.current, SLIDE, dt);
      }
      [s.st, s.vst] = spring(s.st, s.vst, stretchFor(s.vc), STRETCH, dt);
      apply(s);
      loop.current = requestAnimationFrame(tick);
    };
    loop.current = requestAnimationFrame(tick);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.pointerType === "mouse" && e.button !== 0) || !colW || press.current) return;
    stopFlight();
    const rect = rowRef.current!.getBoundingClientRect();
    const mid = rect.left + rect.width / 2;
    const x = localX(e.clientX, mid);
    const i = nearest(x);
    press.current = { id: e.pointerId, startX: e.clientX, moved: false, startIndex: i, mid, at: performance.now() };
    try { rowRef.current?.setPointerCapture(e.pointerId); } catch { /* already released */ }
    rowRef.current?.classList.add("glass-tabbar--pressed");
    if (activeIndex < 0 || !placed.current) { S.current = { ...S.current, c: centerOf(i) }; placed.current = true; } // no tab selected on this page: start under the finger
    finger.current = null;
    // Touching another tab draws the lens over to it; on the current tab it lifts where it is.
    aim.current = centerOf(i);
    runPress();
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    if (!p.moved && Math.abs(e.clientX - p.startX) < 6) return;
    p.moved = true;
    finger.current = lensTarget(localX(e.clientX));
  };
  const release = (e: React.PointerEvent, commit: boolean) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    cancelAnimationFrame(loop.current);
    const picked = commit ? (p.moved ? nearest(localX(e.clientX)) : p.startIndex) : -1;
    press.current = null;
    finger.current = null;
    rowRef.current?.classList.remove("glass-tabbar--pressed");
    // Create opens a screen over the page: the lens returns to the page's own tab.
    const home = picked >= 0 && TABS[picked].key !== "create" ? picked : activeIndex;
    if (home >= 0) {
      shownIndex.current = home;
      aim.current = centerOf(home);
      // A quick tap still shows the full lens (lifted ~170ms in all), like the real one.
      fly(centerOf(home), true, Math.max(0, 170 - (performance.now() - p.at)));
    } else {
      fly(S.current.c, false);
    }
    // Change page only once the flight is running on the graphics chip, so the new page's first render
    // can't hold it up.
    if (picked >= 0) afterFrame(() => select(picked));
  };

  const highlighted = activeIndex;

  const renderTab = (tab: Tab, i: number, copy = false) => {
    const active = i === highlighted;
    const isCreate = tab.key === "create";
    const isYou = tab.key === "you";
    const Icon = (active && tab.activeIcon) || tab.icon;
    const icon = isYou && me?.avatar_url ? (
      <img
        src={me.avatar_url}
        alt=""
        draggable={false}
        className={cn("h-[26px] w-[26px] rounded-full object-cover ring-2 transition-[box-shadow]", active ? "ring-current" : "ring-transparent")}
        decoding="async"
      />
    ) : (
      <Icon
        className={cn("h-[25px] w-[25px] transition-transform duration-200", isCreate && showCreate && "rotate-45")}
        strokeWidth={active ? 2.2 : 1.9}
        // Only touch `fill` for icons that opt in — the solid Home icon brings its own fill.
        {...(tab.fillWhenActive ? { fill: active ? "currentColor" : "none" } : {})}
      />
    );
    const content = (
      <>
        <span className="relative flex h-[27px] items-center justify-center">
          {icon}
          {tab.key === "inbox" && unreadChats > 0 && (
            <span className="absolute -right-2.5 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-amber-400 px-1 text-[10.5px] font-bold leading-none text-[#1a1204]">{unreadChats > 99 ? "99+" : unreadChats}</span>
          )}
        </span>
        <span className="glass-tabbar__label">{tab.label}</span>
      </>
    );
    const cls = cn("glass-tabbar__tab", (active || (isCreate && showCreate)) && "glass-tabbar__tab--active");
    if (copy) return <span key={tab.key} className={cls}>{content}</span>;
    if (isCreate) {
      return (
        <button key={tab.key} type="button" onClick={(e) => { if (e.detail === 0) openCreate(); }} aria-label="Create post" aria-expanded={showCreate} className={cls}>
          {content}
        </button>
      );
    }
    return (
      <Link
        key={tab.key}
        to={tab.path!}
        draggable={false}
        aria-label={tab.label}
        aria-current={i === activeIndex ? "page" : undefined}
        className={cls}
        onClick={(e) => {
          // Touches and clicks are handled by the bar (lift, slide, land); the keyboard uses the link.
          if (e.detail !== 0) { e.preventDefault(); return; }
          if (i === activeIndex && tab.key === "home") { e.preventDefault(); window.dispatchEvent(new CustomEvent("sooz:feed-top")); }
        }}
      >
        {content}
      </Link>
    );
  };
  const copy = (ref: React.RefObject<HTMLSpanElement>, cls?: string) => (
    <span ref={ref} className={cn("glass-tabbar__copy", cls)} style={{ width: size.w, height: size.h }}>
      {TABS.map((t, i) => renderTab(t, i, true))}
    </span>
  );

  return (
    <>
      <nav aria-label="Main navigation" className="mobile-bottom-nav md:hidden" data-immersive={isFeed ? "true" : undefined}>
        <div
          ref={rowRef}
          className="glass-tabbar"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => release(e, true)}
          onPointerCancel={(e) => release(e, false)}
          onContextMenu={(e) => e.preventDefault()}
        >
          {/* The grey pill (under the tabs) */}
          {/* (always mounted once measured, so a running flight never loses its elements) */}
          {colW > 0 && <span ref={pillRef} aria-hidden className="glass-tabbar__pill" style={{ width: pillW, height: pillH }} />}

          {TABS.map((tab, i) => renderTab(tab, i))}

          {/* The glass lens (over the tabs, drawing its own magnified copy of them) */}
          {colW > 0 && (
            <span ref={lensRef} aria-hidden className="glass-tabbar__lens" style={{ width: baseW, height: baseH }}>
              <span className="glass-tabbar__lens-body">
                {/* two masked bands (masks are costly to redraw on iPhone): the sharp middle… */}
                <span className="glass-tabbar__band glass-tabbar__band--mid">{copy(midRef)}</span>
                {/* …and the rim, bent, with red / blue fringes */}
                <span className="glass-tabbar__band glass-tabbar__band--edge">
                  {copy(redRef, "glass-tabbar__copy--red")}
                  {copy(blueRef, "glass-tabbar__copy--blue")}
                  {copy(edgeRef)}
                </span>
              </span>
              <span className="glass-tabbar__lens-rim" />
            </span>
          )}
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
