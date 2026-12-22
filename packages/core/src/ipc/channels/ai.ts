import { z } from 'zod';
import { documentIdSchema, isoDateSchema, itemIdSchema, relativePathSchema } from '../../common.js';
import { AI_LIMITS } from '../../limits.js';
import { aiAuthModeSchema, aiProviderIdSchema } from '../../settings.js';
import { defineChannels, defineEvents } from '../registry.js';
import { chatScopeSchema } from './chat.js';

/** How the provider reaches Claude: the user's Claude Code login, an API key in the OS secure store, or nothing. */
export const aiAuthSchema = z.enum(['claude-code', 'api-key', 'none']);

/** Tokens of this calendar month (input + output, every library) against the monthly token cap of the app (D-442). */
export const aiTokenUsageSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  monthTokens: z.number().int().nonnegative(),
  /** Null: no cap. */
  tokenCap: z.number().int().positive().nullable(),
  /** Whole percent of the cap used (may exceed 100); null without a cap. */
  pct: z.number().int().nonnegative().nullable(),
  warnAtPct: z.number().int().min(1).max(99),
});
export type AiTokenUsage = z.infer<typeof aiTokenUsageSchema>;

export const aiStatusSchema = z.object({
  provider: aiProviderIdSchema,
  /** The provider can be used now (access configured and reachable). */
  available: z.boolean(),
  auth: aiAuthSchema,
  /** Why it is not available, for a clear message; absent when available. */
  reason: z.enum(['no-access', 'offline', 'cap-reached', 'error']).optional(),
  /**
   * Folders whose documents may be sent (library config); empty means nothing can be sent. A folder enables its
   * sub-folders; '' enables the whole library; '.' enables only the files directly in the root of the library.
   */
  enabledFolders: z.array(relativePathSchema),
  /** Spent this calendar month (from the local AI-send log) and the monthly cap of the library (null: none). */
  monthUsd: z.number().nonnegative(),
  capUsd: z.number().positive().nullable(),
  /**
   * The Claude Code executable the Agent SDK provider runs (absent for other providers): where it was found
   * ('settings': chosen by the user; 'path': on PATH; 'local-bin': the user's local bin folder; 'sdk': the copy bundled
   * with the SDK; 'none': not found) and its absolute path. A path of this machine: shown, never synced.
   */
  claudeCode: z
    .object({ path: z.string().nullable(), source: z.enum(['settings', 'path', 'local-bin', 'sdk', 'none']) })
    .optional(),
});

/**
 * The Claude account as the Account card needs it (§10.3). `account` comes only from `claude auth status` (never from a
 * credentials file) and the raw output of that command is never logged or returned. `loggedIn` null: not determinable.
 */
export const aiAccountSchema = z.object({
  authMode: aiAuthModeSchema,
  /** What the child process would use now. */
  effective: aiAuthSchema,
  apiKey: z.object({ stored: z.boolean(), envVar: z.boolean() }),
  claudeCode: z.object({
    path: z.string().nullable(),
    source: z.enum(['settings', 'path', 'local-bin', 'sdk', 'none']),
    version: z.string().max(64).nullable(),
    loggedIn: z.boolean().nullable(),
    account: z.object({ email: z.string().max(320).optional(), organization: z.string().max(200).optional(), plan: z.string().max(100).optional() }).nullable(),
    /** The installed CLI has `auth status|login|logout`; when false the card falls back to the instructions. */
    supportsAuthCommands: z.boolean(),
  }),
});
export type AiAccount = z.infer<typeof aiAccountSchema>;

/** What a send would include, before it happens (plan §5, privacy): shown to the user, who confirms. */
export const aiPreviewSchema = z.object({
  model: z.string(),
  /** Documents whose content may go (in enabled folders, present). */
  allowed: z.array(documentIdSchema),
  /** Documents that will NOT go, and why. */
  refused: z.array(z.object({ docId: documentIdSchema, reason: z.enum(['folder-not-enabled', 'missing', 'unknown']) })),
  /** Folders the allowed documents are in. */
  folders: z.array(relativePathSchema),
  approxInputTokens: z.number().int().nonnegative(),
  /** Null when the model has no price hint. */
  estimatedUsd: z.number().nonnegative().nullable(),
  /** The library asks for a confirmation before this send (`ai.confirmBeforeSend`, or a bulk job above `usageCap.confirmBatchAboveUsd`). */
  needsConfirmation: z.boolean(),
  /** The send would go over the monthly cap: it will be refused. */
  overCap: z.boolean(),
  /**
   * With limited sources (D-672): the documents of the sources that are not missing, and which of them the AI may read.
   * `docs` is capped at AI_LIMITS.scopeDocs; `total` and `readable` count them all.
   */
  sources: z
    .object({
      total: z.number().int().nonnegative(),
      readable: z.number().int().nonnegative(),
      docs: z.array(z.object({ docId: documentIdSchema, readable: z.boolean(), reason: z.enum(['folder-not-enabled']).optional() })).max(AI_LIMITS.scopeDocs),
    })
    .optional(),
});

export const aiSendViewSchema = z.object({
  at: isoDateSchema,
  provider: aiProviderIdSchema,
  model: z.string(),
  purpose: z.string(),
  docIds: z.array(documentIdSchema),
  folders: z.array(relativePathSchema),
  approxInputTokens: z.number().int().nonnegative(),
  approxOutputTokens: z.number().int().nonnegative().optional(),
  estimatedCostUsd: z.number().nonnegative().optional(),
  confirmed: z.boolean(),
});

export const aiChannels = defineChannels('ai', {
  /** State of the AI for the active library. Never returns a credential. */
  status: { request: z.object({}), response: aiStatusSchema },
  /**
   * What a send would include: `purpose` names the use ('chat', or a command id), `docIds` the documents whose content
   * would go, `promptChars` the size of the rest. Only documents in `aiEnabledFolders` are allowed (D-202).
   */
  preview: {
    request: z.object({
      purpose: z.string().min(1).max(100),
      model: z.string().min(1).max(100),
      docIds: z.array(documentIdSchema).max(AI_LIMITS.jobDocs).default([]),
      promptChars: z.number().int().nonnegative().max(10_000_000).default(0),
      /** Chat only: the sources of the turn (D-661); `folders` then lists only theirs. */
      scope: chatScopeSchema.optional(),
    }),
    response: aiPreviewSchema,
  },
  /** How many documents each set of sources has, and how many of them the AI may read (D-672), in the order asked. */
  sourceCounts: {
    request: z.object({ scopes: z.array(chatScopeSchema).max(2000) }),
    response: z.object({ counts: z.array(z.object({ total: z.number().int().nonnegative(), readable: z.number().int().nonnegative() })) }),
  },
  /** Spending of the active library in a month (`YYYY-MM`, default: this month), from the local AI-send log. */
  usage: {
    request: z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }),
    response: z.object({
      month: z.string(),
      usd: z.number().nonnegative(),
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      sends: z.number().int().nonnegative(),
      byModel: z.array(z.object({ model: z.string(), usd: z.number().nonnegative(), sends: z.number().int().nonnegative() })),
    }),
  },
  /** The AI-send log of the active library, newest first (what went, to which model, when): consultable by the user. */
  log: {
    request: z.object({ limit: z.number().int().min(1).max(500).default(100), before: isoDateSchema.optional() }),
    response: z.object({ items: z.array(aiSendViewSchema) }),
  },
  /**
   * Lets the user choose the Claude Code executable with a file dialog shown by main (the renderer never passes a
   * path: it cannot make main run a program of its choice). Saved in the app settings of this machine
   * (`ai.claudeCodePath`). Null when the dialog was cancelled; INVALID_REQUEST when the file is not a regular file.
   */
  chooseExecutable: { request: z.object({}), response: z.object({ path: z.string().nullable() }) },
  /** The account card (§10.3). Runs `claude auth status` (fixed arguments, 10 s) at most; never returns a credential. */
  account: { request: z.object({}), response: aiAccountSchema },
  /** Sets which credentials are used (`settings.ai.authMode`); answers with the new account state. */
  setAuthMode: { request: z.object({ mode: aiAuthModeSchema }), response: aiAccountSchema },
  /**
   * Opens a visible console with `claude auth login --claudeai` (D-431); no argument comes from the renderer. Where
   * the CLI has no `auth` commands: the plain executable and the instruction to type /login.
   */
  login: { request: z.object({}), response: z.object({ started: z.literal(true) }) },
  /** Manual re-check after the login ("I'm done, check"): runs `auth status` again. */
  loginDone: { request: z.object({}), response: aiAccountSchema },
  /** `claude auth logout` without interaction (20 s), then the status again. */
  logout: { request: z.object({}), response: aiAccountSchema },
  /** Minimal request to Haiku, logged as `connection-test` (§10.2 point 6). Failures are an `ok: false` result, not an error. */
  test: { request: z.object({}), response: z.object({ ok: z.boolean(), ms: z.number().nonnegative(), model: z.string(), usd: z.number().nonnegative().nullable(), error: z.object({ code: z.string() }).optional() }) },
  /**
   * Spending of the known libraries this month, on click only (§10.4, D-330). Unreachable libraries are skipped and
   * reported (`reachable: false`, `usd: null`).
   */
  usageAll: {
    request: z.object({}),
    response: z.object({
      totalUsd: z.number().nonnegative(),
      sends: z.number().int().nonnegative(),
      libraries: z.array(z.object({ libraryId: itemIdSchema, usd: z.number().nonnegative().nullable(), reachable: z.boolean() })),
    }),
  },
  /** The token monitor (D-442): counted once per month over every library, then kept up to date on each send. */
  tokenUsage: { request: z.object({}), response: aiTokenUsageSchema },
  /** Sets the monthly token cap (null: none); the event `ai:usageChanged` follows. */
  setTokenCap: { request: z.object({ monthlyTokens: z.number().int().positive().max(1e12).nullable() }), response: aiTokenUsageSchema },
  /** Forgets the chosen executable: back to automatic discovery. */
  clearExecutable: { request: z.object({}), response: z.object({ ok: z.literal(true) }) },
});

export const aiEvents = defineEvents('ai', {
  /** The account state changed: after `setAuthMode`, `logout`, or a change seen by the login watcher (§10.3). */
  accountChanged: aiAccountSchema,
  /** Tokens of the month or the cap changed; `crossedWarn`: this send passed `warnAtPct` (the warning is shown once). */
  usageChanged: aiTokenUsageSchema.extend({ crossedWarn: z.boolean() }),
});
