import { z } from 'zod';
import { documentIdSchema, isoDateSchema, itemIdSchema } from '../../common.js';
import { AI_LIMITS, STUDY_LIMITS } from '../../limits.js';
import { reasoningLevelSchema } from '../../settings.js';
import { defineChannels, defineEvents } from '../registry.js';

/**
 * An action of the agent, shown as a card (plan §5): a library search, a document opened, a field written...
 * `name` is the tool name; `summary` a short readable line written by main (never raw tool output).
 */
export const chatCardSchema = z.object({
  id: z.string().max(100),
  name: z.string().max(100),
  status: z.enum(['running', 'done', 'failed']),
  summary: z.string().max(500),
  /** Documents the action touched, for links. */
  docIds: z.array(documentIdSchema).max(50).default([]),
});

export const chatUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  /** Null when no price is known. */
  usd: z.number().nonnegative().nullable(),
});

/**
 * The sources of a conversation (D-661): what the agent may search and read. Main enforces it in the tools, on top of the
 * folders enabled for the AI. A project or a folder is resolved at each turn, so new papers of it are included.
 */
export const chatScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('library') }),
  z.object({ kind: z.literal('project'), projectId: itemIdSchema }),
  /** Relative to the library root, sub-folders included. */
  z.object({ kind: z.literal('folder'), folder: z.string().min(1).max(1000) }),
  z.object({ kind: z.literal('docs'), docIds: z.array(documentIdSchema).min(1).max(AI_LIMITS.scopeDocs) }),
]);

/**
 * A link of an answer to a document, checked on this machine against the text of the document (D-662), in the order of
 * the text. `verified`: the quote is on the page of the link; `moved`: it is on `foundPage`; `not-found`: it is nowhere in
 * the document; `unquoted`: no quote, or one too short to prove anything; `unavailable`: the text cannot be read, or the
 * document is not one of the sources.
 */
export const chatCitationSchema = z.object({
  docId: documentIdSchema,
  page: z.number().int().positive().nullable(),
  quote: z.string().max(2000).nullable(),
  status: z.enum(['verified', 'moved', 'not-found', 'unquoted', 'unavailable']),
  foundPage: z.number().int().positive().optional(),
  /** `negation`: one is left out of the quote, or stands just before it: the status holds, the meaning may not. */
  caution: z.literal('negation').optional(),
  /** The sentences of the document around the quote, spaces squashed. */
  context: z.string().max(400).optional(),
});

export const chatTurnSchema = z.object({
  id: z.string().max(100),
  role: z.enum(['user', 'assistant']),
  /**
   * Markdown. Links to the library are `lab://doc/<id>?page=N`, `lab://note/<id>`, `lab://project/<id>`; the UI shows
   * them as chips and never follows any other scheme.
   */
  text: z.string(),
  at: isoDateSchema,
  model: z.string().optional(),
  reasoning: reasoningLevelSchema.optional(),
  cards: z.array(chatCardSchema).default([]),
  /** Documents given as context with a user turn (the selection). */
  contextDocIds: z.array(documentIdSchema).default([]),
  /** Sources in force for a user turn; absent: the whole library. */
  scope: chatScopeSchema.optional(),
  /** Checked links of an answer; absent on answers written before D-662. */
  citations: z.array(chatCitationSchema).max(AI_LIMITS.citations).optional(),
  usage: chatUsageSchema.optional(),
  /** The turn ended with an error or was cancelled. */
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});

export const chatConversationSummarySchema = z.object({
  id: itemIdSchema,
  title: z.string().max(AI_LIMITS.title),
  /** 'search' for a conversation started by the advanced search. */
  mode: z.enum(['chat', 'search']).default('chat'),
  updatedAt: isoDateSchema,
  turns: z.number().int().nonnegative(),
  /** Sources of the last question; absent: the whole library. */
  scope: chatScopeSchema.optional(),
});

/**
 * Chat with Claude in the side panel (plan §5): one history per library, kept in the local app data (not synced, never
 * in the data folder). The agent has only the library tools (no shell, no free network, no file tools); it reads only
 * documents in `aiEnabledFolders` and writes only AI fields marked as generated. Each send is logged (`ai:log`).
 */
export const chatChannels = defineChannels('chat', {
  /**
   * Starts a turn: answers at once with the ids, then streams `chat:event`s. `confirmed` is required (CONFLICT with
   * `details.reason` 'needs-confirmation' otherwise) when the library asks for confirmation (`ai.confirmBeforeSend`)
   * and either document content goes with the turn (`contextDocIds`) or the conversation was never confirmed and the
   * agent may read the enabled folders with its tools (D-227: one confirmation per conversation, whose preview lists
   * the model and the folders the agent may read; a search conversation is confirmed by its own dialog). Refused with AI_BUDGET_EXCEEDED over the monthly cap, and with AI_PROVIDER_ERROR
   * (`details.reason` 'no-access' or 'offline') when Claude cannot be reached.
   */
  send: {
    request: z.object({
      conversationId: itemIdSchema.optional(),
      text: z.string().trim().min(1).max(AI_LIMITS.message),
      model: z.string().min(1).max(100),
      reasoning: reasoningLevelSchema,
      contextDocIds: z.array(documentIdSchema).max(AI_LIMITS.contextDocs).default([]),
      /** Page the user is reading, when the chat is opened from the reader. */
      contextPage: z.number().int().positive().max(STUDY_LIMITS.pageMax).optional(),
      confirmed: z.boolean().default(false),
      /** Sources of this turn; absent: the whole library. Refused with INVALID_REQUEST (`details.reason` 'empty-scope') when no document of it may be read. */
      scope: chatScopeSchema.optional(),
      /**
       * 'search': the advanced search of the search bar (plan §5, "Ricerca a due livelli"): the agent reformulates the
       * request into a few keyword searches of the library, reads pages only when needed, and answers in a few lines
       * with the most relevant documents, each with a lab:// link (with the page) and one line on why. Always starts a
       * new conversation (`conversationId` must be absent) whose title marks it as a search. 'chat' (default): as before.
       */
      mode: z.enum(['chat', 'search']).default('chat'),
    }),
    response: z.object({ conversationId: itemIdSchema, turnId: z.string() }),
  },
  /** Stops a running turn; what was streamed so far is kept, marked as cancelled. */
  cancel: { request: z.object({ turnId: z.string().max(100) }), response: z.object({ cancelled: z.boolean() }) },
  list: {
    request: z.object({ limit: z.number().int().min(1).max(AI_LIMITS.conversations).default(100) }),
    response: z.object({ items: z.array(chatConversationSummarySchema) }),
  },
  get: {
    request: z.object({ conversationId: itemIdSchema }),
    response: z.object({ id: itemIdSchema, title: z.string(), turns: z.array(chatTurnSchema) }),
  },
  /** Removes a conversation from the local history (the AI-send log keeps its records). */
  delete: { request: z.object({ conversationId: itemIdSchema }), response: z.object({ deleted: z.boolean() }) },
});

/** Streamed parts of a running turn. `done` and `error` end it. */
export const chatEvents = defineEvents('chat', {
  event: z.object({
    conversationId: itemIdSchema,
    turnId: z.string(),
    event: z.discriminatedUnion('type', [
      z.object({ type: z.literal('text-delta'), text: z.string() }),
      z.object({ type: z.literal('card'), card: chatCardSchema }),
      z.object({ type: z.literal('usage'), usage: chatUsageSchema }),
      /** Sent once, after the text and before `done`. */
      z.object({ type: z.literal('citations'), citations: z.array(chatCitationSchema) }),
      z.object({ type: z.literal('done') }),
      z.object({ type: z.literal('error'), code: z.string(), message: z.string() }),
    ]),
  }),
});
