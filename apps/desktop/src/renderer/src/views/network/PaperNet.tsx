import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PaperNetworkEdge, PaperNetworkResult } from '@rl/core';
import { EmptyState } from '../../components/EmptyState';
import { ErrorNote } from '../../components/ui';
import { errorMessage } from '../../lib/errors';
import { useChangeVersion } from '../../lib/events';
import { rl } from '../../lib/rl';
import { isDarkTheme } from '../../lib/theme';
import { useLocalFlag } from '../../lib/useLocalFlag';
import { useApp } from '../../state/app-context';
import { safeText } from '../library/safeText';
import { reducedMotion } from './camera';
import { haloSprite, mix, readableColor, readTheme, type MapTheme } from './colors';
import { communities, groupNames } from './communities';
import { controlPoint, fillTapered, MAX_CURVED } from './edges';
import { MAX_NET_NODES, Network, REST, type NetNode, type RawNode } from './forceSim';
import { boundsOf, toScreenX, toScreenY } from './geometry';
import { DocCard, HoverCard, useRestingHover } from './HoverCard';
import { pickLabels, shortLabel, type LabelCandidate } from './labelsLod';
import { ChipPop, MapIllustration, Pill, RowPortal } from './NetChrome';
import { NodeSearch } from './NodeSearch';
import { rng } from './playful';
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

/** A group needs this many papers to get a colour and a name; smaller ones stay neutral. */
const MIN_GROUP = 3;
const STROKE: Record<PaperNetworkEdge['strength'], { w0: number; w1: number; alpha: number }> = {
  strong: { w0: 3, w1: 1.4, alpha: 0.6 },
  moderate: { w0: 1.6, w1: 0.8, alpha: 0.38 },
  weak: { w0: 1, w1: 1, alpha: 0.28 },
};
const radiusOf = (deg: number): number => Math.min(16, 4 + 2.2 * Math.sqrt(deg));
const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

interface Group {
  g: number;
  names: string[];
  size: number;
}
interface Built {
  groupOf: Map<string, number>;
  groups: Group[];
  edgeOf: Map<string, PaperNetworkEdge>;
  isolated: number;
  total: number;
}

/**
 * The whole paper network of the library or of a project (D-600): every paper with its concept edges (network v3), laid out by
 * forces, coloured and named by the groups that form by themselves (`communities.ts`). Hover lights a paper and its neighbours,
 * click opens its panel, double click its neighbourhood. Frames only while the layout or the camera moves.
 */
export function PaperNet({ active, scopes, selected, onSelect, onVicinity }: Props) {
  const { t } = useTranslation();
  const lib = useApp().activeLibraryId ?? '';
  const docsVersion = useChangeVersion('documents');
  const taxVersion = useChangeVersion('taxonomy');
  const net = useMemo(() => new Network(), []);
  const [project, setProject] = useState('');
  const [res, setRes] = useState<PaperNetworkResult | null>(null);
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [showWeak, setShowWeak] = useLocalFlag('rl.whole.weak', false);
  const [showIsolated, setShowIsolated] = useLocalFlag('rl.whole.isolated', true);
  const [built, setBuilt] = useState<Built | null>(null);
  const [hover, setHover] = useRestingHover<{ key: string; x: number; y: number }>();
  const hoverKey = useRef<string | null>(null);
  const litGroup = useRef<number | null>(null);
  const theme = useRef<MapTheme | null>(null);
  const shuffle = useRef(rng(7));
  const selKey = selected ? `doc:${selected}` : null;
  const refs = useRef({ selKey, built });
  refs.current = { selKey, built };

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
        setError(e);
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active || res !== null, project, lib, docsVersion, taxVersion]);

  // Groups from the strong and moderate edges (the same whatever is shown), then the nodes and edges that are shown.
  useEffect(() => {
    if (!res) return;
    const firm = res.edges.filter((e) => e.strength !== 'weak');
    const ids = [...new Set([...res.edges.flatMap((e) => [e.source, e.target]), ...res.isolated])];
    const groupOf = communities(ids, firm.map((e) => ({ a: e.source, b: e.target, w: e.displayWeight })));
    const names = groupNames(groupOf, firm);
    const sizes = new Map<number, number>();
    for (const g of groupOf.values()) sizes.set(g, (sizes.get(g) ?? 0) + 1);
    const groups = [...sizes].filter(([, n]) => n >= MIN_GROUP).map(([g, size]) => ({ g, size, names: names.get(g) ?? [] }));
    const shown = res.edges.filter((e) => showWeak || e.strength !== 'weak');
    const deg = new Map<string, number>();
    for (const e of shown) for (const id of [e.source, e.target]) deg.set(id, (deg.get(id) ?? 0) + 1);
    const nodes = ids.filter((id) => showIsolated || (deg.get(id) ?? 0) > 0).sort((a, b) => (deg.get(b) ?? 0) - (deg.get(a) ?? 0) || (a < b ? -1 : 1));
    // Start near the final picture: each group around its own point of a spiral, the rest on an outer ring.
    const big = new Set(groups.map((x) => x.g));
    const outer = REST * 3.2 * Math.sqrt(groups.length + 1);
    const raws: RawNode[] = nodes.map((id, i) => {
      const g = groupOf.get(id)!;
      const jitter = (i * 2.399963) % (Math.PI * 2);
      let x: number;
      let y: number;
      if (big.has(g)) {
        const r0 = REST * 3.2 * Math.sqrt(g);
        x = Math.cos(g * 2.399963) * r0 + Math.cos(jitter) * REST;
        y = Math.sin(g * 2.399963) * r0 + Math.sin(jitter) * REST;
      } else {
        x = Math.cos(jitter) * outer;
        y = Math.sin(jitter) * outer;
      }
      return { kind: 'doc', id, label: titles.get(id) || t('network.untitled'), x, y, group: big.has(g) ? `g${g}` : undefined, r: radiusOf(deg.get(id) ?? 0) };
    });
    net.load(raws, shown.map((e) => ({ a: `doc:${e.source}`, b: `doc:${e.target}`, kind: 'similar', weight: e.displayWeight })), 1);
    for (let i = 0; i < (reducedMotion() ? 600 : 200) && net.tick(); i++);
    setBuilt({ groupOf, groups, edgeOf: new Map(res.edges.map((e) => [pairKey(e.source, e.target), e])), isolated: ids.filter((id) => (deg.get(id) ?? 0) === 0).length, total: nodes.length });
    view.fit(false);
    view.requestDraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [res, titles, showWeak, showIsolated]);

  const colorOf = (n: NetNode, th: MapTheme): string => {
    const g = refs.current.built?.groupOf.get(n.id);
    return n.group !== undefined && g !== undefined ? th.tints[g % th.tints.length]! : mix(th.muted, th.bg, 0.25);
  };

  const view = useCanvasView<NetNode>({
    draw(ctx, w, h, v) {
      const dark = isDarkTheme();
      if (theme.current?.dark !== dark) theme.current = readTheme(ctx.canvas, dark);
      const th = theme.current!;
      const b = refs.current.built;
      const sx = (x: number) => toScreenX(v, x, w);
      const sy = (y: number) => toScreenY(v, y, h);
      const hk = hoverKey.current;
      const near = new Set<string>();
      if (hk) {
        near.add(hk);
        for (const k of net.neighbors(hk)) near.add(k);
      }
      const lg = litGroup.current;
      const inLit = (n: NetNode): boolean => lg === null || b?.groupOf.get(n.id) === lg;
      const fade = (n: NetNode): number => (hk ? (near.has(n.key) ? 1 : 0.15) : inLit(n) ? 1 : 0.15);
      // Edges: tapered curves (straight lines past MAX_CURVED), coloured by the group when both ends share it; weak ones dotted.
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
        const meta = b?.edgeOf.get(pairKey(a.id, c.id));
        const st = STROKE[meta?.strength ?? 'moderate'];
        const incident = hk !== null && (e.a === hk || e.b === hk);
        const same = a.group !== undefined && a.group === c.group;
        const color = same ? colorOf(a, th) : th.muted;
        ctx.globalAlpha = incident ? 0.95 : hk ? 0.06 : st.alpha * (lg === null || (inLit(a) && inLit(c)) ? 1 : 0.2);
        if (meta?.strength === 'weak' || !curved) {
          ctx.strokeStyle = color;
          ctx.lineWidth = st.w0 + (incident ? 0.8 : 0);
          ctx.setLineDash(meta?.strength === 'weak' ? [2, 4] : []);
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          ctx.fillStyle = color;
          fillTapered(ctx, ax, ay, bx, by, st.w0 + (incident ? 1 : 0), st.w1 + (incident ? 0.6 : 0));
        }
      }
      ctx.globalAlpha = 1;
      const hot = hk ? net.nodes.get(hk) : undefined;
      if (hot) {
        const sprite = haloSprite(colorOf(hot, th));
        const r = (hot.r ?? 6) * 3.4;
        if (sprite) ctx.drawImage(sprite, sx(hot.x) - r, sy(hot.y) - r, r * 2, r * 2);
      }
      // Nodes, then the labels: group names at the centre of their visible papers, then titles where they fit.
      const labels: LabelCandidate[] = [];
      const texts: Array<{ text: string; color: string; group: boolean }> = [];
      const sel = refs.current.selKey;
      for (const n of net.nodes.values()) {
        const x = sx(n.x);
        const y = sy(n.y);
        const r = (n.r ?? 6) * (n.key === hk ? 1.25 : 1);
        if (x < -r - 20 || y < -r - 20 || x > w + r + 20 || y > h + r + 20) continue;
        ctx.globalAlpha = fade(n);
        ctx.fillStyle = colorOf(n, th);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = th.bg;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        if (n.key === sel) {
          ctx.strokeStyle = th.accent;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(x, y, r + 4, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (fade(n) < 1) continue;
        texts.push({ text: shortLabel(n.label), color: th.text, group: false });
        ctx.font = '12px system-ui, sans-serif';
        labels.push({ id: texts.length - 1, x, y: y + r + 10, w: ctx.measureText(shortLabel(n.label)).width + 6, size: r, forced: n.key === hk || n.key === sel });
      }
      ctx.globalAlpha = 1;
      if (b && !hk) {
        ctx.font = '600 13px system-ui, sans-serif';
        for (const gr of b.groups) {
          if (lg !== null && gr.g !== lg) continue;
          const pts = [...net.nodes.values()].filter((n) => b.groupOf.get(n.id) === gr.g && n.group !== undefined);
          const xs = pts.map((n) => sx(n.x)).filter((x) => x >= 0 && x <= w);
          if (xs.length < MIN_GROUP || gr.names.length === 0) continue;
          const cx = pts.reduce((s, n) => s + sx(n.x), 0) / pts.length;
          const cy = Math.min(...pts.map((n) => sy(n.y))) - 18;
          const text = shortLabel(gr.names.join(' · '));
          texts.push({ text, color: readableColor(th.tints[gr.g % th.tints.length]!, th.bg, th.tints), group: true });
          labels.push({ id: texts.length - 1, x: cx, y: cy, w: ctx.measureText(text).width + 10, size: 1e6 + gr.size, forced: false });
        }
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const i of pickLabels(labels, w, h)) {
        const l = labels[i]!;
        const tx = texts[l.id]!;
        ctx.font = tx.group ? '600 13px system-ui, sans-serif' : '12px system-ui, sans-serif';
        ctx.lineWidth = 3;
        ctx.strokeStyle = th.bg;
        ctx.strokeText(tx.text, l.x, l.y);
        ctx.fillStyle = tx.color;
        ctx.fillText(tx.text, l.x, l.y);
      }
      ctx.textAlign = 'left';
    },
    hit(px, py, v, w, h) {
      let best: NetNode | null = null;
      let bestD = Infinity;
      for (const n of net.nodes.values()) {
        const dx = toScreenX(v, n.x, w) - px;
        const dy = toScreenY(v, n.y, h) - py;
        const d = dx * dx + dy * dy;
        const r = (n.r ?? 6) + 4;
        if (d <= r * r && d < bestD) {
          bestD = d;
          best = n;
        }
      }
      return best;
    },
    onHover(n, px, py) {
      const key = n?.key ?? null;
      if (key === hoverKey.current) return;
      hoverKey.current = key;
      setHover(n ? { key: n.key, x: px, y: py } : null);
      view.requestDraw();
    },
    onClick(n) {
      onSelect(n ? n.id : null);
      view.requestDraw();
    },
    onDoubleClick(n) {
      if (!n) return false;
      onVicinity(n.id, n.label);
      return true;
    },
    bounds() {
      if (net.size === 0) return null;
      const list = [...net.nodes.values()];
      const bb = boundsOf(list.map((n) => n.x), list.map((n) => n.y), list.length);
      return { minX: bb.minX - 40, minY: bb.minY - 40, maxX: bb.maxX + 40, maxY: bb.maxY + 40 };
    },
    maxFit: () => 2.5,
    tick: () => net.tick() && net.heat > 0,
    dragStart(n, wx, wy) {
      n.pinned = true;
      n.x = wx;
      n.y = wy;
      net.warm(0.3);
      return true;
    },
    dragMove(n, wx, wy) {
      n.x = wx;
      n.y = wy;
      net.warm(0.3);
    },
    dragEnd(n) {
      n.pinned = false;
      n.fixed = true;
      net.warm(0.3);
    },
  });

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => view.requestDraw(), [selected]);

  const flyToGroup = (g: number) => {
    const pts = [...net.nodes.values()].filter((n) => built?.groupOf.get(n.id) === g);
    if (pts.length === 0) return;
    const bb = boundsOf(pts.map((n) => n.x), pts.map((n) => n.y), pts.length);
    const { w, h } = view.size.current;
    view.flyTo((bb.minX + bb.maxX) / 2, (bb.minY + bb.maxY) / 2, Math.min(2.5, Math.min(w, h) / Math.max(bb.maxX - bb.minX + 160, bb.maxY - bb.minY + 160, 1)));
  };
  const lightGroup = (g: number | null) => {
    litGroup.current = g;
    view.requestDraw();
  };

  const hovered = hover ? net.nodes.get(hover.key) : undefined;
  const neighbours = hovered
    ? net
        .neighbors(hovered.key)
        .map((k) => net.nodes.get(k)!)
        .map((n) => ({ n, e: built?.edgeOf.get(pairKey(hovered.id, n.id)) }))
        .sort((x, y) => (y.e?.score ?? 0) - (x.e?.score ?? 0))
        .slice(0, 3)
    : [];
  const hoveredGroup = hovered ? built?.groups.find((g) => g.g === built.groupOf.get(hovered.id)) : undefined;
  const edgesShown = net.edges.length;
  const empty = res !== null && !loading && res.edges.length === 0 && res.isolated.length === 0;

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
            view.flyTo(n.x, n.y, Math.max(view.view.current.k, 1.4));
            onSelect(n.id);
          }}
        />
        <ChipPop label={t('network.whole.show')} testId="whole-show" count={(showWeak ? 1 : 0) + (showIsolated ? 0 : 1)} width={300}>
          <div className="net-pop-body">
            <label className="net-field net-pop-row">
              <input type="checkbox" checked={showWeak} onChange={(e) => setShowWeak(e.target.checked)} data-testid="whole-weak" />
              <span>{t('network.whole.weak')}</span>
            </label>
            <label className="net-field net-pop-row">
              <input type="checkbox" checked={showIsolated} onChange={(e) => setShowIsolated(e.target.checked)} data-testid="whole-isolated" />
              <span>{t('network.whole.isolated')}</span>
            </label>
          </div>
        </ChipPop>
        <button
          type="button"
          className="net-chip"
          onClick={() => {
            net.shuffle(shuffle.current);
            for (let i = 0; i < (reducedMotion() ? 600 : 120) && net.tick(); i++);
            view.fit(true);
            view.requestDraw();
          }}
          data-testid="whole-reflow"
        >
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
          data-loading={loading ? 'true' : 'false'}
          {...view.handlers}
        />
        {loading && <Pill testId="whole-loading">{t('network.whole.computing')}</Pill>}
        {!loading && res?.mode === 'text' && <Pill testId="whole-text-mode">{t('network.whole.textMode')}</Pill>}
        {!loading && built && built.total > MAX_NET_NODES && <Pill testId="whole-capped">{t('network.whole.capped', { shown: MAX_NET_NODES, total: built.total })}</Pill>}
        {built && net.size > 0 && (
          <div className="net-legend-box whole-legend" data-testid="whole-legend">
            <span className="hint" role="status" data-testid="whole-count">
              {t('network.whole.count', { papers: net.size, edges: edgesShown, groups: built.groups.length })}
            </span>
            <ul className="whole-groups">
              {built.groups.map((gr) => (
                <li key={gr.g}>
                  <button type="button" className="link whole-group" onMouseEnter={() => lightGroup(gr.g)} onMouseLeave={() => lightGroup(null)} onFocus={() => lightGroup(gr.g)} onBlur={() => lightGroup(null)} onClick={() => flyToGroup(gr.g)} data-testid="whole-group">
                    <span className="whole-swatch" style={{ background: theme.current?.tints[gr.g % theme.current.tints.length] ?? 'currentColor' }} aria-hidden="true" />
                    <span className="whole-group-name">{gr.names.length > 0 ? safeText(gr.names.join(' · ')) : t('network.whole.unnamed')}</span>
                    <span className="hint"> {gr.size}</span>
                  </button>
                </li>
              ))}
            </ul>
            {built.isolated > 0 && showIsolated && <span className="hint">{t('network.whole.isolatedCount', { count: built.isolated })}</span>}
            <span className="hint">{t('network.whole.hint')}</span>
          </div>
        )}
        {hovered && hover && (
          <HoverCard x={hover.x} y={hover.y} width={view.size.current.w} height={view.size.current.h} testId="whole-tooltip">
            <DocCard docId={hovered.id} />
            {hoveredGroup && hoveredGroup.names.length > 0 && <span className="hc-line hint">{t('network.whole.cardGroup', { name: safeText(hoveredGroup.names.join(' · ')) })}</span>}
            <span className="hc-line">{t('network.whole.cardLinks', { count: net.neighbors(hovered.key).length })}</span>
            {neighbours.map(({ n, e }) => (
              <span key={n.key} className="hc-line hint">
                {e ? `${t(`network.blocks.legendShort.${e.strength}`)} · ` : ''}
                {safeText(shortLabel(n.label))}
                {e && e.reasons.length > 0 ? ` — ${safeText(e.reasons.slice(0, 2).map((r) => r.name).join(', '))}` : ''}
              </span>
            ))}
          </HoverCard>
        )}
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
