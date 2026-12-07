import { z } from 'zod';
import { isoDateSchema, itemIdSchema, languageSchema, relativePathSchema, schemaVersionSchema } from './common.js';
import { AppError } from './errors.js';
import { endsWithSpaceOrDot, isReservedWindowsName } from './fs-names.js';
import { migrateShortcutOverrides, shortcutOverridesSchema } from './shortcuts.js';

/* ------------------------------------------------------------------ */
/* Shared AI configuration vocabulary                                  */
/* ------------------------------------------------------------------ */

export const aiProviderIdSchema = z.enum(['claude-agent-sdk', 'anthropic-api', 'gemini', 'mock']);
export type AiProviderId = z.infer<typeof aiProviderIdSchema>;

export const reasoningLevelSchema = z.enum(['low', 'medium', 'high']);
export type ReasoningLevel = z.infer<typeof reasoningLevelSchema>;

export const modelConfigSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  /** Optional price hints (USD per million tokens) used only for cost estimates. */
  inputPerMTok: z.number().nonnegative().optional(),
  outputPerMTok: z.number().nonnegative().optional(),
});
export type ModelConfig = z.infer<typeof modelConfigSchema>;

/**
 * Haiku for tags, descriptions and bulk commands, Sonnet for complex questions, Opus as the strongest option (plan §5).
 * Prices are hints for the estimates only (USD per million tokens, first-party API, 2026-11).
 */
export const DEFAULT_MODELS: ModelConfig[] = [
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', inputPerMTok: 0.1, outputPerMTok: 0.5 },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', inputPerMTok: 2, outputPerMTok: 10 },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', inputPerMTok: 4, outputPerMTok: 20 },
];

/* ------------------------------------------------------------------ */
/* Per-machine app settings (never synced, may contain absolute paths) */
/* ------------------------------------------------------------------ */

// Field validators are shared by the full schemas (with defaults) and the patch schemas (without
// any default): a patch must never re-apply a default to a field it does not mention. In zod 4
// `.partial()` keeps inner `.default()`s, which is why patches are declared explicitly.
const userFields = {
  /** Display name of the user. */
  name: z.string().trim(),
  /** Variants under which the user appears among authors (to recognise own papers). */
  authorVariants: z.array(z.string().trim().min(1)),
  email: z.union([z.literal(''), z.email()]),
  orcid: z.union([z.literal(''), z.string().regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/, 'invalid ORCID')]),
  /** OpenAlex author id, e.g. "A1234567890". */
  openAlexId: z.union([z.literal(''), z.string().regex(/^A\d+$/, 'invalid OpenAlex author id')]),
};

export const userProfileSchema = z.object({
  name: userFields.name.default(''),
  authorVariants: userFields.authorVariants.default([]),
  email: userFields.email.default(''),
  orcid: userFields.orcid.default(''),
  openAlexId: userFields.openAlexId.default(''),
});
export type UserProfile = z.infer<typeof userProfileSchema>;

export const userProfilePatchSchema = z.object({
  name: userFields.name.optional(),
  authorVariants: userFields.authorVariants.optional(),
  email: userFields.email.optional(),
  orcid: userFields.orcid.optional(),
  openAlexId: userFields.openAlexId.optional(),
});

export const DEFAULT_DATA_DIR_NAME = '.lab';

/**
 * Folder name only: no separators, no traversal, no reserved chars, no Windows device names
 * and no trailing space or dot (Windows strips them, so the folder would not be where we think).
 */
export const dataDirNameSchema = z
  .string()
  .min(1)
  .max(64)
  // eslint-disable-next-line no-control-regex
  .regex(/^[^\\/:*?"<>|\u0000-\u001f]+$/, 'invalid folder name')
  .refine((n) => n !== '.' && n !== '..', 'invalid folder name')
  .refine((n) => !isReservedWindowsName(n) && !endsWithSpaceOrDot(n), 'invalid folder name');

export const libraryProfileSchema = z.object({
  id: itemIdSchema,
  name: z.string().trim().min(1).max(120),
  /** Absolute root of the library on THIS machine. Lives only in app settings, never in library.json. */
  rootPath: z.string().min(1),
  dataDirName: dataDirNameSchema.default(DEFAULT_DATA_DIR_NAME),
  createdAt: isoDateSchema,
});
export type LibraryProfile = z.infer<typeof libraryProfileSchema>;

export const themeSchema = z.enum(['system', 'light', 'dark']);
export type Theme = z.infer<typeof themeSchema>;

/** Automatic backup cadence (phase 8): checked once at start-up, no background timer. */
export const backupAutoSchema = z.enum(['off', 'daily', 'weekly', 'monthly']);
export type BackupAuto = z.infer<typeof backupAutoSchema>;

/** Which credentials the Claude provider may use (§10.3): `auto` as before (API key first), or one of the two only. */
export const aiAuthModeSchema = z.enum(['auto', 'claude-code', 'api-key']);
export type AiAuthMode = z.infer<typeof aiAuthModeSchema>;

export const appSettingsSchema = z.object({
  schemaVersion: schemaVersionSchema,
  /** Random id of this installation; used to name per-device log files. */
  deviceId: z.string().min(8).default(() => crypto.randomUUID()),
  uiLanguage: languageSchema.default('it'),
  user: userProfileSchema.prefault({}),
  libraries: z.array(libraryProfileSchema).default([]),
  activeLibraryId: itemIdSchema.nullable().default(null),
  /** True once the guided first run has been completed or skipped. */
  firstRunDone: z.boolean().default(false),
  /**
   * Online sources (phase 5). `openAlexEmail`: send the profile's email with OpenAlex requests (its "polite pool",
   * faster and more reliable). Off by default: the email leaves the machine only if the user turns this on.
   */
  network: z.object({ openAlexEmail: z.boolean().default(false) }).prefault({}),
  /** AI settings of THIS machine (never synced). */
  ai: z
    .object({
      /**
       * Claude Code executable chosen by the user (absolute path). Set only through `ai:chooseExecutable` (a dialog in
       * main), never through `settings:set`: the renderer cannot name a program for main to run. Null: found
       * automatically (PATH, the user's local bin folder, then the copy bundled with the Agent SDK).
       */
      claudeCodePath: z.string().min(1).max(1024).nullable().default(null),
      /** Changed only through `ai:setAuthMode` (never `settings:set`): it decides which secret the child process gets. */
      authMode: aiAuthModeSchema.default('auto'),
      /**
       * Monthly cap in tokens (input + output, every library, calendar month, D-442): protects the one Claude account.
       * Null: no cap. Changed only through `ai:setTokenCap` (never `settings:set`). `warnAtPct`: the non-blocking warning.
       */
      tokenCap: z.object({ monthlyTokens: z.number().int().positive().max(1e12).nullable().default(null), warnAtPct: z.number().int().min(1).max(99).default(80) }).prefault({}),
    })
    .prefault({}),
  /** Look of the window (phase 8); 'system' follows the OS. */
  appearance: z.object({ theme: themeSchema.default('system') }).prefault({}),
  /** Overrides of the keyboard shortcuts (see shortcuts.ts); empty: all defaults. */
  shortcuts: z.preprocess(migrateShortcutOverrides, shortcutOverridesSchema).default([]),
  /** State of the usage guide (phase 8): the welcome card was shown, and the tips the user closed for good. */
  guide: z.object({ welcomeSeen: z.boolean().default(false), dismissedTips: z.array(z.string().max(64)).max(100).default([]) }).prefault({}),
  /**
   * Backups (phase 8). Set only through backup:* (the destination comes from a dialog in main), never through
   * settings:set. destination is an absolute folder of THIS machine, outside every library root.
   */
  backup: z
    .object({
      destination: z.string().min(1).max(1024).nullable().default(null),
      auto: backupAutoSchema.default('off'),
      /** Automatic backups kept per library (older ones are removed; manual ones are never removed). */
      keep: z.number().int().min(1).max(50).default(5),
    })
    .prefault({}),
});
export type AppSettings = z.infer<typeof appSettingsSchema>;

/**
 * Patchable subset exposed through IPC (`settings:set`). Libraries are managed via `library:*`
 * channels. Only the fields present are applied (see `applyPatch`).
 */
export const appSettingsPatchSchema = z.object({
  uiLanguage: languageSchema.optional(),
  user: userProfilePatchSchema.optional(),
  firstRunDone: z.boolean().optional(),
  network: z.object({ openAlexEmail: z.boolean().optional() }).optional(),
  appearance: z.object({ theme: themeSchema.optional() }).optional(),
  shortcuts: shortcutOverridesSchema.optional(),
  guide: z.object({ welcomeSeen: z.boolean().optional(), dismissedTips: z.array(z.string().max(64)).max(100).optional() }).optional(),
});
export type AppSettingsPatch = z.infer<typeof appSettingsPatchSchema>;

/**
 * Settings of a first run. `locale` is what the system reports (`app.getLocale()`, e.g. `it-IT`): Italian when it starts
 * with `it`, English otherwise (D-357); without it the default stays Italian, as the schema says.
 */
export function defaultAppSettings(opts: { locale?: string } = {}): AppSettings {
  const s = appSettingsSchema.parse({});
  if (opts.locale !== undefined) s.uiLanguage = /^it(?![a-z])/i.test(opts.locale.trim()) ? 'it' : 'en';
  return s;
}

/* ------------------------------------------------------------------ */
/* Per-library config: <dataDir>/library.json (synced; no secrets, no  */
/* absolute paths)                                                     */
/* ------------------------------------------------------------------ */

const usageCapFields = {
  /** Monthly spending cap in USD; null means "no cap" (the confirmation flow still applies). */
  monthlyUsd: z.number().positive().nullable(),
  /** Ask before every batch job, showing an estimate. */
  confirmBatchAboveUsd: z.number().nonnegative(),
};
export const usageCapSchema = z.object({
  monthlyUsd: usageCapFields.monthlyUsd.default(null),
  confirmBatchAboveUsd: usageCapFields.confirmBatchAboveUsd.default(0.5),
});
export const usageCapPatchSchema = z.object({
  monthlyUsd: usageCapFields.monthlyUsd.optional(),
  confirmBatchAboveUsd: usageCapFields.confirmBatchAboveUsd.optional(),
});

const aiFields = {
  provider: aiProviderIdSchema,
  models: z.array(modelConfigSchema).min(1),
  defaultModel: z.string().min(1),
  defaultReasoning: reasoningLevelSchema,
  /** When true (default), every send to the AI needs an explicit confirmation with preview. */
  confirmBeforeSend: z.boolean(),
  /** Estimated tokens above which a send shows the cost dialog (D-416); below it the estimate is in the button. */
  costThresholdTokens: z.number().int().min(100).max(10_000_000),
  /** Tokens per day (this device's local day, active library) above which the dialog offers less; null: no cap. */
  dailyTokenCap: z.number().int().positive().max(1e12).nullable(),
};
/**
 * Tagging v2 (D-579): Sonnet by default, Opus only for one paper on request ("deepen"), never Haiku. An absent `model` is the
 * Sonnet entry of `ai.models`, an absent `deepModel` the Opus one (`taggingModel`). `jobCapUsd`: a run whose estimate is above it
 * is refused before anything is sent.
 */
const taggingFields = {
  model: z.string().min(1).max(100),
  deepModel: z.string().min(1).max(100),
  reasoning: reasoningLevelSchema,
  jobCapUsd: z.number().positive().max(10_000),
};
export const taggingConfigSchema = z.object({
  model: taggingFields.model.optional(),
  deepModel: taggingFields.deepModel.optional(),
  reasoning: taggingFields.reasoning.default('medium'),
  jobCapUsd: taggingFields.jobCapUsd.default(2),
});
export type TaggingConfig = z.infer<typeof taggingConfigSchema>;
export const taggingConfigPatchSchema = z.object({
  model: taggingFields.model.optional(),
  deepModel: taggingFields.deepModel.optional(),
  reasoning: taggingFields.reasoning.optional(),
  jobCapUsd: taggingFields.jobCapUsd.optional(),
});

/** True for a model id that must never produce tags (D-579). */
export const isHaikuModel = (model: string): boolean => /haiku/i.test(model);

/** Refuses a Haiku model for anything that produces tags (tagging v2 and the `tags` field of the suggest job). */
export function assertNotHaiku(model: string): void {
  if (isHaikuModel(model)) throw new AppError('INVALID_REQUEST', 'Haiku is not used to produce tags: choose Sonnet or Opus', { reason: 'haiku-not-for-tags', model });
}

/**
 * The model of a tagging run: `default` = `ai.tagging.model` or the Sonnet entry of `ai.models`; `deep` = `ai.tagging.deepModel` or the
 * Opus entry. Falls back to the other tier, then to any configured non-Haiku model; never Haiku (INVALID_REQUEST when none is left).
 */
export function taggingModel(cfg: { ai: { models: ReadonlyArray<{ id: string }>; tagging?: Partial<TaggingConfig> | undefined } }, kind: 'default' | 'deep'): string {
  const ids = cfg.ai.models.map((m) => m.id);
  const by = (re: RegExp) => ids.find((id) => re.test(id));
  const explicit = kind === 'deep' ? cfg.ai.tagging?.deepModel : cfg.ai.tagging?.model;
  const sonnet = by(/sonnet/i);
  const opus = by(/opus/i);
  const pick = explicit ?? (kind === 'deep' ? (opus ?? sonnet) : (sonnet ?? opus)) ?? ids.find((id) => !isHaikuModel(id));
  if (pick === undefined) throw new AppError('INVALID_REQUEST', 'No model for tagging: add Sonnet or Opus to the models', { reason: 'no-tagging-model' });
  assertNotHaiku(pick);
  return pick;
}

export const libraryAiConfigSchema = z.object({
  provider: aiFields.provider.default('claude-agent-sdk'),
  models: aiFields.models.default(() => structuredClone(DEFAULT_MODELS)),
  defaultModel: aiFields.defaultModel.default('claude-haiku-5-5'),
  defaultReasoning: aiFields.defaultReasoning.default('low'),
  usageCap: usageCapSchema.prefault({}),
  confirmBeforeSend: aiFields.confirmBeforeSend.default(true),
  costThresholdTokens: aiFields.costThresholdTokens.default(5000),
  dailyTokenCap: aiFields.dailyTokenCap.default(null),
  tagging: taggingConfigSchema.prefault({}),
});
export const libraryAiPatchSchema = z.object({
  provider: aiFields.provider.optional(),
  models: aiFields.models.optional(),
  defaultModel: aiFields.defaultModel.optional(),
  defaultReasoning: aiFields.defaultReasoning.optional(),
  usageCap: usageCapPatchSchema.optional(),
  confirmBeforeSend: aiFields.confirmBeforeSend.optional(),
  costThresholdTokens: aiFields.costThresholdTokens.optional(),
  dailyTokenCap: aiFields.dailyTokenCap.optional(),
  tagging: taggingConfigPatchSchema.optional(),
});

export const exportPresetSchema = z.object({
  id: itemIdSchema,
  name: z.string().min(1),
  includeCited: z.boolean().default(false),
  citedDepth: z.number().int().min(0).max(3).default(1),
  sources: z.enum(['none', 'paths', 'copies']).default('none'),
  includeNotes: z.boolean().default(true),
  includeAnnotations: z.boolean().default(true),
});
export type ExportPreset = z.infer<typeof exportPresetSchema>;

const scanFields = {
  extensions: z.array(z.string()),
  /** Extensions indexed by file name only (no text extraction). */
  nameOnlyExtensions: z.array(z.string()),
  /** Days after which records of deleted files are pruned. */
  pruneDeletedDays: z.number().int().nonnegative(),
};
export const scanConfigSchema = z.object({
  // Text-bearing research formats the extractor understands; code and data files are opt-in (D-055).
  extensions: scanFields.extensions.default(['pdf', 'md', 'txt', 'tex', 'rst', 'docx', 'pptx', 'ipynb']),
  nameOnlyExtensions: scanFields.nameOnlyExtensions.default([]),
  pruneDeletedDays: scanFields.pruneDeletedDays.default(30),
});
export const scanConfigPatchSchema = z.object({
  extensions: scanFields.extensions.optional(),
  nameOnlyExtensions: scanFields.nameOnlyExtensions.optional(),
  pruneDeletedDays: scanFields.pruneDeletedDays.optional(),
});

/**
 * Highlights and underlines written INTO the original PDFs (§8.3.9, D-316). Synced with the library: every computer behaves
 * the same. A PDF is written only with `writeToPdf` on AND a `writeToPdfConfirmedAt` (D-348); the confirmation is set by the
 * wizard or by the consent banner (`annotations:confirmPdfWrite`), never by `library:setConfig`. `author` and `backupLocation`
 * have provisional defaults (D-327, D-328).
 */
export const annotationsConfigSchema = z.object({
  writeToPdf: z.boolean().default(true),
  writeToPdfConfirmedAt: isoDateSchema.nullable().default(null),
  author: z.enum(['profile', 'none']).default('none'),
  backupLocation: z.enum(['data', 'local']).default('data'),
  /** What each of the five colours means to the user (D-427, feature 36): '' = no meaning. Order of `ANNOTATION_COLORS`. */
  colorMeanings: z.array(z.string().trim().max(60)).length(5).default(['', '', '', '', '']),
});
export type AnnotationsConfig = z.infer<typeof annotationsConfigSchema>;

export const citeKeySchemaSchema = z.enum(['author-year', 'author-year-title']);
export type CiteKeySchema = z.infer<typeof citeKeySchemaSchema>;

const mcpFields = { enabled: z.boolean(), writeEnabled: z.boolean() };

/**
 * What links papers in the Map's evidence (D-583): `tags` = the paper network v3 replaces the textual similarity between tagged
 * papers, `text` = the textual similarity only, `auto` = `tags` when at least 70 % of the papers in view have 3 tags or more.
 */
export const paperNetworkSchema = z.enum(['auto', 'tags', 'text']);
export type PaperNetworkMode = z.infer<typeof paperNetworkSchema>;

export const libraryConfigSchema = z
  .object({
    schemaVersion: schemaVersionSchema,
    name: z.string().trim().min(1).max(120).default('Library'),
    language: languageSchema.default('it'),
    /** Folders (relative to root) that are neither scanned nor indexed. */
    excludedFolders: z.array(relativePathSchema).default([]),
    /** Folders whose documents may be sent to the AI. Default: none. */
    aiEnabledFolders: z.array(relativePathSchema).default([]),
    ai: libraryAiConfigSchema.prefault({}),
    scan: scanConfigSchema.prefault({}),
    annotations: annotationsConfigSchema.prefault({}),
    exportPresets: z.array(exportPresetSchema).default([]),
    /** How a new citation key is built (Z2). Keys a document already has (assigned or imported) are never changed. */
    citeKeySchema: citeKeySchemaSchema.default('author-year'),
    mcp: z
      .object({
        enabled: mcpFields.enabled.default(false),
        writeEnabled: mcpFields.writeEnabled.default(false),
      })
      .prefault({}),
    graph: z.object({ paperNetwork: paperNetworkSchema.default('auto') }).prefault({}),
  })
  .refine((c) => c.ai.models.some((m) => m.id === c.ai.defaultModel), {
    message: 'defaultModel must be one of ai.models',
    path: ['ai', 'defaultModel'],
  });
export type LibraryConfig = z.infer<typeof libraryConfigSchema>;

export function defaultLibraryConfig(overrides: { name?: string; language?: 'it' | 'en' } = {}): LibraryConfig {
  return libraryConfigSchema.parse(overrides);
}

/**
 * Editable subset of library.json exposed through IPC. Every field is optional and NONE has a
 * default: only what is present is applied (see `applyPatch`); arrays replace the old value.
 */
export const libraryConfigPatchSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  language: languageSchema.optional(),
  excludedFolders: z.array(relativePathSchema).optional(),
  aiEnabledFolders: z.array(relativePathSchema).optional(),
  ai: libraryAiPatchSchema.optional(),
  scan: scanConfigPatchSchema.optional(),
  /** `writeToPdfConfirmedAt` is not here: only the consent channel sets it. */
  annotations: annotationsConfigSchema.pick({ writeToPdf: true, author: true, backupLocation: true, colorMeanings: true }).partial().optional(),
  exportPresets: z.array(exportPresetSchema).optional(),
  citeKeySchema: citeKeySchemaSchema.optional(),
  mcp: z.object({ enabled: mcpFields.enabled.optional(), writeEnabled: mcpFields.writeEnabled.optional() }).optional(),
  graph: z.object({ paperNetwork: paperNetworkSchema.optional() }).optional(),
});
export type LibraryConfigPatch = z.infer<typeof libraryConfigPatchSchema>;

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Deep merge of a patch into a value: plain objects are merged key by key, only for the keys the
 * patch actually has (`undefined` means "not sent"); arrays and primitives (including `null`)
 * replace the old value as a whole. Returns a new value; the inputs are not modified.
 */
export function applyPatch<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return (patch === undefined ? base : patch) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? applyPatch(out[k], v) : v;
  }
  return out as T;
}
