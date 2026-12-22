import { AppError, defaultLibraryConfig, type LibraryConfig } from '@rl/core';
import { emitEvent } from './mockRl';

type Handler = (payload: any) => unknown;

export interface FakeSend {
  at: string;
  provider: string;
  model: string;
  purpose: string;
  docIds: string[];
  folders: string[];
  approxInputTokens: number;
  approxOutputTokens?: number;
  estimatedCostUsd?: number;
  confirmed: boolean;
}

export interface FakeTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: string;
  model?: string;
  reasoning?: string;
  cards: unknown[];
  contextDocIds: string[];
  scope?: unknown;
  citations?: unknown[];
  usage?: { inputTokens: number; outputTokens: number; usd: number | null };
  error?: { code: string; message: string };
}

interface FakeConversation {
  id: string;
  title: string;
  mode?: 'chat' | 'search';
  updatedAt: string;
  turns: FakeTurn[];
}

export type StreamEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'card'; card: { id: string; name: string; status: 'running' | 'done' | 'failed'; summary: string; docIds: string[] } }
  | { type: 'usage'; usage: { inputTokens: number; outputTokens: number; usd: number | null } }
  | { type: 'citations'; citations: unknown[] }
  | { type: 'done' }
  | { type: 'error'; code: string; message: string };

/**
 * A small in-memory main process for the phase 4 channels: `ai:*`, `chat:*`, `commands:list`, the library config the AI
 * settings write, and `library:listFolders`. The answer to a chat send is scripted: `state.script` returns the events
 * to stream (default: two text deltas and `done`), delivered one per macrotask after `chat:send` has answered;
 * `state.manual` leaves them to the test (`emit`), and `state.earlyEvents` delivers them before the answer.
 */
export function memoryAi(init: { config?: Partial<LibraryConfig>; docs?: Array<{ docId: string; path: string }>; folders?: string[]; commands?: Array<{ id: string; label: string; prompt: string }> } = {}) {
  const state = {
    config: { ...defaultLibraryConfig({ name: 'Alpha', language: 'en' }), ...init.config } as LibraryConfig,
    docs: init.docs ?? ([] as Array<{ docId: string; path: string }>),
    folders: init.folders ?? ['alpha', 'beta'],
    commands: init.commands ?? [],
    available: true,
    auth: 'claude-code' as 'claude-code' | 'api-key' | 'none',
    reason: undefined as undefined | 'no-access' | 'offline' | 'cap-reached' | 'error',
    monthUsd: 0,
    /** Token monitor (D-442): tokens of the month and the cap; a send over the cap fails with AI_TOKEN_CAP_REACHED as main does. */
    monthTokens: 0,
    tokenCap: null as number | null,
    overCap: false,
    /** Ask for a confirmation on a send with documents (what `ai.confirmBeforeSend` does in main). */
    confirm: true,
    /** D-227: a conversation never confirmed asks at its first send even without documents (the agent may read the folders). */
    confirmNew: false,
    confirmedConversations: new Set<string>(),
    /** One answer at a time, as main enforces: a send while one is being written fails with CONFLICT turn-running. */
    oneTurn: false,
    activeTurn: null as string | null,
    log: [] as FakeSend[],
    conversations: new Map<string, FakeConversation>(),
    /** What the preview says of a set of sources: every document of the fake library, readable when its folder is enabled. */
    sources: (scope: { kind: string; folder?: string; docIds?: string[] }) => {
      const docs = (init.docs ?? [])
        .filter((d) => (scope.kind === 'folder' ? d.path.startsWith(`${scope.folder}/`) : scope.kind === 'docs' ? scope.docIds!.includes(d.docId) : true))
        .map((d) => ({ docId: d.docId, readable: enabled(d.path), ...(enabled(d.path) ? {} : { reason: 'folder-not-enabled' as const }) }));
      return { total: docs.length, readable: docs.filter((d) => d.readable).length, docs };
    },
    sends: [] as any[],
    previews: [] as any[],
    cancels: [] as string[],
    /** A one-off error for the next `chat:send`. */
    sendError: null as AppError | null,
    script: ((_req: any): StreamEvent[] => [{ type: 'text-delta', text: 'Hello ' }, { type: 'text-delta', text: 'world' }, { type: 'done' }]) as (req: any) => StreamEvent[],
    manual: false,
    earlyEvents: false,
    cancelEmits: true,
    secrets: new Set<string>(),
    /** What the Claude Code executable status reports (undefined: the field is absent) and what the file dialog would return. */
    claudeCode: { path: 'bin/claude', source: 'path' } as { path: string | null; source: 'settings' | 'path' | 'local-bin' | 'sdk' | 'none' } | undefined,
    dialogPath: 'bin/chosen-claude' as string | null,
    counter: 1,
  };

  const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const enabled = (path: string) => state.config.aiEnabledFolders.some((f) => dirOf(path) === f || dirOf(path).startsWith(`${f}/`));

  const tokenUsage = () => ({ month: '2026-11', monthTokens: state.monthTokens, tokenCap: state.tokenCap, pct: state.tokenCap === null ? null : Math.round((state.monthTokens / state.tokenCap) * 100), warnAtPct: 80 });
  const preview = (p: any) => {
    const agent = p.purpose === 'chat' || p.purpose === 'search';
    const allowed: string[] = [];
    const refused: Array<{ docId: string; reason: 'folder-not-enabled' | 'missing' | 'unknown' }> = [];
    const folders = new Set<string>();
    for (const id of p.docIds ?? []) {
      const d = state.docs.find((x) => x.docId === id);
      if (!d) refused.push({ docId: id, reason: 'unknown' });
      else if (!enabled(d.path)) refused.push({ docId: id, reason: 'folder-not-enabled' });
      else (allowed.push(id), folders.add(dirOf(d.path)));
    }
    return {
      model: p.model,
      allowed,
      refused,
      folders: [...new Set([...folders, ...(agent ? (p.scope?.kind === 'folder' ? [p.scope.folder] : state.config.aiEnabledFolders) : [])])],
      approxInputTokens: allowed.length * 1000 + Math.ceil((p.promptChars ?? 0) / 4),
      estimatedUsd: allowed.length * 0.002,
      needsConfirmation: state.confirm && (allowed.length > 0 || (state.confirmNew && agent && !p.confirmedConversation)),
      overCap: state.overCap,
      ...(p.scope && p.scope.kind !== 'library' ? { sources: state.sources(p.scope) } : {}),
    };
  };

  const record = (turnId: string, ev: StreamEvent) => {
    for (const c of state.conversations.values()) {
      const t = c.turns.find((x) => x.id === turnId);
      if (!t) continue;
      if (ev.type === 'text-delta') t.text += ev.text;
      else if (ev.type === 'card') t.cards.push(ev.card);
      else if (ev.type === 'usage') t.usage = ev.usage;
      else if (ev.type === 'citations') t.citations = ev.citations;
      else if (ev.type === 'error') t.error = { code: ev.code, message: ev.message };
    }
  };
  /** Delivers one event of a turn, as the main process would. */
  const emit = (conversationId: string, turnId: string, event: StreamEvent) => {
    record(turnId, event);
    if ((event.type === 'done' || event.type === 'error') && state.activeTurn === turnId) state.activeTurn = null;
    emitEvent('chat:event', { conversationId, turnId, event });
  };

  const handlers: Record<string, Handler> = {
    'library:getConfig': () => structuredClone(state.config),
    'library:setConfig': (p) => {
      const patch = p.patch ?? {};
      state.config = { ...state.config, ...patch, ai: { ...state.config.ai, ...(patch.ai ?? {}), usageCap: { ...state.config.ai.usageCap, ...(patch.ai?.usageCap ?? {}) } } };
      return structuredClone(state.config);
    },
    'library:listFolders': (p) => ({ folders: p.parent ? [] : state.folders.map((f) => ({ path: f, name: f, hasChildren: false })) }),
    'secrets:has': (p) => ({ exists: state.secrets.has(p.name) }),
    'secrets:set': (p) => (state.secrets.add(p.name), {}),
    'secrets:delete': (p) => (state.secrets.delete(p.name), {}),
    'commands:list': () => ({ items: state.commands }),
    'ai:status': () => ({
      provider: state.config.ai.provider,
      available: state.available,
      auth: state.auth,
      ...(state.reason ? { reason: state.reason } : {}),
      enabledFolders: state.config.aiEnabledFolders,
      monthUsd: state.monthUsd,
      capUsd: state.config.ai.usageCap.monthlyUsd,
      ...(state.claudeCode ? { claudeCode: state.claudeCode } : {}),
    }),
    'ai:chooseExecutable': () => {
      if (state.dialogPath !== null) state.claudeCode = { path: state.dialogPath, source: 'settings' };
      return { path: state.dialogPath };
    },
    'ai:clearExecutable': () => {
      state.claudeCode = { path: 'bin/claude', source: 'path' };
      return { ok: true };
    },
    'ai:sourceCounts': (p) => ({ counts: p.scopes.map((s: any) => state.sources(s)).map((s: any) => ({ total: s.total, readable: s.readable })) }),
    'links:titles': (p) => ({ docs: Object.fromEntries(p.docIds.map((id: string) => [id, `Title of ${id.slice(0, 4)}`])), projects: {} }),
    'ai:preview': (p) => {
      state.previews.push(p);
      return preview(p);
    },
    'ai:tokenUsage': () => tokenUsage(),
    'ai:setTokenCap': (p) => {
      state.tokenCap = p.monthlyTokens;
      const u = tokenUsage();
      emitEvent('ai:usageChanged', { ...u, crossedWarn: false });
      return u;
    },
    'ai:usage': () => ({ month: '2026-11', usd: state.monthUsd, inputTokens: 0, outputTokens: 0, sends: state.log.length, byModel: [] }),
    'ai:log': (p) => ({ items: state.log.filter((s) => !p.before || s.at < p.before).slice(0, p.limit ?? 100) }),
    'chat:send': (p) => {
      state.sends.push(p);
      if (state.sendError) {
        const e = state.sendError;
        state.sendError = null;
        throw e;
      }
      if (p.mode === 'search' && p.conversationId) throw new AppError('INVALID_REQUEST', 'search starts a new conversation');
      if (!state.available) throw new AppError('AI_PROVIDER_ERROR', 'no access', { reason: state.reason ?? 'no-access' });
      if (state.overCap) throw new AppError('AI_BUDGET_EXCEEDED', 'cap');
      if (state.tokenCap !== null && state.monthTokens >= state.tokenCap) throw new AppError('AI_TOKEN_CAP_REACHED', 'token cap', { monthTokens: state.monthTokens, tokenCap: state.tokenCap, estimatedTokens: 0 });
      if (state.oneTurn && state.activeTurn) throw new AppError('CONFLICT', 'Another answer is still being written', { reason: 'turn-running' });
      const wasConfirmed = Boolean(p.conversationId && state.confirmedConversations.has(p.conversationId));
      const pv = preview({ purpose: p.mode === 'search' ? 'search' : 'chat', model: p.model, docIds: p.contextDocIds ?? [], promptChars: String(p.text).length, confirmedConversation: wasConfirmed, scope: p.scope });
      if (pv.needsConfirmation && !p.confirmed) throw new AppError('CONFLICT', 'confirmation needed', { reason: 'needs-confirmation', preview: pv });
      const n = state.counter++;
      const conversationId = p.conversationId ?? `conv-${n}`;
      if (p.confirmed) state.confirmedConversations.add(conversationId);
      const turnId = `turn-${n}`;
      const at = new Date(Date.UTC(2026, 10, 16, 10, n)).toISOString();
      const conv: FakeConversation = state.conversations.get(conversationId) ?? { id: conversationId, title: p.mode === 'search' ? `Search: ${String(p.text).slice(0, 53)}` : String(p.text).slice(0, 60), mode: p.mode === 'search' ? 'search' : 'chat', updatedAt: at, turns: [] };
      conv.turns.push({ id: `user-${n}`, role: 'user', text: p.text, at, cards: [], contextDocIds: p.contextDocIds ?? [], ...(p.scope ? { scope: p.scope } : {}) });
      conv.turns.push({ id: turnId, role: 'assistant', text: '', at, model: p.model, reasoning: p.reasoning, cards: [], contextDocIds: [] });
      conv.updatedAt = at;
      state.conversations.set(conversationId, conv);
      state.log.unshift({
        at,
        provider: state.config.ai.provider,
        model: p.model,
        purpose: 'chat',
        docIds: p.contextDocIds ?? [],
        folders: [],
        approxInputTokens: 100,
        confirmed: Boolean(p.confirmed),
      });
      if (state.oneTurn) state.activeTurn = turnId;
      const events = state.script(p);
      if (!state.manual) {
        if (state.earlyEvents) for (const ev of events) emit(conversationId, turnId, ev);
        else
          events.forEach((ev, i) => setTimeout(() => emit(conversationId, turnId, ev), i));
      }
      return { conversationId, turnId };
    },
    'chat:cancel': (p) => {
      state.cancels.push(p.turnId);
      if (state.cancelEmits) {
        const conv = [...state.conversations.values()].find((c) => c.turns.some((t) => t.id === p.turnId));
        if (conv) setTimeout(() => emit(conv.id, p.turnId, { type: 'error', code: 'CANCELLED', message: 'cancelled' }), 0);
      }
      return { cancelled: true };
    },
    'chat:list': () => ({
      items: [...state.conversations.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((c) => ({ id: c.id, title: c.title, mode: c.mode ?? 'chat', updatedAt: c.updatedAt, turns: c.turns.length, scope: c.turns.filter((x) => x.role === 'user').at(-1)?.scope })),
    }),
    'chat:get': (p) => {
      const c = state.conversations.get(p.conversationId);
      if (!c) throw new AppError('NOT_FOUND', 'conversation');
      // Main writes the answer only when the turn ends: a turn still running has only its question in the file.
      return { id: c.id, title: c.title, turns: structuredClone(c.turns.filter((t) => t.id !== state.activeTurn)) };
    },
    'chat:delete': (p) => ({ deleted: state.conversations.delete(p.conversationId) }),
  };
  return { state, handlers, emit };
}
