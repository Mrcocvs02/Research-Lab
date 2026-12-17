import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PaperNetworkEdge, PaperNetworkLink, PaperNetworkResult } from '@rl/core';
import { EmptyState } from '../../components/EmptyState';
import { Popover } from '../../components/Popover';
import { ErrorNote } from '../../components/ui';
import { errorMessage } from '../../lib/errors';
import { useChangeVersion } from '../../lib/events';
import { rl } from '../../lib/rl';
import { RlError } from '../../lib/rl-error';
import { isDarkTheme } from '../../lib/theme';
import { useLocalFlag } from '../../lib/useLocalFlag';
import { useLocalChoice } from '../../lib/useLocalString';
import { useApp } from '../../state/app-context';
import { safeText } from '../library/safeText';
import { reducedMotion } from './camera';
import { fromOklch, haloSprite, readableColor, readTheme, type MapTheme } from './colors';
import { communities, groupNames, stableSlots } from './communities';
import { controlPoint, MAX_CURVED, quadAt } from './edges';
import { MAX_NET_NODES, Network, REST, type NetEdge, type NetNode, type RawNode } from './forceSim';
import { boundsOf, fitBeside, toScreenX, toScreenY } from './geometry';
import { DocCard, HoverCard, useRestingHover } from './HoverCard';
import { cutTitle, pickLabels, placeTopicLabels, type Box, type LabelCandidate, type TopicLabelItem } from './labelsLod';
import { ChipPop, MapIllustration, Pill, RowPortal } from './NetChrome';
import { firstNode, mapAction, nearestInDirection } from './mapKeyboard';
import { drawableLinks, linksAt, shareOf, stepOf, thresholdAt, thresholdRange } from './threshold';
import { pack } from './wholeLayout';
import { NodeSearch } from './NodeSearch';
import { bfsPath, chainSteps, rng } from './playful';
import type { ScopeOptions } from './useScopes';
import { useCanvasView } from './useCanvasView';

interface Props {
  active: boolean;
  scopes: ScopeOptions;
  selected: string | null;
  onSelect(docId: string | null): void;
  /** Double click: the neighbourhood of the paper (the "Collegamenti" tab). */
  onVicinity(docId: string, label: string): void;
}

/** A group needs this many papers to get a colour and a name; single papers are "Other". */
const MIN_GROUP = 2;
/** Display weight of a link outside the curated edges (drawn as a weak edge of the network). */
const DISPLAY_WEAK = 0.4;
/** An edge as drawn: a curated edge, or a candidate pair the network did not keep (D-654), never called "weak". */
type ShownEdge = PaperNetworkEdge & { candidate?: true };
const WIDTH: Record<PaperNetworkEdge['strength'], number> = { strong: 2.2, moderate: 1.2, weak: 1 };
const ALPHA: Record<PaperNetworkEdge['strength'], number> = { strong: 0.55, moderate: 0.35, weak: 0.25 };
/** Resolution of the grouping for each level of detail (D-620). */
const DETAILS = ['broad', 'medium', 'fine'] as const;
type Detail = (typeof DETAILS)[number];
const RESOLUTION: Record<Detail, number> = { broad: 1.5, medium: 3, fine: 5 };
/** Labels kept for the neighbours of the paper in focus (the strongest first). */
const FOCUS_LABELS = 12;
const CARD_W = 300;
/** Temperature of a drag: only the dragged paper's neighbours follow (`Network.warmAround`, D-603). */
const DRAG_ALPHA = 0.3;
const radiusOf = (deg: number): number => Math.min(16, 4 + 2.2 * Math.sqrt(deg));
const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
/** Squared distance from a point to a segment. */
function segD2(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const l = dx * dx + dy * dy;
  const u = l > 0 ? clamp(((px - x0) * dx + (py - y0) * dy) / l, 0, 1) : 0;
  const ex = x0 + u * dx - px;
  const ey = y0 + u * dy - py;
  return ex * ex + ey * ey;
}
/** How close (px) the pointer must be to an edge to show its card. */
const EDGE_HIT = 5;

interface Group {
  g: number;
  names: string[];
  /** Node keys of the group. */
  keys: string[];
}
interface Built {
  groupOf: Map<string, number>;
  groups: Group[];
  /** Papers in groups too small to be named. */
  others: number;
  edgeOf: Map<string, ShownEdge>;
  isolated: number;
  total: number;
}

/** The colour of a group: the theme tints first, then hues spaced by the golden angle (never a repeated colour). */
function groupColor(g: number, th: MapTheme): string {
  return g < th.tints.length ? th.tints[g]! : fromOklch(th.dark ? 0.75 : 0.55, 0.13, g * 2.399963);
}

/**
 * The whole paper network of the library or of a project (D-600, D-601): every paper with its concept edges (network v3), laid
 * out by forces and packed, coloured and named by the groups that form by themselves (`communities.ts`). A click holds the
 * paper and its neighbours lit (its panel opens) while the pointer explores them; Esc or a click on the background lets go.
 * Double click opens its neighbourhood. Frames only while the layout or the camera moves.
 */
export function PaperNet({ active, scopes, selected, onSelect, onVicinity }: Props) {
  const { t } = useTranslation();
  // A folder tag (D-645) is said as such: "same folder: A › B".
  const reasonName = (r: PaperNetworkEdge['reasons'][number]): string => (r.folder ? t('network.whole.sameFolder', { name: r.name }) : r.name);
  const lib = useApp().activeLibraryId ?? '';
  const docsVersion = useChangeVersion('documents');
  const taxVersion = useChangeVersion('taxonomy');
  const net = useMemo(() => new Network(), []);
  // The scope and the Show options are kept per library (D-624).
  const [project, setProject] = useLocalChoice<string>(`rl.whole.scope.${lib}`, null, '');
  const [res, setRes] = useState<PaperNetworkResult | null>(null);
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [showWeak, setShowWeak] = useLocalFlag(`rl.whole.weak.${lib}`, false);
  const [showIsolated, setShowIsolated] = useLocalFlag(`rl.whole.isolated.${lib}`, true);
  const [detail, setDetail] = useLocalChoice<Detail>(`rl.whole.detail.${lib}`, DETAILS, 'medium');
  // The link threshold as a share of the slider range (D-655): '' until the user moves the slider (then the top holds). A share keeps
  // its meaning when the library, and so the range, changes; the raw values once kept under `rl.whole.threshold` are ignored.
  const [savedShare, setSavedShare] = useLocalChoice<string>(`rl.whole.thresholdShare.${lib}`, null, '');
  const thresholdLabel = useId();
  const [built, setBuilt] = useState<Built | null>(null);
  const [pinnedGroup, setPinnedGroup] = useState<number | null>(null);
  const [hover, setHover] = useRestingHover<{ key: string }>(80);
  const [edgeHover, setEdgeHover] = useRestingHover<{ a: string; b: string; x: number; y: number }>(80);
  const hoverKey = useRef<string | null>(null);
  /** The pair key of the edge under the pointer (its card shows the shared concepts). */
  const hoverEdge = useRef<string | null>(null);
  /** The keyboard cursor (arrows move it to the nearest paper that way, Enter focuses it). */
  const [cursor, setCursor] = useState<string | null>(null);
  /** Shift+click on a second paper: the shortest chain of links from the paper in focus (null: none asked; [] none found). */
  const [pathKeys, setPathKeys] = useState<string[] | null>(null);
  const [announce, setAnnounce] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const hoverGroup = useRef<number | null>(null);
  const userPinned = useRef(new Set<string>());
  /** Where the dragged paper was and whether it was pinned: Esc during the drag puts it back. */
  const dragFrom = useRef<{ x: number; y: number; was: boolean } | null>(null);
  const fitK = useRef(1);
  /** The legend over the bottom-left corner: the fit keeps the network off it. */
  const legendRef = useRef<HTMLDivElement>(null);
  /** The legend box (or the chain list in its place) in the bottom-left corner: 12 px from the corner, 8 px of air. */
  const legendCover = () => {
    const el = legendRef.current;
    return el ? { w: el.offsetWidth + 20, h: el.offsetHeight + 20 } : null;
  };
  const countRef = useRef<HTMLButtonElement>(null);
  const [missingOpen, setMissingOpen] = useState(false);
  /** A fit asked by the last layout, done once the legend it must avoid is on screen (null: none). */
  const refit = useRef<{ animate: boolean } | null>(null);
  const lastDetail = useRef(detail);
  /** Paper id -> group slot of the last picture (D-644). */
  const slots = useRef(new Map<string, number>());
  const theme = useRef<MapTheme | null>(null);
  const shuffle = useRef(rng(7));
  const selKey = selected ? `doc:${selected}` : null;
  const refs = useRef({ selKey, built, pinnedGroup, cursor, pathKeys });
  refs.current = { selKey, built, pinnedGroup, cursor, pathKeys };

  // The network of the scope and the titles of the library; a newer request wins.
  useEffect(() => {
    if (!active && res === null) return;
    let live = true;
    setLoading(true);
    setError(null);
    Promise.all([rl.invoke('graph:network', project ? { scope: { projectId: project } } : {}), loadTitles()]).then(
      ([r, tt]) => {
        if (!live) return;
        setTitles(tt);
        setRes(r);
        setLoading(false);
      },
      (e: unknown) => {
        if (!live) return;
        // A remembered project that no longer exists: back to the whole library.
        if (project && RlError.from(e).code === 'NOT_FOUND') return setProject('');
        setError(e);
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active || res !== null, project, lib, docsVersion, taxVersion]);

  const fit = (animate: boolean) => {
    view.fit(animate);
    fitK.current = view.view.current.k;
  };

  // The threshold (D-640, D-641): the links at or above it are the edges; a curated edge keeps its strength, any other is a candidate,
  // drawn as weak. "Weak links" off hides the curated edges the network calls weak and every candidate (D-654); the range and its cap
  // are taken over the links that can be drawn (D-653).
  const thr = useMemo(() => {
    if (!res) return null;
    const curated = new Map(res.edges.map((e) => [pairKey(e.source, e.target), e]));
    const asEdge = (l: PaperNetworkLink): ShownEdge => curated.get(pairKey(l.source, l.target)) ?? { ...l, strength: 'weak', displayWeight: DISPLAY_WEAK, belowFloor: l.score <= res.floor, candidate: true };
    const drawable = drawableLinks(res.links ?? [], curated, showWeak);
    const shownAt = (t: number) => linksAt(drawable, t).map(asEdge);
    const range = thresholdRange(drawable);
    // Where the network starts to split (marked on the slider when it is below the top).
    const split = Math.floor(range.spanning * 100 + 1e-9) / 100;
    const step = stepOf(range);
    return { range, shownAt, step, digits: step < 0.01 ? 3 : 2, split: split > range.min && split < range.max ? split : null };
  }, [res, showWeak]);
  // Starts at the top (D-649): the sparsest picture that still holds together.
  const threshold = thr ? thresholdAt(thr.range, savedShare === '' || !Number.isFinite(Number(savedShare)) ? 1 : Number(savedShare)) : 0;
  // Without links (an older main process) the curated edges are shown as before.
  const shown = useMemo((): ShownEdge[] => (!res || !thr ? [] : res.links ? thr.shownAt(threshold) : res.edges.filter((e) => showWeak || e.strength !== 'weak')), [res, thr, threshold, showWeak]);

  // Groups from the edges shown (D-620), then the nodes and edges that are shown.
  useEffect(() => {
    if (!res) return;
    const ids = [...new Set([...res.edges.flatMap((e) => [e.source, e.target]), ...shown.flatMap((e) => [e.source, e.target]), ...res.isolated])];
    // The groups come from the edges alone, weighted by their score; the detail only sets the resolution (D-620).
    // Each group keeps the colour of the previous group it shares the most papers with (D-644).
    const groupOf = stableSlots(slots.current, communities(ids, shown.map((e) => ({ a: e.source, b: e.target, w: e.score })), RESOLUTION[detail]), MIN_GROUP);
    const names = groupNames(groupOf, shown);
    const deg = new Map<string, number>();
    for (const e of shown) for (const id of [e.source, e.target]) deg.set(id, (deg.get(id) ?? 0) + 1);
    const nodes = ids.filter((id) => showIsolated || (deg.get(id) ?? 0) > 0).sort((a, b) => (deg.get(b) ?? 0) - (deg.get(a) ?? 0) || (a < b ? -1 : 1));
    const members = new Map<number, string[]>();
    for (const id of nodes) {
      const g = groupOf.get(id)!;
      (members.get(g) ?? members.set(g, []).get(g)!).push(`doc:${id}`);
    }
    const groups = [...members].filter(([, k]) => k.length >= MIN_GROUP).sort((a, b) => a[0] - b[0]).map(([g, keys]) => ({ g, keys, names: names.get(g) ?? [] }));
    const big = new Set(groups.map((x) => x.g));
    slots.current = new Map(groups.flatMap((x) => x.keys.map((k) => [k.slice(4), x.g] as const)));
    // Start where the papers were (a reload keeps the picture), else near the final one: each group around a point of a spiral.
    const before = new Map([...net.nodes.values()].map((n) => [n.key, n]));
    const kept = nodes.filter((id) => before.has(`doc:${id}`)).length;
    const outer = REST * 3.2 * Math.sqrt(groups.length + 1);
    const raws: RawNode[] = nodes.map((id, i) => {
      const g = groupOf.get(id)!;
      const old = before.get(`doc:${id}`);
      const turn = (i * 2.399963) % (Math.PI * 2);
      const r0 = big.has(g) ? REST * 3.2 * Math.sqrt(g) : outer;
      const x = old?.x ?? Math.cos(g * 2.399963) * r0 + Math.cos(turn) * REST;
      const y = old?.y ?? Math.sin(g * 2.399963) * r0 + Math.sin(turn) * REST;
      return { kind: 'doc', id, label: titles.get(id) || t('network.untitled'), x, y, group: big.has(g) ? `g${g}` : undefined, r: radiusOf(deg.get(id) ?? 0) };
    });
    const same = nodes.length > 0 && kept / nodes.length >= 0.8;
    net.load(raws, shown.map((e) => ({ a: `doc:${e.source}`, b: `doc:${e.target}`, kind: 'similar', weight: e.displayWeight })), same ? 0.2 : 1);
    for (const n of net.nodes.values()) if (userPinned.current.has(n.key)) n.fixed = true;
    const loners = new Set(nodes.filter((id) => (deg.get(id) ?? 0) === 0).map((id) => `doc:${id}`));
    if (!same) {
      for (let i = 0; i < (nodes.length > 300 ? 250 : 500) && net.tick(); i++);
      pack(net, loners);
    }
    const el = view.canvas.current;
    if (el) theme.current = readTheme(el, isDarkTheme());
    setBuilt({ groupOf, groups, others: nodes.filter((id) => !big.has(groupOf.get(id)!) && (deg.get(id) ?? 0) > 0).length, edgeOf: new Map(shown.map((e) => [pairKey(e.source, e.target), e])), isolated: loners.size, total: nodes.length });
    // Another level of detail moves the groups and their names: the view frames the network again (with the legend in place).
    if (!same || lastDetail.current !== detail) refit.current = { animate: same };
    lastDetail.current = detail;
    view.requestDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [res, titles, shown, showIsolated, detail]);

  const colorOf = (n: NetNode, th: MapTheme): string => {
    const g = refs.current.built?.groupOf.get(n.id);
    return n.group !== undefined && g !== undefined ? groupColor(g, th) : th.dark ? '#7d8190' : '#9a9da6';
  };

  /** The neighbours of a node, strongest edge first. */
  const ranked = (key: string): NetNode[] => {
    const n = net.nodes.get(key);
    const b = refs.current.built;
    if (!n || !b) return [];
    const score = (m: NetNode) => b.edgeOf.get(pairKey(n.id, m.id))?.score ?? 0;
    return net
      .neighbors(key)
      .map((k) => net.nodes.get(k)!)
      .sort((x, y) => score(y) - score(x));
  };

  /** What is lit: a group of the legend, else a path, else the paper in focus and its neighbours, else the hovered paper and its neighbours. */
  const litState = () => {
    const b = refs.current.built;
    const hk = hoverKey.current;
    const sel = refs.current.selKey;
    const fk = sel && net.nodes.has(sel) ? sel : null;
    const lg = hoverGroup.current ?? refs.current.pinnedGroup;
    const path = lg === null && refs.current.pathKeys && refs.current.pathKeys.length > 1 ? refs.current.pathKeys : null;
    let lit: Set<string> | null = null;
    if (lg !== null && b) lit = new Set(b.groups.find((x) => x.g === lg)?.keys ?? []);
    else if (path) lit = new Set(path);
    else if (fk) lit = new Set([fk, ...net.neighbors(fk)]);
    else if (hk) lit = new Set([hk, ...net.neighbors(hk)]);
    const onPath = new Set<string>();
    if (path) for (let i = 0; i + 1 < path.length; i++) onPath.add(pairKey(path[i]!, path[i + 1]!));
    return { lg, fk, hk, lit, path, onPath };
  };
  /** Opacity and weight of an edge in the current light. */
  const edgeLook = (e: NetEdge, st: PaperNetworkEdge['strength'], s: ReturnType<typeof litState>): { alpha: number; bold: boolean } => {
    const on = (k: string): boolean => !s.lit || s.lit.has(k);
    const touches = (k: string | null) => k !== null && (e.a === k || e.b === k);
    let alpha = ALPHA[st];
    let bold = false;
    if (s.lg !== null) alpha = on(e.a) && on(e.b) ? alpha : 0.04;
    else if (s.path) {
      bold = s.onPath.has(pairKey(e.a, e.b));
      alpha = bold ? 0.95 : 0.04;
    } else if (s.fk) {
      bold = touches(s.fk) || (touches(s.hk) && on(s.hk!));
      alpha = touches(s.fk) ? 0.9 : bold ? 0.6 : 0.05;
    } else if (s.hk) {
      bold = touches(s.hk);
      alpha = bold ? 0.9 : 0.06;
    }
    if (hoverEdge.current === pairKey(e.a, e.b)) return { alpha: Math.max(alpha, 0.9), bold: true };
    return { alpha, bold };
  };
  /** The edge drawn under a screen point (within EDGE_HIT px; faded edges do not count), for its card. */
  const edgeAt = (px: number, py: number): NetEdge | null => {
    const v = view.view.current;
    const { w, h } = view.size.current;
    const s = litState();
    const b = refs.current.built;
    const curved = net.edges.length <= MAX_CURVED;
    let best: NetEdge | null = null;
    let bestD = EDGE_HIT * EDGE_HIT;
    for (const e of net.edges) {
      const a = net.nodes.get(e.a);
      const c = net.nodes.get(e.b);
      if (!a || !c) continue;
      const ax = toScreenX(v, a.x, w);
      const ay = toScreenY(v, a.y, h);
      const bx = toScreenX(v, c.x, w);
      const by = toScreenY(v, c.y, h);
      const cp = curved ? controlPoint(ax, ay, bx, by, 0.08) : { x: (ax + bx) / 2, y: (ay + by) / 2 };
      if (px < Math.min(ax, bx, cp.x) - EDGE_HIT || px > Math.max(ax, bx, cp.x) + EDGE_HIT || py < Math.min(ay, by, cp.y) - EDGE_HIT || py > Math.max(ay, by, cp.y) + EDGE_HIT) continue;
      if (edgeLook(e, b?.edgeOf.get(pairKey(a.id, c.id))?.strength ?? 'moderate', s).alpha < 0.2) continue;
      let x0 = ax;
      let y0 = ay;
      for (let i = 1; i <= 8; i++) {
        const x1 = quadAt(ax, cp.x, bx, i / 8);
        const y1 = quadAt(ay, cp.y, by, i / 8);
        const d = segD2(px, py, x0, y0, x1, y1);
        if (d < bestD) {
          bestD = d;
          best = e;
        }
        x0 = x1;
        y0 = y1;
      }
    }
    return best;
  };

  const view = useCanvasView<NetNode>({
    anchorOnResize: true,
    liveHover: true,
    draw(ctx, w, h, v) {
      const dark = isDarkTheme();
      if (theme.current?.dark !== dark) theme.current = readTheme(ctx.canvas, dark);
      const th = theme.current!;
      const b = refs.current.built;
      const sx = (x: number) => toScreenX(v, x, w);
      const sy = (y: number) => toScreenY(v, y, h);
      const zs = clamp(Math.sqrt(v.k / fitK.current), 0.9, 1.8);
      const ls = litState();
      const { lg, fk, hk, lit, path } = ls;
      const on = (k: string): boolean => !lit || lit.has(k);
      const curved = net.edges.length <= MAX_CURVED;
      for (const e of net.edges) {
        const a = net.nodes.get(e.a);
        const c = net.nodes.get(e.b);
        if (!a || !c) continue;
        const ax = sx(a.x);
        const ay = sy(a.y);
        const bx = sx(c.x);
        const by = sy(c.y);
        if ((ax < -40 && bx < -40) || (ay < -40 && by < -40) || (ax > w + 40 && bx > w + 40) || (ay > h + 40 && by > h + 40)) continue;
        const st = b?.edgeOf.get(pairKey(a.id, c.id))?.strength ?? 'moderate';
        const { alpha, bold } = edgeLook(e, st, ls);
        const ca = colorOf(a, th);
        const cb = colorOf(c, th);
        if (ca === cb) ctx.strokeStyle = ca;
        else {
          const grad = ctx.createLinearGradient(ax, ay, bx, by);
          grad.addColorStop(0, ca);
          grad.addColorStop(1, cb);
          ctx.strokeStyle = grad;
        }
        ctx.globalAlpha = alpha;
        ctx.lineWidth = WIDTH[st] * (bold ? 1.4 : 1);
        ctx.setLineDash(st === 'weak' ? [2, 4] : []);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        if (curved) {
          const cp = controlPoint(ax, ay, bx, by, 0.08);
          ctx.quadraticCurveTo(cp.x, cp.y, bx, by);
        } else ctx.lineTo(bx, by);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      for (const k of [fk, hk]) {
        const n = k ? net.nodes.get(k) : undefined;
        if (!n) continue;
        const sprite = haloSprite(colorOf(n, th));
        const r = (n.r ?? 6) * zs * 3.4;
        if (sprite) ctx.drawImage(sprite, sx(n.x) - r, sy(n.y) - r, r * 2, r * 2);
      }
      // Nodes; titles are candidates (forced for the focus, the hovered paper and the strongest neighbours of the focus).
      const cur = refs.current.cursor;
      const forced = new Set<string>([fk, hk, cur].filter((k): k is string => k !== null));
      if (path) for (const k of path) forced.add(k);
      else if (fk) for (const n of ranked(fk).slice(0, FOCUS_LABELS)) forced.add(n.key);
      const labels: LabelCandidate[] = [];
      const texts: string[] = [];
      ctx.font = '12px system-ui, sans-serif';
      for (const n of net.nodes.values()) {
        const x = sx(n.x);
        const y = sy(n.y);
        const r = (n.r ?? 6) * zs * (n.key === hk ? 1.25 : 1);
        if (x < -r - 20 || y < -r - 20 || x > w + r + 20 || y > h + r + 20) continue;
        ctx.globalAlpha = on(n.key) ? 1 : 0.12;
        ctx.fillStyle = colorOf(n, th);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = th.bg;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        if (n.key === fk) {
          ctx.strokeStyle = th.accent;
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(x, y, r + 4, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (n.key === cur) {
          // The keyboard cursor: a dashed ring.
          ctx.strokeStyle = th.text;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.arc(x, y, r + 7, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        if (userPinned.current.has(n.key)) {
          // The pin: a dark head ringed by the background at the top right, readable on any group colour.
          ctx.fillStyle = th.text;
          ctx.strokeStyle = th.bg;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(x + r * 0.75, y - r * 0.75, 3.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        if (!on(n.key)) continue;
        const text = cutTitle(n.label, forced.has(n.key) ? 56 : 30);
        texts.push(text);
        labels.push({ id: texts.length - 1, x, y: y + r + 10, w: ctx.measureText(text).width + 6, size: forced.has(n.key) ? 1e5 + r : r, forced: n.key === fk || n.key === hk || n.key === cur });
      }
      ctx.globalAlpha = 1;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const drawn: Box[] = [];
      for (const i of pickLabels(labels, w, h)) {
        const l = labels[i]!;
        const text = texts[l.id]!;
        ctx.font = forced.size > 0 && l.size >= 1e5 ? '600 12px system-ui, sans-serif' : '12px system-ui, sans-serif';
        ctx.lineWidth = 3;
        ctx.strokeStyle = th.bg;
        ctx.strokeText(text, l.x, l.y);
        ctx.fillStyle = th.text;
        ctx.fillText(text, l.x, l.y);
        drawn.push({ x: l.x - l.w / 2, y: l.y - 8, w: l.w, h: 16 });
      }
      // Group names beside their group, never on a title already drawn; dimmed while a paper is lit.
      if (b) {
        ctx.font = '600 13px system-ui, sans-serif';
        const items: TopicLabelItem[] = [];
        const name = new Map<number, string>();
        for (const gr of b.groups) {
          if (gr.names.length === 0 || (lg !== null && gr.g !== lg)) continue;
          const pts = gr.keys.map((k) => net.nodes.get(k)).filter((n): n is NetNode => !!n);
          const xs = pts.map((n) => sx(n.x));
          const ys = pts.map((n) => sy(n.y));
          const text = cutTitle(gr.names[0]!, 32);
          name.set(gr.g, text);
          items.push({ id: gr.g, box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }, w: ctx.measureText(text).width + 10, size: gr.keys.length });
        }
        ctx.globalAlpha = lg === null && (fk || hk) ? 0.35 : 1;
        for (const [g, p] of placeTopicLabels(items, w, h, drawn)) {
          const text = name.get(g)!;
          ctx.lineWidth = 3.5;
          ctx.strokeStyle = th.bg;
          ctx.strokeText(text, p.x, p.y);
          ctx.fillStyle = readableColor(groupColor(g, th), th.bg, th.tints);
          ctx.fillText(text, p.x, p.y);
        }
        ctx.globalAlpha = 1;
      }
      ctx.textAlign = 'left';
    },
    hit(px, py, v, w, h) {
      const zs = clamp(Math.sqrt(v.k / fitK.current), 0.9, 1.8);
      let best: NetNode | null = null;
      let bestD = Infinity;
      for (const n of net.nodes.values()) {
        const dx = toScreenX(v, n.x, w) - px;
        const dy = toScreenY(v, n.y, h) - py;
        const d = dx * dx + dy * dy;
        const r = (n.r ?? 6) * zs + 4;
        if (d <= r * r && d < bestD) {
          bestD = d;
          best = n;
        }
      }
      return best;
    },
    onHover(n, px, py) {
      const key = n?.key ?? null;
      const e = n || view.busy() ? null : edgeAt(px, py);
      const ek = e ? pairKey(e.a, e.b) : null;
      if (key === hoverKey.current && ek === hoverEdge.current) return;
      hoverKey.current = key;
      hoverEdge.current = ek;
      setHover(n ? { key: n.key } : null);
      setEdgeHover(e ? { a: e.a, b: e.b, x: px, y: py } : null);
      view.requestDraw();
    },
    onClick(n, shift, _mod, alt) {
      // Alt+click pins a paper where it is, or lets a pinned one go back among its neighbours (D-603); it selects nothing.
      if (alt && n) {
        setPin(n, !n.fixed);
        net.warmAround(n.key, DRAG_ALPHA);
        view.requestDraw();
        return;
      }
      // Shift+click on a second paper: the shortest chain of links from the paper in focus; the focus stays.
      const sel = refs.current.selKey;
      if (shift && n && sel && net.nodes.has(sel) && sel !== n.key) {
        const p = bfsPath((k) => net.neighbors(k), sel, n.key);
        setPathKeys(p ?? []);
        // Framed after the chain list is drawn: that list is the legend box now, and the view keeps the chain off it.
        if (p) requestAnimationFrame(() => flyToKeys(p));
        setPinnedGroup(null);
        view.requestDraw();
        return;
      }
      setPathKeys(null);
      setPinnedGroup(null);
      setCursor(n?.key ?? null);
      onSelect(n ? n.id : null);
      view.requestDraw();
    },
    onDoubleClick(n) {
      if (!n) {
        fit(true); // double click on the background: the whole network back in view
        return true;
      }
      onVicinity(n.id, n.label);
      return true;
    },
    bounds() {
      if (net.size === 0) return null;
      const list = [...net.nodes.values()];
      const bb = boundsOf(list.map((n) => n.x), list.map((n) => n.y), list.length);
      return { minX: bb.minX - 60, minY: bb.minY - 40, maxX: bb.maxX + 60, maxY: bb.maxY + 40 };
    },
    maxFit: () => 2.5,
    cover: () => legendCover(),
    tick: () => net.tick() && net.heat > 0,
    // A drag moves the paper and pulls its neighbours like elastics; the rest of the network holds still (D-603).
    dragStart(n, wx, wy) {
      dragFrom.current = { x: n.x, y: n.y, was: n.fixed };
      n.pinned = true;
      n.x = wx;
      n.y = wy;
      net.warmAround(n.key, DRAG_ALPHA);
      return true;
    },
    dragMove(n, wx, wy) {
      n.x = wx;
      n.y = wy;
      net.warmAround(n.key, DRAG_ALPHA);
    },
    dragEnd(n, end) {
      n.pinned = false;
      const from = dragFrom.current;
      dragFrom.current = null;
      if (end?.cancelled && from) {
        n.x = from.x;
        n.y = from.y;
        setPin(n, from.was);
      } else setPin(n, true);
      net.warmAround(n.key, DRAG_ALPHA / 2);
    },
  });

  // `built` too: the frame asked for right after the groups are computed still sees the old ones, and nothing moves afterwards.
  useEffect(() => {
    const r = refit.current;
    refit.current = null;
    if (r) fit(r.animate && !reducedMotion());
    view.requestDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, pinnedGroup, cursor, pathKeys, built]);
  // A path starts at the paper in focus: another focus (or none) drops it, unless the paper is on the path (picked from its list).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setPathKeys((p) => (p && selKey && p.includes(selKey) ? p : null)), [selected]);

  // e2e runs only (RL_E2E=1, see the preload): the papers in page pixels, so a test can drag one and measure the others.
  useEffect(() => {
    if (!window.rlE2E) return;
    const probe = () => {
      const r = view.canvas.current?.getBoundingClientRect();
      const v = view.view.current;
      const { w, h } = view.size.current;
      return [...net.nodes.values()].map((n) => ({ id: n.id, key: n.key, label: n.label, x: n.x, y: n.y, sx: (r?.left ?? 0) + toScreenX(v, n.x, w), sy: (r?.top ?? 0) + toScreenY(v, n.y, h), fixed: n.fixed, group: n.group ?? null, nb: net.neighbors(n.key) }));
    };
    window.__rlWholeProbe = probe;
    return () => {
      if (window.__rlWholeProbe === probe) delete window.__rlWholeProbe;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function setPin(n: NetNode, on: boolean) {
    n.fixed = on;
    if (on) userPinned.current.add(n.key);
    else userPinned.current.delete(n.key);
  }

  const flyToGroup = (g: number) => flyToKeys(built?.groups.find((x) => x.g === g)?.keys ?? []);
  /** Shows a set of papers (a group, a path) whole. */
  function flyToKeys(keys: readonly string[]) {
    const pts = keys.map((k) => net.nodes.get(k)).filter((n): n is NetNode => !!n);
    if (pts.length === 0) return;
    const bb = boundsOf(pts.map((n) => n.x), pts.map((n) => n.y), pts.length);
    const { w, h } = view.size.current;
    const v = fitBeside({ minX: bb.minX - 100, minY: bb.minY - 100, maxX: bb.maxX + 100, maxY: bb.maxY + 100 }, w, h, legendCover(), 2.5);
    view.flyTo(v.cx, v.cy, v.k);
  }
  const lightGroup = (g: number | null) => {
    hoverGroup.current = g;
    view.requestDraw();
  };
  const reflow = () => {
    userPinned.current.clear();
    for (const n of net.nodes.values()) n.fixed = false;
    const loners = new Set([...net.nodes.values()].filter((n) => net.neighbors(n.key).length === 0).map((n) => n.key));
    net.shuffle(shuffle.current);
    for (let i = 0; i < 500 && net.tick(); i++);
    pack(net, loners);
    fit(!reducedMotion());
  };
  const describe = (n: NetNode): string => {
    const g = built?.groups.find((x) => x.g === built.groupOf.get(n.id));
    return t('network.whole.announce', { title: n.label, links: net.neighbors(n.key).length, group: g?.names[0] ?? t('network.whole.others') });
  };
  /** Keyboard (D-605): arrows go to the nearest paper that way (the view pans when there is none), Enter focuses it and on the
   * paper in focus opens its links, P pins or unpins, Esc lets go of a drag, then a path, a group, the focus, the cursor. */
  /** Esc in the chain list or the legend clears the chain, as it does on the canvas. */
  const escChain = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || !pathKeys) return;
    e.stopPropagation();
    setPathKeys(null);
    view.canvas.current?.focus();
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    const a = mapAction(e);
    if (!a) return view.handlers.onKeyDown(e);
    const n = cursor ? net.nodes.get(cursor) : selKey ? net.nodes.get(selKey) : undefined;
    switch (a.type) {
      case 'move': {
        const v = view.view.current;
        const { w, h } = view.size.current;
        const list = [...net.nodes.values()];
        const xs = list.map((m) => toScreenX(v, m.x, w));
        const ys = list.map((m) => toScreenY(v, m.y, h));
        const inView = list.map((_, i) => i).filter((i) => xs[i]! >= 0 && ys[i]! >= 0 && xs[i]! <= w && ys[i]! <= h);
        const from = n ? list.indexOf(n) : -1;
        const next = from < 0 ? firstNode(xs, ys, inView) : nearestInDirection(xs, ys, from, a.dir, inView);
        if (next < 0) return view.handlers.onKeyDown(e);
        setCursor(list[next]!.key);
        setAnnounce(describe(list[next]!));
        break;
      }
      case 'open':
        if (!n) return;
        if (n.key === selKey) onVicinity(n.id, n.label);
        else {
          setPathKeys(null);
          setPinnedGroup(null);
          setCursor(n.key);
          onSelect(n.id);
        }
        break;
      case 'pin':
        if (!n) return;
        setPin(n, !n.fixed);
        net.warmAround(n.key, DRAG_ALPHA);
        view.requestDraw();
        break;
      case 'zoom':
        view.zoom(a.factor);
        break;
      case 'fit':
        fit(true);
        break;
      case 'search':
        searchRef.current?.focus();
        break;
      case 'escape':
        if (view.cancelGesture()) break;
        if (pathKeys) setPathKeys(null);
        else if (pinnedGroup !== null) setPinnedGroup(null);
        else if (selected) onSelect(null);
        else if (cursor) setCursor(null);
        else return view.handlers.onKeyDown(e);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  // The card: beside the paper, on the side away from its neighbours; never for the paper in focus (its panel is open).
  const hovered = hover ? net.nodes.get(hover.key) : undefined;
  const card = (() => {
    if (!hovered || !built || hovered.key === selKey) return null;
    const v = view.view.current;
    const { w, h } = view.size.current;
    const x = toScreenX(v, hovered.x, w);
    const y = toScreenY(v, hovered.y, h);
    const nb = ranked(hovered.key);
    const dx = nb.reduce((s, n) => s + n.x - hovered.x, 0);
    const r = (hovered.r ?? 6) * clamp(Math.sqrt(v.k / fitK.current), 0.9, 1.8);
    const left = dx > 0 ? x - r - CARD_W - 28 : x + r;
    const focus = selKey ? net.nodes.get(selKey) : undefined;
    const link = focus ? built.edgeOf.get(pairKey(focus.id, hovered.id)) : undefined;
    const grp = built.groups.find((x) => x.g === built.groupOf.get(hovered.id));
    // Key concepts of the paper: the reasons of its edges, weighted by the lower relevance (twice for an anchor).
    const weight = new Map<string, number>();
    for (const n of nb) for (const rs of built.edgeOf.get(pairKey(hovered.id, n.id))?.reasons ?? []) weight.set(rs.name, (weight.get(rs.name) ?? 0) + (rs.anchor ? 2 : 1) * Math.min(...rs.relevance));
    const concepts = [...weight].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k);
    const nearest = !focus && nb[0] ? built.edgeOf.get(pairKey(hovered.id, nb[0].id)) : undefined;
    return (
      <HoverCard x={left} y={y - 24} width={w} height={h} testId="whole-tooltip">
        <DocCard docId={hovered.id} />
        {focus && link && (
          <span className="hc-line whole-link" data-testid="whole-link">
            {t('network.whole.linkedTo', { title: safeText(cutTitle(focus.label, 48)), strength: link.candidate ? t('network.whole.candidate') : t(`network.blocks.legendShort.${link.strength}`) })}
            {link.reasons.length > 0 ? ` — ${safeText(link.reasons.slice(0, 3).map(reasonName).join(', '))}` : ''}
          </span>
        )}
        {grp && grp.names.length > 0 && (
          <span className="hc-line hint">
            <span className="whole-swatch" style={{ background: theme.current ? groupColor(grp.g, theme.current) : 'currentColor' }} aria-hidden="true" /> {safeText(grp.names.join(' · '))}
          </span>
        )}
        {concepts.length > 0 && <span className="hc-line">{t('network.whole.keyConcepts', { list: safeText(concepts.join(', ')) })}</span>}
        {hovered.fixed && (
          <span className="hc-line hint" data-testid="whole-pinned-hint">
            {t('network.whole.pinned')}
          </span>
        )}
        <span className="hc-line hint">
          {t('network.whole.cardLinks', { count: nb.length })}
          {nearest && nb[0] ? ` · ${t('network.whole.nearest', { title: safeText(cutTitle(nb[0].label, 40)) })}` : ''}
        </span>
      </HoverCard>
    );
  })();

  const edgeCard = (() => {
    if (!edgeHover || hovered || !built) return null;
    const a = net.nodes.get(edgeHover.a);
    const c = net.nodes.get(edgeHover.b);
    const link = a && c ? built.edgeOf.get(pairKey(a.id, c.id)) : undefined;
    if (!a || !c || !link) return null;
    const { w, h } = view.size.current;
    return (
      <HoverCard x={edgeHover.x} y={edgeHover.y} width={w} height={h} testId="whole-edge-card">
        <strong className="hc-title">{safeText(cutTitle(a.label, 70))}</strong>
        <span className="hc-line">↔ {safeText(cutTitle(c.label, 70))}</span>
        <span className="hc-line hint">{link.candidate ? t('network.whole.candidate') : t(`network.blocks.legendShort.${link.strength}`)}</span>
        {link.reasons.length > 0 && <span className="hc-line">{t('network.whole.shared', { list: safeText(link.reasons.slice(0, 6).map((x) => (x.anchor ? `${reasonName(x)} ★` : reasonName(x))).join(', ')) })}</span>}
      </HoverCard>
    );
  })();

  // The papers of the library the network leaves out (no concepts yet), by title: the count opens their list.
  const missing = useMemo(() => {
    if (!res || project) return [];
    const inNet = new Set([...res.edges.flatMap((e) => [e.source, e.target]), ...res.isolated]);
    return [...titles].filter(([id]) => !inNet.has(id)).sort((a, b) => (a[1] || '').localeCompare(b[1] || ''));
  }, [res, titles, project]);
  const edgesShown = net.edges.length;
  const empty = res !== null && !loading && res.edges.length === 0 && res.isolated.length === 0;
  const lit = hover ? null : pinnedGroup;

  return (
    <div className="net-tab whole-tab" data-testid="whole-panel">
      <RowPortal active={active}>
        <label className="net-field">
          <span className="visually-hidden">{t('network.whole.scope')}</span>
          <select value={project} onChange={(e) => setProject(e.target.value)} data-testid="whole-scope" aria-label={t('network.whole.scope')}>
            <option value="">{t('network.whole.library')}</option>
            {scopes.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {safeText(p.name)}
              </option>
            ))}
          </select>
        </label>
        <NodeSearch
          ref={searchRef}
          testId="whole-search"
          label={t('network.whole.search')}
          placeholder={t('network.whole.searchPlaceholder')}
          suggest={(q) => {
            const f = q.toLowerCase();
            return [...net.nodes.values()].filter((n) => n.label.toLowerCase().includes(f)).map((n) => ({ id: n.key, label: n.label }));
          }}
          onPick={(it) => {
            const n = net.nodes.get(it.id);
            if (!n) return;
            view.flyTo(n.x, n.y, Math.max(view.view.current.k, fitK.current * 1.6));
            setCursor(n.key);
            onSelect(n.id);
            view.canvas.current?.focus();
          }}
        />
        <ChipPop label={t('network.whole.show')} testId="whole-show" count={(showWeak ? 1 : 0) + (showIsolated ? 0 : 1) + (detail === 'medium' ? 0 : 1)} width={300}>
          <div className="net-pop-body">
            <label className="net-field net-pop-row">
              <input type="checkbox" checked={showWeak} onChange={(e) => setShowWeak(e.target.checked)} data-testid="whole-weak" />
              <span>{t('network.whole.weak')}</span>
            </label>
            <label className="net-field net-pop-row">
              <span>{t('network.whole.detail')}</span>
              <select value={detail} onChange={(e) => setDetail(e.target.value as Detail)} data-testid="whole-detail">
                {DETAILS.map((d) => (
                  <option key={d} value={d}>
                    {t(`network.whole.details.${d}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="net-field net-pop-row">
              <input type="checkbox" checked={showIsolated} onChange={(e) => setShowIsolated(e.target.checked)} data-testid="whole-isolated" />
              <span>{t('network.whole.isolated')}</span>
            </label>
          </div>
        </ChipPop>
        {res?.links && thr && (
          <div className="net-field whole-threshold">
            <span id={thresholdLabel}>{t('network.whole.threshold')}</span>
            <input
              type="range"
              min={thr.range.min}
              max={thr.range.max}
              step={thr.step}
              value={threshold}
              disabled={thr.range.max <= thr.range.min}
              onChange={(e) => setSavedShare(String(shareOf(thr.range, Number(e.target.value), thr.step)))}
              aria-labelledby={thresholdLabel}
              aria-valuetext={t('network.whole.thresholdValue', { value: threshold.toFixed(thr.digits), count: shown.length })}
              list={thr.split !== null ? 'whole-threshold-split' : undefined}
              data-testid="whole-threshold"
            />
            {thr.split !== null && (
              <datalist id="whole-threshold-split">
                <option value={thr.split} />
              </datalist>
            )}
            <output className="hint" data-testid="whole-threshold-value">
              {t('network.whole.thresholdValue', { value: threshold.toFixed(thr.digits), count: shown.length })}
            </output>
            {thr.split !== null && (
              <span className="hint" data-testid="whole-threshold-split">
                {t('network.whole.thresholdSplit', { value: thr.split.toFixed(2) })}
              </span>
            )}
          </div>
        )}
        <button type="button" className="net-chip" onClick={reflow} data-testid="whole-reflow">
          {t('network.whole.reflow')}
        </button>
      </RowPortal>
      {error ? <ErrorNote testId="whole-error">{errorMessage(error, t)}</ErrorNote> : null}
      {empty && (
        <EmptyState icon={<MapIllustration />} title={t('network.whole.empty.title')}>
          {t('network.whole.empty.text')}
        </EmptyState>
      )}
      <div className="map-wrap net-wrap" hidden={empty}>
        <canvas
          ref={view.canvas}
          className="map-canvas"
          tabIndex={0}
          role="application"
          aria-roledescription={t('network.roleMap')}
          aria-label={t('network.whole.label')}
          data-testid="whole-canvas"
          data-nodes={net.size}
          data-edges={edgesShown}
          data-groups={built?.groups.length ?? 0}
          data-focus={selected ?? ''}
          data-loading={loading ? 'true' : 'false'}
          {...view.handlers}
          onKeyDown={onKeyDown}
        />
        <span className="visually-hidden" aria-live="polite" data-testid="whole-announce">
          {announce}
        </span>
        {pathKeys && (
          <Pill testId="whole-path" onClose={() => setPathKeys(null)}>
            {pathKeys.length > 1 ? t('network.whole.path', { count: pathKeys.length - 1 }) : t('network.whole.noPath')}
          </Pill>
        )}
        {pathKeys && pathKeys.length > 1 && built && (
          <ol className="whole-chain" aria-label={t('network.whole.chain')} data-testid="whole-chain" onKeyDown={escChain}>
            {chainSteps(pathKeys, (k) => net.nodes.get(k)?.label ?? t('network.untitled'), (a, b) => (built.edgeOf.get(pairKey(net.nodes.get(a)?.id ?? a, net.nodes.get(b)?.id ?? b))?.reasons ?? []).map((r) => ({ name: reasonName(r) }))).map((st) => (
              <li key={st.key}>
                <button
                  type="button"
                  className={st.key === selKey ? 'link is-on' : 'link'}
                  onClick={() => {
                    const n = net.nodes.get(st.key);
                    if (!n) return;
                    setCursor(n.key);
                    onSelect(n.id);
                    view.canvas.current?.focus(); // the keys (Esc, arrows) keep working on the network
                  }}
                  data-testid="whole-chain-item"
                >
                  {safeText(cutTitle(st.title, 64))}
                </button>
                {st.via.length > 0 && <span className="hint">↓ {safeText(st.via.join(', '))}</span>}
              </li>
            ))}
          </ol>
        )}
        {loading && <Pill testId="whole-loading">{t('network.whole.computing')}</Pill>}
        {!loading && res?.mode === 'text' && <Pill testId="whole-text-mode">{t('network.whole.textMode')}</Pill>}
        {!loading && built && built.total > MAX_NET_NODES && <Pill testId="whole-capped">{t('network.whole.capped', { shown: MAX_NET_NODES, total: built.total })}</Pill>}
        {built && net.size > 0 && (
          <div
            ref={legendRef}
            className="net-legend-box whole-legend"
            data-testid="whole-legend"
            onKeyDown={escChain}
          >
            {missing.length > 0 ? (
              <button ref={countRef} type="button" className="link hint whole-count" aria-haspopup="dialog" aria-expanded={missingOpen} onClick={() => setMissingOpen((o) => !o)} data-testid="whole-count">
                {t('network.whole.countOf', { papers: net.size, total: titles.size, edges: edgesShown, groups: built.groups.length })} ▾
              </button>
            ) : (
              <span className="hint" role="status" data-testid="whole-count">
                {project ? t('network.whole.count', { papers: net.size, edges: edgesShown, groups: built.groups.length }) : t('network.whole.countOf', { papers: net.size, total: titles.size, edges: edgesShown, groups: built.groups.length })}
              </span>
            )}
            <Popover anchor={countRef} open={missingOpen && missing.length > 0} onClose={() => setMissingOpen(false)} label={t('network.whole.missing.title', { count: missing.length })} placement="top-start" width={360} className="net-pop">
              <div className="net-pop-body" data-testid="whole-missing">
                <strong>{t('network.whole.missing.title', { count: missing.length })}</strong>
                <p className="hint">{t('network.whole.missing.how')}</p>
                <ul className="whole-missing-list">
                  {missing.map(([id, title]) => (
                    <li key={id}>
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          setMissingOpen(false);
                          onSelect(id);
                        }}
                        data-testid="whole-missing-item"
                      >
                        {safeText(title || t('network.untitled'))}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </Popover>
            <details open={built.groups.length <= 6} className="whole-groups-box" onToggle={() => view.atFit() && fit(!reducedMotion())}>
              <summary>{t('network.whole.groupsTitle', { count: built.groups.length })}</summary>
              <ul className="whole-groups">
                {built.groups.map((gr) => (
                  <li key={gr.g}>
                    <button
                      type="button"
                      className={lit === gr.g ? 'link whole-group is-on' : 'link whole-group'}
                      aria-pressed={pinnedGroup === gr.g}
                      onMouseEnter={() => lightGroup(gr.g)}
                      onMouseLeave={() => lightGroup(null)}
                      onFocus={() => lightGroup(gr.g)}
                      onBlur={() => lightGroup(null)}
                      onClick={() => {
                        const next = pinnedGroup === gr.g ? null : gr.g;
                        setPinnedGroup(next);
                        if (next !== null) {
                          onSelect(null);
                          flyToGroup(next);
                        }
                      }}
                      data-testid="whole-group"
                    >
                      <span className="whole-swatch" style={{ background: theme.current ? groupColor(gr.g, theme.current) : 'currentColor' }} aria-hidden="true" />
                      <span className="whole-group-name">{gr.names.length > 0 ? safeText(gr.names.join(' · ')) : t('network.whole.unnamed')}</span>
                      <span className="hint">{gr.keys.length}</span>
                    </button>
                  </li>
                ))}
                {built.others > 0 && (
                  <li className="whole-group hint">
                    <span className="whole-swatch whole-swatch--other" aria-hidden="true" />
                    <span className="whole-group-name">{t('network.whole.others')}</span>
                    <span>{built.others}</span>
                  </li>
                )}
              </ul>
            </details>
            {built.isolated > 0 && showIsolated && <span className="hint">{t('network.whole.isolatedCount', { count: built.isolated })}</span>}
            <span className="hint">{t('network.whole.hint')}</span>
          </div>
        )}
        {card}
        {edgeCard}
      </div>
    </div>
  );
}

/** Titles of every paper of the library (pages of 200): the network gives ids only. */
async function loadTitles(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let offset = 0; ; offset += 200) {
    const r = await rl.invoke('documents:list', { limit: 200, offset });
    for (const it of r.items) out.set(it.docId, it.title ?? '');
    if (r.items.length < 200 || offset + 200 >= r.total) break;
  }
  return out;
}
