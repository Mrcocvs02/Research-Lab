# Design onda A: tag ricchi e pesati, tagging v2, rete di paper v3, ricerca per tag pesata

Stato: proposta per l'implementazione (2026-12-02). Decisioni proposte D-577.. in fondo. Gli identificatori sono in inglese. Sorgenti di riferimento (sola lettura): `rb-algo/bibliography_app/network_ppr.py`, `benchmark/silver/TASK.md`, `experiments/silver_taxonomy.py`, `reports/v2/REPORT.md` §5e, `fixtures/network_v3_parity.json`.

## 0. Decisioni dell'utente (fisse)

1. Ogni tag di un paper ha una rilevanza 0,2-1,0 (1,0 principale, 0,8 centrale, 0,6 sostanziale, 0,4 minore, 0,2 citazione). Tutti i tag restano; nessun taglio per rilevanza. La rilevanza è un peso continuo nella rete e nella ricerca per tag.
2. Metadati per (paper, tag): rilevanza, aspetto (11), ruolo, `broader`, una citazione di prova, modello, data. Il paper conserva il link arXiv.
3. Tagging v2: HTML di arXiv se esiste, testo del PDF solo come ripiego. Sonnet standard di default; Opus solo per un paper su richiesta ("Approfondisci con Opus"). Mai Haiku. Prima il riuso; stima del costo e tetto prima di partire; nessuna chiamata AI vera nei test.
4. Importatore dei file di annotazione (formato `benchmark/silver/*.json`): 22 paper già annotati.
5. Rete v3: porting TypeScript di `network_ppr.py`, test di parità, 2000 paper fuori dal thread UI.

## 1. Modello dati (T1, `@rl/core`)

Nessun cambio di `schemaVersion`: tutti i campi nuovi sono opzionali (nessuna migrazione dei file). Un'app vecchia che riscrive un record su un altro dispositivo scarta `tagMeta`: i dispositivi sincronizzati vanno aggiornati insieme (rischio noto, da dire nelle note di versione).

Nuovo file `packages/core/src/model/tag-meta.ts` (esportato dall'indice di core):

```ts
export const TAG_ASPECTS = ['macro_area','object_of_study','specific_model','system_class','phenomenon','methodology',
  'theoretical_framework','representation','quantity','target','platform_application'] as const;
export const TAG_ROLES = ['central_object','method_proposed','method_used','system_studied','property_investigated',
  'task_addressed','background','comparator','benchmark_used','other'] as const;
export const RELEVANCE_SCALE = [0.2, 0.4, 0.6, 0.8, 1.0] as const;
export const tagEvidenceSchema = z.object({ section: z.string().max(200).optional(), quote: z.string().min(1).max(600) });
/** Everything about a (paper, tag) except the weight. */
export const tagDetailSchema = z.object({
  aspect: z.enum(TAG_ASPECTS).optional(), role: z.enum(TAG_ROLES).optional(),
  broader: itemIdSchema.optional(),          // another tag of the SAME paper, never itself
  evidence: tagEvidenceSchema.optional(),    // one quote, verified as a substring of the source text
  model: z.string().max(100),                // model id, or 'import', or 'user'
  at: isoDateSchema,
});
export const tagMetaSchema = tagDetailSchema.extend({ relevance: z.number().min(0.2).max(1) });
export const taggingInfoSchema = z.object({   // last tagging run of the paper
  source: z.enum(['arxiv-html','arxiv-pdf','text','import']), url: z.string().max(300).optional(),
  model: z.string().max(100), promptVersion: z.string().max(40).optional(), at: isoDateSchema });
```

`documentRecordSchema` (file `document.ts`):
- `tagMeta: z.record(itemIdSchema, tagMetaSchema).refine(≤ 300 chiavi).optional()`: i pesi dei tag ACCETTATI vivono qui, accanto a `tags` e `tagOrigin` (stessa chiave: id del nodo). Letto solo mentre il paper porta il tag.
- `tagging: taggingInfoSchema.optional()`; il link arXiv resta `arxivId`. Helper `arxivLinks(id) => { abs: 'https://arxiv.org/abs/<id>', html: 'https://arxiv.org/html/<id>' }` (id senza versione), in `tag-meta.ts`.
- `aiTagScoreSchema` (proposte) riceve `meta: tagDetailSchema.optional()`; `weight` resta la rilevanza (scattata sulla scala). `aiNewTagSchema` riceve `weight` (0,2-1, default 0,6), `meta` e `parentLabel` (etichetta di un altro nuovo tag della stessa proposta, risolta all'accettazione). Le proposte restano in `ai.suggestedTags/suggestedNewTags/suggestedTagScores`: la revisione esistente è la revisione dei pesi.

Funzione unica di lettura (pura, in `tag-meta.ts`):

```ts
tagWeightOf(rec: DocumentRecord, tagId: string, mergedFrom: readonly string[] = []): number
```
Ordine: massimo di `tagMeta[x].relevance` per `x` in `[tagId, ...mergedFrom]` (una fusione di nodi non sposta le chiavi: si risolve in lettura); altrimenti, se `tagOrigin[tagId]` è `ai`/`import` e `ai.suggestedTagScores` (stato accepted/edited) ha il tag, quel `weight` limitato a [0,2; 1]; altrimenti 1,0 (tag a mano, o senza peso). `tagMetaOf(rec, tagId, mergedFrom)` restituisce il dettaglio o `undefined`. Il costo è O(1): nessun backfill dei record esistenti. La scrittura di `tagMeta` avviene solo in accettazione (§2) e importazione (§3), mai a mano (un tag messo a mano vale 1,0; il peso manuale è un punto per la onda B).

## 2. Tagging v2 (T1)

Flusso per un paper: stima, testo, prompt, risposta strutturata, abbinamento riusa-prima, proposta, revisione.

**Testo.** `apps/desktop/src/main/features/tagging/fetch-html.ts`: se `arxivId` (o DOI arXiv) esiste, `GET https://arxiv.org/html/<id>` con `fetch` iniettato (come `downloadArxivPdf`): solo https, solo host `arxiv.org`, niente cookie, redirect fuori host rifiutato, tetto 15 MiB, timeout 30 s; 404 o corpo non HTML = ripiego. Host nuovo rispetto a `export.arxiv.org`: decisione D-578. `html-text.ts`: convertitore senza dipendenze (nessun parser HTML nel repo): toglie `script/style/nav/header/footer`, la bibliografia (`ltx_bibliography`), prende il testo delle formule da `alttext`, mantiene i titoli di sezione (servono per `evidence.section`). Ripiego: testo già estratto dal PDF (cache esistente dell'estrattore), `source: 'arxiv-pdf'` oppure `'text'`. Tetto `TAGGING_TEXT_MAX_CHARS = 240_000` (~60 mila token): oltre, si tolgono ringraziamenti e appendici, poi si accorcia ogni sezione tenendo abstract, introduzione e conclusioni interi (come `litnote.ts`).

**Prompt** (`packages/ai/src/tagging/prompt.ts`, `PROMPT_VERSIONS.tagging = 'tagging-v2'`, struttura `structuredSystem`): segue `TASK.md`: 11 aspetti con definizioni, 25-45 tag per un paper lungo, 15-30 per uno breve (nella libreria reale 63 in media: nessun tetto rigido oltre `TAG_HARD_CAP`), scala di rilevanza 1,0/0,8/0,6/0,4/0,2, regola "riusa l'etichetta ESATTA", `broader` solo se è un altro tag dello stesso elenco, etichette in inglese, "sentence case", una citazione letterale per tag. Candidati da riusare: `retrieveCandidates` (esistente, max 150) sull'abstract e i titoli di sezione, più le righe latenti del pacchetto (`latentLines`), con etichetta, alias e definizione. Il testo sta tra `<<<DATA ... DATA>>>`.

**Uscita** (`schema.ts`, zod per `completeStructured`): `{ summary, tags: [{label, aspect, definition, synonyms[], broader, relevance, role, evidence:[{section, quote}]}] }`. `relevance` è scattata alla voce più vicina di `RELEVANCE_SCALE`. Si rifiuta (errore, nessuna scrittura) solo una risposta fuori schema; mai si scarta un tag per rilevanza bassa.

**Abbinamento riusa-prima** (`match.ts`, pura, stessa regola di `silver_taxonomy.py` righe 27-45). Chiave `nameKey` = minuscolo, accenti e punteggiatura tolti, spazi compressi. Un tag `t` si fonde nel nodo `n` solo se `nameKey(t.label)` è uguale a `nameKey(n.label)` o a una chiave degli alias di `n`, oppure `nameKey(n.label)` è tra le chiavi dei sinonimi di `t`: l'ETICHETTA di un lato uguale a etichetta o alias dell'altro. Due tag che condividono soltanto un alias NON si fondono (una classe e una sua istanza). Nessuna soglia di similarità, nessun altro caso. Se non c'è nodo: proposta di nuovo nodo (`suggestedNewTags`, `aliases` = sinonimi, `parentId` = nodo del `broader` se esiste, altrimenti `parentLabel` o null). Anche i doppioni dentro la stessa risposta si fondono con la stessa regola. `broader` è validato: deve essere un altro tag del paper, senza cicli.

**Citazioni.** Una `quote` che non è sottostringa del testo (spazi normalizzati) si scarta, il tag resta senza `evidence`.

**Modelli.** Impostazioni (`packages/core/src/settings.ts`, `ai.tagging`): `model` (default: la voce Sonnet di `ai.models`), `deepModel` (default: Opus), `reasoning` (default: standard), `jobCapUsd` (default 2). Funzione `taggingModel(cfg, 'default' | 'deep')`; `assertNotHaiku(model)` rifiuta ogni id che contiene `haiku` per il tagging: vale anche per il campo `tags` del job `suggest` esistente (`ai/jobs.ts`), che con Haiku va rifiutato o rimandato al nuovo percorso. "Lascia decidere a Haiku" (D-512) decide tra proposte già fatte, non tagga: resta, da confermare (§7).

**Stima e tetto.** Per paper: token in = `approxTokens(testo + prompt + candidati)` + 20 000 di prompt dell'Agent SDK (D-576); token out ≈ 130 × numero atteso di tag (45) + 500. Costo con `estimateCostFromModels`. La stima per N paper somma i costi (testi già in cache esatti, gli altri a media). Si parte solo dopo conferma; se la stima supera `jobCapUsd` o il tetto mensile (`token-cap.ts`) si blocca con `AI_BUDGET_EXCEEDED`. Il costo reale di ogni chiamata va in `usage`. Dopo un errore o un annullamento si tiene quanto già scritto. "Approfondisci con Opus": stessa pipeline su un solo paper con `deepModel`, stima mostrata prima; le proposte sostituiscono quelle in attesa dello stesso paper, i tag già accettati non si toccano.

**Revisione e accettazione.** Le proposte entrano in `ai.suggestedTags/Scores/NewTags` (revisione e modalità di accettazione automatica esistenti). `applyNow` in `ai/review.ts` all'accettazione scrive anche `tagMeta[id] = { relevance: weight, ...meta }` e `tagging`, risolve `parentLabel` e `broader` (id appena creati inclusi), in UN cambio annullabile come oggi.

**IPC** (`packages/core/src/ipc/channels/tagging.ts`): `tagging:estimate`, `tagging:start`, `tagging:cancel`, `tagging:deepen`, `tagging:importPreview`, `tagging:import`; evento `tagging:progress`. Gli handler non importano `electron` (regola di `ARCHITECTURE.md`).

**File di T1.** `packages/core/src/model/{document.ts,tag-meta.ts}`, `packages/core/src/index.ts`, `packages/core/src/settings.ts`, `packages/core/src/ipc/channels/{tagging.ts,index.ts}` (+ `names.ts` se richiesto); `packages/ai/src/tagging/{prompt.ts,schema.ts,match.ts,annotation-file.ts,index.ts}` e `packages/ai/src/index.ts`; `apps/desktop/src/main/features/tagging/{fetch-html.ts,html-text.ts,run.ts,estimate.ts,import-annotations.ts,index.ts}`, `apps/desktop/src/main/ipc/handlers/tagging-handlers.ts` (+ riga in `buildHandlers`), `apps/desktop/src/main/ai/review.ts`, e le modifiche minime a `ai/jobs.ts` per il rifiuto di Haiku.

## 3. Importatore (T1)

**Ingresso:** una cartella o un elenco di file `*.json` (si saltano `taxonomy*.json`, `*.md`, sottocartelle). Per file: `{ paper_id: "arxiv:<id>" | "doi:<doi>", arxiv_id, source: "arxiv-html"|"arxiv-pdf-fallback", summary, tags: [{label, aspect, definition, synonyms[], broader, relevance, role, evidence:[{section, quote}], ...}] }`. I campi `facet_id`, `existing_concept_id`, `in_abstract`, `summary` si ignorano. Lo schema zod (`annotation-file.ts`) accetta campi extra e rifiuta file senza `paper_id` o con rilevanza fuori 0,2-1.

**Abbinamento paper:** per `arxiv_id` (senza prefisso `arXiv:` e senza versione `vN`, minuscolo) o per DOI (minuscolo, senza `https://doi.org/`) contro `record.arxivId` e `record.doi`. Il nome del file non si usa (la trascrizione del DOI perde i simboli). Nessun abbinamento o più record: nel rapporto, mai indovinare.

**Nodi:** stessa `match.ts` (etichetta contro etichetta/alias). Senza nodo: nuovo nodo `origin: 'import'`, alias = sinonimi, definizione = `definition`, genitore = nodo del `broader` se c'è, altrimenti radice (la pulizia guidata esistente li ordina; punto per la onda B).

**Scrittura:** per ogni paper abbinato i tag nuovi entrano in `tags` con `tagOrigin[id] = 'import'` e `tagMeta` (`model: 'import'`, `relevance`, `aspect`, `role`, `broader` risolto, `evidence`: la prima), `tagging.source: 'import'`. Un tag già presente sul paper non si tocca (un tag a mano resta a 1,0) e si conta a parte. Un solo cambio nel registro (stesso meccanismo di `applyDecisions`/organizer): `organizer.undo(changeId)` ripristina libreria e tassonomia byte per byte. Idempotente: una seconda esecuzione non cambia nulla. `tagging:importPreview` dà prima i conteggi (paper abbinati/no, tag nuovi/riusati/già presenti, nodi da creare), senza scrivere.

## 4. Rete v3 (T2, `@rl/graph`)

**Modulo** `packages/graph/src/network-ppr.ts` (+ `network-solve.ts` per LU/PRNG), esportato da `index.ts`:

```ts
export interface PprParams { K: number; chanceEdges: number /* python "null" */; anchorRel: number; restart: number;
  anchorDf: number; relative: number; cap: number | null; shuffles: number; seed: number; maxReasons: number }
export const PPR_DEFAULTS: PprParams = { K:5, chanceEdges:1, anchorRel:0.6, restart:0.15, anchorDf:0.25, relative:0.5, cap:null, shuffles:3, seed:0, maxReasons:4 };
export const DISPLAY_WEIGHT = { strong: 0.9, moderate: 0.65, weak: 0.4 } as const;
export interface NetworkInput { papers: Record<string, Record<string, number>>; names?: Record<string, string> }
export interface NetworkEdge { source: string; target: string; score: number; strength: 'strong'|'moderate'|'weak';
  displayWeight: number; belowFloor: boolean; sharedConcepts: number; reasons: NetworkReason[] }  // reasons: {conceptId,name,relevance:[a,b],papersWithIt,anchor}
export interface Network { edges: NetworkEdge[]; isolated: string[]; floor: number; params: PprParams }
export function buildNetwork(input: NetworkInput, params?: Partial<PprParams>,
  opts?: { floor?: number; signal?: AbortSignal; onProgress?: (p: { phase: string; done: number; total: number }) => void }): Network
export function relatedPapers(net: Network, paperId: string, limit?: number): NetworkEdge[]
```
`opts.floor` forza il pavimento (test di parità). Il porting segue riga per riga `network_ppr.py` (matrice R con `max(R, min(r,1))`, `idf = ln((N+1)/(df+1))` se `df>=2` altrimenti 0, `T = Pp·Pc` senza diagonale e rinormalizzato, `Pi = restart·(I-(1-restart)T)^-1` a diagonale zero, `G = sqrt(Pi ∘ Piᵀ)`, soglia di ancora `df <= max(2, anchorDf·N)` e `idf>0`, candidati, endorsement dei primi K, `keep` con il migliore di ogni paper, forza dalla peggiore delle due posizioni, `weak` se `G <= floor`, ragioni con deduplica per radici di 6 lettere). Punti dove la parità si rompe se non si replicano:
- `ids` e `cids` ordinati per punto di codice (confronto `<`, non `localeCompare`): l'ordine delle ragioni a pari merito dipende da `cids`.
- Posizione (`rank`) = ordinamento stabile decrescente di `Gc`, **compresi gli zeri**: un elemento con `Gc = 0` ha posizione `npos_riga + (numero di indici precedenti con Gc = 0, il proprio incluso)`. È ciò che decide `strong/moderate` quando un lato non è candidato.
- Pavimento: quantile lineare (stile numpy) di tutti i punteggi `i<j` raccolti dalle permutazioni, `q = clamp(1 - chanceEdges/N, 0, 1)`; permutazione di Fisher-Yates delle colonne dei non zero con `makeRandom(seed)` esistente, collisioni risolte con il massimo.
- Con `N < 2`: nessun arco, tutti isolati.

**Prestazioni per 2000 paper** (il vincolo è `(I-(1-r)T)^-1`, denso N×N):
1. Tutto in `Float64Array` row-major; fattorizzazione LU con pivot parziale (cicli i-k-j contigui) e risoluzione a blocchi di 64 colonne dell'identità; inversa e LU riusano lo stesso buffer (≈ 64 MB per N=2000; sopra N=3000 si passa all'iterazione sparsa, punto 5).
2. Componenti connesse (union-find sui concetti con `idf>0`): `T` è a blocchi, si risolve una matrice per componente. Esatto, e spesso sposta il costo molto sotto N³.
3. Permutazioni: 3 fino a N=500, 2 fino a 1000, 1 oltre (a N=2000 un solo campione dà già 2 milioni di coppie per il quantile).
4. Fuori dal thread UI: nel worker del grafo esistente (`apps/desktop/src/main/graph/rpc.ts`, nuova operazione `network`; la integra T3). `buildNetwork` controlla `signal` e invia `onProgress` ogni blocco; l'invio del risultato è l'elenco degli archi (non le matrici).
5. Riserva da usare solo se il benchmark manca l'obiettivo: iterazione di potenza `v ← r·e + (1-r)·v·T` con `T` applicata come due prodotti sparsi (`Pp`, `Pc`) più la correzione della diagonale, 60 iterazioni, `Float32`; verifica contro la LU per N≤400 con errore ≤ 1e-5.
6. Cache per hash dell'insieme dei tag: chiave = SHA-256 di `(paperId, [(conceptId, relevance)] ordinati) + params`; risultato in `localPath` (derivato, non sincronizzato). Chiave uguale = nessun calcolo. Chiave diversa = ricalcolo intero (il PPR è globale) ma il pavimento si riusa se N varia meno del 5 % e si ricalcola in background al primo momento libero.

Obiettivo misurabile (test pesante `network-ppr.bench.test.ts`, libreria sintetica con ~30 tag/paper): N=400 sotto 5 s, N=2000 sotto 60 s nel worker, senza bloccare il thread principale (ritardo del ciclo degli eventi < 100 ms perché il lavoro è nel worker).

**Parità** (`network-ppr.test.ts`): legge `fixtures/network_v3_parity.json` copiato in `packages/graph/test-fixtures/` (22 paper, `params` con i nomi python da mappare, `floor`, `edges`). Il test: (a) con `opts.floor = fixture.floor` confronta l'insieme degli archi `(source,target)` per uguaglianza, `strength` e `belowFloor` esatti, `score` entro 1e-6 relativo, `reasons` (id dei concetti, nello stesso ordine); `isolated` uguale; (b) con il proprio pavimento verifica `|floor - fixture.floor| / fixture.floor ≤ 0,15`. Il generatore numpy non si riproduce: per questo il pavimento si prende dalla fixture.

**Convivenza con le evidenze attuali.** `evidence.ts` (citazioni e link valgono 1, similarità testuale TF-IDF con soglia `tau` e k=5 per paper, Dijkstra del percorso) non si cancella. Nuovo `network-evidence.ts`: `composeEvidence(base: EvidenceEdge[], net: Network)` aggiunge `EvidenceKind = 'tags'` con `e = displayWeight` e `weak: boolean`; gli archi `cites/linked` restano come oggi; gli archi `similar` testuali si sostituiscono con quelli `tags` per i paper che hanno almeno 3 tag e restano per gli altri (libreria non taggata: comportamento invariato). Impostazione `graph.paperNetwork: 'auto' | 'tags' | 'text'` (`auto`: `tags` se almeno il 70 % dei paper dell'ambito ha ≥ 3 tag). I percorsi (`findPath`) usano gli archi composti. Regola di visualizzazione per la onda B: strong + moderate formano il grafo di insieme; gli archi weak compaiono solo attorno al paper selezionato.

**Alimentazione** (T3): dai record, `papers[id] = { conceptId: tagWeightOf(rec, id, node.mergedFrom) }` per i soli tag che sono valori del vocabolario (`vocabularyOf`, esclusi `keywords`, gruppi `grp:`, nodi `deprecated`), senza chiusura sugli antenati (i `broader` sono già tag); `names` = etichette.

**File di T2.** `packages/graph/src/{network-ppr.ts,network-solve.ts,network-evidence.ts,index.ts}` + `*.test.ts`, `packages/graph/test-fixtures/network_v3_parity.json`.

## 5. Ricerca per tag pesata (T2, `@rl/search`)

Dati: `DocIndexInput.tagWeights?: Record<tagId, number>` (in `packages/core/src/services/scan-extract-search.ts`; proprietà di T2) con il peso di ogni tag proprio e degli antenati; assente = 1,0 (compatibile). `doc_tag` riceve `weight REAL NOT NULL DEFAULT 1`; `INDEX_SCHEMA_VERSION` sale di uno (ricostruzione dell'indice, già prevista dallo schema con `DROP TABLE IF EXISTS`). Il peso di un antenato (`up = 1`) è calcolato dal chiamante: `0,7^distanza × peso` del migliore discendente (costante `ANCESTOR_DECAY` di `closure.ts`, passata già calcolata: la ricerca non importa `@rl/ai`).

Formula, solo per l'ordinamento "rilevanza" (le altre ordinature e le sfaccettature non cambiano):
- `T(d)`: peso medio sui tag richiesti per i filtri `tags` (AND), massimo per `tagsAny`; per testo libero, massimo `weight` dei tag del documento le cui parole (`terms`) contengono tutti i termini della ricerca; altrimenti 0.
- Con testo: `score = bm25 × (1 + 0,5·T)` (`bm25` già positivo, come in `sqlite-index.ts`). Con soli filtri: ordine per `T` decrescente, poi l'ordine attuale. Due documenti identici tranne il peso (1,0 contro 0,2) escono in quest'ordine.
- Un tag senza peso vale 1,0: i risultati per librerie senza `tagMeta` non cambiano.
- Nessuna soglia: un tag a 0,2 resta trovato. Un filtro "peso minimo" è un punto per la onda B.

Il peso entra nel record, quindi un cambio di `tagMeta` cambia lo stato del documento e lo reindicizza; l'impronta della tassonomia nell'indicizzatore (T3) include i pesi.

**File di T2.** `packages/search/src/{schema.ts,sqlite-index.ts,index.ts,query.ts}`, `packages/core/src/services/scan-extract-search.ts`, test in `packages/search/src/sqlite-index.test.ts` (e `bench.test.ts`).

## 6. Divisione in compiti

Proprietà disgiunte (nessun file in comune; T1 non tocca `graph`/`search`, T2 non tocca `ai`/`model`/`ipc`/`settings`). I compiti non dipendono l'uno dall'altro per compilare: T2 riceve solo mappe di numeri e `tagWeights`.

**T1: modello, importatore, tagging v2.** Obiettivo: §1, §2, §3. File: elenco di §2. Accettazione: schemi retrocompatibili (record senza `tagMeta` si leggono; `tagWeightOf` dà 1,0 a un tag a mano); il Haiku è rifiutato; nessuna chiamata di rete o AI nei test; l'importazione dei 22 file della libreria di prova riusa i nodi per etichetta, è un solo cambio e `undo` ripristina i byte; `typecheck`, `check-generality` e i test dei file toccati verdi. Test: `tag-meta.test.ts` (scala, lettura a catena, fusione di nodi, ripiego su `suggestedTagScores`); `match.test.ts` (etichetta=etichetta, etichetta=alias, solo alias condiviso NON fonde, sinonimo uguale all'etichetta, doppioni nella risposta); `html-text.test.ts` su una fixture LaTeXML; `fetch-html.test.ts` con `fetch` finto (404, redirect fuori host, tetto di byte); `prompt.test.ts` (versione, marcatori dati); `run.test.ts` con provider finto (`mock.ts`): citazione non letterale scartata, `broader` non valido scartato, stima, tetto, annullamento, Opus su un solo paper; `review` che scrive `tagMeta`; `import-annotations.test.ts` (abbinamento per arXiv e DOI, nessun abbinamento, idempotenza, undo).

**T2: rete v3 e ricerca pesata.** Obiettivo: §4 (parte `@rl/graph`) e §5. File: elenco di §4 e §5. Accettazione: test di parità verdi (archi, forza, ordine delle ragioni, pavimento ±15 %); bench N=400 e N=2000 entro gli obiettivi; `composeEvidence` non cambia l'esito per input senza archi `tags`; ricerca: peso 1,0 sopra 0,2 a parità di testo, libreria senza pesi invariata, indice vecchio ricostruito. Test: `network-ppr.test.ts` (parità), `network-solve.test.ts` (LU contro un caso piccolo noto, componenti connesse), `network-ppr.bench.test.ts` (pesante), `network-evidence.test.ts`, casi nuovi in `sqlite-index.test.ts`.

**T3, dopo T1 e T2 (un solo agente): integrazione.** File: `apps/desktop/src/main/graph/{rpc.ts,engine.ts,host.ts,network-run.ts,evidence-run.ts,view.ts}`, canale `graph:network` in `packages/core/src/ipc/channels/graph.ts` e handler, `apps/desktop/src/main/library/indexable.ts` (calcolo di `tagWeights` con `tagWeightOf` e antenati; pesi nell'impronta), cache in `localPath`, impostazione `graph.paperNetwork`. Accettazione: rete calcolata nel worker con progresso e annullamento, cache per hash (secondo calcolo istantaneo), 2000 paper senza blocco della UI, e2e su libreria di prova con i 22 paper importati: ricerca per tag ordina per peso e `graph:network` restituisce archi `strong/moderate/weak`. Test: unitari dei file toccati, `graph-perf.test.ts` esteso, un e2e headless senza AI.

## 7. Punti aperti per la onda B (interfaccia)

- Revisione dei tag con peso, aspetto, ruolo e citazione visibili; "Approfondisci con Opus" sulla scheda e stima prima.
- Modifica a mano del peso di un tag (oggi vale 1,0 e non si scrive).
- Mappa/rete: grafo di insieme con strong + moderate, weak solo attorno al selezionato, legenda e ragioni degli archi.
- Filtro "peso minimo" e indicatore di rilevanza nei risultati della ricerca.
- Importatore: schermata di anteprima e rapporto; nodi importati in radice da ordinare con la pulizia guidata.
- Conferma: "Lascia decidere a Haiku" (D-512) resta ammesso perché non è tagging?

## 8. Decisioni proposte

- D-577: i tag hanno un peso 0,2-1,0 (`tagMeta` per paper e tag); nessun tag si scarta per rilevanza; senza peso un tag a mano vale 1,0.
- D-578: il tagging legge l'HTML di arXiv (nuovo host `arxiv.org`, solo `/html/<id>`, https, tetto di byte) e ripiega sul PDF.
- D-579: tagging con Sonnet standard; Opus solo per un paper su richiesta; mai Haiku; stima, tetto di lavoro e nessuna AI vera nei test.
- D-580: riusa-prima: fusione solo se l'etichetta di un lato è uguale a etichetta o alias dell'altro; un alias condiviso non basta.
- D-581: importatore dei file di annotazione: abbinamento per arXiv/DOI, origine `import`, un solo cambio annullabile.
- D-582: rete di paper v3 (PageRank personalizzato su rilevanza × idf, pavimento per rimescolamento, filtro d'ancora, forze strong/moderate/weak 0,9/0,65/0,4); parità con la fixture di rb-algo.
- D-583: la rete v3 gira nel worker del grafo con LU in `Float64Array`, meno permutazioni per N grande e cache per hash dei tag; convive con le evidenze (citazioni, link, percorsi).
- D-584: la ricerca ordina per `bm25 × (1 + 0,5·T)` con `T` il peso del tag; indice a schema nuovo.
