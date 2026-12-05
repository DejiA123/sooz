import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type SVGProps } from "react";
import { MessageCircle, PlusSquare, Search, CircleUserRound, type LucideIcon } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { animate, motion, useMotionValue, useSpring, useTransform, useVelocity, type MotionValue } from "framer-motion";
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
const LIFT_H = 0.38; // …and 40% taller, so it stands out of the bar (a wide capsule, like the iPhone's)
const MAG = 0.12; // magnification in the lens' middle
const MAG_EDGE = 0.34; // stronger near its rim (the bend)
const BAR_SWELL_X = 0.035, BAR_SWELL_Y = 0.03;
const LIFT_SPRING = { type: "spring" as const, stiffness: 620, damping: 34, mass: 0.6 };
const LAND_SPRING = { type: "spring" as const, stiffness: 520, damping: 42, mass: 0.7 };
const SLIDE_SPRING = { type: "spring" as const, stiffness: 430, damping: 30, mass: 0.8 }; // a touch of overshoot
const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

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
  const [size, setSize] = useState({ w: 0, h: 0 });
  const colW = size.w / TABS.length;
  const pillW = Math.max(colW + 2, 0); // a capsule a touch wider than its tab, like the iPhone's
  const pillH = Math.max(size.h - INSET * 2, 0);

  const cx = useMotionValue(0); // the lens' centre, in the bar's own pixels
  const lift = useMotionValue(0); // 0 = grey pill, 1 = glass lens
  const speed = useVelocity(cx);
  // Stretch while moving (and slim a little, like a drop), smoothed so it eases off after a stop.
  const stretchRaw = useTransform(speed, (v) => Math.min(Math.abs(v) / 1600, 1) * 0.26);
  const stretch = useSpring(stretchRaw, { stiffness: 380, damping: 30 });

  // Everything moves by transform only (no width / height changes), so the phone's graphics chip does it
  // without re-laying out the page: the lens is drawn once at its lifted size and scaled, the pill once
  // at its resting size.
  const baseW = pillW * (1 + LIFT_W), baseH = pillH * (1 + LIFT_H);
  const geo = (c: number, l: number, st: number) => {
    const w = pillW * (1 + LIFT_W * l) * (1 + st);
    const h = pillH * (1 + LIFT_H * l) * (1 - st * 0.22);
    // At rest the pill stays inside the bar (end tabs keep the same gap as the top and bottom); the
    // lifted lens may stand out past the bar's ends, like the real one.
    const raw = c - w / 2;
    const inside = Math.min(Math.max(raw, INSET), size.w - INSET - w);
    return { w, h, x: inside + (raw - inside) * Math.min(l, 1), y: size.h / 2 - h / 2 };
  };
  const geoInputs: MotionValue<number>[] = [cx, lift, stretch];
  const lensTransform = useTransform(geoInputs, ([c, l, st]: number[]) => {
    const g = geo(c, l, st);
    return `translate3d(${g.x}px, ${g.y}px, 0) scale(${g.w / (baseW || 1)}, ${g.h / (baseH || 1)})`;
  });
  const pillTransform = useTransform(geoInputs, ([c, l, st]: number[]) => {
    const g = geo(c, l, st);
    return `translate3d(${g.x}px, ${g.y}px, 0) scale(${g.w / (pillW || 1)}, ${g.h / (pillH || 1)})`;
  });
  const pillOpacity = useTransform(lift, [0, 0.55], [1, 0]);
  const glassOpacity = useTransform(lift, [0, 0.3], [0, 1]);
  const barScaleX = useTransform(lift, (l) => 1 + BAR_SWELL_X * l);
  const barScaleY = useTransform(lift, (l) => 1 + BAR_SWELL_Y * l);
  // The copies of the tabs inside the lens: undo the lens' own scale, line them up with the real tabs,
  // then magnify around the lens' centre.
  const copyTransform = (mag: number, dx = 0) => ([c, l, st]: number[]) => {
    const g = geo(c, l, st);
    const m = 1 + mag * l;
    return `scale(${(baseW || 1) / g.w}, ${(baseH || 1) / g.h}) translate3d(${g.w / 2 - m * c + dx}px, ${g.h / 2 - (m * size.h) / 2}px, 0) scale(${m})`;
  };
  const midCopy = useTransform(geoInputs, copyTransform(MAG));
  const edgeCopy = useTransform(geoInputs, copyTransform(MAG_EDGE));
  const edgeRed = useTransform(geoInputs, copyTransform(MAG_EDGE + 0.03, -1));
  const edgeBlue = useTransform(geoInputs, copyTransform(MAG_EDGE - 0.03, 1));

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

  const [pressed, setPressed] = useState(false);
  // The press: where it started, and the bar's centre then (so moves need no layout reads).
  const press = useRef<{ id: number; startX: number; moved: boolean; startIndex: number; mid: number } | null>(null);
  const settling = useRef(false);

  // Follow the page: jump into place on first measure, glide (lifted) when the tab changes otherwise.
  const placed = useRef(false);
  const shownIndex = useRef(activeIndex);
  useEffect(() => {
    if (!colW || activeIndex < 0 || pressed || settling.current) return;
    if (!placed.current) { cx.set(centerOf(activeIndex)); placed.current = true; shownIndex.current = activeIndex; return; }
    if (Math.abs(cx.get() - centerOf(activeIndex)) < 0.5) return;
    // Changed from elsewhere (back button, a link): the same lift-slide-land as a tap.
    const far = shownIndex.current !== activeIndex;
    shownIndex.current = activeIndex;
    if (!far || reducedMotion()) { const c = animate(cx, centerOf(activeIndex), LAND_SPRING); return () => c.stop(); }
    animate(lift, 1, LIFT_SPRING);
    const c = animate(cx, centerOf(activeIndex), SLIDE_SPRING);
    c.then(() => animate(lift, 0, LAND_SPRING));
    return () => c.stop();
  }, [activeIndex, colW, pressed, centerOf, cx, lift]);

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
    return (clientX - mid) / barScaleX.get() + size.w / 2;
  };
  const nearest = (x: number) => Math.min(TABS.length - 1, Math.max(0, Math.floor(x / Math.max(colW, 1))));
  /** Where the lens goes for a finger at x: under the finger, with a soft pull back past the ends. */
  const lensTarget = (x: number) => {
    const lo = centerOf(0), hi = centerOf(TABS.length - 1);
    if (x < lo) return lo - (lo - x) * 0.22;
    if (x > hi) return hi + (x - hi) * 0.22;
    return x;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.pointerType === "mouse" && e.button !== 0) || !colW) return;
    const rect = rowRef.current!.getBoundingClientRect();
    const mid = rect.left + rect.width / 2;
    const x = localX(e.clientX, mid);
    const i = nearest(x);
    press.current = { id: e.pointerId, startX: e.clientX, moved: false, startIndex: i, mid };
    settling.current = false;
    try { rowRef.current?.setPointerCapture(e.pointerId); } catch { /* already released */ }
    setPressed(true);
    if (activeIndex < 0 || !placed.current) { cx.set(centerOf(i)); placed.current = true; } // no tab selected on this page: start under the finger
    if (reducedMotion()) { cx.set(centerOf(i)); return; }
    animate(lift, 1, LIFT_SPRING);
    // Touching another tab draws the lens over to it; on the current tab it lifts where it is.
    if (i !== activeIndex || activeIndex < 0) animate(cx, lensTarget(centerOf(i)), SLIDE_SPRING);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    if (!p.moved && Math.abs(e.clientX - p.startX) < 6) return;
    p.moved = true;
    // Right under the finger, every frame — no trailing spring (that read as lag).
    cx.stop();
    cx.set(lensTarget(localX(e.clientX)));
  };
  const release = (e: React.PointerEvent, commit: boolean) => {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    const picked = commit ? (p.moved ? nearest(localX(e.clientX)) : p.startIndex) : -1;
    // Create opens a screen over the page: the lens returns to the page's own tab.
    const home = picked >= 0 && TABS[picked].key !== "create" ? picked : activeIndex;
    setPressed(false);
    if (home >= 0) {
      settling.current = true;
      shownIndex.current = home;
      const slide = animate(cx, centerOf(home), SLIDE_SPRING);
      // Land just before the slide finishes, like the real one.
      const t = window.setTimeout(() => animate(lift, 0, LAND_SPRING), 160);
      slide.then(() => { window.clearTimeout(t); animate(lift, 0, LAND_SPRING); settling.current = false; });
    } else {
      animate(lift, 0, LAND_SPRING);
    }
    if (picked >= 0) select(picked);
  };

  const highlighted = activeIndex;
  const showLens = colW > 0 && (activeIndex >= 0 || pressed);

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
  const copy = (transform: MotionValue<string>, cls?: string) => (
    <motion.span className={cn("glass-tabbar__copy", cls)} style={{ width: size.w, height: size.h, transform }}>
      {TABS.map((t, i) => renderTab(t, i, true))}
    </motion.span>
  );

  return (
    <>
      <nav aria-label="Main navigation" className="mobile-bottom-nav md:hidden" data-immersive={isFeed ? "true" : undefined}>
        <motion.div
          ref={rowRef}
          className={cn("glass-tabbar", pressed && "glass-tabbar--pressed")}
          style={{ scaleX: barScaleX, scaleY: barScaleY }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => release(e, true)}
          onPointerCancel={(e) => release(e, false)}
          onContextMenu={(e) => e.preventDefault()}
        >
          {/* The grey pill (under the tabs) */}
          {showLens && (
            <motion.span aria-hidden className="glass-tabbar__pill" style={{ width: pillW, height: pillH, transform: pillTransform, opacity: pillOpacity }} />
          )}

          {TABS.map((tab, i) => renderTab(tab, i))}

          {/* The glass lens (over the tabs, drawing its own magnified copy of them) */}
          {showLens && (
            <motion.span aria-hidden className="glass-tabbar__lens" style={{ width: baseW, height: baseH, transform: lensTransform, opacity: glassOpacity }}>
              <span className="glass-tabbar__lens-body">
                {/* two masked bands (masks are costly to redraw on iPhone): the sharp middle… */}
                <span className="glass-tabbar__band glass-tabbar__band--mid">{copy(midCopy)}</span>
                {/* …and the rim, bent, with red / blue fringes */}
                <span className="glass-tabbar__band glass-tabbar__band--edge">
                  {copy(edgeRed, "glass-tabbar__copy--red")}
                  {copy(edgeBlue, "glass-tabbar__copy--blue")}
                  {copy(edgeCopy)}
                </span>
              </span>
              <span className="glass-tabbar__lens-rim" />
            </motion.span>
          )}
        </motion.div>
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
