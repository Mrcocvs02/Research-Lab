# Stato

> Passaggio di consegne: vedi `docs/HANDOFF.md`.

- **Fase:** 8 completa, tag `phase-8` creato. Tag pubblicati: `phase-0`..`phase-3`, `phase-6`, `phase-7`, `phase-8`; `phase-4` e `phase-5` senza tag. Versioni 1.0, 1.1.0 (tag `v1.1.0`) e 1.2.0 (tag `v1.2.0`) rilasciate; 1.3.0 (tag `v1.3.0`) rilasciata; 1.4.0 (`ed375eb`, tag `v1.4.0`) rilasciata; versione **1.5.0** impostata (commit `c3b2143`), tag `v1.5.0` pubblicato.
- **Onda:** onda 15 (2026-11-20/21, D-516..D-562, design §20 di `docs/design/ARCHITETTURA-UI.md`) fatta e unita su `main`; onda 15b (2026-11-21, D-563..D-576) unita su `main` e rilasciata con la 1.4.0. Onda 14 (D-492..D-510) e lavoro dopo la 1.1.0 (D-511..D-514) sotto. Nessun lavoro di ondata in corso.
- **Dopo la 1.5.0** (2026-12-22, D-677, D-678), su `main`, **non nell'installer 1.5.0**: citazioni con simboli LaTeX e a cavallo di pagina con il numero in mezzo; «Trova collegamenti» senza i tag di cartella. Test mirati 442/442, typecheck, build e tetti a posto.
- **Versione 1.5.0** (2026-12-22, D-577..D-676): onde 16, 16b e 16c (TAGGING-V2), più:
  - Rete completa: gruppi solo dagli archi, trascinamento, tastiera, catena più breve (D-598..D-626); slider della soglia dei legami (D-640..D-644, D-649, D-653..D-655).
  - Progetti, Annulla/Ripeti, rinomina dei tag, una sola cronologia, file non leggibili, vocabolario (D-630..D-637).
  - Cartelle come tag pesati e progetti annidati, in passo a ogni scansione (D-645..D-648, D-650..D-652, D-656..D-660).
  - Chat: scelta delle fonti, citazioni controllate sul testo e segnate nel lettore, copia in LaTeX con `\cite`, scheda del passaggio (D-661..D-676).
  - Test prima della 1.5.0: 1006 mirati verdi (1 saltato), typecheck, build, tetti; app impacchettata provata (avvio, scansione, lettura, backup). Suite e2e completa NON eseguita.
  - Aperti: la chat non è mai stata provata con Claude vero, solo con un'AI finta; i progetti di cartella archiviati prima di D-656 restano archiviati; il test sulla dimensione di `INDEX.md` va in timeout.
- **Onda 16b, TAGGING-V2 onda B** (2026-12-07, D-587..D-597, design `docs/design/TAGGING-V2-UI.md`, architetto e revisore avversario Opus, 2 round): unita su `main`, rilasciata con la 1.5.0.
  - T1: Mappa con vista d'insieme strong + moderate e weak solo attorno al paper in fuoco; forza per spessore e tratteggio con legenda; "Collegati per concetti" nel pannello del paper; progresso, Annulla e "Calcola la rete"; controllo di `graph.paperNetwork`.
  - T2: revisione dei tag per gradino di peso con estratto; nessun limite di 20; il campo "Tag" di `JobDialog` passa per tagging v2 con stima, senza Haiku; Rigenera rifà i paper già taggati dal testo intero, altrimenti si saltano; "Approfondisci i tag con Opus"; riga in Attività.
  - T3: peso del tag a mano (5 gradini, annullabile); filtro di peso minimo e badge "Tag 0,8" nella ricerca; importatore con anteprima, rapporto, Annulla e "Ordina i concetti nuovi".
  - Test: unitari dei file toccati verdi; e2e verdi uno per volta: `tag-map`, `tag-network`, `tag-weights`, `ai-review`, `tag-import`, `map-blocks`, `map-edit` (corretti una corsa nella sonda della Mappa e un passo dello spec dell'importatore). Budget: JS totale del renderer 2520/2530, entry del main 1160/1164.
  - Aperti: una corsa di tagging partita prima di aprire la finestra non compare in Attività (manca `tagging:list`); l'annullamento della rete agisce dopo i 5 s di grazia; `graph:path` attende la rete.
- **Onda 16, TAGGING-V2 onda A** (2026-12-07, D-577..D-586, design `docs/design/TAGGING-V2.md`): unita su `main`, rilasciata con la 1.5.0.
  - T1: tag con peso (`tagMeta`, `tagWeightOf`), tagging v2 dall'HTML di arXiv (Sonnet, Opus su richiesta, Haiku rifiutato), importatore dei file di annotazione.
  - T2: rete di paper v3 (PageRank personalizzato, parità con rb-algo 49/49 archi) e ricerca pesata `bm25 × (1 + 0,5·T)`, indice a schema 5.
  - T3: rete nel worker del grafo con cache e annullamento, `graph:network`, pesi nell'indice, impostazione `graph.paperNetwork`; finestra dei lavori AI su Sonnet per i tag.
  - Test: solo unitari dei file toccati e `graph-perf` (2000 paper, 57 ms di ritardo massimo del main, 8 ms dalla cache). E2e NON eseguiti (RAM libera < 3 GB): `tag-network.spec.ts` nuovo e `ai-review.spec.ts` da provare nell'onda C.
  - Aperti per l'onda B: la Mappa riceve anche gli archi weak (serve vista d'insieme strong + moderate e weak attorno al selezionato); barra di progresso e Annulla della rete; controllo per `graph.paperNetwork`; peso del tag a mano; filtro di peso minimo; anteprima dell'importatore; limite di 20 nella scelta parziale dei tag nuovi.
- **HEAD:** vedi `git log`. Ultima versione: 1.5.0 (`c3b2143`, tag `v1.5.0`); installer `apps/desktop/release/ResearchLab-Setup-1.5.0.exe` (non provato con installazione).

- **Fatto** (onda 14):
  - Sorprendimi salta i collegamenti già noti; Discover riduce i classici, visibili con "Includi classici" (D-492).
  - Diagnosi su dati reali (audit "Diagnosi rete e libreria (post 1.0)"); design §19 (D-493..D-501).
  - Vocabolario controllato con alias, rilevatore di quasi-duplicati, controlli di salute, pulizia guidata in 6 passi con "Annulla tutto", anche sui passi sovrapposti (D-504); provenienza mano/AI/import; import e tagging AI legati al vocabolario.
  - Mappa su carta, in blocchi con archi di evidenza: titoli senza collisioni, legenda fuori dalla tela, vicinato, percorso, Indietro/Avanti, vista Vocabolario; si apre raggruppata per Automatica (D-510).
  - Schede della libreria in verticale; multi-selezione solo sui condivisi.
  - Verifiche dell'auditor Opus su dati reali (D-505..D-509): rete chiara sulla libreria reale, 0 fusioni errate, 25/25 titoli a 1280 e 1920.
  - Tetti di budget alzati (D-501..D-503).
  - Test: unitari 3005/3005; heavy verdi; e2e verdi tranne `qa-budget` `firstContentMs` (instabile, noto).
- **Fatto dopo la 1.1.0** (su `main`, non rilasciato; D-511..D-514):
  - Lettore: Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z annullano e ripetono evidenziazioni, sottolineature e altre annotazioni (diario delle annotazioni; poi la cronologia della libreria); Annulla/Ripeti nel menu Altro.
  - Riassunto strutturato della nota di letteratura (problema, contributo, metodo, risultati, dati, limiti): "Riassunto ✦" sulla scheda accanto a Leggi e in Altro del lettore; con il consenso AI usuale se manca.
  - Rete: ogni famiglia di "Raggruppa per" è selezionabile; le famiglie parziali mostrano "blocchi parziali" e Riordina i tag; i gruppi con 0 % sono nascosti; i gruppi derivati dalla fonte dei tag (sidecar, manuale) sono stati rimossi. Percorso di vicinato leggibile; Allarga/+8 a destra con interruttore Restringi/−8; Indietro/Avanti si muovono dentro la sezione (discesa di Explore, anelli di vicinato).
  - Tag: "Accetta tutte (N)"; accettazione automatica con quattro modalità (spenta, solo le sicure, sicure + Haiku decide le incerte, tutte); "Lascia decidere a Haiku" (solo nomi, alias e conteggi; anteprima, costo, tetto, annullabile, guardrail) (D-512); gestore dei tag dalla barra laterale "Tag" (con conteggio), Alt+6, tre comandi della tavolozza e "Gestisci i tag…" nel popover e nella scheda.
  - Pannelli laterali ridimensionabili (barra laterale, Claude, DocPanel, lato della Mappa, dettaglio della rete, lato del lettore) con tastiera, doppio clic per ripristinare e larghezze ricordate (D-513). La colonna dei documenti di Explore resta fissa.
  - Tetti di budget alzati: JS totale del renderer 2350 → 2400 KiB, totale 2530 → 2580 (D-511); totale pigro del main 580 → 600 KiB (D-514).
  - Test: la suite completa non è stata rifatta dopo questi merge; ogni agente ha eseguito i test unitari e gli e2e dei file che ha toccato.
- **Fatto** (onda 15, D-516..D-562):
  - Design §20 scritto da Opus (architetto e revisore avversario, 2 round); scelta dell'utente: lo spostamento di macro-area parte selezionato (D-533). Extra approvati per rete e Mappa: stato di lettura, multi-selezione, opere isolate e blocchi senza collegamenti, viste salvate con export PNG/SVG.
  - `vp1`: pacchetto di vocabolario per fisica, informazione quantistica e molti corpi che guida il tagging AI; concetti latenti finché non usati; il Vocabolario mostra solo i concetti usati; attivazione e disattivazione annullabili (D-536).
  - `me2`: Mappa lato principale (mapEdit:move, tag principale fisso, taglio macro-area, viste salvate, stato di lettura `st`, export PNG) (D-546).
  - `be3`: blocchi modificabili (trascinamento di paper tra blocchi, Maiusc rimuove il valore vecchio, rinomina, unione, M e F2, Ctrl+trascinamento per la multi-selezione con barra, proposte di macro-area con il pacchetto) (D-548).
  - `mx4`: segni di lettura nel punto, "Prossimo da leggere", opere isolate e coppie di blocchi senza collegamenti, viste salvate, export PNG/SVG, riga di progetto (D-558).
  - Tetti di budget alzati: D-547, D-548, D-558, D-561.
  - Correzioni dopo la verifica finale: `uf13` (test e i18n; menu ⋯ della Mappa al massimo 7 voci, timeline e minimappa nei Filtri; apertura di una vista salvata con Indietro/Avanti; e2e macro deterministico) (D-559); `pf1` (alias del pacchetto solo varianti vere, 180 termini più stretti → 136 concetti figli) (D-560); `mc2` (taglio macro che unisce i blocchi minuscoli, mira a 4–7 blocchi, anteprima = risultato della Mappa) (D-561); `lf3` (ultima pulizia alias, guardia sugli alias dell'utente, blocco latente limitato a 1100 caratteri) (D-562).
  - Test su `main` prima della 1.3.0: unitari 3212/3212 (24 saltati); pesanti unitari 65/65 (incl. retag e taglio macro su 5000 opere); e2e tutti verdi se eseguiti da soli tranne `qa-budget` `firstContentMs` 595 contro 530 (instabile noto); `packaged-app` verde sulla build 1.3.0 (build di prova e controllo di rilascio). E2e pesanti NON eseguiti (mem-guard: 2,3 GiB liberi, ne servono 2,5).
  - Verifica Opus su copia temporanea della libreria reale (headless, solo aggregati, copia cancellata): pacchetto 30 riconoscimenti sicuri (obiettivo ≥ 40, non raggiunto); 1 fusione sicura errata ("computational methods" vs "numerical study", probabilmente da un alias dell'utente); token del prompt con pacchetto max 272, mediana 257 (≤ 300 ok); macro-aree con pacchetto: 5 blocchi, 86 % chiari, il più grande 31 %, ma un blocco di 1 opera (obiettivo ≥ 2); senza pacchetto 29 % chiari (non garantito, D-562); Applica→Annulla identico. Verifiche visive nell'app NON fatte (la run del verificatore si è bloccata 4 h sulla scansione ed è stata fermata; memoria bassa).
- **Installer 1.3.0:** `apps/desktop/release/ResearchLab-Setup-1.3.0.exe` costruito (125 MB, non provato con installazione) (senza eseguibile di Claude Code, D-474).
- **Fatto dopo la 1.2.0:** 1.2.0 rilasciata (`7a3246a`, tag `v1.2.0`, installer di 125 MB senza Claude Code); `hk1` (`a5d1ea1`) e `vpack` (`9a57b84`) uniti su `main` (D-515).
- **Fatto dopo la 1.3.0** (onda 15b, su `main`, non rilasciato; D-563..D-574):
  - Feedback dell'utente: le macro-aree erano gruppi nati dalla co-occorrenza (Machine learning finiva sotto molti corpi; "Many-body" e "Many-body physics" non erano unite). Decisioni: macro-aree = struttura fissa del campo, basata su riviste e arXiv, estendibile (un libro di geometria/topologia va sotto Matematica); vocabolario del campo applicato in automatico con un solo annullamento; obiettivo: una macro-area principale per articolo.
  - `pm4` (D-563): la corrispondenza con l'etichetta propria resta sicura; si aggiungono i concetti del campo.
  - `ma7` (D-568..D-570): macro-aree fisse, senza raggruppamento per co-occorrenza con un pacchetto; macro-area principale per articolo (fissata, peso, mezzo peso per i generici, concetto più profondo); nuovo obiettivo e Topic ammessi con copertura ≥ 60 % con un pacchetto.
  - `va6` (D-565..D-567, D-571): vocabolario applicato in automatico come un'unica modifica annullabile; nuove macro-aree Matematica e "Scienza, società e pratica della ricerca", con i tag non di ricerca sotto quest'ultima; concetti combinati divisi in concetti figli, duplicati veri uniti.
  - `tp8` (D-572): con una famiglia Topic le macro-aree sono esattamente i suoi figli di primo livello, senza discesa.
  - `ua9` (D-573): una corrispondenza solo tramite alias dell'utente è al massimo "probabile".
  - `mo10` (D-574): la Mappa si apre su Topic con un pacchetto; niente pillola di chiarezza. D-564 non usata (ricerca per co-occorrenza abbandonata).
  - Misure su una copia temporanea della libreria reale (headless e nell'app): 61–64 riconoscimenti sicuri (obiettivo ≥ 40), 0 fusioni sicure errate; Many-body = Many-body physics = Quantum many-body uniti; blocchi = macro-aree (Machine learning and AI 10, Many-body physics 6, Scienza/società 4, Altro 1, Nessun valore 5); ogni articolo taggato ha una macro-area principale; Annulla identico (tassonomia e documenti).
  - Nell'app PASS: trascinamento tra blocchi con annulla, rinomina con annulla, selezione a rettangolo, segni di lettura, vista salvata, export PNG/SVG.
  - Incidente di costo: il primo tentativo di tagging AI sulla copia ha eseguito la pipeline completa su 5 articoli lunghi senza tetto: spesa circa $0,39 (stima $1,06; approvati "pochi centesimi"); fermato. Regola: `pipeline: 'direct'`, `fields: ['tags']`, Haiku, prima `jobs:estimate`, stop sopra $0,10 (massimo approvato).
  - Test: unitari 3245/3245 su `864cc69`; i merge successivi hanno eseguito i test dei file toccati e i quattro controlli. Suite unitaria completa su `f30cc5d` NON ancora fatta.
- **In corso:** nulla.
- **Bloccato:** nulla di bloccante. Le domande aperte all'utente non bloccano (`docs/HANDOFF.md`, sezione 7).
- **Lacune note dopo l'onda 15b:** copertura Topic 81 % (i 5 articoli senza tag; obiettivo ≥ 90 %); libro di geometria/topologia non ancora verificato sotto Matematica; blocco "Altro" con 1 solo articolo; suite completa ed e2e pesanti da fare (RAM libera 0,4–0,5 GB).
- **Lacune note dopo l'onda 14:** concetti duplicati risolti ~12 su 18 sulla libreria reale (obiettivo 90%); Topic chiarisce il 52% dei blocchi per le macro-aree generiche e piccole dell'utente (si possono unire; Automatica è il default); selettore delle famiglie di tag un tag alla volta; "Suggerisci famiglie"; Rinomina sulla scheda del tema; Cronologia per annullare i collegamenti; dimensioni schede S/M/L; stato di studio in batch.
- **Prossimo:** vedi "Ripresa" qui sotto.
- **Budget:** tetti in `CLAUDE.md`, non più rigidi (D-487), alzati per D-501..D-503; ogni nuovo chunk del renderer ha un tetto di 16 KiB (`renderer.chunkCapsKB`, D-465).
- **Da ricordare:** test pesanti solo uno alla volta; e2e in parallelo solo con cartelle `--output` separate; con poca RAM libera la suite e2e si ferma da sola (mem-sample). Installer: `pdfjs-dist` e `fflate` esterni al bundle del main (D-052), Fuses di Electron; eseguibile di Claude Code non incluso (D-474).

## Ripresa (2026-11-21) — leggere per primo

- **Onda 15b unita su `main`** (`f30cc5d`, D-563..D-574, dopo la 1.3.0, non rilasciata): vedi "Fatto dopo la 1.3.0" sopra.
- Onda 15 **unita su `main`** (design §20 di `docs/design/ARCHITETTURA-UI.md`, D-516..D-562). Ultimo commit di codice `1c75187` (Set version 1.3.0). Versione **1.3.0 impostata**; installer `apps/desktop/release/ResearchLab-Setup-1.3.0.exe` (125 MB) costruito; tag `v1.3.0` (senza Claude Code, D-474); tag `v1.3.0` pubblicato.
- Contenuti: design §20 con 2 round Opus (architetto e revisore avversario); scelta dell'utente: lo spostamento di macro-area parte selezionato (D-533). Extra approvati per rete/Mappa: stato di lettura, multi-selezione, opere isolate e blocchi senza collegamenti, viste salvate con export PNG/SVG.
- Merge: `vp1` pacchetto di vocabolario fisica/QI/molti corpi (D-536); `me2` Mappa lato principale (D-546); `be3` blocchi modificabili (D-548); `mx4` segni di lettura, isolate, viste salvate, export, riga di progetto (D-558). Tetti alzati D-547, D-548, D-558, D-561.
- Correzioni dopo la verifica finale: `uf13` (D-559), `pf1` (D-560), `mc2` (D-561), `lf3` (D-562); dettagli in `docs/HISTORY.md`.
- Test su `main` prima della 1.3.0: unitari 3212/3212 (24 saltati); pesanti unitari 65/65; e2e tutti verdi da soli tranne `qa-budget` `firstContentMs` 595 contro 530 (instabile noto); `packaged-app` verde sulla build 1.3.0 (build di prova e controllo di rilascio). E2e pesanti NON eseguiti (2,3 GiB liberi, ne servono 2,5).
- Verifica Opus su copia temporanea della libreria reale (headless, solo aggregati, copia cancellata): pacchetto 30 riconoscimenti sicuri (obiettivo ≥ 40, non raggiunto); 1 fusione sicura errata ("computational methods" vs "numerical study", probabilmente da un alias dell'utente); token del prompt con pacchetto max 272, mediana 257 (≤ 300 ok); macro-aree con pacchetto: 5 blocchi, 86 % chiari, il più grande 31 %, ma un blocco di 1 opera (obiettivo ≥ 2); senza pacchetto 29 % chiari (non garantito, D-562); Applica→Annulla identico. Verifiche visive nell'app NON fatte (run bloccata 4 h sulla scansione, fermata; memoria bassa).
- **Prossimi passi:**
  1. Suite unitaria completa su `f30cc5d` (con RAM libera).
  2. Tagging AI dei 5 articoli senza tag: solo tag, Haiku, `pipeline: 'direct'`, `fields: ['tags']`, `jobs:estimate` prima, stop sopra $0,10. Obiettivo: copertura Topic ≥ 90 % (ora 81 %) e libro di geometria/topologia sotto Matematica.
  3. E2e pesanti uno alla volta.
  4. Versione 1.4.0, installer e tag `v1.4.0`.
  5. Rimuovere i vecchi worktree in `C:\dev\rl-wt` (mai una junction `node_modules`).
- Regole operative ricordate dall'utente: costo in token prima del tempo; agenti al massimo 2; test bomba vietati (D-476); tetti in KiB non vincolanti ma app leggera (D-487); AI di test con tetto $0,10 (approvato); niente Co-Authored-By.

- **Fatto per la 1.4.0** (2026-11-21, D-575, D-576):
  - D-575: con il vocabolario del campo ogni macro-area ha il suo blocco anche con un solo lavoro (prima finiva in «Other»).
  - D-576: la stima dei lavori AI conta il prompt di sistema dell'Agent SDK (20 000 token per chiamata): prima era 4,5 volte sotto il costo reale, ora è prudente (stima $0,0128, costo $0,0062).
  - Tagging AI dei 5 articoli senza tag su copia della libreria reale (solo tag, Haiku, `pipeline: 'direct'`, stima prima, tetto $0,10): spesa totale $0,025 in 3 giri; copertura Topic 81 % → 100 %; il libro di geometria/topologia in Mathematics, «Network science: Ising» in Statistical physics, il programma del gruppo in Machine learning and AI (per contenuto); copia cancellata.
  - Test su `main` prima della 1.4.0: unitari 3257/3257 (25 saltati); pesanti unitari 76/76; e2e pesanti 2/2; e2e completi 100 verdi, 10 saltati, 2 corretti e poi verdi (`pdf-annot` migrazione dipendeva dai tempi della scrittura al consenso, spec reso indipendente; `packaged-app` richiedeva la build nuova); `packaged-app` verde sulla build 1.4.0 (build di prova e controllo di rilascio). `qa-budget` passato nel giro completo.
