import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PaperNetworkEdge, PaperNetworkResult } from '@rl/core';
import { rl } from '../../lib/rl';
import { safeText } from '../library/safeText';
import { DocLink } from './SimilarPanel';

const STRENGTHS = ['strong', 'moderate', 'weak'] as const;

/**
 * "Linked by concepts" in the panel of a paper (D-588): its neighbours in the paper network of the whole library, grouped by strength,
 * with the shared concepts, both relevances, the number of papers and the anchor. `graph:network { paper }` never starts a computation:
 * without a cached network the section says so. Hidden when the library uses the textual similarity.
 */
export function NetworkReasons({ docId, onOpen }: { docId: string; onOpen(docId: string): void }) {
  const { t, i18n } = useTranslation();
  const [res, setRes] = useState<PaperNetworkResult | null>(null);
  useEffect(() => {
    let live = true;
    rl.invoke('graph:network', { paper: docId }).then(
      (r) => live && setRes(r),
      () => live && setRes(null),
    );
    return () => {
      live = false;
    };
  }, [docId]);
  if (!res || res.mode === 'text') return null;
  const num = (x: number) => x.toLocaleString(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const row = (e: PaperNetworkEdge) => {
    const mine = e.source === docId;
    const other = mine ? e.target : e.source;
    return (
      <li key={other} className="net-reason-row" data-testid="net-reason-row" data-doc-id={other} data-strength={e.strength}>
        <DocLink docId={other} onOpen={onOpen} />
        <span className="badge">{t(`network.netReasons.${e.strength}`)}</span>
        <span className="hint net-reason-concepts">
          {e.reasons.slice(0, 4).map((r) => {
            const [here, there] = mine ? r.relevance : [r.relevance[1], r.relevance[0]];
            const vars = { here: num(here), there: num(there), count: r.papersWithIt };
            return (
              <span key={r.conceptId} className="net-reason-concept" data-testid="net-reason-concept" data-anchor={r.anchor} aria-label={`${safeText(r.name)}: ${t('network.netReasons.aria', vars)}${r.anchor ? `; ${t('network.netReasons.anchor')}` : ''}; ${t('network.netReasons.papers', vars)}`}>
                {safeText(r.name)} {vars.here} · {vars.there}
                {r.anchor && (
                  <>
                    {' '}
                    <span aria-hidden="true">★</span>
                    <span className="visually-hidden">{t('network.netReasons.anchor')}</span>
                  </>
                )}{' '}
                · {t('network.netReasons.papers', vars)}
              </span>
            );
          })}
        </span>
      </li>
    );
  };
  return (
    <section className="net-reasons" data-testid="net-reasons">
      <h3>{t('network.netReasons.title', { count: res.edges.length })}</h3>
      <p className="hint" data-testid="net-reasons-scope">
        {t('network.netReasons.scope')}
      </p>
      {res.pending ? (
        <p className="hint" data-testid="net-reasons-pending">
          {t('network.netReasons.pending')}
        </p>
      ) : res.edges.length === 0 ? (
        <p className="hint" data-testid="net-reasons-none">
          {t('network.netReasons.none')}
        </p>
      ) : (
        <>
          <p className="hint">{t('network.netReasons.star')}</p>
          {STRENGTHS.map((s) => {
            const list = res.edges.filter((e) => e.strength === s).sort((x, y) => y.score - x.score);
            return list.length === 0 ? null : (
              <div key={s}>
                <h4>{t(`network.netReasons.group.${s}`)}</h4>
                <ul className="net-reason-list">{list.map(row)}</ul>
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}
