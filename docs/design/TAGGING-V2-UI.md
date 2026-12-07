# Design onda B di TAGGING-V2: interfaccia dei tag pesati e della rete di paper

Stato: round 2, finale (architetto e revisore avversario Opus, 2026-12-07), con le decisioni del supervisore sui punti aperti (§9). Estende `docs/design/TAGGING-V2.md` (onda A, D-577..D-586) e chiude i punti aperti della sua §7. Identificatori in inglese; i testid sono fissati qui (regola di `CLAUDE.md`). Le decisioni proposte, da D-587 in poi, sono in fondo.

## 0. Principi e punto di partenza

Principi dell'utente, validi per tutto il documento:
- **Tutti i tag restano.** Un peso basso conta meno, ma nessun taglio predefinito lo nasconde: i filtri per peso partono spenti, la revisione parte con tutto spuntato e i gruppi per peso mostrano anche 0,2.
- **Gli hub motivati vanno bene.** Non c'è un tetto di grado: attorno al paper in fuoco si disegnano tutti i suoi archi della rete.
- **Obiettivo:** una rete di paper chiara e funzionante. La vista d'insieme mostra gli archi strong e moderate; quelli weak sono lo strato di esplorazione.
- **Leggerezza:** codice nuovo in chunk pigri, niente dipendenze nuove. Si riusano `Popover`, `Segmented`, `Dialog`, `ProgressBar` (`components/ui.tsx`), `Menu`, `<details>` nativo, `AiMark`, `DocLink` e `JobDialog`.
- **Accessibilità:** tastiera ovunque, con elementi nativi. La forza e il peso non sono mai codificati solo dal colore: si usano spessore, tratteggio e testo.

Cosa c'è già (verificato nel codice):
- `graph:evidence` restituisce già gli archi `tags` composti, con `weak: boolean` (`packages/graph/src/network-evidence.ts`). `filterKinds` li lega al chip `similar`. In `BlocksCanvas` (funzione di `MapCanvas.tsx`) `selectEdges` mette i weak nella modalità `strong` (top-2 reciproci) e nei top-5 del selezionato: è lo stato provvisorio da correggere (D-586).
- Gli archi di evidenza si disegnano solo in `drawBlocks` (`blocksDraw.ts`), cioè nella Mappa in blocchi, che è quella di apertura (D-510). Ogni arco è una curva tracciata con `stroke`: citazione `th.text` 1,5 px con pallino; tuo collegamento `th.accent` 1,8 px con pallino; somiglianza `th.muted` 1 px tratteggiata `[4,4]`, con alfa `edgeAlpha(w)`. `FreeCanvas` usa l'evidenza solo per scegliere le etichette e non cambia.
- La modalità degli archi è salvata in `localStorage` (`rl.map.edges`, con `useChoice` di `MapPanel.tsx`; di serie `selected`) ed è scritta anche nelle viste salvate.
- `graph:networkProgress` e `graph:networkCancel` esistono, ma nessuno li usa nel renderer. `runEvidence` attende la rete (fino a circa 22 s a N = 2000 la prima volta).
- Nessuna UI chiama `tagging:*`. `review:list` non porta i pesi dei tag (`ai.suggestedTagScores`). In `review:decide`, `keepNewTags` ha `.max(20)` e `index` `.max(19)`, mentre `suggestedNewTags` arriva a `TAG_META_MAX` (300).
- `JobDialog` (campo "Tag") passa per `jobs:*`: il modello si sceglie da un `<select>` e Haiku è rifiutato solo dal main.
- `graph.paperNetwork` esiste nello schema della libreria, ma non ha un controllo nell'interfaccia.

## 1. Mappa e rete (T1)

### 1.1 Regola degli archi (pura, `views/network/edges.ts`)

Definizioni su `EvEdge` (che riceve `strength?: 'strong'|'moderate'|'weak'`, §1.6):
- `isTags(e)` = `e.kinds` contiene `tags`.
- `weakOnly(e)` = `e.weak === true` e nessun `cites`/`linked`. Una citazione o un tuo collegamento non diventa mai "debole".
- `overviewEdges(adj)` = { `isTags(e)` e non `weakOnly(e)` } ∪ `selectEdges('strong')` calcolato sui soli archi **senza** `tags` (citazioni, link e testo fra paper non taggati: la regola di prima).
- `focusEdges(adj, ids)` = per ogni id in fuoco: `adj.get(id).slice(0, K_SELECTED)` ∪ **tutti** gli archi `isTags` di id, weak compresi, senza tetto.
- Il fuoco è formato da paper selezionato, paper sotto il puntatore e cursore della tastiera. Oggi conta solo i primi due: si aggiunge il cursore, così l'esplorazione funziona anche senza mouse.

Le tre modalità del controllo "Archi" esistente (`Segmented`, testid invariati):

| Modalità | Archi disegnati |
|---|---|
| `selected` (Del selezionato) | `focusEdges` |
| `strong` (Forti, la vista d'insieme) | `overviewEdges`, riuniti in fasci fra blocchi come oggi, ∪ `focusEdges`, sempre singoli e mai in fascio |
| `none` | nessuno |

**Modalità di serie (decisione del supervisore).** Se non c'è una scelta salvata in `rl.map.edges` e l'evidenza contiene archi `tags` (cioè `graph.paperNetwork` si risolve in `tags` per quell'ambito), la modalità è `strong`; altrimenti resta `selected`. In pratica `useChoice` restituisce `null` quando non c'è nulla di salvato, e `edgeMode = salvata ?? (haTags ? 'strong' : 'selected')`. Un clic sul controllo salva la scelta, come oggi. `map-blocks.spec.ts` usa una libreria senza tag e quindi non cambia.

Così un weak non compare mai nella vista d'insieme. E un paper che ha solo vicini weak non sembra isolato: appena è in fuoco li mostra, e `isolatedOf` (`gaps.ts`) continua a contare ogni tipo di arco. Senza archi `tags` (libreria non taggata, o modalità `text`), `selected` e `none` sono identici a oggi. In `strong` il paper in fuoco mostra ora anche i suoi archi: è voluto ed è scritto nella decisione.

### 1.2 Disegno (`blocksDraw.ts`)

Gli archi della rete hanno il colore della somiglianza di oggi (`th.muted`, alfa `edgeAlpha(e.e)`, quindi 0,57, 0,45 e 0,32 nel tema chiaro e almeno 0,3 in quello scuro, come D-379). Si distinguono dalla citazione, che è `th.text` con il pallino. La forza si legge da spessore e tratteggio:

| Arco | Tratto |
|---|---|
| strong | pieno, 2,4 px |
| moderate | pieno, 1,3 px |
| weak | puntinato `[1.5, 3.5]`, 1 px, estremi tondi |
| testo (`similar`) | tratteggiato `[4, 4]`, 1 px (invariato) |
| citazione / tuo collegamento | invariati |

Un arco che è citazione e anche `tags` si disegna come citazione. La sonda e2e `__rlMapProbe` aggiunge `strength` e `weak` a ogni arco singolo, e `bundled: Array<{ a, b, weak }>` con le coppie dentro i fasci (oggi dà solo il loro numero).

### 1.3 Legenda e stato della rete (`MapSide.tsx`)

Sotto "Archi" compare una legenda `<ul data-testid="map-edge-legend">`. Ogni voce ha un campione SVG di 20×8 px (`aria-hidden`), con lo stesso tratto della tela, e un testo: "Forte", "Media", "Debole · solo attorno al paper in fuoco" (`map-edge-legend-strong|moderate|weak`), poi "Testo simile", "Citazione" e "Tuo collegamento". Le voci della rete compaiono solo se l'evidenza contiene archi `tags`. In quel caso il chip `map-ev-similar` prende l'etichetta "Concetti e testo" (la chiave del filtro resta `similar`) e una riga `map-net-mode` dice "Rete dei paper: per concetti (tag) · Cambia". "Cambia" (`map-net-settings`) porta alla riga di §1.7 con `goTo('settings', { focus: 'paperNetwork' })`.

### 1.4 Ragioni degli archi (pannello del paper)

Non c'è un hit test degli archi sulla tela (decisione del supervisore): sarebbe superficie nuova, fragile con i fasci.

**Pannello del paper** (`DocDetail` di `NetworkView.tsx`). Una sezione nuova `NetworkReasons` (chunk pigro, parte `network`) sta sopra "Simili", con il titolo "Collegati per concetti (N)" (`net-reasons`) e sotto la riga fissa "Nella rete dell'intera libreria". La rete è sempre quella della libreria intera (decisione del supervisore). `DocDetail` non conosce l'ambito della Mappa, quindi la riga compare sempre: costa meno che passare l'ambito e non inganna mai. Le righe sono raggruppate per forza (prima Forti, poi Medie, poi "Deboli · esplorazione") e ordinate per `score` decrescente. Ogni riga (`net-reason-row`, `data-doc-id`, `data-strength`) contiene:
- il `DocLink` del vicino (un clic lo apre nel pannello, come in "Simili");
- la forza in testo ("Forte", "Media", "Debole");
- fino a 4 concetti (`net-reason-concept`, `data-anchor`) nel formato "Quantum walks 1,0 · 0,8 ★ · in 3 paper", con `aria-label` "rilevanza 1,0 qui e 0,8 nell'altro paper; àncora: concetto raro e centrale in entrambi; in 3 paper".

La stella ★ ha sempre accanto un testo nascosto per i lettori di schermo, e una riga sotto il titolo la spiega. Con la modalità `text` la sezione non compare. Se il paper non ha archi, si vede una sola riga `hint`: "Nessun legame per concetti (pochi tag in comune)". Se la rete non è in cache (`pending`), la riga dice: "La rete dei paper non è ancora pronta: si calcola aprendo la Mappa".

**Scheda al passaggio e annuncio.** Quando il punto sotto il puntatore o sotto il cursore è un vicino del selezionato tramite un arco `tags`, la `DocCard` e l'annuncio `map-focus` aggiungono "· legame forte col selezionato" (oppure medio o debole). La stringa si accoda alla prop `topic` che `MapCanvas.tsx` già passa: non si tocca `HoverCard.tsx`, e basta l'`EvEdge` già in memoria, senza chiamate.

**Contratto** (`graph:network`): la richiesta riceve `paper?: documentId`. Con `paper` il main **non avvia mai un calcolo**. Prende la rete solo dalla memoria o dalla cache su disco, con la chiave attuale; restituisce solo gli archi che toccano il paper, oppure `pending: true` (nuovo campo opzionale di `PaperNetworkResult`) se la rete non c'è. Così aprire un pannello non lancia 20 s di lavoro.

### 1.5 Progresso e Annulla (`MapPanel.tsx`)

La riga di progresso compare solo se, mentre `graph:evidence` è in attesa, arriva almeno un evento `graph:networkProgress`. Una rete già in cache non ne manda, quindi niente lampeggi. La riga `map-net-progress` (`role="status"`) sta sopra la tela: "Calcolo della rete dei paper…", poi una `ProgressBar` con `done`/`total` e il pulsante **Annulla** (`map-net-cancel`), che chiama `graph:networkCancel`. Dopo il clic il pulsante diventa "Annullamento…" e si disabilita, perché il worker ha 5 s di grazia (D-586). La riga sparisce quando l'evidenza arriva.

Dopo l'annullamento `runEvidence` cattura `CANCELLED` dalla rete e restituisce gli archi di base, cioè citazioni, link e testo, con `networkCancelled: true` nella risposta. La Mappa resta utilizzabile e mostra la riga `map-net-cancelled`: "Rete dei paper annullata: si vedono citazioni, collegamenti e somiglianza del testo. [Calcola la rete]" (`map-net-retry`). Finché la riga c'è, le richieste successive (soglia, ambito) mandano `skipNetwork: true`, così il calcolo non riparte da solo. "Calcola la rete" toglie la riga e richiede di nuovo l'evidenza. Un cambio di libreria azzera lo stato. Un limite noto: `graph:path` attende ancora la rete.

### 1.6 Contratti di T1 (`packages/core/src/ipc/channels/graph.ts`)

Le risposte sono validate con `safeParse` e zod toglie i campi che non conosce: ogni campo nuovo va quindi negli schemi.
- `evidenceEdgeSchema` riceve `strength?: z.enum(['strong','moderate','weak'])`. `composeEvidence` lo scrive sugli archi `tags` da `t.strength`.
- La richiesta di `graph:evidence` riceve `skipNetwork?: boolean` e la risposta `networkCancelled?: boolean`.
- La richiesta di `graph:network` riceve `paper?: documentId` e il risultato `pending?: boolean`. L'handler passa già la richiesta così com'è.

### 1.7 Impostazione `graph.paperNetwork` (`settings/LibraryConfigSection.tsx`)

È una `Row` (`sid="paperNetwork"`, registrata in `settingsIndex.ts`) con un `<select>` (`config-paper-network`):
- "Automatica (consigliata): per concetti quando il 70 % dei paper ha almeno 3 tag";
- "Per concetti (tag)";
- "Solo testo".

Si salva con `patch({ graph: { paperNetwork } })` (`graph` ha solo quel campo) e si annulla come la lingua (`undoable`). L'aiuto dice che la rete per concetti si calcola una volta e poi resta in cache. `MapPanel` legge il valore da `useApp().config` e lo mette fra le dipendenze dell'effetto dell'evidenza.

## 2. Revisione dei tag e un solo percorso di tagging (T2)

### 2.1 Revisione (`views/review/ReviewItem.tsx`)

**Contratto.** L'elemento `tags` di `review:list` riceve `scores?: Array<{ id, weight, meta? }>`, preso da `ai.suggestedTagScores.value` (`listReview` in `main/ai/review.ts`). In `review:decide`, `keepNewTags` passa a `.max(TAG_META_MAX)` e `index` a `.max(TAG_META_MAX - 1)`: **il limite di 20 sparisce**. Il main controlla già che l'indice esista.

**Nomi dei gradini** (parte i18n nuova `tagMeta`, condivisa con §3): 1,0 "Principale", 0,8 "Centrale", 0,6 "Sostanziale", 0,4 "Minore", 0,2 "Menzione". Non si usa "Citazione", che nella Mappa è un tipo di arco. Nella stessa parte stanno gli 11 aspetti e i 10 ruoli.

**Campo `tags`.**
- I chip restano dei toggle, tutti accesi di serie (si tengono tutti). Sono raggruppati per gradino di peso, con un titolo testuale per ogni gruppo (`review-weight-group`, `data-weight`), per esempio "Centrale · 0,8".
- Il peso si arrotonda al gradino più vicino di `RELEVANCE_SCALE`. Un tag con `origin: 'ancestor'` va nel gruppo del suo peso, con il segno "↑ antenato".
- Senza `scores` (proposte vecchie) l'elenco resta piatto come oggi, quindi `review.test.ts` e `ai-review.spec.ts` non cambiano qui.
- Sotto i chip c'è `<details data-testid="review-tag-details">` "Dettagli: aspetto, ruolo, estratto". Ogni riga `review-tag-detail-row` contiene etichetta, aspetto, ruolo, l'estratto tra « » e la sezione in corsivo. Gli estratti sono testo (`safeText`), mai HTML.

**Campo `newTags`** (fino a 300 righe). Ogni riga diventa compatta: casella "tieni" (`review-newtag-keep`), etichetta, peso (`review-newtag-weight`, per esempio "0,8 · centrale"), aspetto e un `<details>` "Modifica" (`review-newtag-edit`). Dentro ci sono i campi di oggi (`review-newtag-label`, `-parent`, `-aliases`), la definizione e l'estratto. I campi del `<details>` si montano solo quando è aperto (stato da `onToggle`): 300 righe con un `<select>` di N nodi ciascuna farebbero un DOM pesante. `review.test.ts` apre il `<details>` prima di cambiarli. In testa ci sono i pulsanti **Tutti** e **Nessuno** (`review-newtag-all`, `review-newtag-none`). Non c'è un "togli sotto 0,4": sarebbe un taglio.

Il peso **non si modifica in revisione**: si accetta quello dell'AI e lo si corregge poi sulla scheda (§3). Accettare una proposta non tocca mai il `tagMeta` dei tag già presenti (`metaOnAccept`), quindi un peso messo a mano non si perde con un nuovo tagging.

### 2.2 Il campo "Tag" di `JobDialog` passa per tagging v2 (decisione del supervisore)

C'è **un solo percorso**: niente `TaggingDialog` e niente voce "Tagga dal testo intero". Gli ingressi restano quelli di oggi: "Proponi…" della scheda (`doc.propose`) e della selezione (`selection-propose`).
- **Stima.** Con `tags` spuntato, `JobDialog` chiama `tagging:estimate { docIds }`. In parallelo chiama `jobs:estimate` per gli altri campi, solo se ce ne sono. Nel riquadro della stima, il blocco `job-tagging-estimate` "Tag dal testo intero" mostra: il modello in sola lettura (`tagging-model`, Sonnet); la fonte ("HTML di arXiv quando c'è, altrimenti il testo del PDF"); i paper da inviare e quelli rifiutati, con il motivo; i token in entrata e in uscita; il costo (`tagging-cost`) o "prezzo non noto"; il tetto del lavoro e quello mensile, con la spesa del mese. Con `overCap` compaiono `ErrorNote` (`tagging-over-cap`) e Conferma spento.
- **Modello.** I `<select>` di modello e ragionamento valgono solo per gli altri campi e si nascondono quando è spuntato solo `tags`. Si toglie il ripiego "tag → Sonnet" di oggi (righe 46-47). **Haiku non è mai raggiungibile per i tag dall'interfaccia**; il main lo rifiuta comunque (D-579).
- **Rigenera.** Senza Rigenera, il tagging v2 salta i paper che hanno già un tagging dal testo intero (`tagging` sul documento) e la stima li conta fra i saltati; con Rigenera li rifà. Così "Tag" può restare spuntato di serie anche su selezioni grandi senza ripagare lavoro già fatto (decisione del supervisore).
- **Conferma** (`job-confirm`) chiama `tagging:start { docIds, confirmed: true }` e poi `jobs:start` per gli altri campi. Se il secondo fallisce, l'errore compare nel dialogo e il tagging già partito continua.
- **Approfondisci con Opus.** Nel gruppo AI del menu della scheda c'è la voce "Approfondisci i tag con Opus…" (`doc-tagging-deep`). Apre lo stesso `JobDialog` con `deep`, che mostra solo il blocco dei tag, con `tagging:estimate { docIds: [id], deep: true }` e la riga "Le proposte di Opus sostituiscono quelle in attesa di questo paper; i tag già accettati non cambiano". Conferma chiama `tagging:deepen`.
- **Progresso.** Il dialogo si chiude dopo la conferma, come oggi. `JobsProvider` (`lib/jobs.tsx`) segue anche `tagging:progress`, con uno stato suo che `refresh` non cancella. `ActivityRows.tsx` mostra una seconda riga con lo stesso componente: `tagging-indicator`, `tagging-cancel` (che chiama `tagging:cancel`) e `tagging-review` (che apre Revisione). Le stringhe sono quelle di `jobs.*`, più una chiave nel nucleo per l'etichetta.
- `jobs:*` con il campo `tags` resta nel main com'è (nessuna UI lo usa più).

**Misura onesta del cambio.** In `JobDialog.tsx` (183 righe) si aggiungono circa 70 righe: seconda stima, blocco dei tag, doppio avvio e modalità `deep`. Si aggiungono anche circa 25 righe fra `lib/jobs.tsx` e `ActivityRows.tsx`, e vanno rifatti alcuni casi di `jobs.test.ts`, il finto `testing/memoryWork.ts` e il passo 2 di `ai-review.spec.ts`, che deve aspettare `tagging-indicator`. È medio e sta tutto in T2, che per questo cede il peso a mano a T3.

## 3. Peso a mano (T3)

**Contratto** `tagging:setWeight { docId, tagId, relevance } → { changeId }`. `relevance` deve stare in `RELEVANCE_SCALE` (refine). `tagId` è l'id risolto del nodo, e il documento deve portare quell'id o uno dei suoi `mergedFrom` fra i `tags` diretti (stessa regola di `metaKeys`), altrimenti `INVALID_REQUEST`. Il main (file nuovo `features/tagging/set-weight.ts`, esportato dal chunk pigro `tagging`):
- parte dal dettaglio migliore, `tagMetaOf(rec, tagId, mergedFrom)`, così aspetto, ruolo ed estratto di un id fuso non si perdono, e scrive `tagMeta[tagId] = { ...quello, relevance, model: 'user', at: now }`. Un tag messo a mano, senza meta, riceve `{ relevance, model: 'user', at }`;
- **toglie le chiavi dei `mergedFrom`** da quel record, perché `tagWeightOf` prende il massimo e un peso vecchio più alto vincerebbe;
- registra un solo cambio annullabile ("Peso del tag"). Il record cambia, quindi indice e rete si aggiornano da soli. `tagOrigin` non cambia: la provenienza resta lì, e `model: 'user'` dice solo chi ha dato il peso (decisione del supervisore).

**Scheda del documento** (`DocPanel.tsx`, `TagParts.tsx`):
- `TagChip` riceve `weight?` e `onWeight?`. Con entrambi mostra il pulsante `tag-weight` con il numero ("0,8"; "1,0" in grigio tenue) e un `aria-label` come "Peso 0,8, centrale: cambia". Il numero è su ogni chip della scheda. Gli altri usi di `TagChip` non cambiano.
- Il peso si legge con `tagWeightOf(doc, node.id, node.mergedFrom)`, con il nodo risolto (`resolveId`): un record può ancora portare un id fuso. Dentro ogni famiglia i chip sono ordinati per peso decrescente, e a parità nell'ordine di oggi.
- Il clic apre il chunk pigro `TagWeight`, un `Popover` (`tag-weight-pop`) con 5 pulsanti in colonna (`tag-weight-option`, `data-value`, `aria-pressed` sul valore attuale): "1,0 Principale" … "0,2 Menzione". Sono pulsanti e non radio, perché con le frecce un gruppo radio scriverebbe un cambio a ogni passo. Sotto, in sola lettura, ci sono aspetto, ruolo, estratto, chi ha dato il peso (modello, `import` o "tu") e la data.
- Un clic salva subito. Compare l'avviso "Peso cambiato · Annulla", che chiama `history:undo { changeId }`, e il focus torna al chip. Esc chiude senza cambiare nulla.

## 4. Ricerca (T3)

**Filtro** `minTagWeight?: 0.2..1` in `searchFiltersSchema`. Vale **solo per i filtri di tag**:
- con `tags` (AND), ogni tag richiesto deve avere `doc_tag.weight ≥ min`;
- con `tagsAny`, basta uno dei tag.

Un antenato ha nell'indice un peso già ridotto (0,7^distanza, D-586), quindi il filtro su un tag genitore segue la stessa scala dell'ordinamento. I conteggi delle sfaccettature dei tag ignorano il filtro di peso (decisione del supervisore): contano i tag dei risultati a qualsiasi peso, e l'aiuto del controllo lo dice.

Il risultato riceve `tagWeight?: number`: è `T(d)` quando è > 0, lo stesso valore che entra in `bm25 × (1 + 0,5·T)`.

**Interfaccia.**
- Nel popover dei tag (`TagPopover` in `FacetBar.tsx`) c'è un `Segmented` "Peso minimo" (`tag-min-weight`, opzioni `tag-min-weight-<v>`): **Tutti** (di serie, nessun filtro), "≥ 0,4", "≥ 0,6", "≥ 0,8" e "1,0". Senza un tag incluso è disabilitato e lo dice: "Vale per i tag scelti sopra".
- `BrowseState.tags` riceve `minWeight?`. Il filtro attivo è un chip rimovibile "Peso ≥ 0,6" (`filter-chip-min-weight`), e "Cancella filtri" lo azzera.
- **Indicatore** in `ResultList` e nella vista elenco di `DocViews`: con la ricerca attiva e `tagWeight` presente compare un badge di solo testo "Tag 0,8" (`search-hit-weight`), con `title` "Rilevanza del tag cercato in questo paper: centrale (0,8)". Compare solo nell'ordine "pertinenza".

## 5. Importatore delle annotazioni (T3)

**Ingresso.** Nella gestione dei tag c'è il pulsante **Importa annotazioni…** (`tax-annot-import`), accanto a `tax-pack-open`. Apre il chunk pigro `AnnotationImport`, un `Dialog` (`annot-dialog`) in tre stati.
1. **Scegli.** "Scegli una cartella…" (`annot-choose-folder`, cioè `dialog:chooseFolder` con `resource-folder`) oppure "Scegli un file…" (`annot-choose-files`, con `resource-file`). Il percorso scelto si mostra abbreviato.
2. **Anteprima** (`annot-preview`, `tagging:importPreview`, che non scrive nulla). Mostra i conteggi in righe di testo:
   - file letti;
   - paper abbinati (`annot-matched`);
   - non abbinati (`annot-unmatched`), con l'elenco "file · id · nessun paper / più paper" in un `<details>`;
   - file non validi (`annot-invalid`), con il motivo, in un `<details>`;
   - tag nuovi (`annot-new`), riusati (`annot-reused`) e già presenti (`annot-present`), con la nota "restano come sono, con il loro peso";
   - concetti nuovi (`annot-nodes`), con la nota "senza un tag più ampio vanno in Da sistemare".

   Il pulsante **Importa** (`annot-confirm`) è spento se `matched === 0`.
3. **Rapporto** (`annot-report`, `tagging:import`). Mostra i documenti cambiati e i concetti creati, poi due azioni:
   - **Annulla l'importazione** (`annot-undo`, `history:undo { changeId }`; un `CONFLICT` si mostra con `ErrorNote`);
   - **Ordina i concetti nuovi** (`annot-sort`): chiude il dialogo e apre il riordino guidato al **passo 4** (Famiglie e gerarchia) con `setCleanup({ step: 4 })`, che esiste già in `TaxonomyManager`. L'importazione resta annullabile dalla cronologia.

   Con `changeId === null` il rapporto dice "Nulla da cambiare: questi file erano già stati importati" e mostra solo Chiudi.

Gli errori (`AppError`) si mostrano con `ErrorNote` nello stato corrente. Il dialogo segue lo schema `Dialog` di `ImportDialog`: focus trap ed Esc.

## 6. "Lascia decidere a Haiku" (D-512): resta

Risposta alla domanda aperta: **resta ammesso**, come già scritto in D-579. Haiku sceglie fra proposte già fatte (unire o no, quale nome, quale genitore) e riceve solo nomi, alias e conteggi, mai il testo dei paper. Non crea tag e non dà pesi, e l'interfaccia non cambia. Il divieto di Haiku vale per ogni via che **produce** tag e pesi. Dopo §2.2 nell'interfaccia ne resta una sola, `tagging:*`; `jobs:*` con `tags` resta rifiutato dal main.

## 7. Leggerezza e budget

Misure attuali (`check-budget` sulla build di `main` `1e15d92`, 2026-12-07): JS totale del renderer 2484,0 su 2490 KiB; totale 2645,2 su 2650; JS iniziale 371,1 su 396; entry del main 1157,9 su 1160; lazy del main 761,8 su 770; chunk `JobDialog` 5,8 KiB (senza tetto proprio).

| Pezzo | Dove | Stima (KiB, minificato) |
|---|---|---|
| `NetworkReasons` | nuovo chunk (T1) | 3 |
| Regole e disegno degli archi, legenda, progresso, sonda, impostazione | `NetworkView`, `Settings` (T1) | +4,5 |
| Revisione pesata, righe compatte | `ReviewView` (T2) | +2,5 |
| Tagging v2 in `JobDialog`, voce Opus | `JobDialog`, `DocPanel` (T2) | +3 |
| Riga del tagging in Attività | JS iniziale (T2) | +0,6 |
| `TagWeight` | nuovo chunk (T3) | 2 |
| `AnnotationImport` | nuovo chunk (T3) | 5 |
| Chip pesati, filtro, badge, pulsante d'importazione | chunk esistenti (T3) | +2,5 |
| Stringhe it + en (`network`, `settings`, `review`, `jobs`, `doc`, nuova `tagMeta`, `library`, `taxonomy`) | parti | +9 |
| CSS (legenda, gruppi, chip, badge) | | +2 |

In tutto sono circa 32 KiB di JS e 2 di CSS. Il JS iniziale cresce solo di circa 0,6 KiB (riga di Attività e una chiave del nucleo).

**Richieste di budget** (D-487), con circa il 10 % di margine. Le applica il supervisore in un solo commit su `main` **prima** di T1 e T2, così nessun compito tocca `tools/budgets.json`:
- `renderer.totalJsKB` da 2490 a **2530** KiB;
- `renderer.totalKB` da 2650 a **2695** KiB;
- in `renderer.chunkCapsKB`: `NetworkReasons`, `TagWeight` e `AnnotationImport` a 16 KiB ciascuno;
- `main.entryJsKB` da 1160 a **1164** KiB (campi negli schemi di `graph`, `review` e `search`, il canale `tagging:setWeight` e il ramo di tagging v2 del finto `mock.ts`, che sta nell'entry);
- `main.lazyJsKB` resta 770 (attesi circa 765: `set-weight` nel chunk `tagging`, e le modifiche a `evidence-run` e `network-run`);
- `renderer.initialJsKB` resta 396.

Tetto per compito sul JS totale del renderer: T1 al più +12, T2 al più +10, T3 al più +14 KiB.

## 8. Compiti

Tre compiti, implementati da Sonnet in worktree (regola di `CLAUDE.md`). L'ordine è **T1 ∥ T2**, poi **T3** dopo il merge di entrambi. T3 riusa l'helper e2e di T1 e tocca `DocPanel.tsx` dopo T2. I file di proprietà di T1 e T2 sono disgiunti, e le chiavi i18n stanno solo nelle parti indicate. Ogni compito scrive i suoi test e non li esegue (D-443): verifica `typecheck`, `build`, `check:budget` e `check:generality`. Gli e2e sono headless e senza AI né rete veri: `RL_AI_PROVIDER=mock` e `launchApp({ offline: true })`. Con `offline` la lettura dell'HTML di arXiv fallisce e si ripiega sul PDF.

### T1 · Rete e Mappa (§1)

**File:**
- core e graph: `packages/core/src/ipc/channels/graph.ts`; `packages/graph/src/network-evidence.ts` (+ test);
- main: `apps/desktop/src/main/graph/{evidence-run.ts,network-run.ts}` (+ test);
- renderer: `views/network/{edges.ts,evidenceEdges.test.ts,blocksDraw.ts,MapCanvas.tsx,MapSide.tsx,MapPanel.tsx,NetworkView.tsx,network.css}`, il nuovo `views/network/NetworkReasons.tsx`, `settings/{LibraryConfigSection.tsx,settingsIndex.ts,settingsIndex.test.ts}`, e le parti i18n `network` e `settings` (it, en);
- e2e: i nuovi `e2e/helpers/annotations.ts` e `e2e/tag-map.spec.ts`.

**Accettazione:**
- in `strong` nessun arco `weakOnly` è disegnato, né singolo né in un fascio;
- con un paper in fuoco (selezionato, puntatore o cursore) compaiono tutti i suoi archi `tags`, weak compresi;
- senza archi `tags` i disegni di `selected` e `none` sono identici a oggi, e `map-blocks.spec.ts` resta verde;
- senza una scelta salvata, la modalità è `strong` se ci sono archi `tags` e `selected` altrimenti;
- la legenda e i tratti codificano la forza senza colore;
- `NetworkReasons` mostra forza, concetti, le due rilevanze, l'àncora e la riga "intera libreria", e con `paper` il main non avvia mai un calcolo;
- progresso e Annulla funzionano; dopo Annulla la Mappa mostra gli archi di base e non ricalcola finché non si preme `map-net-retry`;
- `config-paper-network` salva, si annulla e cambia gli archi della Mappa.

**Test unitari:**
- `evidenceEdges.test.ts` (esteso): `overviewEdges` (un weak solo `tags` è tolto; citazione + weak è tenuta; top-2 reciproci sui non `tags`) e `focusEdges` (tutti i `tags` del fuoco senza tetto; top-5 per gli altri);
- `network-evidence.test.ts`: `strength` sugli archi composti;
- `evidence-run` e `network-run`: `skipNetwork` non chiama il motore; `CANCELLED` dà gli archi di base con `networkCancelled`; `paper` senza cache dà `pending` senza calcolo; `paper` con la cache filtra gli archi;
- `NetworkReasons` con un `rl` finto: gruppi, `aria-label` delle rilevanze, riga "intera libreria", sezione nascosta in modalità `text`;
- `settingsIndex.test.ts`.

**E2e `tag-map.spec.ts`:**
- `helpers/annotations.ts` scrive in una cartella temporanea un file di annotazione per paper, preso dalla fixture `packages/graph/test-fixtures/network_v3_parity.json` (22 paper, id arXiv o DOI, etichette dai `names`). Poi crea i documenti con quegli id, come fa `tag-network.spec.ts`, ma senza `RL_ANNOTATIONS_DIR`;
- importa via IPC, costruisce la Mappa e la apre in blocchi; `map-edges-mode` dice `strong`;
- la sonda (archi singoli e `bundled`) non contiene archi `weakOnly`, e ogni arco non weak di `graph:network` vi compare;
- seleziona un paper con un vicino weak (preso da `graph:network`): la sonda include quell'arco;
- verifica `map-edge-legend`, `net-reason-row` con `data-strength` e il testo delle rilevanze;
- con `config-paper-network` = `text`, la sonda non ha archi `tags`.

### T2 · Revisione pesata e un solo percorso di tagging (§2)

**File:**
- core: `packages/core/src/ipc/channels/review.ts`;
- ai: `packages/ai/src/mock.ts`. Si aggiunge una risposta finta di tagging v2 che scatta **solo** con lo schema del tagging v2: 30 o più tag, metà nuovi, estratti presi dal testo del prompt. Le risposte degli altri schemi non cambiano;
- main: `apps/desktop/src/main/ai/review.ts` (+ test);
- renderer: `views/review/{ReviewItem.tsx,ReviewHub.tsx,review.test.ts}` (`ReviewHub` carica la parte `tagMeta`), `views/inbox/inbox.css`, `views/ai/{JobDialog.tsx,jobs.test.ts}`, `lib/jobs.tsx`, `shell/ActivityRows.tsx`, `testing/memoryWork.ts`, `views/library/DocPanel.tsx` (solo la voce `doc-tagging-deep`), `i18n/index.ts` (parte nuova `tagMeta`), le parti `review`, `jobs`, `doc` e `tagMeta` (it, en) e una chiave nel nucleo `it.json`/`en.json`;
- e2e: `e2e/ai-review.spec.ts` (aspetta anche `tagging-indicator`) e il nuovo `e2e/tag-weights.spec.ts`.

**Accettazione:**
- la revisione mostra i gruppi per peso con i nomi dei gradini, i dettagli con l'estratto, e accetta in parte 40 tag nuovi;
- con `tags` spuntato `JobDialog` mostra la stima del tagging prima dell'invio, non offre un modello per i tag, si blocca oltre il tetto, avvia `tagging:start` e la riga di Attività segue il progresso e annulla;
- "Approfondisci i tag con Opus" mostra Opus e chiama `tagging:deepen`.

**Test unitari:**
- `review.test.ts` (main): `keepNewTags` con 40 voci, `listReview` con `scores`;
- la funzione pura `groupByWeight`: scatto alla scala, antenati, senza punteggi resta piatto;
- `jobs.test.ts`: con `tags` si chiamano `tagging:estimate` e `tagging:start` e mai `jobs:*` con `tags`; `overCap` spegne Conferma; nessun `<select>` di modello con solo `tags`; `deep` mostra Opus e chiama `deepen`; la riga `tagging-indicator` segue gli eventi e Annulla chiama `tagging:cancel`.

**E2e `tag-weights.spec.ts`** (mock):
- "Approfondisci i tag con Opus" su un paper → la stima è visibile prima → conferma → `tagging-indicator` arriva a fatto → `tagging-review`;
- in revisione: gruppi `review-weight-group`, `review-tag-details` con un estratto; si deseleziona 1 di più di 20 tag nuovi e si accetta.

### T3 · Peso a mano, ricerca pesata e importatore (§3, §4, §5)

**File:**
- core e search: `packages/core/src/ipc/channels/{tagging.ts,search.ts}`, `packages/core/src/ipc/names.ts`, `packages/search/src/{sqlite-index.ts,query.ts}` (+ test);
- main: il nuovo `apps/desktop/src/main/features/tagging/set-weight.ts` (+ test), `features/tagging/index.ts`, `ipc/handlers/tagging-handlers.ts`;
- renderer: `views/library/{DocPanel.tsx,TagParts.tsx,library.css,FacetBar.tsx,docQuery.ts,ResultList.tsx,DocViews.tsx,TaxonomyManager.tsx}`, i nuovi `views/library/tags/{TagWeight.tsx,AnnotationImport.tsx}`, e le parti `doc`, `library` e `taxonomy` (it, en);
- e2e: il nuovo `e2e/tag-import.spec.ts`.

**Accettazione:**
- il peso a mano si salva, si annulla, toglie le chiavi fuse senza perdere il dettaglio e rifiuta valori fuori scala o tag non diretti; i chip mostrano il peso e sono ordinati per peso;
- il filtro di peso minimo è spento di serie, vale solo con i tag scelti e ha il suo chip;
- il badge "Tag 0,8" compare solo nell'ordine per pertinenza;
- l'importatore mostra l'anteprima e il rapporto con Annulla e Ordina (passo 4), e un secondo import dice "nulla da cambiare".

**Test unitari:**
- `set-weight.test.ts`: scrittura, `model: 'user'`, chiavi fuse tolte con il dettaglio tenuto, un solo cambio, `undo` byte per byte, rifiuti, `tagOrigin` invariato;
- `sqlite-index.test.ts`: `minTagWeight` con AND e con any, antenato con peso ridotto, `tagWeight` nel risultato, nessun cambio senza filtro;
- `docQuery`: il filtro si toglie quando non resta un tag incluso;
- `AnnotationImport` con un `rl` finto: Importa spento con 0 abbinati, rapporto, `changeId` null;
- `names.test.ts`.

**E2e `tag-import.spec.ts`** (offline, senza AI):
- con l'helper di T1 e `dialogPath` sceglie la cartella → anteprima con i conteggi attesi → Importa → rapporto;
- Ordina apre `tag-cleanup-step-4`;
- ricerca con un tag incluso e `tag-min-weight-0.8`: meno risultati che con "Tutti", e i risultati mostrano `search-hit-weight`;
- sulla scheda un chip mostra `tag-weight`; si cambia a 0,4 e `documents:get` dà `tagMeta[id].relevance = 0.4`; Annulla riporta il valore precedente;
- un secondo import dice "nulla da cambiare".

## 9. Punti aperti chiusi dal supervisore

1. Modalità di serie degli archi: "Forti" quando la rete in uso è quella dei tag e non c'è una scelta salvata (§1.1).
2. Nessun hit test sugli archi (§1.4).
3. Un solo percorso di tagging: il campo "Tag" di `JobDialog` passa per `tagging:start`, con la stima prima; l'unico ingresso in più è "Approfondisci con Opus", che apre lo stesso dialogo (§2.2, in T2).
4. Le ragioni usano la libreria intera e il pannello lo dice sempre (§1.4).
5. Il peso a mano scrive `model: 'user'` e la provenienza resta in `tagOrigin` (§3).
6. I conteggi delle sfaccettature dei tag ignorano il filtro di peso, ed è scritto nell'aiuto (§4).

## 10. Decisioni proposte

- **D-587 · Mappa: vista d'insieme e strato di esplorazione.** La vista d'insieme ("Forti") mostra gli archi strong e moderate della rete, più citazioni, link e i top-2 reciproci di testo fra i paper senza tag. Un arco weak che non è citazione né link compare solo attorno al paper in fuoco (selezionato, sotto il puntatore o sotto il cursore), insieme a tutti i suoi archi della rete, senza tetto: gli hub motivati restano. "Forti" è la modalità di serie quando la rete in uso è quella dei tag e l'utente non ha scelto. La forza si codifica con spessore e tratteggio (pieno 2,4 px, pieno 1,3 px, puntinato) e con il testo della legenda, mai con il solo colore. La regola sta in `edges.ts`; il main continua a mandare i weak.
- **D-588 · Ragioni degli archi nel pannello del paper.** "Collegati per concetti" elenca i vicini per forza, con i concetti condivisi, le due rilevanze, il numero di paper e l'àncora (★ con testo), e dice che la rete è quella dell'intera libreria. La sezione usa `graph:network { paper }`, che non avvia mai un calcolo (`pending` se la rete manca). Non c'è hit test sugli archi; la scheda al passaggio e l'annuncio dicono la forza del legame col selezionato.
- **D-589 · Progresso e annullamento della rete nella Mappa.** La barra compare solo se arrivano eventi di progresso. Annulla lascia la Mappa sugli archi di base, e la rete non riparte da sola (`skipNetwork`) finché l'utente non preme "Calcola la rete".
- **D-590 · Revisione dei tag pesati.** I chip sono raggruppati per gradino di peso con titoli testuali (Principale, Centrale, Sostanziale, Minore, Menzione). Aspetto, ruolo ed estratto stanno in un `<details>`. I tag nuovi sono righe compatte con "Tutti" e "Nessuno", e i campi da modificare si montano solo quando servono. Il limite di 20 tag nuovi scelti in parte passa a `TAG_META_MAX` (300). Il peso non si modifica in revisione.
- **D-591 · Peso del tag a mano.** `tagging:setWeight` accetta solo i 5 gradini (0,2-1,0) su un tag diretto. Scrive `model: 'user'` partendo dal dettaglio migliore, toglie le chiavi dei nodi fusi ed è un solo cambio annullabile; `tagOrigin` non cambia. Sulla scheda ogni chip mostra il peso e i chip sono ordinati per peso nella famiglia. Il popover offre i 5 gradini come pulsanti.
- **D-592 · Un solo percorso di tagging.** Il campo "Tag" di `JobDialog` usa tagging v2 (`tagging:estimate`, poi `tagging:start`), con la stima prima di ogni invio e senza un modello da scegliere: Sonnet. "Approfondisci i tag con Opus" apre lo stesso dialogo per un solo paper. Il progresso sta in Attività. Haiku non è mai offerto per i tag. Senza Rigenera si saltano i paper già taggati dal testo intero.
- **D-593 · Ricerca con peso minimo e indicatore.** Il filtro `minTagWeight` vale solo sui filtri di tag ed è spento di serie; i conteggi delle sfaccettature lo ignorano. Il badge testuale "Tag 0,8" compare nei risultati ordinati per pertinenza.
- **D-594 · Importatore delle annotazioni nell'interfaccia.** Tre passi: scegli; anteprima senza scritture; rapporto con Annulla e con "Ordina i concetti nuovi", che apre il passo 4 del riordino guidato.
- **D-595 · Controllo di `graph.paperNetwork`.** Sta nelle impostazioni della libreria (Automatica consigliata, Per concetti, Solo testo) ed è raggiungibile anche dalla riga dello stato della rete nella Mappa.
- **D-596 · "Lascia decidere a Haiku" (D-512) resta.** Haiku sceglie fra proposte già fatte, con soli nomi, alias e conteggi; non produce tag né pesi.
- **D-597 · Budget dell'onda B.** JS totale del renderer da 2490 a 2530 KiB, totale da 2650 a 2695, entry del main da 1160 a 1164. Nuovi chunk a 16 KiB: `NetworkReasons`, `TagWeight` e `AnnotationImport`. JS iniziale del renderer e lazy del main restano invariati. Il supervisore applica tutto prima dei compiti.
