# Design onda B di TAGGING-V2: interfaccia dei tag pesati e della rete di paper

Stato: proposta, round 1 (architetto Opus, 2026-12-07); la legge il revisore avversario. Estende `docs/design/TAGGING-V2.md` (onda A, D-577..D-586) e chiude i suoi punti aperti di §7. Identificatori in inglese, testid fissati qui (regola di `CLAUDE.md`). Decisioni proposte D-587.. in fondo.

## 0. Principi e punto di partenza

Principi dell'utente, validi per tutto il documento:
- **Tutti i tag restano.** Un peso basso conta meno, ma nessun taglio predefinito lo nasconde: i filtri per peso partono spenti, la revisione parte con tutto spuntato, i gruppi per peso mostrano anche 0,2.
- **Gli hub motivati vanno bene.** Nessun tetto di grado: attorno al paper in fuoco si disegnano tutti i suoi archi della rete.
- **Obiettivo:** una rete di paper chiara e funzionante. La vista d'insieme mostra gli archi strong e moderate, quelli weak sono lo strato di esplorazione.
- **Leggerezza:** codice nuovo in chunk pigri, niente dipendenze nuove, riuso di `Popover`, `Segmented`, `Dialog`, `ProgressBar`, `Menu`, `<details>` nativo, `AiMark`, `DocLink`, `strengthDots`.
- **Accessibilità:** tastiera ovunque (elementi nativi); la forza e il peso non sono mai codificati solo dal colore: si usano spessore, tratteggio e testo.

Cosa c'è già (verificato nel codice):
- `graph:evidence` restituisce già gli archi `tags` composti, con `weak: boolean` (`network-evidence.ts`). La Mappa (`MapPanel` → `BlocksCanvas`) li tratta come `similar`, e in `selectEdges` i weak entrano nella modalità `strong` (top-2 reciproci) e nei top-5 del selezionato: è lo stato provvisorio da correggere (D-586).
- Gli archi si disegnano solo in `BlocksCanvas`, cioè la Mappa in blocchi, che è quella di apertura (D-510). `FreeCanvas` non disegna archi di evidenza e non cambia.
- `graph:networkProgress` e `graph:networkCancel` esistono, ma nessuno li usa nel renderer. `runEvidence` attende la rete (fino a circa 22 s a N = 2000 la prima volta).
- Nessuna UI chiama `tagging:*`. `review:list` non porta i pesi dei tag esistenti (`ai.suggestedTagScores`). `review:decide.keepNewTags` ha `.max(20)` e `index.max(19)`: è il limite di 20.
- `graph.paperNetwork` esiste nello schema della libreria, ma non ha un controllo nell'interfaccia.

## 1. Mappa e rete (T1)

### 1.1 Regola degli archi (pura, `views/network/edges.ts`)

Definizioni su `EvEdge` (che riceve `strength?: 'strong'|'moderate'|'weak'`, §1.6):
- `isTags(e)` = `e.kinds` contiene `tags`.
- `weakOnly(e)` = `e.weak === true` e nessun `cites`/`linked`. Una citazione o un tuo collegamento non diventa mai "debole".
- `overviewEdges(edges)` = { `isTags(e)` e non `weakOnly(e)` } ∪ `mutualTop(K_STRONG = 2)` calcolato sui soli archi **senza** `tags` (citazioni, link, testo fra paper non taggati: regola di prima).
- `focusEdges(adj, ids)` = per ogni id in fuoco: `adj.get(id).slice(0, K_SELECTED)` ∪ **tutti** gli archi `isTags` di id, weak compresi, senza tetto.
- Il fuoco è formato da: paper selezionato, paper sotto il puntatore e cursore della tastiera (oggi sono selezionato e puntatore; si aggiunge il cursore, così l'esplorazione funziona anche senza mouse).

Le tre modalità del controllo "Archi" esistente (`Segmented`, testid invariati):

| Modalità | Archi disegnati |
|---|---|
| `selected` (Del selezionato) | `focusEdges` |
| `strong` (Forti, la vista d'insieme) | `overviewEdges` (riuniti in fasci fra blocchi come oggi) ∪ `focusEdges` (sempre singoli, mai in fascio) |
| `none` | nessuno |

Così un weak non compare mai nella vista d'insieme. E un paper che ha solo vicini weak non sembra isolato: appena è in fuoco li mostra, e `isolatedOf` (gaps) continua a contare ogni tipo di arco. Senza archi `tags` (libreria non taggata o `text`) il risultato è identico a oggi, tranne che in `strong` il selezionato mostra anche i suoi archi: è voluto ed è scritto nella decisione. Con più di `MAX_CURVED` (3000) archi singoli nella vista d'insieme, `blocksDraw` passa alle linee dritte, come `GraphNet`.

### 1.2 Disegno (`blocksDraw.ts`)

Un colore unico per gli archi della rete (`th.text`, alfa 0,55 nel tema chiaro e 0,7 in quello scuro, ≥ D-379). La forza si legge da spessore e tratteggio:

| Arco | Tratto |
|---|---|
| strong | pieno, 2,4 px |
| moderate | pieno, 1,3 px |
| weak | puntinato `[1.5, 3.5]`, 1 px, estremi tondi |
| testo (`similar`) | tratteggiato `[4, 4]`, 1 px (invariato) |
| citazione / tuo collegamento | invariati (pieno con pallino, accento) |

Un arco che è citazione e anche `tags` si disegna come citazione. La sonda e2e `__rlMapProbe` aggiunge `strength` e `weak` a ogni arco.

### 1.3 Legenda e stato della rete (`MapSide.tsx`, `Controls`)

Sotto "Archi" compare una legenda `<ul data-testid="map-edge-legend">`. Ogni voce ha un campione SVG di 20×8 px con lo stesso tratto della tela e un testo: "Forte", "Media", "Debole · solo attorno al paper in fuoco" (`map-edge-legend-strong|moderate|weak`), poi "Testo simile", "Citazione", "Tuo collegamento". Le voci della rete compaiono solo se l'evidenza contiene archi `tags`. In quel caso il chip `map-ev-similar` cambia etichetta in "Concetti e testo" (la chiave del filtro resta `similar`) e una riga `map-net-mode` dice "Rete dei paper: per concetti (tag) · Cambia", dove Cambia (`map-net-settings`) apre la riga di §1.7 con `goTo('settings', { focus: 'paperNetwork' })`.

### 1.4 Ragioni degli archi (pannello del paper)

Non c'è hit test degli archi sulla tela: sarebbe superficie nuova, fragile con i fasci. Le ragioni vivono in due posti.

**Pannello del paper** (`DocDetail` di `NetworkView`). Una sezione nuova `NetworkReasons` (chunk pigro) sta sopra "Simili", con titolo "Collegati per concetti (N)" (`net-reasons`). Le righe sono raggruppate per forza (prima Forti, poi Medie, poi "Deboli · esplorazione") e ordinate per `score` decrescente. Ogni riga (`net-reason-row`, `data-doc-id`, `data-strength`) contiene:
- `DocLink` del vicino (un clic lo apre nel pannello, come "Simili");
- la forza in testo e in punti `strengthDots` ("Forte ●●●○");
- fino a 4 concetti (`net-reason-concept`, `data-anchor`) nel formato "Quantum walks 1,0 · 0,8 ★ · in 3 paper", con `aria-label` "rilevanza 1,0 qui e 0,8 nell'altro paper; àncora: concetto raro e centrale in entrambi; in 3 paper".

La stella ★ ha sempre accanto anche il testo nascosto per i lettori di schermo. Una legenda di una riga spiega ★ sotto il titolo. Con `mode === 'text'`, o se la rete non è pronta (`pending`), la sezione non compare. Nel secondo caso si vede una riga `hint`: "La rete dei paper si sta calcolando".

**Annuncio e scheda al passaggio.** Quando il punto sotto il puntatore o il cursore è un vicino del selezionato tramite un arco `tags`, la `DocCard` al passaggio e l'annuncio `map-focus` aggiungono "· legame forte col selezionato" (oppure medio o debole). Basta l'`EvEdge` già in memoria, senza chiamate.

**Contratto** (`graph:network`, `packages/core/src/ipc/channels/graph.ts`): la richiesta riceve `paper?: documentId`. Con `paper` il main **non avvia mai un calcolo**: usa solo la memoria o la cache su disco, restituisce i soli archi che toccano il paper e `pending: true` (nuovo campo opzionale di `PaperNetworkResult`) se la rete non c'è. Così aprire un pannello non lancia 20 s di lavoro in una libreria in modalità `text`.

### 1.5 Progresso e Annulla (`MapPanel.tsx`)

Mentre `graph:evidence` è in attesa e arriva almeno un evento `graph:networkProgress` (una rete già in cache non ne manda: niente lampeggi), sopra la tela compare la riga `map-net-progress` (`role="status"`): "Calcolo della rete dei paper…", poi `ProgressBar` con `done`/`total` e il pulsante **Annulla** (`map-net-cancel`) → `graph:networkCancel`. Dopo il clic il pulsante diventa "Annullamento…" e si disabilita: il worker ha 5 s di grazia (D-586). La riga sparisce quando l'evidenza arriva.

Dopo l'annullamento `runEvidence` cattura `CANCELLED` dalla rete e restituisce gli archi di base, cioè citazioni, link e testo (risposta: `networkCancelled: true`). La Mappa resta utilizzabile e mostra `map-net-cancelled`: "Rete dei paper annullata: si vedono citazioni, collegamenti e somiglianza del testo. [Calcola la rete]" (`map-net-retry`). Finché la riga c'è, le richieste successive (soglia, ambito) mandano `skipNetwork: true`, così il calcolo non riparte da solo. "Calcola la rete" toglie la riga e richiede di nuovo. Un cambio di libreria azzera lo stato.

### 1.6 Contratti di T1

- `evidenceEdgeSchema` riceve `strength?: z.enum(['strong','moderate','weak'])`; `composeEvidence` lo scrive sugli archi `tags`, ricavandolo da `t.strength` (per un arco composto vale quello della rete).
- La richiesta di `graph:evidence` riceve `skipNetwork?: boolean`; la risposta riceve `networkCancelled?: boolean`.
- La richiesta di `graph:network` riceve `paper?: documentId`; il risultato riceve `pending?: boolean` (§1.4).

### 1.7 Impostazione `graph.paperNetwork` (`settings/LibraryConfigSection.tsx`)

È una `Row` (`sid="paperNetwork"`, registrata in `settingsIndex.ts`) con un `<select>` (`config-paper-network`):
- "Automatica (consigliata): per concetti quando il 70 % dei paper ha almeno 3 tag";
- "Per concetti (tag)";
- "Solo testo".

Si salva con `patch({ graph: { paperNetwork } })` e si annulla come la lingua (`undoable`). L'aiuto dice che la rete per concetti si calcola una volta e poi resta in cache. La Mappa richiede di nuovo l'evidenza quando l'impostazione cambia: il valore entra fra le dipendenze dell'effetto di `MapPanel`, letto con lo stesso hook della configurazione di libreria che usano le impostazioni.

## 2. Revisione dei tag e tagging dal testo intero (T2)

### 2.1 Revisione (`views/review/ReviewItem.tsx`)

**Contratto.** L'elemento `tags` di `review:list` riceve `scores?: Array<{ id, weight, meta? }>`, preso da `ai.suggestedTagScores.value` (`listReview` in `main/ai/review.ts`). In `review:decide`, `keepNewTags` passa a `.max(TAG_META_MAX)` e `index` a `.max(TAG_META_MAX - 1)` (300): **il limite di 20 sparisce**. Il main controlla già l'esistenza dell'indice.

**Campo `tags`.**
- I chip restano dei toggle (tutti accesi di serie: si tengono tutti). Sono raggruppati per gradino di peso, con un titolo testuale per gruppo (`review-weight-group`, `data-weight`): "Principale · 1,0", "Centrale · 0,8", "Sostanziale · 0,6", "Minore · 0,4", "Citazione · 0,2".
- Il peso arriva scattato a `RELEVANCE_SCALE`. Un tag con `origin: 'ancestor'` va nel gruppo del suo peso, con il segno "↑ antenato".
- Senza `scores` (proposte vecchie) l'elenco resta piatto come oggi.
- Sotto i chip c'è `<details data-testid="review-tag-details">` "Dettagli: aspetto, ruolo, citazione". Ogni riga `review-tag-detail-row` contiene etichetta, aspetto, ruolo, la citazione tra « » e la sezione in corsivo. Le citazioni sono testo (`safeText`), mai HTML.

**Campo `newTags`** (fino a 300 righe). Ogni riga diventa compatta: casella "tieni", etichetta, peso (`review-newtag-weight`, testo "0,8 · centrale"), aspetto e un `<details>` "Modifica" (`review-newtag-edit`) con i campi di oggi (etichetta, genitore, alias), la definizione e la citazione. Il `<select>` del genitore si monta solo quando il `<details>` è aperto: 40 righe per N nodi di opzioni sarebbero un DOM pesante. In testa ci sono i pulsanti **Tutti** e **Nessuno** (`review-newtag-all`, `review-newtag-none`). Non c'è un "togli sotto 0,4": sarebbe un taglio.

Il peso **non si modifica in revisione**: si accetta il peso dell'AI e lo si corregge poi sulla scheda (§3). Così si evita un secondo campo in `review:decide`.

### 2.2 TaggingDialog (chunk pigro `views/ai/TaggingDialog.tsx`)

Un solo dialogo per due ingressi, `{ docIds, deep }`:
- scheda del documento, gruppo AI del menu: **Tagga dal testo intero…** (`doc-tagging-run`, Sonnet) e **Approfondisci i tag con Opus…** (`doc-tagging-deep`, un solo paper);
- selezione della Libreria: **Tagga dal testo intero…** (`lib-tagging-run`).

Flusso:
1. All'apertura si chiama `tagging:estimate { docIds, deep }` e la stima compare **prima** di ogni invio: modello (`tagging-model`, sola lettura: Sonnet, oppure Opus con `deep`); fonte del testo ("HTML di arXiv quando c'è, altrimenti il testo del PDF"); paper da inviare e rifiutati con il motivo; token in e out; costo (`tagging-cost`) o "prezzo non noto"; tetto del lavoro e tetto mensile con la spesa del mese.
2. Con `overCap` compare `ErrorNote` (`tagging-over-cap`) e Conferma resta spento. Con `deep` una riga dice: "Le proposte di Opus sostituiscono quelle in attesa di questo paper; i tag già accettati non cambiano."
3. **Conferma** (`tagging-confirm`) chiama `tagging:start` o `tagging:deepen` con `confirmed: true`. Il dialogo resta aperto con `tagging-progress` (`ProgressBar` fatti/totale, spesa) e **Interrompi** (`tagging-cancel` → `tagging:cancel`). Si può chiudere: il lavoro continua e le proposte vanno in Revisione. Alla fine compare **Rivedi le proposte** (`tagging-review`), che apre Revisione.

Non c'è un selettore di modello, quindi Haiku non si può scegliere. Il main lo rifiuta comunque (D-579). Le cartelle non abilitate e la mancanza dell'AI usano `useAiAvailability` come `JobDialog`. Il campo "Tag" di `JobDialog` resta il percorso rapido di prima (vedi §9, punto 3).

## 3. Peso a mano (T2)

**Contratto** `tagging:setWeight { docId, tagId, relevance }`: `relevance` deve stare in `RELEVANCE_SCALE` (refine), il tag deve essere fra i `tags` diretti del documento, altrimenti `INVALID_REQUEST`. Il main (chunk pigro `tagging`, file nuovo `features/tagging/set-weight.ts`):
- scrive `tagMeta[tagId] = { ...esistente, relevance, model: 'user', at: now }`. Un tag messo a mano, senza meta, riceve `{ relevance, model: 'user', at }`;
- **toglie le chiavi dei nodi fusi** (`node.mergedFrom`) di quel record: `tagWeightOf` prende il massimo fra `[id, ...mergedFrom]`, quindi un peso vecchio più alto vincerebbe sul nuovo;
- registra un cambio annullabile ("Peso del tag"). Il record cambia, quindi indice e rete si aggiornano da soli.

**Scheda del documento** (`DocPanel.tsx`, `TagParts.tsx`):
- `TagChip` riceve `weight?` e `onWeight?`. Con questi due mostra il pulsante `tag-weight` con il numero ("0,8"; "1,0" in grigio tenue) e un `aria-label` del tipo "Peso 0,8, centrale: cambia". Il numero è visibile su ogni chip della scheda, perché il peso ora conta. Gli altri usi di `TagChip` non cambiano.
- Il peso si legge con `tagWeightOf(doc, id, node.mergedFrom)`. Dentro ogni famiglia i chip sono ordinati per peso decrescente, a parità nell'ordine di oggi.
- Il clic apre il chunk pigro `TagWeight`, un `Popover` (`tag-weight-pop`) con un gruppo radio nativo verticale (`tag-weight-option`, `data-value`): "1,0 Principale", "0,8 Centrale", "0,6 Sostanziale", "0,4 Minore", "0,2 Citazione". Sotto, in sola lettura: aspetto, ruolo, citazione, chi l'ha dato (modello, `import` o "tu") e data.
- La scelta si salva subito, con un avviso "Peso cambiato · Annulla" (`history:undo`) e il focus che torna al chip. Esc chiude il popover senza cambiare nulla.

## 4. Ricerca (T3)

**Filtro** `minTagWeight?: 0.2..1` in `searchFiltersSchema`. Vale **solo per i filtri di tag**:
- con `tags` (AND) ogni tag richiesto deve avere `doc_tag.weight ≥ min`;
- con `tagsAny` basta uno dei tag.

Un antenato ha il peso già ridotto nell'indice (0,7^distanza, D-586), quindi il filtro su un tag genitore segue la stessa scala dell'ordinamento. Le sfaccettature non cambiano.

Il risultato riceve `tagWeight?: number`, cioè `T(d)` quando è > 0 (lo stesso valore che entra in `bm25 × (1 + 0,5·T)`).

**Interfaccia.**
- Nel popover dei tag (`FacetBar` → `TagPopover`) c'è un `Segmented` "Peso minimo" (`tag-min-weight`, opzioni `tag-min-weight-<v>`): **Tutti** (predefinito, nessun filtro), "≥ 0,4", "≥ 0,6", "≥ 0,8", "1,0". Senza un tag incluso è disabilitato e lo dice ("Vale per i tag scelti sopra").
- `BrowseState.tags` riceve `minWeight`. Il filtro attivo è un chip rimovibile "Peso ≥ 0,6" (`filter-chip-min-weight`). "Cancella filtri" lo azzera.
- **Indicatore di rilevanza** in `ResultList` e nella vista elenco di `DocViews`: con la ricerca attiva e `tagWeight` presente compare un badge testuale "Tag 0,8" (`search-hit-weight`), con `title` "Rilevanza del tag cercato in questo paper: centrale (0,8)". Il badge è solo testo, senza colore. Non compare quando l'ordine non è "pertinenza".

## 5. Importatore delle annotazioni (T3)

**Ingresso.** Nella gestione dei tag c'è il pulsante **Importa annotazioni…** (`tax-annot-import`), accanto a `tax-pack-open`. Apre il chunk pigro `AnnotationImport`, un `Dialog` (`annot-dialog`) in tre stati.
1. **Scegli.** "Scegli una cartella…" (`annot-choose-folder`, `dialog:chooseFolder` con `resource-folder`) oppure "Scegli un file…" (`annot-choose-files`, `resource-file`). Il percorso scelto si mostra abbreviato.
2. **Anteprima** (`annot-preview`, `tagging:importPreview`, non scrive nulla). Mostra i conteggi in righe testuali:
   - file letti;
   - paper abbinati (`annot-matched`);
   - non abbinati (`annot-unmatched`), con l'elenco file · id · "nessun paper" / "più paper" in un `<details>`;
   - file non validi (`annot-invalid`), con il motivo, in un `<details>`;
   - tag nuovi (`annot-new`), riusati (`annot-reused`) e già presenti (`annot-present`), con la nota "restano come sono: un tuo tag resta a 1,0";
   - concetti nuovi (`annot-nodes`), con la nota "senza un tag più ampio vanno in Da sistemare".

   Il pulsante **Importa** (`annot-confirm`) è spento se `matched === 0`.
3. **Rapporto** (`annot-report`, `tagging:import`). Mostra documenti cambiati e concetti creati, poi due azioni:
   - **Annulla l'importazione** (`annot-undo`, `history:undo { changeId }`);
   - **Ordina i concetti nuovi** (`annot-sort`), che chiude il dialogo e apre il riordino guidato al **passo 4** (Famiglie e gerarchia, colonna "Da sistemare") con `setCleanup({ step: 4 })`, già presente in `TaxonomyManager`.

   Con `changeId === null` il rapporto dice "Nulla da cambiare: questi file erano già stati importati" e mostra solo Chiudi.

Gli errori (`AppError`) si mostrano con `ErrorNote` nello stato corrente. Il dialogo segue lo schema `Dialog` di `ImportDialog`, cioè focus trap ed Esc.

## 6. "Lascia decidere a Haiku" (D-512): resta

Risposta alla domanda aperta: **resta ammesso**, come già scritto in D-579. Haiku sceglie fra proposte già fatte (unire o no, quale nome, genitore) e riceve solo nomi, alias e conteggi, mai testo dei paper. Non crea tag e non dà pesi. Nessun cambio di interfaccia. Il divieto di Haiku vale per ogni via che **produce** tag e pesi: `tagging:*` e il campo `tags` di `jobs:*`.

## 7. Leggerezza e budget

Misure attuali (build di `main`, 2026-12-07):
- JS totale del renderer 2484,0 su 2490 KiB;
- totale 2645,2 su 2650 KiB;
- JS iniziale 371,1 su 396 KiB;
- entry del main 1157,9 su 1160 KiB;
- lazy del main 761,8 su 770 KiB.

| Pezzo | Dove | Stima (KiB, minificato) |
|---|---|---|
| `NetworkReasons` | nuovo chunk (T1) | 3 |
| `TaggingDialog` | nuovo chunk (T2) | 5 |
| `TagWeight` | nuovo chunk (T2) | 2,5 |
| `AnnotationImport` | nuovo chunk (T3) | 5,5 |
| Regole e disegno degli archi, legenda, progresso, impostazione | chunk `NetworkView` e `Settings` esistenti (T1) | +4,5 |
| `ReviewItem`, `DocPanel`, `TagChip`, voci di menu | chunk esistenti (T2) | +4 |
| `FacetBar`, `docQuery`, badge dei risultati, `TaxonomyManager` | chunk esistenti (T3) | +2 |
| Stringhe it + en nelle parti `network`, `settings`, `review`, `doc`, nuova `tagMeta` (11 aspetti e 10 ruoli tradotti), `library`, `taxonomy` | chunk delle parti | +9 |
| CSS (legenda, gruppi di peso, badge) | | +2 |

Totale atteso: circa 36 KiB di JS e 2 di CSS. Niente nel JS iniziale, perché nessuna chiave nuova va in `it.json` o `en.json` del nucleo.

**Richieste di budget** (D-487), con un margine del 10 %:
- `renderer.totalJsKB` da 2490 a **2530** KiB;
- `renderer.totalKB` da 2650 a **2695** KiB;
- in `renderer.chunkCapsKB`: `NetworkReasons`, `TaggingDialog`, `TagWeight` e `AnnotationImport` a 16 KiB ciascuno;
- `main.entryJsKB` da 1160 a **1163** KiB (campi negli schemi di `graph`, `review`, `search` e il canale `tagging:setWeight`);
- `main.lazyJsKB` invariato a 770 (attesi circa 765: `set-weight` nel chunk `tagging`);
- `renderer.initialJsKB` invariato a 396.

Tetto per compito sul JS totale del renderer: T1 al più +12, T2 al più +16, T3 al più +12 KiB.

## 8. Compiti

Tre compiti Opus in worktree. Ordine: **T1 ∥ T2**, poi **T3** dopo il merge di T1, perché riusa il suo helper e2e. File di proprietà disgiunti; le chiavi i18n stanno solo nelle parti indicate. Ogni compito scrive i suoi test e non li esegue (D-443): verifica `typecheck`, `build`, `check:budget` e `check:generality`. Gli e2e sono headless, senza AI vera (`RL_AI_PROVIDER=mock`, `offline: true`).

### T1 · Rete e Mappa (§1)

**File:**
- core e graph: `packages/core/src/ipc/channels/graph.ts`; `packages/graph/src/network-evidence.ts` (+ test);
- main: `apps/desktop/src/main/graph/{evidence-run.ts,network-run.ts}` (+ test);
- renderer: `views/network/{edges.ts,blocksDraw.ts,MapCanvas.tsx,MapSide.tsx,MapPanel.tsx,NetworkView.tsx,network.css}`, nuovo `views/network/NetworkReasons.tsx`, `settings/{LibraryConfigSection.tsx,settingsIndex.ts}`, parti i18n `network` e `settings` (it, en);
- e2e: nuovi `e2e/helpers/annotations.ts` e `e2e/tag-map.spec.ts`;
- `tools/budgets.json` (solo la voce `NetworkReasons`).

**Accettazione:**
- nella modalità `strong` nessun arco `weakOnly` è disegnato;
- con un paper in fuoco compaiono tutti i suoi archi `tags`, weak compresi;
- senza archi `tags` i disegni di `selected` e `none` sono identici a oggi;
- la legenda e i tratti codificano la forza senza colore;
- `NetworkReasons` mostra forza, concetti, le due rilevanze e l'àncora, e con `paper` il main non avvia mai un calcolo;
- progresso e Annulla funzionano; dopo Annulla la Mappa mostra gli archi di base e non ricalcola finché non si preme `map-net-retry`;
- `config-paper-network` salva, si annulla e cambia gli archi della Mappa.

**Test unitari:**
- `edges.test.ts`: `overviewEdges` (weak solo `tags` tolto; citazione + weak tenuta; top-2 reciproci sui non `tags`); `focusEdges` (tutti i `tags` del fuoco, nessun tetto; top-5 per gli altri);
- `network-evidence.test.ts`: `strength` sugli archi composti;
- `evidence-run` / `network-run`: `skipNetwork` non chiama il motore; `CANCELLED` dà gli archi di base con `networkCancelled`; `paper` senza cache dà `pending` e nessun calcolo; `paper` con cache filtra gli archi;
- `NetworkReasons` con un `rl` finto (gruppi, `aria-label` delle rilevanze, sezione nascosta in modalità `text`);
- `settingsIndex.test.ts`.

**E2e `tag-map.spec.ts`:**
- `helpers/annotations.ts` scrive in una cartella temporanea un file di annotazione per paper, dalla fixture `packages/graph/test-fixtures/network_v3_parity.json` (22 paper, id arXiv, etichette dai `names`), e crea i documenti con quegli id come fa `tag-network.spec.ts`;
- importa via IPC, costruisce la Mappa e la apre in blocchi;
- in `strong`, la sonda contiene solo archi non `weakOnly`, che coincidono con `graph:network` meno i weak;
- seleziona un paper con un vicino weak (preso da `graph:network`): la sonda include quell'arco;
- verifica `map-edge-legend`, `net-reason-row` con `data-strength` e il testo delle rilevanze;
- con `config-paper-network` = `text` la sonda non ha archi `tags`.

### T2 · Revisione, tagging dal testo intero e peso a mano (§2, §3)

**File:**
- core: `packages/core/src/ipc/channels/{review.ts,tagging.ts}`, `packages/core/src/ipc/names.ts`;
- ai: `packages/ai/src/mock.ts` (risposta finta di tagging v2 con 30 o più tag, metà nuovi, citazioni prese dal testo del prompt);
- main: `apps/desktop/src/main/ai/review.ts`, nuovo `apps/desktop/src/main/features/tagging/set-weight.ts` (+ test), `apps/desktop/src/main/features/tagging/index.ts`, `apps/desktop/src/main/ipc/handlers/tagging-handlers.ts`;
- renderer: `views/review/ReviewItem.tsx` (+ css di review), `views/library/{DocPanel.tsx,TagParts.tsx,LibraryView.tsx}`, nuovi `views/library/tags/TagWeight.tsx` e `views/ai/TaggingDialog.tsx`; `i18n/index.ts` (parte nuova `tagMeta`); parti `review`, `doc` e `tagMeta` (it, en);
- e2e: nuovo `e2e/tag-weights.spec.ts`;
- `tools/budgets.json` (voci `TaggingDialog` e `TagWeight`).

**Accettazione:**
- la revisione mostra i gruppi per peso, i dettagli con la citazione e accetta 40 tag nuovi in parte;
- `TaggingDialog` mostra la stima prima dell'invio, non ha un selettore di modello, blocca oltre il tetto e mostra il progresso;
- il peso a mano si salva, si annulla, toglie le chiavi fuse e rifiuta valori fuori scala o tag non diretti;
- i chip della scheda mostrano il peso e sono ordinati per peso.

**Test unitari:**
- `review.test.ts`: `keepNewTags` con 40 voci; `listReview` con `scores`;
- `set-weight.test.ts`: scrittura, `model: 'user'`, chiavi fuse tolte, un solo cambio, `undo` byte per byte, rifiuti;
- funzione pura `groupByWeight` (scatto alla scala, antenati, senza punteggi = piatto);
- `TaggingDialog` con un `rl` finto (`overCap` spegne Conferma; `deep` mostra Opus; nessun `<select>` di modello);
- `names.test.ts`.

**E2e `tag-weights.spec.ts`** (mock):
- "Approfondisci i tag con Opus" su un paper → la stima è visibile prima → conferma → "Rivedi le proposte";
- in revisione: gruppi `review-weight-group`, `review-tag-details` con una citazione, deseleziona 1 di più di 20 tag nuovi e accetta;
- sulla scheda un chip mostra `tag-weight`; si cambia a 0,4 e `documents:get` dà `tagMeta[id].relevance = 0.4`;
- Annulla riporta il valore precedente.

### T3 · Ricerca pesata e importatore (§4, §5)

**File:**
- core e search: `packages/core/src/ipc/channels/search.ts`, `packages/search/src/{sqlite-index.ts,query.ts}` (+ test);
- renderer: `views/library/{FacetBar.tsx,docQuery.ts,ResultList.tsx,DocViews.tsx,TaxonomyManager.tsx}`, nuovo `views/library/tags/AnnotationImport.tsx`, parti `library` e `taxonomy` (it, en);
- e2e: nuovo `e2e/tag-import.spec.ts`;
- `tools/budgets.json` (voce `AnnotationImport` e tetti totali di §7, messi qui una sola volta).

**Accettazione:**
- il filtro di peso minimo è spento di serie, vale solo con i tag scelti e ha il suo chip;
- il badge "Tag 0,8" compare solo nell'ordine per pertinenza;
- l'importatore mostra anteprima e rapporto con Annulla e Ordina (passo 4);
- un secondo import dice "nulla da cambiare".

**Test unitari:**
- `sqlite-index.test.ts`: `minTagWeight` con AND e con any, antenato con peso ridotto, `tagWeight` nel risultato, nessun cambio senza filtro;
- `docQuery`: il filtro si toglie quando non resta un tag incluso;
- `AnnotationImport` con un `rl` finto (Importa spento con 0 abbinati, rapporto, `changeId` null).

**E2e `tag-import.spec.ts`:**
- con l'helper di T1 e `dialogPath` sceglie la cartella → anteprima con i conteggi attesi → Importa → rapporto;
- Ordina apre `tag-cleanup-step-4` con i concetti nuovi in "Da sistemare";
- ricerca con un tag incluso e `tag-min-weight-0.8`: meno risultati di "Tutti", e i risultati mostrano `search-hit-weight`;
- un secondo import dice "nulla da cambiare".

## 9. Punti incerti (per il revisore e il supervisore)

1. **Modalità predefinita degli archi.** Resta `selected` (nessuna sorpresa per chi ha già scelto). La vista d'insieme richiesta, cioè strong + moderate, sta in "Forti". Si potrebbe partire da `strong` quando la vista usa la rete e l'utente non ha mai scelto; non lo propongo per non cambiare il comportamento a chi apre la Mappa ogni giorno.
2. **Nessun hit test sugli archi.** Le ragioni stanno nel pannello del paper, mentre forza e vicinanza stanno nella scheda al passaggio e nell'annuncio. Se il revisore vuole il passaggio sull'arco, serve una ricerca del segmento più vicino in `BlocksCanvas`: circa 1,5 KiB e più rischio con i fasci.
3. **Tagging v2 in blocco.** Oggi nessuna UI avvia `tagging:start`. Lo propongo con "Tagga dal testo intero…" su scheda e selezione, lasciando il campo "Tag" di `JobDialog` sul percorso di prima. In alternativa si può far passare quel campo per v2, con due stime in un solo dialogo: più coerente, ma è una modifica più grande a `JobDialog`.
4. **`NetworkReasons` usa l'ambito della libreria intera, non quello della Mappa.** Se la Mappa è su una cartella in modalità `tags` e la libreria in `text`, la sezione mostra comunque gli archi, purché la rete sia in cache. Il caso è raro, ed è accettato per non far passare l'ambito da `MapPanel` a `DocDetail`.
5. **Peso del tag scritto con `model: 'user'`.** La provenienza originale resta in `tagOrigin`, ma si perde il modello che aveva proposto il tag. L'alternativa è un campo `userRelevance` nello schema, cioè un cambio di modello dati che qui evito.
6. **Il filtro di peso non cambia i conteggi delle sfaccettature dei tag**, che contano i tag dei risultati a qualsiasi peso. È semplice e coerente con "tutti i tag restano", ma può sorprendere.

## 10. Decisioni proposte

- **D-587 · Mappa: vista d'insieme e strato di esplorazione.** La vista d'insieme ("Forti") mostra gli archi strong e moderate della rete, più citazioni, link e i top-2 reciproci di testo fra i paper senza tag. Gli archi weak, se non sono citazioni o link, compaiono solo attorno al paper in fuoco (selezionato, sotto il puntatore o sotto il cursore), insieme a tutti i suoi archi della rete, senza tetto (gli hub motivati restano). La forza si codifica con spessore e tratteggio (pieno 2,4 px, pieno 1,3 px, puntinato) e con il testo della legenda, mai con il solo colore. La regola sta in `edges.ts`: il main continua a mandare i weak, che servono allo strato di esplorazione e ai percorsi.
- **D-588 · Ragioni degli archi nel pannello del paper.** "Collegati per concetti" elenca i vicini per forza, con i concetti condivisi, le due rilevanze, il numero di paper e l'àncora (★ con testo). La sezione usa `graph:network { paper }`, che non avvia mai un calcolo (`pending` se la rete manca). Non c'è hit test degli archi sulla tela; la scheda al passaggio e l'annuncio dicono la forza del legame col selezionato.
- **D-589 · Progresso e annullamento della rete nella Mappa.** La barra compare solo se arrivano eventi di progresso. Annulla lascia la Mappa sugli archi di base e la rete non riparte da sola (`skipNetwork`) finché l'utente non preme "Calcola la rete".
- **D-590 · Revisione dei tag pesati.** I chip sono raggruppati per gradino di peso con titoli testuali; aspetto, ruolo e citazione stanno in un `<details>`; i tag nuovi sono in righe compatte con "Tutti" e "Nessuno". Il limite di 20 tag nuovi scelti in parte passa a `TAG_META_MAX` (300). Il peso non si modifica in revisione.
- **D-591 · Peso del tag a mano.** `tagging:setWeight` accetta solo i 5 gradini (0,2-1,0), su un tag diretto; scrive `model: 'user'`, toglie le chiavi dei nodi fusi del record ed è un solo cambio annullabile. Sulla scheda ogni chip mostra il peso, i chip sono ordinati per peso nella famiglia e il popover offre i 5 gradini con il loro nome.
- **D-592 · Tagging dal testo intero e "Approfondisci con Opus".** Un solo dialogo pigro mostra la stima (modello, fonte del testo, token, costo, tetti) prima di ogni invio, senza un selettore di modello: Sonnet di serie, Opus solo per un paper. Gli ingressi sono sulla scheda e sulla selezione della Libreria. Haiku non è mai offerto per i tag.
- **D-593 · Ricerca con peso minimo e indicatore.** Il filtro `minTagWeight` vale solo sui filtri di tag ed è spento di serie. Il badge testuale "Tag 0,8" compare nei risultati ordinati per pertinenza.
- **D-594 · Importatore delle annotazioni nell'interfaccia.** Il dialogo ha tre passi: scegli, anteprima senza scritture, rapporto con Annulla e con "Ordina i concetti nuovi", che apre il passo 4 del riordino guidato sulla colonna "Da sistemare".
- **D-595 · Controllo di `graph.paperNetwork`.** È nelle impostazioni della libreria (Automatica consigliata, Per concetti, Solo testo), raggiungibile anche dalla riga dello stato della rete nella Mappa.
- **D-596 · "Lascia decidere a Haiku" (D-512) resta.** Haiku sceglie fra proposte già fatte, con soli nomi, alias e conteggi; non produce tag né pesi.
- **D-597 · Budget dell'onda B.** JS totale del renderer da 2490 a 2530 KiB, totale da 2650 a 2695, entry del main da 1160 a 1163. Nuovi chunk a 16 KiB: `NetworkReasons`, `TaggingDialog`, `TagWeight`, `AnnotationImport`. JS iniziale del renderer e lazy del main invariati.
