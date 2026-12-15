import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { aiVisible, folderOf } from '@rl/ai';
import { buildProposals, cleanTags, TAGGING_PROMPT_VERSION, taggingOutputSchema, taggingPrompt, taggingSystem, type ProposalSet } from '@rl/ai/tagging';
import {
  AppError,
  arxivIdOf,
  contentHashOf,
  taggingModel,
  type AiMeta,
  type DocumentId,
  type DocumentRecord,
  type TaggingEstimate,
  type TaggingInfo,
  type TaggingProgress,
  type TagMeta,
} from '@rl/core';
import type { MainServices } from '../../ipc/handlers/services.js';
import { trackAbort } from '../../ai/abort-registry.js';
import { assertModel, availability, classifyDocs, loadCtx, monthUsage, providerError, type AiCtx } from '../../ai/service.js';
import { createToolsHost } from '../../ai/tools-host.js';
import { assertTokenCap } from '../../ai/token-cap.js';
import { monthOf } from '../../ai/usage.js';
import { callStructured, type Runner } from '../../analysis/call.js';
import { latentOf } from '../vocab-pack/hook.js';
import { estimateRun } from './estimate.js';
import { fetchArxivHtml } from './fetch-html.js';
import { fitTaggingText, htmlToText } from './html-text.js';

/**
 * Tagging v2 run (D-579): for each paper the arXiv HTML text (PDF text as fallback), the prompt with the library tags to reuse, one
 * structured call (Sonnet; Opus for "deepen"), then the reuse-first proposals written for the existing review. Estimate and caps
 * before anything is sent; a cancellation stops after the paper in progress and keeps what is written.
 */
/** Pages read from the PDF when there is no HTML. */
const PDF_MAX_PAGES = 600;
/** Consecutive provider failures after which a run stops. */
const MAX_PROVIDER_FAILURES = 3;
/** Characters of the paper start (abstract, introduction) the candidate retrieval reads, besides the headings. */
const CANDIDATE_TEXT_CHARS = 6000;
/** Fixed characters of one call besides the text: system prompt, candidates (150 lines), metadata. */
const FIXED_CHARS = 30_000;

export interface PaperText {
  text: string;
  source: TaggingInfo['source'];
  url?: string;
}

const cacheFile = (s: MainServices, libraryId: string, rec: DocumentRecord) => path.join(s.localDataDir, 'tagging-text', libraryId, `${rec.id}-${contentHashOf(rec).slice(0, 16)}.json`);

async function readCached(s: MainServices, libraryId: string, rec: DocumentRecord): Promise<PaperText | null> {
  try {
    const v = JSON.parse(await readFile(cacheFile(s, libraryId, rec), 'utf8')) as PaperText;
    return typeof v.text === 'string' && typeof v.source === 'string' ? v : null;
  } catch {
    return null;
  }
}

async function writeCached(s: MainServices, libraryId: string, rec: DocumentRecord, t: PaperText): Promise<void> {
  const f = cacheFile(s, libraryId, rec);
  await mkdir(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(t));
  await rename(tmp, f);
}

/** The text a paper is tagged from: cached, else the arXiv HTML, else the extracted PDF text (already capped by `fitTaggingText`). */
export async function paperText(s: MainServices, ctx: AiCtx, rec: DocumentRecord, signal: AbortSignal): Promise<PaperText> {
  const cached = await readCached(s, ctx.rt.libraryId, rec);
  if (cached) return cached;
  const arxiv = arxivIdOf(rec);
  let out: PaperText | null = null;
  if (arxiv) {
    const r = await fetchArxivHtml(arxiv, s.fetch ?? fetch, { signal });
    if (signal.aborted) throw new AppError('CANCELLED', 'Cancelled');
    if (r.ok) {
      const text = htmlToText(r.html);
      if (text.length > 200) out = { text: fitTaggingText(text), source: 'arxiv-html', url: r.url };
    }
  }
  if (!out) {
    const host = createToolsHost({ s, rt: ctx.rt, provider: ctx.cfg.ai.provider, model: '', confirmed: false });
    const pages = await host.pageTexts(rec, Array.from({ length: PDF_MAX_PAGES }, (_, i) => i + 1));
    const text = pages.map((p) => p.text).join('\n\n').trim();
    if (!text) throw new AppError('INVALID_REQUEST', 'This paper has no text to tag', { reason: 'no-text' });
    out = { text: fitTaggingText(text), source: arxiv ? 'arxiv-pdf' : 'text' };
  }
  await writeCached(s, ctx.rt.libraryId, rec, out).catch((e: unknown) => s.log.warn('could not cache a tagging text', { error: e }));
  return out;
}

/* ------------------------------------------------ estimate ------------------------------------------------ */

const modelOf = (ctx: AiCtx, deep: boolean): string => {
  const m = taggingModel(ctx.cfg, deep ? 'deep' : 'default');
  assertModel(ctx.cfg, m);
  return m;
};

export async function estimateTagging(s: MainServices, req: { docIds: string[]; deep?: boolean | undefined; regenerate?: boolean | undefined }): Promise<TaggingEstimate> {
  const ctx = await loadCtx(s);
  return planRun(s, ctx, req.docIds, req.deep === true, req.regenerate === true).then((p) => p.estimate);
}

/** Without `regenerate`, a paper that already has a full-text tagging is skipped (deep always redoes its one paper). */
async function planRun(s: MainServices, ctx: AiCtx, docIds: readonly string[], deep: boolean, regenerate: boolean) {
  if (deep && docIds.length !== 1) throw new AppError('INVALID_REQUEST', 'Deepen works on one paper at a time');
  const model = modelOf(ctx, deep);
  const docs = await classifyDocs(ctx.rt, ctx.cfg, docIds);
  const send = deep || regenerate ? docs.allowed : docs.allowed.filter((d) => !d.tagging);
  const chars = await Promise.all(send.map(async (d) => (await readCached(s, ctx.rt.libraryId, d))?.text.length ?? null));
  const e = estimateRun(ctx.cfg.ai.models, model, chars, FIXED_CHARS + taggingSystem().length, ctx.cfg.ai.provider === 'claude-agent-sdk');
  const monthUsd = (await monthUsage(ctx.rt, monthOf(new Date()))).usd;
  const capUsd = ctx.cfg.ai.usageCap.monthlyUsd;
  const jobCapUsd = ctx.cfg.ai.tagging.jobCapUsd;
  const usd = e.usd ?? 0;
  const estimate: TaggingEstimate = {
    model,
    toSend: send.length,
    refused: docs.refused.map((r) => ({ docId: r.docId, reason: r.reason })),
    skipped: docs.allowed.length - send.length,
    approxInputTokens: e.inputTokens,
    approxOutputTokens: e.outputTokens,
    estimatedUsd: e.usd,
    jobCapUsd,
    capUsd,
    monthUsd,
    overCap: usd > jobCapUsd || (capUsd !== null && monthUsd + usd > capUsd),
    exact: e.exact,
  };
  return { model, docs: send, estimate };
}

/* ------------------------------------------------ the run ------------------------------------------------ */

interface Run {
  status: TaggingProgress;
  libraryId: string;
  controller: AbortController;
  done: Promise<void>;
}
const runs = new Map<string, Run>();

const emit = (s: MainServices, r: Run) => s.emit('tagging:progress', structuredClone(r.status));

export async function startTagging(s: MainServices, req: { docIds: string[]; confirmed: boolean; regenerate?: boolean | undefined }, deep = false): Promise<{ runId: string }> {
  const ctx = await loadCtx(s);
  if ([...runs.values()].some((r) => r.libraryId === ctx.rt.libraryId && r.status.state === 'running')) throw new AppError('CONFLICT', 'A tagging run is already going on', { reason: 'busy' });
  const av = await availability(s, ctx.provider);
  if (!av.available || !ctx.provider) throw providerError(av);
  const p = await planRun(s, ctx, req.docIds, deep, req.regenerate === true);
  if (p.docs.length === 0) throw new AppError('INVALID_REQUEST', 'No paper would be sent', { reason: 'nothing-to-send', refused: p.estimate.refused.length });
  if (p.estimate.overCap) throw new AppError('AI_BUDGET_EXCEEDED', 'This run would go over the spending cap', { estimatedUsd: p.estimate.estimatedUsd, jobCapUsd: p.estimate.jobCapUsd, capUsd: p.estimate.capUsd, monthUsd: p.estimate.monthUsd });
  await assertTokenCap(s, p.estimate.approxInputTokens);
  if (!req.confirmed) throw new AppError('CONFLICT', 'The run needs the confirmation of the user', { reason: 'needs-confirmation', estimate: p.estimate });
  const runId = randomUUID();
  // Tracked: what stops every job (app quit, another library opened) stops the run too.
  const tracked = trackAbort();
  const run: Run = {
    status: { runId, state: 'running', deep, model: p.model, done: 0, failed: 0, total: p.docs.length, usd: 0 },
    libraryId: ctx.rt.libraryId,
    controller: tracked.controller,
    done: Promise.resolve(),
  };
  runs.set(runId, run);
  emit(s, run);
  run.done = loop(s, ctx, run, p.docs.map((d) => d.id))
    .catch((e: unknown) => {
      s.log.error('tagging run crashed', { error: e });
      finish(s, run, 'failed', { code: 'INTERNAL', message: 'The run stopped because of an internal error' });
    })
    .finally(tracked.release);
  return { runId };
}

export function cancelTagging(runId: string): boolean {
  const r = runs.get(runId);
  if (!r || r.status.state !== 'running') return false;
  r.controller.abort();
  return true;
}

/** Aborts every run (app quit or another library opened). */
export function abortAllTagging(): void {
  for (const r of runs.values()) r.controller.abort();
}

/** Resolves when every run has ended (tests). */
export async function whenTaggingIdle(): Promise<void> {
  await Promise.all([...runs.values()].map((r) => r.done));
}

function finish(s: MainServices, r: Run, state: TaggingProgress['state'], error?: { code: string; message: string }): void {
  r.status.state = state;
  delete r.status.currentDocId;
  if (error) r.status.error = error;
  emit(s, r);
  // Finished runs of this session are kept a little, for the progress view; the oldest go first.
  for (const [id, x] of runs) if (runs.size > 20 && x.status.state !== 'running') runs.delete(id);
}

async function loop(s: MainServices, first: AiCtx, run: Run, ids: string[]): Promise<void> {
  const deviceId = (await s.settings.get()).deviceId;
  let failures = 0;
  for (const id of ids) {
    if (run.controller.signal.aborted) return finish(s, run, 'cancelled');
    // The library may have changed: nothing is sent for the wrong one.
    const active = await s.runtime.require().catch(() => null);
    if (!active || active.libraryId !== run.libraryId) return finish(s, run, 'cancelled');
    const ctx: AiCtx = { ...first, rt: active, cfg: await active.store.readConfig() };
    const rec = await active.store.documents.get(id as DocumentId).catch(() => null);
    if (!rec || rec.missing || !aiVisible(rec.path, ctx.cfg)) {
      run.status.failed++;
      run.status.error = { code: rec ? 'FOLDER_NOT_AI_ENABLED' : 'NOT_FOUND', message: 'A paper can no longer be sent' };
      emit(s, run);
      continue;
    }
    run.status.currentDocId = rec.id;
    emit(s, run);
    try {
      await tagOne(s, ctx, run, rec, deviceId);
      run.status.done++;
      failures = 0;
      emit(s, run);
    } catch (e) {
      const err = AppError.from(e);
      if (run.controller.signal.aborted || err.code === 'CANCELLED') return finish(s, run, 'cancelled');
      if (err.code === 'AI_BUDGET_EXCEEDED' || err.code === 'AI_TOKEN_CAP_REACHED') return finish(s, run, 'failed', { code: err.code, message: err.message });
      run.status.failed++;
      run.status.error = { code: err.code, message: err.message.slice(0, 300) };
      emit(s, run);
      failures = err.code === 'AI_PROVIDER_ERROR' ? failures + 1 : 0;
      if (failures >= MAX_PROVIDER_FAILURES) return finish(s, run, 'failed', { code: 'AI_PROVIDER_ERROR', message: `Stopped after ${MAX_PROVIDER_FAILURES} failures in a row: ${err.message}`.slice(0, 300) });
    }
  }
  finish(s, run, 'done');
}

/** Labels, headings and the start of the text: what the candidate retrieval reads. */
const candidateText = (rec: DocumentRecord, text: string): string =>
  [rec.title ?? '', text.slice(0, CANDIDATE_TEXT_CHARS), ...text.split('\n').filter((l) => l.startsWith('## '))].join('\n');

async function tagOne(s: MainServices, ctx: AiCtx, run: Run, rec: DocumentRecord, deviceId: string): Promise<void> {
  const { rt, cfg } = ctx;
  const signal = run.controller.signal;
  const src = await paperText(s, ctx, rec, signal);
  const { docMeta, retrieveCandidates, vocabularyNodes } = await import('@rl/ai/analysis');
  const tax = await rt.store.readTaxonomy().catch(() => null);
  const live = (tax?.nodes ?? []).filter((n) => n.status !== 'deprecated');
  const allowed = vocabularyNodes(live.map((n) => ({ id: n.id, label: n.label, aliases: n.aliases, definition: n.definition, parents: n.parents, implies: n.implies, status: n.status, family: n.family, origin: n.origin })));
  const ctext = candidateText(rec, src.text);
  const cands = retrieveCandidates(ctext, allowed);
  const byId = new Map(allowed.map((n) => [n.id, n]));
  const latent = await latentOf(rt.store.dataDir, tax, cfg.language, ctext);
  const r: Runner = { s, ctx, provider: ctx.provider!, signal, confirmed: true, deviceId, addUsd: (u) => void (run.status.usd += u) };
  const { value, meta } = await callStructured(r, {
    purpose: run.status.deep ? 'job:tagging-deep' : 'job:tagging',
    model: run.status.model,
    reasoning: cfg.ai.tagging.reasoning,
    system: taggingSystem(),
    prompt: taggingPrompt({
      meta: docMeta(rec),
      text: src.text,
      candidates: cands.flatMap((c) => byId.get(c.id) ?? []),
      latent: latent?.offered ?? [],
    }),
    schema: taggingOutputSchema(),
    docIds: [rec.id],
    folders: [folderOf(rec.path)],
  });
  const clean = cleanTags(value.tags, src.text);
  const at = new Date().toISOString();
  const props = buildProposals(clean.tags, live, { model: run.status.model, at, present: rec.tags, fieldConcept: latent ? (l) => latent.lookup.byLabel(l) : undefined });
  if (signal.aborted) throw new AppError('CANCELLED', 'Cancelled');
  const active = await s.runtime.require().catch(() => null);
  if (!active || active.libraryId !== run.libraryId) throw new AppError('CANCELLED', 'The library changed');
  await writeTaggingProposals(s, ctx, rec.id, props, meta, { source: src.source, ...(src.url ? { url: src.url } : {}), model: run.status.model, promptVersion: TAGGING_PROMPT_VERSION, at }, deviceId);
}

/**
 * Writes the proposals of a run as PROPOSED, replacing the pending ones and the reviewed ones of an earlier run (a new run supersedes
 * them; the tags already accepted stay on the paper). The weights of AI tags accepted from an older score list without `tagMeta`
 * move into `tagMeta` first, so that no accepted weight is lost. Records `tagging` (source, model, prompt version).
 */
export async function writeTaggingProposals(s: MainServices, ctx: AiCtx, docId: string, p: ProposalSet, meta: AiMeta, info: TaggingInfo, deviceId: string): Promise<void> {
  const { rt } = ctx;
  const now = new Date().toISOString();
  const field = <T>(value: T) => ({ value, meta, review: { status: 'proposed' as const } });
  await rt.store.documents.update(docId as DocumentId, (cur) => {
    if (!cur) throw new AppError('NOT_FOUND', 'Unknown document');
    const ai = { ...cur.ai };
    let tagMeta = cur.tagMeta;
    const old = ai.suggestedTagScores;
    if (old && (old.review.status === 'accepted' || old.review.status === 'edited')) {
      const m: Record<string, TagMeta> = { ...cur.tagMeta };
      for (const sc of old.value) {
        if (m[sc.id] || !cur.tags.includes(sc.id) || (cur.tagOrigin?.[sc.id] !== 'ai' && cur.tagOrigin?.[sc.id] !== 'import')) continue;
        const { broader: _b, ...detail } = sc.meta ?? { model: old.meta.model.slice(0, 100), at: old.meta.date };
        m[sc.id] = { ...detail, relevance: Math.min(1, Math.max(0.2, sc.weight)) };
      }
      tagMeta = m;
    }
    delete ai.suggestedTags;
    delete ai.suggestedTagScores;
    delete ai.suggestedNewTags;
    if (p.tagIds.length > 0) {
      ai.suggestedTags = field(p.tagIds);
      ai.suggestedTagScores = field(p.scores);
    }
    if (p.newTags.length > 0) ai.suggestedNewTags = field(p.newTags);
    return { ...cur, ai, ...(tagMeta ? { tagMeta } : {}), tagging: info, updatedAt: now };
  });
  await rt.store
    .appendLog({ type: 'change', at: now, deviceId, actor: 'ai', target: { kind: 'document', id: docId }, action: 'ai.field.write', summary: `AI proposed ${p.tagIds.length + p.newTags.length} tags`, before: null, after: { fields: ['suggestedTags', 'suggestedNewTags'], status: 'proposed', model: meta.model, source: meta.source } })
    .catch((e: unknown) => s.log.warn('could not log an AI proposal', { error: e }));
  await rt.reindexDocuments([docId as DocumentId]).catch((e: unknown) => s.log.warn('index refresh after an AI proposal failed', { error: e }));
  s.emit('library:changed', { kind: 'documents', ids: [docId] });
}
