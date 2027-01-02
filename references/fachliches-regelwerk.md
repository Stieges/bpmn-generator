# BPMN Fachliches Regelwerk

## Contents

- [Architektur](#architektur)
- [Quellen](#quellen)
- [Schicht 1: Soundness (ERROR, sechs Regeln WARNING)](#schicht-1-soundness-error-sechs-regeln-warning)
- [Schicht 2: Style (WARNING)](#schicht-2-style-warning)
- [Schicht 3: Pragmatik (INFO)](#schicht-3-pragmatik-info)
- [Schicht 4: Workflow-Net Soundness (opt-in, ERROR/WARNING)](#schicht-4-workflow-net-soundness-opt-in-errorwarning)
- [Schicht 5: Process Optimization Advisory (opt-in, ADVISORY)](#schicht-5-process-optimization-advisory-opt-in-advisory)
- [Regel-Profile](#regel-profile)
- [Regelsets](#regelsets)
- [Regel-Objekt Schema](#regel-objekt-schema)
- [Regel M01: Objekt+Verb-Heuristik](#regel-m01-objektverb-heuristik)
- [Regel M05: Nachrichtenfluss-Bezeichnungen](#regel-m05-nachrichtenfluss-bezeichnungen)
- [Regel M06: Ereignis-Bezeichnungen](#regel-m06-ereignis-bezeichnungen)
- [Regel M10: Lane/Pool Name Length](#regel-m10-lanepool-name-length)
- [Rule M11: decisionRef Placement](#rule-m11-decisionref-placement)
- [Rule M12: no empty lane](#rule-m12-no-empty-lane)
- [Rule M13: every step in a declared lane](#rule-m13-every-step-in-a-declared-lane)
- [Rule K01: segregation of duties between performing and approving](#rule-k01-segregation-of-duties-between-performing-and-approving)
- [Rule S14: MessageFlow endpoints are InteractionNodes, and a container is not one](#rule-s14-messageflow-endpoints-are-interactionnodes-and-a-container-is-not-one)
- [Rule S15: a per-node or per-edge field must sit where OMG defines it](#rule-s15-a-per-node-or-per-edge-field-must-sit-where-omg-defines-it)
- [Rule S16: a definition reference must name a definition of the right type](#rule-s16-a-definition-reference-must-name-a-definition-of-the-right-type)
- [Rule S17: an event with several candidate definitions and no reference is ambiguous](#rule-s17-an-event-with-several-candidate-definitions-and-no-reference-is-ambiguous)
- [Scenario rules SC01–SC06 — three rule sets, one pipeline](#scenario-rules-sc01sc06--three-rule-sets-one-pipeline)
- [DMN Rules — a separate engine, three layers, two modes](#dmn-rules--a-separate-engine-three-layers-two-modes)
- [Erweiterung](#erweiterung)

Konfigurierbare Validierungsregeln fuer BPMN-Prozesse. 5 Schichten, **40 registrierte Regeln**, davon 40 aktiv (keine steht auf `severity: OFF`; M05 und M06 sind WARNING, pruefen aber nur Modelle mit deklarierter `language`). Schicht 4 (Workflow-Net) und Schicht 5 (Optimization) sind opt-in. Dazu kommt das mitgelieferte Regelset `controls` mit K01, eigener Schicht und eigener Zählung.

## Architektur

```
rules.js           → Regel-Definitionen + Runner
validate.js         → Thin Wrapper (public API)
rules/*.json        → Profile (Severity-Overrides, Layer-Deaktivierung)
```

**Erweiterbar:** Neue Regeln = neues Objekt im `RULES`-Array in `rules.js`.
**Konfigurierbar:** Profile ueberschreiben Severities oder deaktivieren ganze Layer.

**Sprache in diesem Dokument** — die Regel steht hier einmal vollständig, weil ihre kurze Fassung
(„neuer Inhalt ist Englisch") schon zweimal falsch verstanden worden ist:

- Ein **neuer Abschnitt** — eine Regel, eine Schicht, ein Kapitel, das es vorher nicht gab — wird
  **englisch** geschrieben. So entstanden M11, S14 und der DMN-Teil, jeder mit einer eigenen
  Notiz.
- Eine **Änderung an einem vorhandenen deutschen Abschnitt** bleibt **deutsch**, egal wie groß
  sie ist. Auch eine vollständige inhaltliche Neufassung ist eine Änderung, keine Neuanlage. Der
  Bestand wird **nicht** als Nebenwirkung einer Regeländerung übersetzt — das ist der ganze Sinn
  der Konvention, denn eine Übersetzung im selben Commit macht die eigentliche inhaltliche
  Änderung im Diff unsichtbar.
- Im Zweifel entscheidet die Sprache des Abschnitts, den man anfasst, nicht die des Commits.

Für Code gilt das nicht: `description`-Felder und Kommentare in `scripts/` sind für neuen Inhalt
englisch, unabhängig davon, in welcher Sprache dieses Dokument die Regel zusammenfasst (siehe die
Notiz über der Regel-Tabelle unten).

## Quellen

| Kuerzel | Quelle |
|---------|--------|
| OMG | OMG BPMN 2.0.2 (formal/2013-12-09, ISO/IEC 19510:2013) |
| 7PMG | Seven Process Modeling Guidelines (Mendling/Reijers/van der Aalst, 2010) |
| Silver | Bruce Silver: BPMN Method & Style, 2nd Ed. |
| MG.org | modeling-guidelines.org |
| BEF4LLM | BEF4LLM (Kourani et al., 2025) |

---

## Schicht 1: Soundness (ERROR, sechs Regeln WARNING)

Strukturelle Korrektheit. Blockiert die Pipeline bei Verletzung — mit Ausnahme von S04, S07, S08,
S14, S15 und S17, die per Default `WARNING` sind und daher melden, ohne die Generierung zu stoppen. Die
Severity steht pro Regel im Feld `severity` ihres Registereintrags
(`references/rulesets/generator-bpmn/rules/<ID>.json`) und ist ueber Profile ueberschreibbar;
`rules/strict-profile.json` hebt S14 auf `ERROR`.

Die Spalte „Regel" ist eine **deutsche Zusammenfassung**, nicht der Wortlaut. Maßgeblich sind
Titel und Beschreibung (deutsch und englisch) im Registereintrag der Regel unter
`references/rulesets/`. Eine zweite, unabhängig gepflegte Formulierung kann auseinanderlaufen, eine
als solche gekennzeichnete Zusammenfassung nicht. Wer eine Regel ändert, aktualisiert den
Registereintrag und passt diese Zeile sinngemäß an.

| ID | Regel | Referenz | Status |
|----|-------|----------|--------|
| S01 | Jeder Prozess hat mindestens ein Start-Event | OMG §10.5.2, 7PMG G3 (laut OMG ist das Start-Event optional, aber Pflicht, sobald es ein End-Event gibt) | implementiert |
| S02 | Jeder Prozess hat mindestens ein End-Event | OMG §10.5.3, 7PMG G3 (laut OMG ist das End-Event optional, aber Pflicht, sobald es ein Start-Event gibt) | implementiert |
| S03 | Kanten referenzieren nur existierende Nodes (source/target) | OMG §8.4.13, §7.6.1 | implementiert |
| S04 | Jeder Node wird von einer eingehenden Sequenzkante erreicht — keine isolierten und keine unerreichbaren Nodes; ein Link-Catch-Event erreicht ein Link-Throw-Event gleichen Link-Namens auf derselben Ebene, und je Ebene hat höchstens ein Link-Catch-Event einen Link-Namen (Severity WARNING) | van der Aalst (1997), WF-Netz-Zusammenhang (erschoepfend: WF01) — bewusst keine OMG-Stelle, siehe unten | implementiert |
| S05 | Kein Deadlock: XOR-Split oder Randereignis darf keinen AND-Join auf exklusiven Pfaden speisen | OMG §10.6, Silver Ch.5, 7PMG G4, CMOF: ExclusiveGateway/ParallelGateway superClass="Gateway"; Gateway.gatewayDirection : GatewayDirection {Unspecified, Converging, Diverging, Mixed} | implementiert |
| S06 | Kein Deadlock: Inclusive-Split darf keinen AND-Join auf exklusiven Pfaden speisen | OMG §10.6, CMOF: InclusiveGateway superClass="Gateway" mit default : SequenceFlow | implementiert |
| S07 | Jeder Pfad vom Start muss ein End-Event erreichen koennen — Nodes ohne ausgehende Kante; ein Link-Throw-Event setzt das Link-Catch-Event gleichen Link-Namens auf derselben Ebene fort (Severity WARNING) | OMG §13.2, 7PMG G3 | implementiert |
| S08 | Boundary-Event-Pfade muessen in End-Event terminieren (Severity WARNING) | OMG §10.5.4, Silver M14, BEF4LLM | implementiert |
| S09 | Message Flows nur zwischen verschiedenen Pools | OMG §9.4, §7.6.2 | implementiert |
| S10 | Message Flows: Endpunkte muessen existieren, und wo sie einen Knoten benennen, muss dieser ein InteractionNode sein | OMG §9.4, §7.6.2 Table 7.4, CMOF: MessageFlow.sourceRef/targetRef typed as InteractionNode; TextAnnotation/Group sind superClass="Artifact" (nicht einmal FlowNodes), DataObject-/DataStoreReference sind FlowElements | implementiert |
| S11 | SubProcess-Kinder: aufgeklappt auf der ersten Ebene Start-Event + End-Event vorhanden (nicht bei ad hoc), sonst keins ohne das andere; Kanten nur zwischen Knoten derselben Ebene | OMG §10.3.5; die Pflicht auf der ersten Ebene ist Generator-Konvention (laut OMG sind Start- und End-Event optional, das eine verlangt aber das andere) | implementiert |
| S12 | Message Flow source/target darf kein Gateway sein | OMG §7.6.2 Table 7.4, CMOF: MessageFlow.sourceRef/targetRef typed as InteractionNode (Gateway extends FlowNode, not InteractionNode) | implementiert |
| S13 | Boundary Event muss an einer existierenden Aktivität im selben Container hängen — und der Host muss wirklich eine Aktivität sein | OMG §10.5.4 Table 10.91, CMOF: BoundaryEvent.attachedToRef : Activity [1..1] | implementiert |
| S14 | Message Flow source/target darf kein Container sein — der Klasse nach (SubProcess/Transaction/AdHocSubProcess/CallActivity) oder der Struktur nach (eigenes `nodes`-Array) (Severity WARNING) | OMG §7.6.2 Table 7.4, CMOF: MessageFlow.sourceRef/targetRef typed as InteractionNode; Activity superClass="FlowNode" only (BPMN20.cmof:1095) | implementiert |
| S15 | Ein Knoten- oder Kantenfeld muss dort sitzen, wo OMG das Attribut definiert — `isInterrupting` nur am Startereignis eines Event-Subprozesses, `marker: "none"` (ein bewusst leeres Ereignis) nur an End- und Zwischenereignis (auslösend) und an einem Startereignis außerhalb eines Event-Subprozesses, eine Kantenbedingung nur auf einem Nicht-Default-Fluss aus einer Activity oder einem exklusiven, inklusiven oder komplexen Gateway, `isForCompensation` nur auf Activity, `implementation` nur auf den fünf aufrufenden Task-Typen, `triggeredByEvent` nur auf SubProcess und dessen Spezialisierung Transaction, `calledElement` nur auf CallActivity, `scriptFormat` und der Script-Rumpf nur auf ScriptTask, `isCollection` nur auf DataObjectReference, `cancelActivity` nur auf BoundaryEvent, `eventGatewayType` nur auf EventBasedGateway, `instantiate` auf EventBasedGateway **und** ReceiveTask, Loop- und Multi-Instance-Merkmale nur auf einer Activity, `role` (Performer) nur auf einer Activity, `system` (Generator-Erweiterung) nur auf einem Task (Severity WARNING; `decisionRef` gehört ebenfalls nur auf einen businessRuleTask, wird aber von M11 gemeldet — dafür gibt es keine OMG-Stelle, die S15 zitieren könnte) | OMG §8.4.13, §10.3, §10.3.2/§10.3.3, §10.3.4, §10.3.5, §10.3.6, §10.5.2, §10.6, §10.6.6; CMOF: Activity.isForCompensation (BPMN20.cmof:1095), Activity.loopCharacteristics (:1095), BoundaryEvent.cancelActivity (:301), EventBasedGateway.eventGatewayType (:1015), `instantiate` per Klasse an EventBasedGateway (:1015)/ReceiveTask (:1214), `implementation` per Klasse an UserTask (:1263)/ServiceTask (:1240)/SendTask (:1229)/ReceiveTask (:1214)/BusinessRuleTask (:1177) | implementiert |
| S16 | `messageRef`, `signalRef`, `errorRef` und `escalationRef` nennen eine Definition der passenden Art, an einem Element, das den Verweis tragen kann | OMG §8.4.11, §8.4.3, §8.4.4, §10.5.5, §10.3.3 | implementiert |
| S17 | Ein Ereignis ohne Verweis bei mehreren Definitionen seiner Art ist mehrdeutig (Severity WARNING) | OMG §8.4.11, §8.4.3, §8.4.4, §10.5.5 | implementiert |

### Unterprozesse

Zwölf Regeln prüfen außer der obersten Ebene eines Prozesses auch jeden Unterprozess mit Inhalt, auf
jeder Tiefe, aufgeklappt oder zugeklappt: S04 bis S09, S11, M02, M03, M04, M07 und M08. Jede Ebene wird
für sich geprüft.

| Regeln | Worum es geht | Wann im Unterprozess geprüft |
|--------|---------------|------------------------------|
| S05, S06 | Verklemmung | immer |
| M02, M03, M04, M07, M08 | Frage, Beschriftung, OR-Gateway, Standardfluss | immer |
| S04 | Schritt ohne Eingang | wenn der Unterprozess ein Start-Event hat und nicht ad hoc ist; ein Link-Catch-Event ohne Partner immer |
| S07 | Weg hört auf | wenn er ein End-Event hat und nicht ad hoc ist; ein Link-Throw-Event ohne Partner immer |
| S08 | Weg nach einem Randereignis | wenn er ein End-Event hat und nicht ad hoc ist |
| S09 | Nachricht im selben Pool | Endpunkte auf jeder Ebene gehören zu ihrem Pool |
| S11 | Start und Ende, Kanten ins Leere | aufgeklappt auf der ersten Ebene: beide Ereignisse Pflicht; zugeklappt oder tiefer: keins ohne das andere. Ad hoc: keins nötig. Kanten ins Leere immer (S03 prüft nur die oberste Ebene) |

**Was ein Unterprozess weglassen darf.** Ein Ad-hoc-Unterprozess (`isAdHoc` an einem `subProcess`)
braucht weder Start noch Ende noch Kanten zwischen seinen Schritten; OMG §10.3.5 verbietet beide
Ereignisse dort. Ohne Start-Event gilt ein Schritt ohne Eingang als Anfang, ohne End-Event ein Schritt
ohne Ausgang als Ende (OMG §10.5.2, §10.5.3).

**Hausregel, strenger als die Norm.** Hat ein Unterprozess Start und Ende, muss jeder Schritt angebunden
sein und jeder Weg an einem Ende ankommen, wie im Hauptprozess. OMG §10.5.2 erlaubt neben dem Start-Event
einen Schritt ohne Eingang, der mit ihm zusammen beginnt. Bei einem Randpfad, der in einem Schritt endet, ist
die Norm nicht eindeutig. `--strict` lehnt beides ab. Abschalten lässt sich S04, S07 oder S08 nur mit einem
Regelprofil (`OFF`), dann auch für den Hauptprozess; ein Regelsatz darf die Soundness-Schicht nicht schwächen,
über HTTP auch ein Profil nicht.

**Schweregrad.** Ein Befund im Unterprozess hat den Schweregrad der Regel; ein `ERROR` aus dem Standard
(S05, S06, S09, S11) zählt dort aber als `WARNING`. So entsteht die Datei ohne `--strict` weiter, mit
`--strict` nicht. Nennt ein Profil oder Regelsatz für die Regel selbst einen Schweregrad, gilt dieser, auch
wenn er dem Standard gleicht. S11 bleibt für einen aufgeklappten Unterprozess auf der ersten Ebene `ERROR`.

**Meldung.** Vor dem Text steht der Ort: `[SubProcess "<Name>"]`, tiefer mit allen Unterprozessen darum,
von außen nach innen: `[SubProcess "Buch ausleihen" > "Buch vorbereiten"]`. Stehen zwei gleichen Namens
nebeneinander, folgt die Id in Klammern. Namen werden nach 200 Zeichen gekürzt, und von mehr als sechs Ebenen
stehen nur die drei äußeren und die drei inneren da, die innerste mit Id. Unverändert ist nur S11 für einen aufgeklappten
Unterprozess auf der ersten Ebene: ein Name, ungekürzt, ohne Id. S09 nennt den Ort am Ende der Meldung.

**Was nicht geprüft wird:**

- Aufgabennamen ohne Sprachangabe (M01): nur die oberste Ebene. Mit `language` prüft M01 jede Ebene.
- Lanes (M09, M12, M13) und Größe (P01 bis P03).
- Ein Ad-hoc-Unterprozess **mit** Start oder Ende, und einer ohne Aktivität. Die Norm erlaubt beides nicht
  (OMG §10.3.5). Keine Regel meldet es, nur der Hinweis H35; abgelehnt wird nichts, auch nicht mit `--strict`.
- Ein Ereignis-Unterprozess ohne Start, der zugeklappt oder tiefer verschachtelt ist und auch kein Ende hat.

Ein Ad-hoc-Unterprozess steht als `bpmn:adHocSubProcess` in der `.bpmn`-Datei und wird mit `isAdHoc` wieder
eingelesen. Nach dem Wiedereinlesen gelten für ihn dieselben Regeln wie vorher.

Die Beschreibungen dieser Regeln im Registereintrag nennen noch die oberste Ebene. Die Texte gehen in den
Fingerabdruck jedes Regelsatzes ein (`bg:rules` in der `.bpmn`); eine Änderung dort änderte jede Datei,
die mit `--rules` entsteht. Bis die Texte nachgezogen sind, gilt dieser Abschnitt.

**Zu S04:** Die Regel fragt nach **eingehenden** Kanten, nicht nach Kanten überhaupt — und das
ist eine Korrektur, keine Umformulierung.

Bis einschließlich v3.6 bildete S04 die Menge der „verbundenen" Knoten als *Quellen ∪ Ziele*.
Ein Knoten mit genau einer **ausgehenden** und keiner eingehenden Kante galt damit als verbunden
und bestand die Regel; S07 prüft die spiegelbildliche Hälfte (fehlende ausgehende Kante) und
schwieg ebenfalls. Ein gestrandetes `parallelGateway` — nichts führt hinein, alles dahinter ist
tot — validierte unter dem Default-Profil vollständig sauber. Benannt hat es nur WF01, und die
`workflow_net`-Schicht ist opt-in. Das war keine bewusste Engfassung, sondern ein blinder Fleck:
„isoliert" *beschreibt* den auffälligsten Fall, es ist nicht die Eigenschaft, um die es geht. Die
Eigenschaft ist Erreichbarkeit.

Die Menge ist jetzt *nur die Ziele*.

**Hier sind zwei Änderungen zusammen ausgeliefert worden, und sie zeigen nicht in dieselbe
Richtung — die eine deckt die andere nicht ab.** Wer eine neu aufgetauchte oder verschwundene
Warnung prüft, braucht sie getrennt:

1. Die Änderung am **Prädikat** (Vereinigung → Ziele) ist strikt eine Obermenge. Jeder Knoten,
   den das alte Prädikat meldete, wird weiterhin gemeldet, und zusätzlich Knoten mit ausgehender
   und ohne eingehende Kante. Über alle 21 Fixture-Dateien gemessen: **null zusätzliche Knoten**,
   weil kein Fixture diese Form auf oberster Ebene enthält.
2. Die Änderung an der **Ausnahmemenge** (handgeschriebene Liste → `isSequenceFlowExempt`)
   entfernt bewusst Befunde — das ist ihr Zweck. Eine vollständig isolierte
   Kompensations-Aktivität etwa meldete die alte S04 und die neue schweigt dazu, und zwar
   richtigerweise: erreicht wird sie durch eine Kompensations-Assoziation, nicht durch eine
   Sequenzkante. Die drei betroffenen Formen stehen in der Tabelle weiter unten; darüber hinaus
   wird nichts stillgelegt.

Also: Die Regel meldet jetzt eine strikt größere Menge *unerreichbarer* Knoten und eine strikt
kleinere Menge *ausgenommener*. Es stimmt **nicht**, dass alles bisher Gemeldete weiterhin gemeldet
wird.

Zwei Meldungstexte statt einem: Hat der Knoten gar keine Kante, heißt es weiterhin *appears
isolated*; hat er eine ausgehende, heißt es *has no incoming flow* — „isoliert" wäre über einen
verdrahteten Knoten schlicht falsch und würde den Leser an die falsche Stelle schicken.

**Zur Quellenangabe.** S04 zitierte bis hierher `7PMG G2`. Das trug die Regel nicht: 7PMG G2 ist
*„minimize the routing paths per element"* (Mendling/Reijers/van der Aalst 2010) — eine
Komplexitäts-Leitlinie über die *Anzahl* der Kanten an einem Element, die über ein Element ohne
Kanten nichts aussagt. Die Quelle stützte also nicht einmal die alte, enge Lesart. Was die Regel
trägt, ist die Zusammenhangs-Eigenschaft, über die ein Workflow-Netz definiert ist (van der Aalst
1997, *Verification of Workflow Nets*): Jeder Knoten liegt auf einem gerichteten Pfad von der
Quelle zur Senke, ein Knoten, den keine Sequenzkante erreicht, liegt auf keinem. Genau diese
Eigenschaft prüft WF01 erschöpfend; S04 ist ihre immer aktive, rein lokale Näherung (keine
eingehende Kante, statt: kein Pfad vom Start-Event).

**Es wird bewusst keine OMG-Stelle zitiert.** Geprüft gegen
`references/omg-spec/normative/BPMN-2.0.2-spec.pdf`: §7.3.1 ist *„Basic BPMN Modeling Elements"*,
ein Formen-Katalog. Die Sequence Flow Connection Rules sind **§7.6.1 / Table 7.3**, und diese
Stelle regelt, welche *Paare* verbunden werden dürfen, während sie im eigenen Wortlaut sagt: „the
quantity of connections into and out of an object is subject to various configuration dependencies
[and] are not specified here" — die Spezifikation verzichtet also ausdrücklich darauf, eine
eingehende Kante zu fordern. Es gibt keine Stelle, die man zitieren könnte, und genau das
trotzdem zu tun ist der Weg, auf dem S04 bereits zweimal zu einer falschen Referenz gekommen ist.

**Je Ebene.** S04 prüft die oberste Ebene und jeden Unterprozess für sich, siehe „Unterprozesse“ oben.
`b_task1` in `tests/fixtures/subprocess-collapsed-children.json` hat eine ausgehende und keine
eingehende Kante und wird nicht gemeldet: Sein Unterprozess hat kein Start-Event, der Schritt ist also
sein Anfang. Die Messung oben (null zusätzliche Knoten) stammt aus der Zeit, als S04 nur die oberste
Ebene prüfte.

**Zu S04 und S07 gemeinsam — was eine Sequenzkante gar nicht erreichen kann.** Beide Regeln hatten
eine eigene, handgeschriebene Ausnahmeliste, und beide waren unvollständig, auf je andere Weise —
weshalb dieselben drei Modellformen mal die eine, mal beide Warnungen auslösten:

| Form | vorher S04 | vorher S07 | Grund für die Ausnahme |
|------|-----------|-----------|-------------------------|
| Ereignis-Subprozess (`isEventSubProcess`) | „appears isolated" | „no outgoing flow" | OMG `triggeredByEvent` — wird durch sein eigenes Start-Event betreten, keine Sequenzkante führt hinein oder heraus |
| Kompensations-Aktivität (`isCompensation`) | „appears isolated" | „no outgoing flow" | OMG `isForCompensation` — ausgelöst durch eine Kompensations-Assoziation, nicht durch eine Sequenzkante |
| `group` (Artefakt) | schon ausgenommen (`isArtifact`) | „no outgoing flow" | Artefakt — Assoziationen verbinden es, keine Sequenzkanten. §7.6.1s eigene Anmerkung zu Table 7.3 ist ausdrücklich: „Pool, Lane, Data Object, Group, and Text Annotation are not listed in the table", sie sind also gar keine Objekte mit Sequenzkanten. S07s Literalliste kannte nur die anderen drei Artefakt-Typen |

Beide Regeln rufen jetzt eine Funktion, `isSequenceFlowExempt` (`scripts/bpmn/types.js`), die die
Ausnahmen samt ihrer jeweiligen Begründung an einer Stelle führt (`startEvent`, Boundary Event,
Artefakt, `isCompensation`, `subProcess` mit `isEventSubProcess`). Diese Hälfte beanstandet nichts
neu, sie ist reine Signalqualität. Anlass ist, dass zwei der drei Formen in
`references/prompt-template.md` ausdrücklich empfohlen werden — die Pipeline forderte das Modell
also auf, sie zu erzeugen, und warnte anschließend davor.

**Beide Instanz-Flags sind auf die Klasse des Knotens eingeschränkt, und das ist tragend.**
`references/input-schema.json` deklariert `isCompensation` und `isEventSubProcess` als generische
Eigenschaften von `Node`, gültig auf jedem `NodeType`; OMG fasst sie deutlich enger
(`isForCompensation` ist ein Attribut von `Activity`, `triggeredByEvent` eines von `SubProcess`).
Ohne diese Einschränkung wäre jedes der beiden Flags ein universeller Ausstieg aus beiden immer
aktiven Regeln: `{ type: 'parallelGateway', isCompensation: true }` ganz ohne Kanten wäre in S04
*und* S07 stumm, ein wirklich isoliertes Gateway also von nichts mehr gemeldet. Die Ausnahme ist
deshalb so eng wie das OMG-Attribut, für das sie steht, und nicht so weit wie das Schema-Feld.

**Zu S04, S07 und S08 — Link-Ereignisse.** Ein Paar aus Link-Throw-Event und Link-Catch-Event mit
demselben Link-Namen ist ein Seitenverbinder (OMG §10.5.5, `LinkEventDefinition`): Das Catch-Event
setzt fort, wo das Throw-Event den Pfad verlässt, ohne Sequenzkante dazwischen. Ein Throw-Event ohne
ausgehende und ein Catch-Event ohne eingehende Kante ist also die richtige Form. Die drei Regeln
behandeln ein solches Paar als verbunden (`linkPairs`, `scripts/bpmn/types.js`): S04 meldet das
Catch-Event nicht, S07 nicht das Throw-Event, und S08 folgt einem Boundary-Pfad über das Paar bis zum
End-Event. Mehrere Throw-Events dürfen zu einem Catch-Event führen. Gepaart wird nur innerhalb einer
Ebene (Prozess oder Subprozess); der Link-Name ist `linkName`, sonst `name`, genau wie in der
geschriebenen `LinkEventDefinition`. Ein Link-Ereignis ohne Partner meldet die Regel weiter und nennt
den fehlenden Partner:

- S04: `Link catch event "<id>" (<name>) has no incoming flow and no link throw event with link name
  "<link>" on its level — nothing reaches it, so it and everything downstream of it is dead.`
- S07: `Link throw event "<id>" has no outgoing flow and no link catch event with link name "<link>"
  on its level — path may not terminate.`

Fehlt der Link-Name ganz, heißt es statt des Partners `no link name, so no link throw event leads to
it` bzw. `no link name, so no link catch event continues it`.

Ein Link-Name hat genau ein Ziel: Eine `LinkEventDefinition` hat beliebig viele `source`, aber
höchstens ein `target` (Semantic.xsd, `tLinkEventDefinition`, `target` mit `maxOccurs="1"`; OMG
§10.5.5). Zwei Link-Catch-Events mit demselben Link-Namen auf einer Ebene machen das Modell
mehrdeutig, obwohl das geschriebene XML XSD-gültig bleibt. S04 meldet das auf jeder Ebene (Prozess
und jeder Subprozess, aufgeklappt oder zugeklappt), einmal je Link-Name:

- S04: `Link catch events "<id1>", "<id2>" share the link name "<link>" on one level (the process |
  subprocess "<id>") — a link name has one target only, so a link throw event with that name has no
  single continuation.`

Derselbe Link-Name in einem Catch-Event je Ebene, etwa im Prozess und in einem Subprozess, ist
zulässig. Die opt-in-Schicht `workflow_net`
übersetzt ein Link-Paar noch nicht ins Petri-Netz; WF01 nennt das Catch-Event dort weiterhin tot.

**Zu S13:** `attachedToRef` ist im OMG-Schema Pflicht (1..1). Ohne diese Prüfung lief ein
ins Leere zeigendes `attachedTo` bis in die Ausgabe durch und erzeugte ein `boundaryEvent`
ohne `attachedToRef`, ohne DI-Shape und mit einer ausgehenden Kante ohne Wegpunkte — also
BPMN, das kein Werkzeug lesen kann, bei grüner Validierung.

Die Regel prüft **jede Verschachtelungsebene** und zusätzlich das **Containment**: Boundary
Event und seine Aktivität müssen im selben Container liegen. Anfangs sammelte sie die
Aktivitäten rekursiv, prüfte aber nur die oberste Ebene — genau verkehrt. Das ließ zwei
Fehler durch: ein Boundary Event *innerhalb* eines Subprozesses ohne `attachedTo` (ungültiges
BPMN, grüne Validierung) und den Gegenfall, ein Boundary Event der obersten Ebene, das auf
einen Knoten *innerhalb* eines Subprozesses zeigt (auflösbar, aber laut BPMN unzulässig).

**Zur Host-Prüfung von S13.** S13 prüft jetzt zusätzlich die **Klasse** des Hosts.
`BoundaryEvent.attachedToRef` ist im CMOF auf `Activity [1..1]` typisiert, und die Regel fragt das
endlich auch (`isActivity`, `scripts/bpmn/types.js`), statt nur, ob die Id existiert und im selben
Container liegt. Vorher kam ein Boundary Event an einem Gateway, an einem Event, an einem Artefakt
oder an einem anderen Boundary Event durch. Aufgefangen wurde die Form nur in der Übersetzung —
`wireBoundaryEvents` (`scripts/bpmn/workflow-net.js`) gibt so einem Ereignis gar keine Transition
und legt es als `boundaryEventWithoutHost` auf `pn.skipped` offen — sie war also von allem erkannt
und offengelegt ausser von der Schicht, die mit dem Autor spricht, und die nannte ein solches
Modell sauber. Beide Schichten sagen jetzt dasselbe.

`isActivity` und ausdrücklich **keine** Aufgaben-Liste: `SubProcess`, `Transaction` und
`CallActivity` sind Activity-Unterklassen, ein Boundary Event hängt an ihnen genauso zulässig wie
an einer Aufgabe (Error-Boundary an einem Sub-Prozess ist der Regelfall). Über die Fixtures
gemessen: **0 von 6** Boundary Events fallen neu durch.

**On S05/S06:** both rules used to ask *"do two branches of this split reach the AND-join?"*.
That is a reachability question, not a token question, and it rejected sound models at ERROR
severity — meaning no output at all. Two branches that re-converge at a merge **before** the
parallel block do both reach the join, but by then the choice is resolved: a single token enters
the AND-fork and forks into exactly the tokens the join waits for. `tests/fixtures/subprocess-merge-fanout.json`
is such a model — provably sound (`checkSoundness` reports nothing) and rejected regardless.

Both rules now ask the token question, and they ask it **per incoming flow** of the join, because
a parallel join fires only once every incoming flow carries a token:

1. for each incoming flow, collect which branches of the split can supply it. A branch supplies a
   flow either by **reaching its source**, or by **being that flow** — the split's own edge may
   land straight on the join (`gx --no--> gj`, the everyday skip path around a parallel block);
2. ignore flows no branch can supply — those are fed from outside the split's subgraph (typically
   a concurrent thread of an enclosing AND block) and no choice at the split can starve them;
3. if all remaining flows agree on their supplying-branch set, every choice feeds either all of
   them or none — no starvation, no finding;
4. if two of them disagree, some branch supplies one but never the other, and the join waits for
   a token that run can no longer produce. That is the deadlock.

Step 4 is deliberately stronger than *"two incoming flows have disjoint supplying branches"*: with
three branches A/B/C where A feeds only the first flow, C only the second and B both, no **pair**
of flows is disjoint, yet choosing A still deadlocks. Both readings are pinned by tests in
`scripts/bpmn/pipeline.test.js`.

Step 1's second clause is not a detail. Every branch's reach set deliberately excludes the split
itself, so that a loop running back to the split cannot make one branch look as though it could
reach another. Crediting a branch only by reachability therefore leaves an incoming flow *whose
source is the split* matching no branch at all — step 2 would then discard it as "fed from outside
the split", drop the count of relevant flows below two, and accept the deadlock in silence. The
branch edge is matched by identity rather than by its endpoints, because a split may carry two
separate flows into the same join, and those are two different branches.

Two consequences worth knowing:

- A gateway counts as a split when it has more than one outgoing flow. `has_join` is only a
  direction *hint* in `references/input-schema.json`, and a **Mixed** gateway (`gatewayDirection`)
  merges and splits at once. The old code skipped every gateway carrying `has_join`, so a merge of
  a rework loop that also chose between two exclusive paths into an AND-join was never reported —
  WF03 flagged that model as a deadlock while S05 stayed silent.
- The rule stays a cheap syntactic heuristic and remains **incomplete**: a flow counts as
  suppliable by a branch as soon as its source node is reachable, which over-approximates the
  supplying sets and therefore makes them agree more often than they should. For **S05** the
  residual error is a missed deadlock; a fabricated one is rare (a retry loop that returns to a node
  before an enclosing parallel fork is the known case, which WF03 reports as unsafe or improper
  completion) — see the next bullet for why S06 differs. It also does not see a branch that *escapes* an enclosing parallel block
  entirely (the sibling arm's token is then stranded). Both belong to the exhaustive check: WF03 in
  the opt-in `workflow_net` layer.
- **S06 additionally has a one-sided false positive, and it is not covered by that escape hatch.**
  `start → gx(inclusive)`, `gx → t1`, `gx → gj(parallel)`, `t1 → gj`, `gj → end` is reported as a
  deadlock at ERROR, so `runPipeline` returns `bpmnXml: null` and the model produces no output.
  It is not a deadlock: an OR-split may activate **both** branches, and then both incoming flows of
  the join carry a token. S06 reasons per branch — correct for XOR, wrong for OR. WF03 cannot
  arbitrate: `bpmnToPN` gives an inclusive gateway a single transition over all of its arcs (AND
  semantics) and reports the gateway as `WF_OR` INFO, *"not formally verifiable … results may be
  incomplete"*, so its silence on this model is a disclaimed silence about an AND-substituted net,
  not an acquittal of the model as written. Pre-existing, not introduced by the container-aware
  net work. Workaround: model the intent with an explicit parallel split, or set S06 to `OFF` via a
  rule profile.

Not covered by S06, and not a deadlock: an inclusive split that activates several branches which
re-converge at an **exclusive** merge puts several tokens into the parallel block. That is a
boundedness / proper-completion defect — WF02 and WF03's business.

**S05 and boundary events.** S05 also treats a boundary event as a split of its host.
- An **interrupting** event is an exclusive choice between the normal exit of the host and its own
  path. Per host there is one branch for the host (the union of all its outgoing flows) and one per
  interrupting event (the union of all its outgoing flows). Several flows of one activity or event
  start together (an implicit AND fork) and are never alternatives to each other.
- A **non-interrupting** event runs beside the host, but only when it fires. It gives two branches,
  "not fired" (the host's flows) and "fired" (the host's flows plus the event's). A join that needs
  the event path is reported; an event path that ends in its own end event is not.
- **Compensation** boundary events are skipped.
- The same per-incoming-flow question is asked, and the host is not expanded when reach is computed.
  The check runs in the default profile, where WF03 does not.
- Limits, both left to WF03 as for XOR: a path that *escapes* an enclosing AND block (the event path
  ends in an end event while the sibling arm's token is stranded), and nested scopes — an expanded
  subProcess is not looked into.

## Schicht 2: Style (WARNING)

Modellierungsrichtlinien. Warnt, blockiert nicht.

| ID | Regel | Referenz | Status |
|----|-------|----------|--------|
| M01 | Tasks benennen mit Objekt+Verb-Pattern (Verb im Infinitiv) | 7PMG G6, Silver Ch.3 | implementiert (Heuristik; mit `language` die Sprachstrategie) |
| M02 | Divergierende XOR-Gateways: Label als Frage formulieren | Silver Ch.3 | implementiert |
| M03 | Convergierende Gateways: kein Label an ausgehenden Kanten | Silver Ch.5 | implementiert |
| M04 | Divergierende XOR-Gateways: Kanten muessen Labels haben | Silver Ch.5, OMG §10.6.2 | implementiert |
| M05 | Message-Flow-Labels: Nominalphrase in der deklarierten Sprache (`language`) | Silver Ch.5 | implementiert (nur mit `language`) |
| M06 | Event-Labels: Zustand oder Substantiv in der deklarierten Sprache (`language`) | Silver Ch.3 | implementiert (nur mit `language`) |
| M07 | Vermeide OR-Gateways (inclusive) | Silver Ch.5, 7PMG G5 | implementiert |
| M08 | Jeder XOR-Split hat einen Default-Flow | Silver Ch.5 | implementiert |
| M09 | Lane-Node-Zuweisung: Format B (lane.nodeIds) ohne Format A (node.lane) | OMG §10.8 Lanes | implementiert |
| M10 | Lane- und Pool-Namen: max. 25 Zeichen | Silver §4.2 | implementiert |
| M11 | `decisionRef` only on a businessRuleTask | OMG §10.3.3 Business Rule Task; generator convention (no OMG attribute exists) | implementiert |
| M12 | Every lane holds at least one element at the top level | OMG §10.8 Lanes; generator convention | implementiert |
| M13 | In a process with lanes, every top-level step belongs to a declared lane | OMG §10.8 Lanes; generator convention | implementiert |

## Schicht 3: Pragmatik (INFO)

Komplexitaetsmetriken und Hinweise.

| ID | Regel | Referenz | Status |
|----|-------|----------|--------|
| P01 | Modellgroesse: max. 50 Elemente je Prozess (oberste Ebene eines Pools), Schwelle aus 7PMG G7 | 7PMG G1 | implementiert |
| P02 | Gateway-Verschachtelungstiefe ≤ 3 | keine | implementiert |
| P03 | Control-Flow Complexity Score (CFC) | 7PMG Metrik | implementiert |

## Schicht 4: Workflow-Net Soundness (opt-in, ERROR/WARNING)

Formale Petri-Netz-Pruefung. Nur aktiv, wenn das Profil `layers.workflow_net.enabled` setzt — der
Redesign-Werkzeugkasten aktiviert sie in seinem festen Gate immer (siehe `redesign-core.js`).

| ID | Regel | Referenz | Status |
|----|-------|----------|--------|
| WF01 | Liveness — jede Transition feuert mindestens einmal | van der Aalst, Soundness Def. 1 | implementiert |
| WF02 | 1-Boundedness — kein Place akkumuliert mehr als 1 Token | van der Aalst, Soundness Def. 2 | implementiert |
| WF03 | Proper Completion — keine Deadlocks, Sink erreichbar | van der Aalst, Soundness Def. 3 | implementiert |

**Grenze der Zustandssuche.** Die Prüfung durchsucht die erreichbaren Markierungen je Prozess in
Breitensuche und hört nach `maxStates` Markierungen auf (Standard 10.000), oder früher, wenn der
belegte Heap 70 % der Heap-Grenze übersteigt (geprüft alle 4096 Markierungen; die Meldung trägt dann
„(memory limit)“, `stopReason` ist `"memory"` statt `"states"`). Eine abgebrochene Suche
hat nicht jede Transition feuern sehen, die feuern kann; „feuert nie“ ist dann kein Befund. Sie
meldet deshalb kein WF01 und kein „Sink unerreichbar“ (WF03), sondern die Information `WF_LIMIT`:
*"Workflow-net analysis stopped after N states: liveness (WF01) and reachability of the end (WF03)
are not fully checked."* Was sie bis dahin gefunden hat, bleibt gemeldet, denn es ist erreichbar:
ein Deadlock-Zustand, eine Proper-Completion-Verletzung (WF03) und ein unsicherer Place (WF02).
`metrics.workflowNet[<Prozess>].truncated` ist dann `true` und `deadTransitions` `null`. `WF_LIMIT`
ist kein Freispruch: Tote Transitionen und Deadlocks jenseits der Grenze sieht die Suche nicht; wer
sie sehen will, hebt die Grenze an. Eine breite parallele Stufe erreicht die Grenze schnell: zehn
Zweige zu je zwei Schritten haben 59.053 Markierungen. Die Grenze ist der Parameter `maxStates` von WF03, den ein
Regelset setzen kann (über HTTP nicht), und eine Option der Bibliothek, die vor dem Set gilt:
`workflowNet: { maxStates }` an `runRules`, `validateLogicCore`, `validateModel` und `runPipeline`,
eine Ganzzahl von 1.000 bis 2.000.000. Zeit und Speicher wachsen mit den besuchten Markierungen, bis
etwa 3 KB je Markierung (177.151 Markierungen: etwa 6 s und 540–590 MB; 1.594.323: etwa 62 s und
2 GB); eine Grenze über etwa 1.000.000, die ein Modell wirklich erreicht, kann mehr Heap brauchen
(`node --max-old-space-size`). Der Abbruch wegen Speicher hängt von der Heap-Grenze der Maschine ab:
Ein abgebrochenes Ergebnis kann sich darum zwischen Maschinen unterscheiden; eine vollständige Suche
erreicht die Schwelle nie und bleibt deterministisch. Über HTTP, MCP und
die Kommandozeile gilt der Standard. `WF_LIMIT` steht wie `WF_OR` mit `export: false` im
Register, also weder in der Ontologie noch in den Regelzahlen, und bleibt INFO; es lässt `--strict` nicht scheitern. Die Kommandozeile meldet einen Abbruch mit einer
Informationszeile je Prozess (`ℹ [<Prozess>] workflow-net check stopped after N states: …`).

## Schicht 5: Process Optimization Advisory (opt-in, ADVISORY)

Nur aktiv im **`optimize`/`soll`-Modus** (bzw. Profil-Flag `layers.optimization.enabled`). Erkennt
Redesign-*Chancen* aus dem Prozessgraphen und gibt sie als nicht-blockierende **Vorschläge** (`advisories`)
aus — **nie auto-appliziert**. Jeder Befund trägt ein Devil's-Quadrangle-Trade-off-Tag. Analyse in
`optimize.js`.

| ID | Regel | Referenz | Status |
|----|-------|----------|--------|
| O01 | Exception isolation — Ausnahmen vom Hauptfluss trennen | Reijers & Limam Mansar 2005 (exception) | Heuristik |
| O02 | Knock-out ordering — Prüfungen nach Aufwand/Wahrscheinlichkeit ordnen | Reijers & Limam Mansar 2005 (knock-out) | Heuristik |
| O03 | Handoffs / task composition — Rollen-Übergaben reduzieren | Reijers 2005 (task composition), BABOK v3 §10.34 (Lean) | Heuristik |
| O04 | Parallelism candidate — sequentielle Aufgaben ggf. parallelisieren | Reijers & Limam Mansar 2005 (parallelism) | Heuristik |

Zusätzlich `metrics.optimization` (Lean/BABOK §10.34): `handoffCount`, `waitStates`, `reworkLoops`,
`gatewayComplexity`.

**Bewusste Grenzen:** rein graph-heuristisch. Der Logic-Core trägt keine Laufzeit-/Mengendaten (Aufwand,
Wahrscheinlichkeiten, echte Datenabhängigkeit) — deshalb werden Kandidaten zur **Prüfung** vorgeschlagen,
nichts wird umsortiert oder automatisch geändert. Reijers warnt zudem: Heuristiken sind kontextabhängig und
widersprechen sich teils (z.B. *Control addition* ↔ *Task elimination*). Quellen sind ausschließlich die
**publizierten** Paper (Reijers/Limam Mansar 2005, *Omega* 33(4); BABOK v3 2015).

Zweite bewusste Grenze, weil sie sonst wie ein Fehler aussieht: **die O-Schicht nominiert nur
Blatt-Aufgaben, nie Container.** Eine Kette aus drei Sub-Prozessen löst kein O04 aus, ein
Sub-Prozess als Ausnahmezweig kein O01/O02 — `optimize.js` fragt `TASK_TYPES`
(`scripts/bpmn/types.js`), nicht `isActivity`. Der Grund liegt eine Schicht weiter: O04 nominiert
Kandidaten für genau den Eingriff `parallelize`, und `previewParallelize` **verweigert** eine Kette
mit einem Sub-Prozess (SKILL.md, „lineare, gleichbahnige Task-Kette"; ein Scope parallel zu
schalten ist keine Umsortierung von Schritten). Eine Advisory, die der deterministische
Werkzeugkasten garantiert ablehnt, ist schlechter als keine — deshalb stellen beide Schichten
dieselbe Frage. Wer diese Lücke schließen will, muss beim Eingriff anfangen, nicht beim Detektor.

**Vom Vorschlag zum Eingriff:** jede Advisory benennt über `transform` einen passenden, deterministischen
Eingriff aus dem Redesign-Werkzeugkasten (`scripts/bpmn/redesign.js`, CLI-Zugang `scripts/bpmn/redesign-cli.js`,
gemeinsamer Kern `scripts/bpmn/redesign-core.js`) — je mit `preview*`/`apply*`, geprüft gegen ein festes,
**profilunabhängiges** Soundness-Gate. O01→`isolateException`, O02→`reorderKnockouts`, O03→`relane`,
O04→`parallelize`; `mergeTasks` hat keinen eigenen Detektor und ist nur direkt aufrufbar. Der
Werkzeugkasten entscheidet **nie**, *ob* ein Eingriff gemacht wird, und rät nie eine fehlende
Pflichtangabe (Reihenfolge, Marker, Name, Kantenzuordnung) — er verweigert stattdessen mit Begründung.
Details: `SKILL.md` Abschnitt „Redesign Toolbox“, `references/api-reference.md` (Advisory-Objektform).

---

## Regel-Profile

Profile ueberschreiben Severities oder deaktivieren ganze Layer.

### Default-Profil (`rules/default-profile.json`)
Alle 3 Layer aktiv, keine Overrides.

### Strict-Profil (`rules/strict-profile.json`)
Fuer regulierte Branchen: Style-Warnungen werden zu Errors.

### Custom-Profil
```json
{
  "profile": "custom",
  "layers": {
    "soundness": { "enabled": true },
    "style": { "enabled": true },
    "pragmatics": { "enabled": false }
  },
  "overrides": {
    "M01": { "severity": "ERROR" },
    "S04": { "severity": "INFO" }
  }
}
```

### Profile checks (English, new)

A profile is checked by the runner that uses it. An unknown rule id or layer, an override of a
scenario rule (only a rule set switches SC01–SC06), or a profile file that does not exist is
reported as a `⚠ rule profile …` warning on stderr; the findings stay as without that entry. An
unknown severity — or `ADVISORY` on a BPMN rule outside the optimization layer, whose findings would
otherwise be dropped — refuses the profile. A profile file that is not valid JSON aborts, naming
file, line and column.

---

## Regelsets

Ein Regelset schaltet Regeln, setzt ihre Severity und ihre Parameter und baut auf anderen Sets auf.
Es tritt an die Stelle eines Regel-Profils; beides zugleich ist ein Fehler. Ohne Set bleibt jede
Ausgabe, wie sie ist. Wie ein Set übergeben wird (CLI, Bibliothek, MCP, HTTP), steht in
`api-reference.md`, Abschnitt „Rule sets“.

### Die Set-Datei

Ein Set ist ein Ordner mit einer `set.json` nach `references/ruleset-schema.json`; der Ordner heißt
wie das Set (Ausnahme: Übergabe als Pfad, siehe „Suchpfad“).

```json
{
  "set": "bibliothek",
  "title": { "de": "Bibliothek" },
  "version": "1.0",
  "languages": ["de"],
  "generatorVersion": "4.0",
  "extends": ["hausregeln"],
  "off": ["P03"],
  "severity": { "M01": "ERROR" },
  "params": { "O03": { "maxHandoffs": 4 } },
  "layers": { "workflow_net": { "enabled": true } }
}
```

| Feld | Bedeutung |
|---|---|
| `set`, `title`, `version`, `languages` | Pflicht: Name, Titel, Version und Sprachen der Texte |
| `off`, `on` | Regeln aus- und wieder einschalten; der Name eines Sets steht für alle seine Regeln |
| `severity` | `ERROR`, `WARNING` oder `INFO` je Regel; `ADVISORY` nur in der Schicht Optimization. Bei O01 bis O04 ohne Wirkung: Ihre Befunde bleiben Vorschläge (`advisories`), abschalten lassen sie sich mit `off` |
| `params` | Werte der Parameter, die eine Regel im Regelregister erklärt |
| `layers` | Schichten ein- und ausschalten |
| `extends` | Sets, auf denen dieses aufbaut, von links nach rechts |
| `idPrefix`, `rules` | eigene Regeln: der Vorsatz ihrer Kennungen und ihre Dateien, siehe „Eigene Regeln“ |
| `minimumLangpackVersion` | älteste Version, die ein Sprachpaket des Sets haben darf, siehe „Sprachpakete“ |
| `generatorVersion` | Version des Generators, gegen die das Set zuletzt geprüft wurde; der Hinweis `H29` nennt die Regeln, die seither dazugekommen sind |

Eine unbekannte Kennung, ein unbekannter Parameter und ein Set, das nicht gefunden wird, sind Fehler.
Eine frühere Kennung wird umgeleitet (`H26`), eine abgekündigte gilt weiter (`H27`), eine entfernte
hat keine Wirkung (`H28`).

Eigene Regeln und Sprachpakete zählen zum Fingerabdruck. Ein vollständiges Beispiel liegt unter
`tests/fixtures/rulesets/bibliothek/`:

```bash
node bpmn/pipeline.js ../tests/fixtures/rulesets/bibliothek/medium-vormerken.json out \
  --rules-dir=../tests/fixtures/rulesets --rules=bibliothek
```

### Eigene Regeln

Ein Set bringt Regeln ohne Code mit, sogenannte Datenregeln: `rules/<ID>.json` nach
`references/rule-schema.json`, in `set.json` unter `rules` aufgeführt. Die Kennung beginnt mit dem
`idPrefix` des Sets (`BIB-W01`). Eine Datenregel gehört zur Notation `BPMN` und zur Schicht `style`
oder `pragmatics`. Sie läuft nach den Regeln des Generators und meldet je Element einen Befund;
`off` und `severity` wirken auf sie wie auf jede andere, und `--strict` zählt ihre Warnungen mit.
`params` ändert bei ihr nur den Text der Meldung (`{param.<Parameter>}`), nicht die Prüfung: Grenzen und Wörter
stehen fest in `check`. Befunde einer Datenregel mit der Severity `INFO` erscheinen nur, wo ein Modell geprüft
wird (`validateModel`, `/validate`, `validate_bpmn`, `compliance` von `orchestrate`), nicht beim Erzeugen.

```json
{
  "id": "BIB-W01",
  "title": { "de": "Aufgaben enden mit einem Bibliotheksverb" },
  "category": "wording", "notation": "BPMN", "layer": "style", "runsIn": "main", "severity": "WARNING",
  "description": { "de": "Der Name einer Aufgabe endet mit einem Verb der Liste bibliothekVerben." },
  "appliesTo": ["task", "userTask"],
  "check": { "nameEndsWith": { "list": "bibliothekVerben" } },
  "messages": { "default": { "de": "Aufgabe „{name}“ endet nicht mit einem Bibliotheksverb." } },
  "tests": [
    { "element": { "type": "task", "name": "Medium vorgemerkt" }, "language": "de", "expect": "hit" },
    { "element": { "type": "task", "name": "Medium vormerken" }, "language": "de", "expect": "ok" }
  ]
}
```

`appliesTo` nennt die Elementarten, die die Regel ansieht (ohne das Feld alle Knoten, auch in
Unterprozessen). `check` hat genau eine Prüfung; ein Treffer ist ein Verstoß:

| Prüfung | Treffer |
|---|---|
| `elementsAllowed` | das Element steht nicht in der Liste seiner Kategorie (`gatewayTypes`, `eventMarkers`, `taskTypes`); eine Kategorie, die die Regel nicht nennt, ist frei. Start- und Endereignisse ohne Marker sind immer erlaubt |
| `elementsForbidden` | das Element steht in der Liste seiner Kategorie |
| `nameStartsWith`, `nameEndsWith` | das erste oder letzte Wort des Namens steht nicht in der Liste: `{ "list": "<Liste>" }` aus den Sprachpaketen oder `{ "words": [...] }` in der Regel. Verglichen werden ganze Wörter ohne Groß- und Kleinschreibung; getrennt wird an Leer- und Satzzeichen, auch am Bindestrich. Wortformen werden aufgezählt |
| `namePattern` | der Name passt nicht zum regulären Ausdruck `pattern` (`flags`: `i`, `u`; `byLanguage`: ein anderer Ausdruck je Prüfsprache). Nicht über HTTP |
| `nameLength` | der Name hat weniger als `min` oder mehr als `max` Zeichen |
| `nameRequired` | das Element hat keinen Namen |

- **Ohne Namen** meldet sich nur `nameRequired`; die anderen Namensprüfungen übergehen ein solches Element.
- **Marker** zählen, wie sie im XML stehen. `none` steht für ein Ereignis ohne Marker. Wurde der Marker aus
  dem Namen abgeleitet, kommt die Meldung aus der Vorlage `markerFromName`, die eine Regel mit
  `eventMarkers` deshalb braucht.
- **Vorlagen** (`messages`) stehen je Sprache und haben höchstens 500 Zeichen. Platzhalter sind `{name}`, `{id}` und
  `{param.<Parameter>}`, `{{` und `}}` ergeben Klammern. Ein unbekannter Platzhalter ist ein Fehler.
  Es gilt die verlangte Sprache (`messageLanguage`, CLI `--message-language=`, höchstens 35 Zeichen), dann die
  Prüfsprache, Englisch, Deutsch. Die Meldungen des Generators selbst ändert die Option nicht.
- **Tests** (`tests`) sind Pflicht: mindestens ein Treffer (`hit`) und ein Nicht-Treffer (`ok`). Sie laufen bei jedem Laden
  des Sets, gegen die Wortlisten bis zu diesem Set; schlägt einer fehl, wird das Set abgewiesen.
- **Menge:** Je Regel werden 200 Befunde ausgeschrieben, von allen Datenregeln zusammen rund 128 KiB. Den
  ersten Befund schreibt jede Regel aus, auch wenn das über 128 KiB hinausgeht (dann auf 200 Zeichen gekürzt); der Rest der Menge geht an
  die Regeln mit `ERROR`, dann `WARNING`, dann `INFO`. Was darüber liegt, zählt eine Zeile je Regel mit
  derselben Severity (`Rule BIB-W01: 300 more findings are not listed.`).
  Jeder eingesetzte Wert wird nach 200 Zeichen gekürzt.

**Vorsicht bei `namePattern`:** Ein regulärer Ausdruck mit verschachtelter Wiederholung wie `^(a+)+$`
braucht auf manchen Namen exponentiell viel Zeit (katastrophales Backtracking) und hält den ganzen
Prozess an; eine Zeitgrenze gibt es nicht. Über HTTP ist die Prüfung deshalb gesperrt. In der CLI,
der Bibliothek und beim MCP-Server stammt das Set vom Betreiber: Er prüft solche Ausdrücke selbst
und übernimmt keine aus fremder Hand.

### Sprachpakete

Ein Set ändert die Wortlisten einer Sprache mit `lang/<Sprache>.json` nach
`references/langpack-schema.json` (bei einem Set, das als Objekt übergeben wird: `lang.<Sprache>`):

```json
{ "language": "de", "version": "1.0", "add": { "bibliothekVerben": ["vormerken", "ausleihen"] } }
```

`replace` ersetzt eine Liste, `add` ergänzt sie oder legt sie neu an, `remove` nimmt Wörter heraus; ein
Wort, das die Liste nicht hat, ist dabei ein Fehler. Darunter liegen die Listen des Generators
(`references/naming/<Sprache>.json`) und des Sets `controls` (`approvalWords`), dann die Pakete der Sets aus `extends`. `BPMN_NAMING` gilt weiter:
Die Wörter des Betreibers kommen vor den Paketen. `wordOrder` (`verb-last`, `verb-first`) setzt die
Wortstellung, die M01 bei Aufgaben erwartet. `version` nennt die Version des Sets, für die das Paket geschrieben
ist; liegt sie unter `minimumLangpackVersion`, wird das Set abgewiesen. Die Bibliothek vergleicht
auch bei einem Set, das als Objekt übergeben wird; über HTTP wird nicht verglichen. Die Sprachen in
`languages` stehen ohne Region: `de` gilt auch für ein Modell mit `de-AT`.

### Prüfsprache

Namen werden in der `language` des Modells geprüft. Fehlt sie und hat das Set genau eine Sprache, gilt
diese. Hat es mehrere, laufen M05, M06 und die sprachgebundenen Datenregeln (mit einer Liste oder
`byLanguage`) nicht, und `H30` nennt jede. Fehlen Wortlisten oder Paket für die Sprache, nennt `H31` die Regel, die
nicht lief. Das betrifft nur Regeln, die Wortlisten brauchen: Eine Datenregel mit `namePattern` und `byLanguage` läuft auch
ohne Paket, mit dem Ausdruck dieser Sprache und sonst mit `pattern`. Marker, Silbentrennung und XML richten sich weiter allein nach dem Modell.

### Vererbung

Die ausgelieferten Sets (`generator-bpmn`, `generator-dmn`, `generator-cross`, `controls`) liegen immer
zuunterst. Darüber kommen die Sets aus `extends` von links nach rechts, jedes nach seinen eigenen,
zuletzt das übergebene Set. Zusammengeführt wird je Schlüssel: Bei Schalter, Severity, Schicht und
jedem einzelnen Parameter gilt die Angabe des späteren Sets. Für Parameter gilt zuerst der Standard
des Regelregisters, darüber `BPMN_CONFIG`, darüber die Sets.

### Schutzregel

Die Schicht Soundness (BPMN und DMN) lässt sich nicht schwächen. Ein Set wird abgewiesen, wenn es
eine ihrer Regeln oder die Schicht abschaltet, eine Severity unter den Standard senkt oder einen
Parameter einer solchen Regel setzt. Anheben ist erlaubt. Das gilt auf jedem Weg und für jedes Set
der Kette.

### Suchpfad

Ein Name wird zuerst unter den ausgelieferten Sets gesucht, dann in den angegebenen Ordnern
(`--rules-dir=`, `rulesDirs`, beim MCP-Server auch `BPMN_RULESETS`). Wird das Set als Pfad
übergeben, findet sein `extends` auch die Nachbarordner. Der Ordner muss heißen wie das Set, wenn es
über seinen Namen gefunden werden soll (auch aus `extends`); bei der Übergabe als Pfad zählt allein
`set` in der Datei, der Ordnername ist frei. Ein Name an zwei Orten ist ein Fehler. Die Namen der
ausgelieferten Sets und alles, was mit `generator-` beginnt, sind reserviert, auch bei
der Übergabe als Pfad oder Objekt.

---

## Regel-Objekt Schema

Eine Regel besteht aus zwei Teilen mit derselben Id. Der **Registereintrag** sagt, wie die Regel
heißt, was sie prüft, woher sie stammt und wie schwer ein Befund wiegt
(`references/rulesets/<Satz>/rules/<ID>.json`, Schema `references/rule-schema.json`; hier S01):

```json
{
  "id": "S01",
  "title": {
    "de": "Startereignis vorhanden",
    "en": "Start event present"
  },
  "category": "technical",
  "notation": "BPMN",
  "layer": "soundness",
  "runsIn": "main",
  "severity": "ERROR",
  "check": {
    "impl": "S01"
  },
  "description": {
    "de": "Jeder Prozess hat auf der obersten Ebene mindestens ein Startereignis.",
    "en": "Every process has at least one start event at its top level."
  },
  "source": [
    {
      "ref": {
        "omg": "§10.5.2",
        "pmg": "G3",
        "note": "generator convention: OMG makes the start event optional, but requires one when there is an end event"
      }
    }
  ]
}
```

Der **Codeeintrag** im Regelmodul enthält die Prüfung:

```javascript
{
  id: 'S01',
  scope: 'process',                       // process | global (nur BPMN)
  check: (proc, lc, config) => {          // Prueffunktion
    const starts = (proc.nodes || []).filter(n => n.type === 'startEvent');
    return starts.length >= 1
      ? { pass: true }
      : { pass: false, message: `Process '${proc.id}' has no startEvent` };
  }
}
```

### Rule metadata lives in the rule register

> Written in English: new content in this file is English (convention above).

`references/rulesets/` holds one folder per rule set (`generator-bpmn`, `generator-dmn`,
`generator-cross`, `controls`), each with a `set.json` that lists its rules in order, `controls` also
with language packs (`lang/`), and `layers.json` with the layers of all sets. A register entry carries title and description in German and English, category,
notation, layer, default severity (`severity`), run location (`runsIn`: `main` for
`runRules`/`runDmnRules`, `scenario` for the scenario pipeline), sources, parameters with their
defaults and, for the optimization rules, the trade-off.

- `scripts/shared/rule-register.js` reads the register at import and checks it against
  `references/rule-schema.json` and `references/ruleset-schema.json`; a broken file stops the import
  and is named.
- `buildRuleCatalog` (`scripts/shared/rule-catalog.js`) joins it with the checks in code and adds
  `layer` and `defaultSeverity` to each entry. A rule that exists on one side only, sits in the
  module of another rule set, or carries metadata in code (`layer`, `defaultSeverity`, or the former
  fields `description`, `ref` and `tradeoff`) makes that import fail with the rule named.
- The rule and layer nodes of `references/ontology.jsonld` are **derived**: change the register, then
  run `node rulesets/derive.mjs --write` in `scripts/` (`--check` only compares).
- `WF_OR` and `WF_LIMIT` are findings of the workflow-net analysis, not rules of their own. They are
  registered with `export: false`: not in the ontology and not in the counts below.

Four rule sets, one per notation, one across notations and `controls`: 42 BPMN rules, 5 layers;
19 DMN rules, 3 layers; 2 cross-notation rules, 1 layer; 1 controls rule, 1 layer. K01 is a rule on
BPMN models and runs with the BPMN rules, but counts in its own set (`set` in the ontology). Layers are named per notation (BPMN `soundness` and DMN
`soundness` are two layers) and by purpose, never by where a rule runs.

#### What the categories mean

`category` says what a rule judges. It changes no finding, message or severity.

| Category | The rule judges |
|----------|-----------------|
| `domain` | The process itself, its responsibilities and its decisions |
| `technical` | Structure, executability, size and form of the model |
| `graphical` | The drawing |
| `symbol` | The choice of symbols |
| `wording` | Names and labels |

#### What the source keys and the trade-off signs mean

Each entry of `source` has a `ref` with one or more of these keys:

| Key | Points to |
|-----|-----------|
| `omg` | A clause of OMG BPMN 2.0.2 (formal/2013-12-09); of OMG DMN 1.3 (formal/21-01-01) when the value begins with `DMN 1.3` |
| `cmof` | A class or property of the BPMN metamodel, `BPMN20.cmof` |
| `xsd` | A type or attribute of the DMN 1.3 schema, `DMN13.xsd` |
| `pmg` | A guideline of the Seven Process Modeling Guidelines (7PMG; Mendling/Reijers/van der Aalst, 2010), `G1` to `G7`; P03 has `Metrik`, which names no guideline |
| `silver` | A chapter or section of Bruce Silver: BPMN Method & Style, 2nd Ed.; S08 has `M14`, a rule number |
| `reijers` | The name of a redesign practice in Reijers & Limam Mansar 2005 (*Omega* 33(4)) |
| `babok` | A section of BABOK v3 (2015); §10.34 is Process Analysis |
| `vdaalst` | A part of the soundness definition for workflow nets by van der Aalst ("Workflow Nets", 1998; "Soundness of WF-Nets", 2011) |
| `wfnet` | van der Aalst (1997), *Verification of Workflow Nets* |
| `bef4llm` | BEF4LLM (Kourani et al., 2025) |
| `quote` | Words taken from the cited work |
| `note` | A remark of the generator itself, not a citation |

`advisory.tradeoff` stands only on the optimization rules. It names one or more sides of the devil's
quadrangle (time, cost, quality, flexibility) and says which way that value moves when the suggested
redesign is done: `−` it falls, `+` it rises. The sign is a direction, not a judgement. `cost: "−"`
means lower cost, so a gain; `time: "−"` means less time, also a gain; `quality: "+"` means better
quality.

#### Known differences between the tables in this document and the register

The register states the sources named in the code. Corrected in the tables: M02, P01, P02 and
P03. Known and left as they are, until someone has checked which source is right:

- Different sources: S05, M03, M04, M07, M08 (a Silver chapter differs, or stands on one side only)
  and D01. The OMG clauses of the two agree; `scripts/shared/rule-citations.test.js` holds them so.

---

## Regel M01: Objekt+Verb-Heuristik

**Layer:** Style | **Default Severity:** WARNING | **Scope:** process

Aktivitaets-Labels sollen der Objekt+Verb-Konvention folgen (deutsche BA-Konvention: Verb am Ende im Infinitiv, z.B. "Antrag pruefen", "Zahlung anweisen"). Reine Substantive oder Substantivketten ohne Verb ("Pruefung", "Vorgang zur Klaerung") sind unklar und werden gewarnt.

M01 hat zwei Pfade, je nachdem, ob das Modell eine gueltige `language` deklariert.

**Ohne `language` (Heuristik, bewusst konservativ):** M01 ist **kein** POS-Tagger. Die Pruefung betrachtet nur die Tasks des eigenen Prozesses und nutzt:
1. **< 2 Tokens** → Verstoss (Einzelwort wie "Pruefung").
2. **Deutsch (primaer):** valide, wenn das letzte Token wie ein Infinitiv aussieht (Endung `-en`/`-eln`/`-ern`/`-ieren`, Laenge ≥ 4). Klammer-/Bracket-Meta `(…)`/`[…]` und Slashes werden vorher normalisiert ("erfassen/aendern" → beide Verben).
3. **Englischer Escape-Hatch:** valide, wenn das erste Token in einer kleinen kuratierten Verbliste steht ("Review Application"), um False-Positives zu vermeiden.

Dieser Pfad liest keine Woerterliste; seine Meldung ist deutsch und enthaelt `Objekt+Verb`. Die Ergebnisse bleiben byte-identisch.

**Mit `language`** (z.B. `de`, `en`) ersetzt die Sprachstrategie des Modells die Heuristik: sie beurteilt jeden benannten Task (`taskName`) und jeden Container, d.h. Unterprozess und Aufruf (`containerName`), auf jeder Verschachtelungsebene des Prozesses. Die Woerterlisten liegen unter `references/naming/`, eine Ueberlagerung per `BPMN_NAMING`. Die Meldung ist englisch und nennt die Konvention der Sprache. Fuer eine Sprache ohne Namensdaten prueft M01 nichts.

**Englisch (`en`): Befund nur bei positivem Beleg.** Keine geschlossene Liste kennt jedes englische Verb, darum meldet M01 einen englischen Task nur, wenn die Form belegt falsch ist:
1. ein einziges Wort (`Check`, `Follow-up`);
2. nach dem ersten Wort kein Wort mit Buchstaben (`Step 3`) oder ein Etikett mit Doppelpunkt vorn (`SAP: Review invoice`);
3. zwei Woerter, deren letztes ein Partizip ist (`Invoice checked`, `Contract signed`), oder ein Hilfsverb als zweites Wort (`Invoice is checked`, Liste `auxiliaries`) oder nach einem eigenen Wort `to` (`Invoice to be checked`; `Design to-be process` ist kein Befund);
4. das erste ganze Wort steht in `nonVerbStarters` (Artikel, Pronomen, Praepositionen, Konjunktionen, Hilfsverben: `The invoice`, `For approval`) oder `nounStarters` (haeufige Substantive und Adjektive, die nie als Verb einen Task eroeffnen, und Platzhalter-Substantive, nie das erste Wort einer Verbphrase: `Customer data`, `Final approval`, `Path A`);
5. das erste Wort ist ein Gerundium eines Verbs (`Checking invoice`);
6. zwei Woerter aus einem Substantiv, das auch Verb ist, und einem Zustandswort (`Request pending`);
7. nach einem ersten ganzen Wort, das die Daten als Nicht-Verb kennen (die Ausnahmen der Endung `-ate`: `Certificate check`), ein Partizip, Zustandswort, gelistetes Verb oder ein daraus gebildetes Substantiv am Ende.

Ein erstes Wort, das ein gelistetes Verb, ein Praefix plus gelistetes Verb (`Re-check`), eine Verbphrase (`back up`, `shut down`, `log in`), ein Bindestrich-Wort mit einem Verb als letztem Teil (`Quality-check`, `Fast-track`) ist oder auf eine Verbendung endet (`-ate` ab sechs Buchstaben ohne die Ausnahmen wie `certificate` oder `template`, `-ize`, `-ise`, `-ify`), braucht ein Objekt dahinter. Jedes andere erste Wort ist **kein Befund**, auch wenn das Objekt selbst ein Verb sein koennte (`Queue request`, `Timestamp document`): das Modell erhaelt einmal den Hinweis `H14`, der bis zu zehn solcher Woerter nennt (`Groom backlog` → `'Groom'`). Ist das Wort ein Verb, ist nichts falsch; ein Eintrag in `verbs` per `BPMN_NAMING` schaltet den Hinweis ab. Die Verbliste (und `verbPhrases`) wird nur gelesen, um ein Wort als Verb zu erkennen: eine kuerzere Liste ergibt mehr Hinweise, nie mehr Befunde (`en-sample.test.js` prueft das fuer jedes Verb und jede Verbphrase jedes Stichproben-Namens). Gemessen an 539 korrekten und 115 klar falschen englischen Task-Namen (`tests/fixtures/naming/en-task-names.json`): 0 Befunde auf den korrekten, 98 der falschen gemeldet (85 %), 24 korrekte mit Hinweis; an 143 korrekten und 55 falschen spaeter geschriebenen Namen (`heldOut`): 0 Befunde, 48 gemeldet, 34 mit Hinweis.

**Container (Unterprozess, Aufruf) mit `language`:** Ein Container benennt ein Thema, keine Handlung und keinen Zustand. Ein Partizip am Ende ist ein Befund (`Antrag geprueft`, `Order shipped`). Ein einzelnes Wort ist nur dann ein Befund, wenn es ein nacktes Verb ist: unter `en` ein gelistetes Verb, das **nicht** in `nounVerbHomographs` steht (`Validate`; `Review`, `Audit`, `Support`, `Order`, `Archive` sind Substantive und bestehen); unter `de` ein kleingeschriebener Infinitiv (`pruefen`). Ein grossgeschriebener Infinitiv ist ein nominalisiertes Verb (das Verpacken) und besteht (`Verpacken`, `Versenden`, `Kommissionieren`, `Bezahlen`, `Pruefen`). Ein Platzhalter, also ein erstes Wort, hinter dem nur Zahlen oder Zeichen stehen (`Teil 2`, `Step 3`, `Phase 1.1`), ist in beiden Sprachen ein Befund (derselbe listenfreie Test wie bei Tasks; `Teil 2a` hat einen Buchstaben danach und besteht). Ein nominales oder unbekanntes Einzelwort (`Daten`, `Unterlagen`, `Data`) ist kein Befund. Bekannte Grenze: ein grossgeschriebenes deutsches Einzelwort-Partizip (`Geprueft`, `Erledigt`, `Archiviert`) besteht, weil ein grossgeschriebenes `ge…t`-Wort oft ein Substantiv ist (`Gericht`, `Gesamt`, `Gebiet`).

**Bewusste Grenzen:** Die Heuristik (ohne `language`) kann deutsche Plural-Substantive auf `-en` nicht sicher von Verben unterscheiden und deckt nur einen kleinen englischen Verbwortschatz ab. M01 ist im Standardprofil eine WARNING; das Strict-Profil (`rules/strict-profile.json`) macht M01 zum ERROR, der die Erzeugung blockiert. Unter `en` verfehlt M01 falsche Namen, deren erstes Wort ein Substantiv ist, das auch Verb ist (`Credit check`, `Change request`), und solche, deren erstes Wort nur unbekannt ist (`Invoice check`, `Contract management`: Hinweis `H14`, kein Befund). Die Namensregeln fuer Nachrichtenfluesse stehen in M05, die fuer Ereignisse in M06. M01 faengt die haeufigen, offensichtlichen Verstoesse ab.

**Beispiele:**

| Bewertung | Name |
|-----------|------|
| gut | `Antrag pruefen` |
| gut | `Zahlung anweisen` |
| gut | `Partnerdaten erfassen/aendern (CRM)` |
| gut | `Review Application` (englischer Escape-Hatch) |
| schlecht | `Pruefung` (Einzelwort) |
| schlecht | `Vorgang zur Klaerung` (kein Verb) |
| gut (`en`) | `Diagnose fault`, `Back up data`, `Authenticate user` |
| gut (`en`) | `Quality-check part`, `Fast-track claim` |
| gut (`en`), Hinweis `H14` | `Groom backlog`, auch `Invoice check` (unbekanntes erstes Wort, kein Beleg) |
| schlecht (`en`) | `Checking invoice`, `Invoice checked`, `Invoice is checked`, `The invoice`, `Path A`, `Certificate check` |

**Referenz:** 7PMG G6 "use verb-object activity labels" (Mendling, Reijers, van der Aalst, 2010), Bruce Silver: BPMN Method & Style, Ch.3

---

## Regel M05: Nachrichtenfluss-Bezeichnungen

**Layer:** Style | **Default Severity:** WARNING | **Scope:** global

Ein Nachrichtenfluss benennt seinen Inhalt, nicht eine Handlung: eine Nominalphrase wie `Invoice` oder `Rechnung`, kein Verb-Objekt-Satz (`Send invoice`) und kein Zustand (`Order received`). M05 prueft jeden Eintrag von `messageFlows` mit einem `name` ueber das Urteil `messageName` der Sprachstrategie des Modells (`language`, z.B. `de` oder `en`; Woerterlisten unter `references/naming/`, Ueberlagerung per `BPMN_NAMING`).

**Ohne `language`** (fehlend oder ungueltig) laeuft M05 nicht: kein Befund, keine Woerterliste wird gelesen, die Ergebnisse bleiben byte-identisch. Gleiches gilt fuer eine Sprache ohne Namensdaten. Unter dem Strict-Profil ist M05 ein ERROR, ein Profil-Override `M05: OFF` schaltet die Regel ab.

**Meldung:** `Message flow "<Name>" is named like an activity or a state; the <Sprache> convention for message flows is a noun phrase (e.g. "<Beispiel>").`

**Beispiele (Englisch):**

| Bewertung | Name |
|-----------|------|
| gut | `Invoice`, `Merge request`, `Follow-up` |
| gut | `Deploy request`, `Sell order` (endet auf ein Nachrichten-Substantiv aus `messageNouns`) |
| schlecht | `Send invoice`, `Approve order` (Anweisung; `send` und `approve` stehen in `instructionVerbs`: sie versenden die Nachricht oder entscheiden ueber sie) |
| schlecht | `Order received` (Zustand, Partizip am Ende) |
| schlecht | `Case closed` (Zustand, Partizip am Ende) |

---

## Regel M06: Ereignis-Bezeichnungen

**Layer:** Style | **Default Severity:** WARNING | **Scope:** process

Ein Ereignis benennt einen Zustand oder ein Substantiv, keine Handlung: `Akte erhalten`, `Rechnung zu zahlen`, `Start`, nicht `Antrag pruefen`. M06 prueft jedes Ereignis mit einem `name` auf jeder Verschachtelungsebene des Prozesses (auch in aufgeklappten Unterprozessen) ueber das Urteil `eventName` der Sprachstrategie des Modells (`language`; Woerterlisten unter `references/naming/`, Ueberlagerung per `BPMN_NAMING`).

**Ohne `language`** (fehlend oder ungueltig) laeuft M06 nicht: kein Befund, keine Woerterliste wird gelesen, die Ergebnisse bleiben byte-identisch. Gleiches gilt fuer eine Sprache ohne Namensdaten. Unter dem Strict-Profil ist M06 ein ERROR, ein Profil-Override `M06: OFF` schaltet die Regel ab.

**Meldung:** `Event "<Name>" is named like an activity; the <Sprache> convention for events is a state or a noun (e.g. "<Beispiel>").`

**Beispiele:**

| Bewertung | Name |
|-----------|------|
| gut (Deutsch) | `Akte erhalten`, `Start`, `Kunde moechte kuendigen`, `Rechnung zu zahlen` |
| schlecht (Deutsch) | `Antrag pruefen`, `Daten validieren` (Anweisung) |
| gut (Englisch) | `Start X`, `Archive start`, `Follow-up`, `Build broken` |
| schlecht (Englisch) | `Send invoice`, `Notify customer` (Anweisung) |

---

## Regel M10: Lane/Pool Name Length

**Layer:** Style | **Default Severity:** WARNING | **Scope:** global

Lane- und Pool-Namen sollten maximal 25 Zeichen lang sein. Laengere Namen erzwingen mehrzeiliges Rendering in Swimlane-Headern, was die Lesbarkeit beeintraechtigt. Als Faustregel gilt: 25 Zeichen × ~6,6 px/Zeichen ≈ 165 px, was bei typischen Lane-Hoehen (100–200 px) komfortabel in einer rotierten Zeile Platz findet.

**Rationale:** Bruce Silver empfiehlt kurze, funktionale Rollennamen fuer Swimlanes (z.B. "Einkauf", "QA", "Compliance"). Beschreibende Saetze, Modul-Pfade oder Meta-Informationen in eckigen Klammern gehoeren nicht in einen Lane-Header.

**Beispiele:**

| Bewertung | Name | Laenge |
|-----------|------|--------|
| gut | `Einkauf` | 7 |
| gut | `QA Team` | 7 |
| gut | `Compliance` | 10 |
| gut | `Bestellverarbeitung` | 19 |
| schlecht | `Pipeline — Layout + Rendering (topology → ELK)` | 47 |
| schlecht | `Kreditorenbuchhaltung (intern)` | 30 |

**Referenz:** Bruce Silver: BPMN Method & Style, 2nd Ed., §4.2 (Naming & Labels)

---

## Rule M11: decisionRef Placement

**Layer:** Style | **Default Severity:** WARNING | **Scope:** process

> Written in English, unlike the older entries above. New content in this repository is English;
> the German entries are legacy and are not translated as a side effect of adding a rule.

`decisionRef` records which decision model a task invokes. It is meaningful on a `businessRuleTask`
and on nothing else. Anywhere else it is inert: no engine reads it, and the reader is misled into
thinking a decision is bound where none is.

**Why WARNING and not ERROR.** The file stays valid BPMN either way. `decisionRef` is serialised
into `<bpmn:extensionElements>` under the generator's own namespace, and `tExtensionElements` is
`<xsd:any namespace="##other">` — a foreign-namespace child is legal on any `BaseElement`
(OMG Semantic.xsd). So this is a modelling defect, not a structural one, and the severity says so.
The rule descends into subprocesses, because the field does.

**Why our own namespace and not `camunda:`.** BPMN 2.0 defines no attribute for this link. The
reverse direction *is* standardised — DMN's `tDecision` carries `usingProcess` and `usingTask`
(DMN13.xsd), pointing from the decision to the task — but there is no BPMN→DMN counterpart.
`camunda:decisionRef` is a vendor extension, and emitting it would make every file we write claim a
Camunda binding it does not have. See `EXTENSION_NS` in `scripts/shared/utils.js`.

**Beispiele:**

| Bewertung | Element | Grund |
|-----------|---------|-------|
| gut | `businessRuleTask` mit `decisionRef: "RatingDecision"` | the element that invokes a decision |
| schlecht | `userTask` mit `decisionRef` | a person decides here, not a rule set |
| schlecht | `serviceTask` mit `decisionRef` | use `implementation` for the service binding |

**Referenz:** OMG BPMN 2.0.2 §10.3.3 (Business Rule Task); OMG DMN 1.3 `tDecision` for the
standardised reverse link.

---

## Rule M12: no empty lane

**Layer:** Style | **Default Severity:** WARNING | **Scope:** process

A lane is a role: it partitions the flow nodes of a process by who performs them (OMG §10.8). A leaf
lane with no element at the top level of its process shows a role that does nothing in the diagram.
Two causes come up in practice: the role's work sits inside a collapsed subprocess, so the top
level hides it, or the model names a role it never gives a step. Both were found after an LLM
extraction that every other check called fine — the approval loop of a leave request moved into a
collapsed subprocess, which left the manager's lane empty (`tests/fixtures/negative/empty-lane.json`).

Lane membership is read the one way the generator reads it everywhere (`resolveLaneId` in
`scripts/bpmn/topology.js`: `node.lane`, else `lane.nodeIds`, nested lanes included). Artifacts
(annotations, groups, data references) are not steps and do not fill a lane. A parent lane counts
through its leaves. One finding per empty lane.

**Why WARNING.** The BPMN is valid with an empty lane; the model is incomplete or hides work.

| Bewertung | Model | Grund |
|-----------|-------|-------|
| gut | every lane holds at least one task, event or gateway | every role shows its work |
| schlecht | lane "Manager" empty, its review inside the collapsed subprocess "Agree request" | the reader sees a role without work |

**Referenz:** OMG BPMN 2.0.2 §10.8 (Lanes); generator convention.

---

## Rule M13: every step in a declared lane

**Layer:** Style | **Default Severity:** WARNING | **Scope:** process

The layout puts a node into the band of its lane. In a process with lanes, a top-level step whose
lane is not declared, or that has no lane at all, lands in no band, and the diagram says nobody
does it. In a process without lanes, a `lane` on a node is dropped without a word. M13 reports all
three, one finding per node. Artifacts are not steps, a boundary event goes with its host, and the
children of a subprocess are not laned, so none of them is checked.

**Why WARNING.** The BPMN is still valid; the role assignment is not what the model says.

| Bewertung | Model | Grund |
|-----------|-------|-------|
| gut | lanes `A`, `B`; every node has `lane: "A"` or `"B"` | each step has its role |
| schlecht | a node with `lane: "X"`, no lane `X` declared | lands in no band |
| schlecht | a node without `lane` in a process with lanes | belongs to nobody |
| schlecht | `lane: "lane_sb"` on nodes of a process with no `lanes` array | the assignment is dropped |

**Referenz:** OMG BPMN 2.0.2 §10.8 (Lanes); generator convention.

---

## Rule K01: segregation of duties between performing and approving

**Rule set and layer:** `controls` | **Default Severity:** WARNING | **Scope:** global

Whoever approves has not performed what the approval secures. K01 looks at every activity marked with
`control: { "type": "approval" }` (input format 1.4 or 2.2, see
[`logic-core-schema.md`](logic-core-schema.md#marking-an-approval)) and at nothing else.

**What an approval secures:**

1. the steps in `secures`, which are activities; a subprocess stands for the steps in it that are not
   automatic. An event, a gateway or a data object node named there is not a step (H32);
2. with a data item in `secures` (2.2), every other step that writes it;
3. without `secures`, the other steps that write what the approval step reads (2.x, `dataAccess`);
4. else every step that is not automatic and from which a path leads to the approval, in the same
   process or subprocess. Rework in a loop counts: an approver who corrects the work and approves it
   again is a finding.

The approval step itself never counts.

**Who performs a step:** in 2.x the performer in its `assignments`. In 1.x its `role` when it has one,
else its lane, as `migrate` derives the performer:

- *A lane* is a role by its pool and the full path of lane names. The "Führungskraft" of the pool
  "Ausleihe" and that of the pool "Erwerbung" are two roles, and so are "Ausleihe / Führungskraft" and
  "Erwerbung / Führungskraft" in one pool. Two lanes of one pool with the same path are one role. With
  nested lanes the innermost lane performs the step.
- *A `role`* is one role in the whole document. When a lane of the same process has that name, it is that
  lane (the step's own lane first, else the first one of that name). A `role` counts on the activities
  `migrate` gives a performer: at the top level of a process with lanes, not inside a subprocess and
  not in a process without lanes.

A step in a subprocess without a performer of its own takes that of the subprocess. In 1.x a lane also
counts as the performer of an automatic step, so naming such a step in `secures` can give a finding.

| Case | Result |
|------|--------|
| the role of the approval performs none of the steps | nothing |
| it performs at least one | finding, one per approval step (WARNING, so `--strict` fails); without `secures` it says that `secures` names the steps when the approval is for others |
| the same with `sameRoleAllowed: true` | hint H33, with the `compensatingControl` |
| a step or the approval has no performer, `secures` names something that is no activity (or nothing) in the model, or nothing is secured, for example because a secured subprocess has only automatic steps | hint H32 |

**A step without the marking.** On generate, an activity that has a word of the list `approvalWords` in
its name gets hint H34, which asks for the marking and says that `secures` names the steps it approves. It is a guess by the name and never more than a
hint. An automatic step gets no H34, "Freigabe senden" for example: in 1.x that is every `serviceTask`,
`scriptTask`, `businessRuleTask`, `sendTask` and `receiveTask`, in 2.x one of these without a performer in
its `assignments`. So choose the task type that says a person acts (`userTask`, `manualTask`).

The shipped list is short on purpose (`references/rulesets/controls/lang/`): freigeben, genehmigen,
Freigabe, Genehmigung; approve, approval, authorize, authorise, authorization, authorisation. Whole words
count, so "Freigabeliste" does not. A rule set changes the list with a language pack, for example
`"add": { "approvalWords": ["zeichnen"] }`. In a model without `language` the German and the English words count.

**What K01 does not check.** It compares the roles of a model, not what happened: not persons (two
roles can be one person, and with `sameRoleAllowed` nobody checks that there is a second one), not
deputies, not accounts and permissions in the systems, not the staffing of a role, and not whether the
approval is sufficient in substance. Only run time or an event log shows who acted.

**Switching it off:** `off: ["controls"]` or `off: ["K01"]` in a rule set, `layers.controls.enabled: false`
in a profile. The hints go with it, H34 included.

**The control overview.** When an approval step states a `risk`, the process document (`--doc`) ends with
the section `## Kontrollübersicht`: per approval step its name, the risk, the steps it secures (found as
above), who performs them, who approves, and the compensating control or `–`. `nicht bestimmbar` stands
where K01 gives hint H32. The table does not depend on whether K01 is switched on, and it shows at most
500 approval steps and 50 names in a cell, with the rest counted. A role stands there by the name of its
innermost lane. When two different roles in one row (who performs, who approves) have the same name, those
stand with their path, "Ausleihe / Führungskraft", and when the paths are the same too, with the name of
the pool before it; of a path deeper than ten lanes the ten innermost are shown, after `…`. A finding or hint names
only the role of the approval, so it always uses the plain name.

### Setting the marking in VS Code

A `.bpmn` file carries the marking as an element `bg:control` of the step. A graphical BPMN editor has no
field for it, so it is set in the text of the file (in VS Code: "Reopen Editor With…", "Text Editor").

1. The root element `<bpmn:definitions …>` declares the namespace. A file written by the generator does;
   otherwise add `xmlns:bg="http://bpmn-generator/schema/1.0"`.
2. Find the approval step by its name and put the element into its `extensionElements`, which are the
   first child of the step (after `documentation`, when it has one):

```xml
<bpmn:userTask id="freigeben" name="Bestellung freigeben">
  <bpmn:extensionElements>
    <bg:control type="approval" secures="erfassen" risk="Fehlbestellung" />
  </bpmn:extensionElements>
  <bpmn:incoming>flow_erfassen_freigeben</bpmn:incoming>
  <bpmn:outgoing>flow_freigeben_e</bpmn:outgoing>
</bpmn:userTask>
```

| Attribute | Meaning |
|-----------|---------|
| `type` | always `approval` |
| `secures` | the ids of the secured steps, separated by blanks (the `id` in the XML, not the name) |
| `securesData` | instead of `secures`: the catalogue id of a data item, as in `<bg:data ref="…"/>`; it stands for the steps that write it |
| `risk` | the risk the approval covers; without it the step is not in the control overview |
| `sameRoleAllowed` | `true`: a second person of the same role approves |
| `compensatingControl` | what replaces the separation; only together with `sameRoleAllowed="true"` |

Only `type` is required. If the same role is meant to approve, the example reads:

```xml
<bg:control type="approval" secures="erfassen" risk="Fehlbestellung" sameRoleAllowed="true" compensatingControl="Monatliche Stichprobe durch die Leitung" />
```

Then import the file (`import_bpmn`, or `node bpmn/import.js`): the marking comes back as `control`, and
the next generate or validate call judges it.

**Sources:** Riesner, Pernul (ACIS 2010); MaRisk, circular 06/2024 (BA); GAO-14-704G (Green Book), also
for the compensating control; NIST CSRC, Role Based Access Control FAQ.

---

## Rule S14: MessageFlow endpoints are InteractionNodes, and a container is not one

**Layer:** Soundness | **Default Severity:** WARNING | **Scope:** global

> Written in English, like M11 above.

A message flow whose `source` or `target` names a container is not an under-modelled but legal
shape, it is a schema violation. The rule asks `isContainerNode` (`scripts/bpmn/types.js`), which
recognises a container **two** ways, and both legs are load-bearing:

1. **by class** — `subProcess`, `transaction`, `adHocSubProcess`, `callActivity`. This leg is why
   the rule is not `n.nodes?.length`: a `callActivity` never carries children and a collapsed
   `subProcess` need not, and legality must not depend on how much of the container the author
   wrote down.
2. **by structure** — any node, of any type, carrying its own `nodes` array.
   `references/input-schema.json` declares `nodes` on every `Node`, so a `userTask` with children
   is schema-valid input, and `bpmnToPN`'s own `isContainer` is purely structural: such a node is
   translated into an entry/exit transition pair like any other container. This leg is why the
   rule is not `CONTAINER_TYPES.has(type)`, which is what it asked in its first cut — the
   Petri-net composition (`scripts/scenarios/collaboration.js`) refused such an endpoint and
   dropped the synchronisation while this rule said nothing about the same model. One predicate,
   read by both layers, is what keeps them from disagreeing again.

The message names the actual node type and states the right reason for it: the CMOF argument below
for a container **class**, and "carries its own `nodes` — a container in everything but its
declared type" for the structural case, where the class argument would be about a class the node is
not in.

For the class leg, the CMOF says so without room for interpretation
(`references/omg-spec/normative/BPMN20.cmof`, line numbers verified against the file in this repo):

| Element | Declaration | Line | InteractionNode? |
|---------|-------------|------|------------------|
| `MessageFlow.sourceRef` / `targetRef` | `type="InteractionNode"` | 851–852 | — (this is the constraint) |
| `Task` | `superClass="Activity InteractionNode"` | 1191 | yes, by an explicit second superclass |
| `Event` | `superClass="FlowNode InteractionNode"` | 287 | yes, likewise |
| `Participant` | `superClass="InteractionNode BaseElement"` | 863 | yes |
| `Activity` | `superClass="FlowNode"` | 1095 | **no** |
| `SubProcess` | `superClass="Activity FlowElementsContainer"` | 1147 | no — inherits `Activity` |
| `CallActivity` | `superClass="Activity"` | 1188 | no |
| `AdHocSubProcess` | `superClass="SubProcess"` | 1222 | no |
| `Transaction` | `superClass="SubProcess"` | 1233 | no |

`Task` and `Event` are InteractionNodes because each names it as a *second* superclass. `Activity`
does not, so nothing that inherits from `Activity` alone is one — which is every container class.

**Collapsing the subprocess does not help.** `isExpanded` exists only as a `BPMNShape` attribute
(`BPMNDI.xsd:55`, `BPMNDI.cmof:34`) and has no semantic counterpart anywhere in `BPMN20.cmof`. It
says how the shape is drawn, not what the element is. Switching the container to a `callActivity`
does not help either — see the table.

**The remedy is always one level down**: point the flow at a black-box participant, at a
send/receive task inside the subprocess, or at a message start/end event inside it. S10 was fixed
in the same change to collect node ids recursively, so an endpoint naming a node inside a
subprocess no longer reports as a dangling reference — otherwise this rule's advice would have led
straight into a different false ERROR.

**Why WARNING and not ERROR.** The soundness layer already carries WARNING-severity rules (S04,
S07, S08), so this is consistent with the layer rather than an exception to it, and every model
that generates today keeps generating. `rules/strict-profile.json` carries the
`"S14": { "severity": "ERROR" }` override for anyone who wants the build to stop.

**Why it also matters to the Petri-net translation.** `scripts/scenarios/collaboration.js` composes
message flows into synchronisation places. A container owns an entry/exit transition PAIR
(`t_C#enter`/`t_C#exit`), so wiring both would make a container-as-source send its message twice,
and picking one would invent a reading the standard does not offer. `resolve()` therefore refuses a
container endpoint outright and records it on `unresolvedEndpoints` with `reason: 'container'`.

**Beispiele:**

| Bewertung | messageFlow | Grund |
|-----------|-------------|-------|
| gut | `target: "receive_order"` (a receiveTask inside the subprocess) | a `Task` is an InteractionNode |
| gut | `target: "Pool_Supplier"` (a black-box participant) | a `Participant` is an InteractionNode |
| schlecht | `target: "fulfil"` (a `subProcess`) | inherits `Activity`, which is `FlowNode` only |
| schlecht | `source: "check_credit"` (a `callActivity`) | same, and no `isExpanded` setting changes it |
| schlecht | `target: "handle"` (a `userTask` with a `nodes` array) | carries a scope, so it is translated into an entry/exit pair — the structural leg |

**Referenz:** OMG BPMN 2.0.2 §7.6.2 Table 7.4; `BPMN20.cmof` lines as tabulated above.

---

## Rule S15: a per-node or per-edge field must sit where OMG defines it

**Layer:** Soundness | **Default Severity:** WARNING | **Scope:** process (recursive)

> Written in English, like M11 and S14 above.

`references/input-schema.json` declares all 31 `Node` properties flat, valid on any `NodeType`.
JSON Schema's `properties` has no way to say "only when `type` is one of …" without a conditional
block per field, so every one of them is schema-valid anywhere. OMG scopes each far more narrowly,
and an attribute outside a class's content model is not merely unusual — it is XSD-invalid.

The narrowing therefore has to happen after the schema gate, and it has to happen in exactly one
place. It now does: `OMG_NODE_FIELD_SCOPE` in `scripts/bpmn/types.js` is read by both consumers.

**The table now covers every `$defs.Node` and `$defs.Edge` property, not only the fields S15
reports on.** Each row also carries how the field serialises (`shape`), which function writes it
(`writeSite`), what survives a round trip (`roundTrip`, with a mandatory reason for anything less
than exact) and — the column that matters here — `enforcedBy`: whether the write site actually
consults the row's `allowed` set. **S15 walks the `enforcedBy: 'table'` rows and only those.** Its
message says the field "is dropped when the BPMN is written", and that sentence is true exactly
there. A `textAnnotation`'s `name` is outside `allowed` because OMG's `TextAnnotation` has no
`name` attribute, yet the label survives as `<bpmn:text>` — reporting it would be a false claim,
and `enforcedBy` is what keeps the rule from making it.

| Field | OMG attribute | Type | May sit on |
|-------|---------------|------|------------|
| `isCompensation` | `isForCompensation` | boolean | any `Activity` (every Task type, `subProcess`, `transaction`, `adHocSubProcess`, `callActivity`) |
| `implementation` | `implementation` | string | `userTask`, `serviceTask`, `sendTask`, `receiveTask`, `businessRuleTask` — **not** every Activity |
| `isEventSubProcess` | `triggeredByEvent` | boolean | `subProcess`, `transaction` — Transaction specialises SubProcess and inherits the attribute (`adHocSubProcess` inherits it too; it is no node type of its own but a `subProcess` with `isAdHoc`, whose element carries the attribute) |
| `calledElement` | `calledElement` | string | `callActivity` |
| `scriptFormat` | `scriptFormat` | string | `scriptTask` |
| `isCollection` | `isCollection` | boolean | `dataObjectReference` — but the attribute is written onto the companion `<bpmn:dataObject>`, see below |
| `cancelActivity` | `cancelActivity` | boolean | `boundaryEvent` — the guard used to be `isBoundaryEvent`, which also answers true for anything carrying `attachedTo`, so a task with an `attachedTo` got the attribute |
| `eventGatewayType` | `eventGatewayType` | string | `eventBasedGateway` |
| `instantiate` | `instantiate` | boolean | `eventBasedGateway`, `receiveTask` — OMG grants it to both (§10.3.3: an instantiating Receive Task starts a process on an incoming message without a message start event). The writer and both importers said `eventBasedGateway` alone, so the field was unreachable from both ends at once |
| `script` | `script` | string | `scriptTask` |
| `loopType` | `loopCharacteristics` | string \| object | any `Activity` — a child element, not an attribute, and previously unguarded: `loopType` on a `startEvent` produced no element and no moddle warning, because bpmn-moddle discards a property it has no descriptor for in silence |
| `multiInstance` | `loopCharacteristics` | string \| object | any `Activity` — same slot, same previous silence (`multiInstance` on a `parallelGateway`). OMG gives an Activity one `loopCharacteristics`, so a node carrying both fields keeps only `loopType` |
| `role` | `resources` (a `performer` / `humanPerformer` with `resourceRef` to a `<bpmn:resource>`) | string | any `Activity` (an ad hoc `subProcess` included) |
| `system` | none — generator extension `bg:system` in `extensionElements` | string | any Task type. OMG has no element for an IT system, so S15's message for this row says the *generator* writes it only on a Task, not that OMG defines it there |
| `control` | none — generator extension `bg:control` in `extensionElements` | object | any `Activity`. The marking of an approval step; an event or gateway does no work that could be approved |
| `isInterrupting` | `isInterrupting` | boolean | `startEvent` — and only one of an **event subprocess** (OMG §10.5.2: ignored on any other start event). A class set cannot say "inside an event subprocess", so the writer, `svg.js` and S15 share `writesIsInterrupting` (`types.js`); S15 reports a `false` outside an event subprocess |
| `condition` (edge) | `conditionExpression` | string | a flow leaving an `Activity` or an `exclusiveGateway`, `inclusiveGateway`, `complexGateway` (OMG §8.4.13) — and not the source's default flow, whose condition OMG ignores (§10.6): the default wins. `isConditional` with a `label` and no `condition` makes the label the condition and falls under the same limits. Decided once in `resolveFlowSemantics` (`topology.js`); S15 reports an authored condition it drops, at every depth |
| `marker` = `"none"` | none — no event definition; generator extension `bg:marker="none"` on the event | string | `endEvent`, `intermediateThrowEvent`, and a `startEvent` outside an event subprocess (a None event, OMG §10.5). A `boundaryEvent`, an `intermediateCatchEvent` and the start event of an event subprocess (OMG §10.5.2) need a trigger: the event is still written without a definition (and with the attribute), and S15 reports it, at every depth (`allowsMarkerNone`, `naming/markers.js`) |

`decisionRef` is guarded by the same table but is **not** reported by S15. It is the one row whose
`enforcedBy` is `'convention'` rather than `'table'`: the serialiser drops it off a
`businessRuleTask` exactly like the rows above, but the scope comes from
`references/input-schema.json`'s own property description ("For businessRuleTask: id of the
decision this task invokes") and not from OMG, which has no such attribute at all. S15's message
quotes an OMG class and would be quoting nothing, and **M11 already owns this field** in the style
layer that owns this project's conventions. Separating the two values is what keeps one field on
one node producing one message. Before the guard existed, this was a silent **acceptance** rather
than a silent drop: the element was written on any class and read straight back, so the round trip
looked flawless while the output claimed a decision binding the published contract scopes away.

**One field is authored in one place and written in another.** Logic-Core models a data object and
the reference to it as a single node, while BPMN splits them into a `DataObject` (the thing) and a
`DataObjectReference` (a use of it) — and the properties split with them. `isCollection` belongs to
the `DataObject`; bpmn-moddle's metamodel grants `DataObjectReference` only `dataObjectRef`. So the
author writes `isCollection` on the `dataObjectReference` node, which is what S15's `allowed` set
records, and the serialiser writes it onto the generated `<bpmn:dataObject>`. The table's `on`
column carries that distinction.

Until this was corrected the attribute went onto the reference, producing
`<bpmn:dataObjectReference isCollection="true">` and an `unknown attribute <isCollection>` on every
round trip — a live instance, inside S15's own table, of the defect class S15 exists to prevent.

**The rule checks two things, and says only one of them at a time.** A field can be on the wrong
*class* or carry a value of the wrong *type*. These are different mistakes with different remedies
— "you meant a different node" versus "you meant a different value" — so the rule asks the class
question first and only asks about the type if the class is right. One field never produces two
overlapping sentences.

**Why a wrongly-typed value is dropped and reported rather than coerced.** `isCompensation: 'no'`
is the case that decides it: `!!'no'` is `true`, so coercing would emit
`isForCompensation="true"` for an author who wrote `"no"` — the exact opposite of the stated
intent, with nothing anywhere saying so. A serialiser guessing at intent is worse than one that
declines. And dropping *without* reporting would recreate, for the value, precisely the silence S15
exists to close for the class: `references/input-schema.json` does type these fields, so the HTTP
path rejects a wrong one at the schema gate, but `runPipeline` and the CLI do not run that gate —
and a public API must not depend on the caller having come through the HTTP server to be safe.

**Why the rule is not phrased as "an Activity attribute on a non-Activity".** `implementation`'s
scope is *narrower* than `Activity`: `BPMN20.cmof` grants it per class to the five invoking Task
types and never inherits it from `Activity`, so a plain `task`, a `scriptTask`, a `manualTask` and
every container are Activities that may not carry it. A single `isActivity` test would have cleared
`implementation` on a `subProcess` — one of the cases that actually emits invalid XML. Per-field
scopes are the point, not a complication of it.

**Why the rule exists, given that the serialiser already drops these fields.** Because the
serialiser drops them. Before the class guards, an out-of-scope field reached the XML and
bpmn-moddle's round trip reported it as `unknown attribute <…>` in `validation.xmlWarnings` —
indirect and ugly, but present. Guarding the serialiser made the output valid and took that signal
away with it. A `{ type: 'startEvent', isCompensation: true }` wired normally into a flow then
produced *nothing at all*: no error, no warning, no serialisation warning, exit 0, and the author
never learned that what they wrote had been ignored. That is exactly the silent-drop failure mode
CLAUDE.md's "Adding a per-node field" section warns about.

The serialiser is still right not to diagnose — its contract is to emit valid BPMN for the model it
was handed, the same separation that keeps `net-check.js` out of judging XML. That makes the
reporting the rule engine's job, and S15 is it. The two share one table precisely so they cannot
disagree; a rule that contradicted the serialiser about which fields are legal where would be worse
than no rule at all.

**Why it does not lean on S04/S07.** Those fire only where the node is *disconnected*, and they
talk about connectivity ("appears isolated"), which is a true sentence about a different problem. A
correctly wired node carrying an out-of-scope field is invisible to them.

**Recursive, because `buildFlowNode` is.** A subprocess child reaches the serialiser through the
same function and is dropped by the same guard at any nesting depth, so a rule that walked only the
top level would be silent about precisely the nesting level that gets forgotten.

**Why WARNING and not ERROR.** The emitted XML is valid — the field is dropped — so nothing
downstream breaks; what happened is that something the author wrote was ignored, which is worth
saying and not worth refusing to build over. It keeps every model that generates today generating,
the same reasoning S14 records, and the soundness layer already carries WARNING rules (S04, S07,
S08, S14). A profile override escalates it.

**Should the schema constrain this instead?** It *could*: JSON Schema can express it with an
`allOf` of `if`/`then` blocks, one per field. It should not be the only place, and was not chosen
as the first place, for three reasons. A schema violation is binary and blocking, so expressing it
there would reject models that generate today — the opposite of the WARNING decision above. The
schema gate runs at the HTTP entry (`scripts/bpmn/schema-gate.js`) and its ajv output names a
failed keyword and a JSON pointer, not a sentence an author can act on. And the schema is the
contract shown to the LLM, where six conditional blocks buy far less than one clear rule message.
Constraining it in the schema *as well*, once the WARNING has been in the field long enough to show
that nothing legitimate trips it, is a reasonable later step.

**Beispiele:**

| Bewertung | Node | Grund |
|-----------|------|-------|
| gut | `{ type: "serviceTask", isCompensation: true }` | a Task is an Activity |
| gut | `{ type: "subProcess", isCompensation: true }` | a container is an Activity too |
| gut | `{ type: "userTask", implementation: "##WebService" }` | one of the five invoking Task types |
| schlecht | `{ type: "parallelGateway", isCompensation: true }` | a Gateway is not an Activity |
| schlecht | `{ type: "startEvent", isCompensation: true }` | an Event is not an Activity |
| schlecht | `{ type: "subProcess", implementation: "##WebService" }` | an Activity, but not one of the five |
| schlecht | `{ type: "exclusiveGateway", implementation: "##WebService" }` | not a Task at all |
| schlecht | `{ type: "task", isCompensation: "yes" }` | right class, wrong type — a string, not a boolean |
| schlecht | `{ type: "task", isCompensation: "no" }` | same, and the case that rules out coercion: `!!"no"` is `true` |
| schlecht | `{ type: "userTask", implementation: 42 }` | right class, wrong type — a number, not a string |

**Referenz:** OMG BPMN 2.0.2 §10.3 (Activity), §10.3.2/§10.3.3 (Task attributes), §10.3.4 (User Task `implementation`), §10.3.5
(SubProcess), §10.3.6 (CallActivity); `BPMN20.cmof` lines as listed in the rule's register entry.

---

## Rule S16: a definition reference must name a definition of the right type

**Severity:** ERROR (Soundness). **Scope:** whole document.

`messageRef`, `signalRef`, `errorRef` and `escalationRef` are per-node fields (issue #53) that name,
by id, the top-level definition (`definitions[]`) an event definition or a send/receive task refers
to. They are named after the OMG attributes (`MessageEventDefinition.messageRef`,
`SignalEventDefinition.signalRef`, `ErrorEventDefinition.errorRef`,
`EscalationEventDefinition.escalationRef`, `SendTask.messageRef`, `ReceiveTask.messageRef`).

S16 reports a reference the serialiser cannot honour. One finding per node and field:

| Case | Example |
|------|---------|
| id names no top-level definition | `messageRef: "Msg_Nope"` with no such entry in `definitions` |
| id names a definition of another type | `messageRef: "Sig_1"` where `Sig_1` is a signal |
| the node's marker does not match the field | `messageRef` on an event with marker `signal`, or with no marker |
| the node class cannot carry the field | `messageRef` on a `userTask` (the domain is in `OMG_NODE_FIELD_SCOPE`: events, plus `sendTask`/`receiveTask` for `messageRef`) |
| the value is not a non-empty string | `messageRef: 42` |

**Why ERROR.** The author pointed a node at a specific definition; the file would say something else
(no reference). Nothing is guessed in its place, so the model is wrong rather than merely verbose.
The marker check applies to events only; a task has no marker. Subprocess children are walked.

**Reference:** OMG BPMN 2.0.2 §8.4.11 (Message), §10.5.5 (Signal), §8.4.3 (Error), §8.4.4 (Escalation), §10.3.3 (SendTask,
ReceiveTask); the IDREF properties named above in `bpmn-moddle`'s `bpmn.json`.

## Rule S17: an event with several candidate definitions and no reference is ambiguous

**Severity:** WARNING (Soundness). **Scope:** whole document.

An event with marker `message`, `signal`, `error` or `escalation` and no matching `*Ref` field, in a
document with **two or more** definitions of that type, gets **no** reference in the XML. S17 says
so once per event and names the candidates.

The writer resolves a reference in this order: (1) the node's own field; (2) no field and exactly
one definition of the type: that one; (3) no field and several: none; (4) no definition of the type
at all: the implicit definition the generator has always created. Before #53, case (3) silently
referenced the **last** definition of the type, so two message events could not point to two
messages and nothing reported it.

**Why WARNING.** An event definition without `messageRef` etc. is valid (multiplicity 0..1); what is
lost is the link the author presumably wanted. The CLI's `--strict` aborts on it. A single
definition is unambiguous and stays silent. A field naming something unusable is S16's finding, not
S17's.

**Reference:** OMG BPMN 2.0.2 §8.4.3, §8.4.4, §8.4.11, §10.5.5 (the `*Ref` of an EventDefinition is `[0..1]`).

---

## Scenario rules SC01–SC06 — three rule sets, one pipeline

> Written in English, like the DMN section below.

The six rules of the scenario pipeline (`scripts/scenarios/pipeline.js`) belong to the rule set of
the notation they judge. They read the enumeration, bridge and table-analysis results handed to them
as context and never re-derive them. Default severity WARNING for all six; a rule set
(option `rules` of `runScenarioPipeline`) switches them and sets their severity, a rule profile does not — a profile that turns off `workflow_net` (as `rules/default-profile.json`
does) or DMN `semantics` does not silence them.

| ID | Rule set | Layer | Module | Reports |
|----|----------|-------|--------|---------|
| SC01 | BPMN | workflow_net | `scripts/bpmn/scenario-rules.js` | A branch of an acyclic exclusive gateway that no enumerated scenario takes |
| SC06 | BPMN | workflow_net | `scripts/bpmn/scenario-rules.js` | Improper completion: more than one token on a pool's shared sink in one scenario |
| SC04 | DMN | semantics | `scripts/dmn/scenario-rules.js` | A coverage gap in a decision table a business rule task invokes |
| SC05 | DMN | semantics | `scripts/dmn/scenario-rules.js` | Overlapping rules in a UNIQUE decision table |
| SC02 | cross-notation | consistency | `scripts/cross/rules.js` | A `decisionRef` that resolves to no decision in the given Decision-Core documents |
| SC03 | cross-notation | consistency | `scripts/cross/rules.js` | A `decisionRef` that resolves to decisions in more than one Decision-Core document |

The pipeline sorts their findings by rule id (stable), so the output order is independent of which
module a rule lives in.

## DMN Rules — a separate engine, three layers, two modes

> Written in English, like M11 above. These rules live in `scripts/dmn/rules.js` and run against
> **Decision-Core**, not Logic-Core. They form the DMN rule set, counted separately from the BPMN one — 19 DMN rules, 3 layers, of which
> SC04/SC05 run in the scenario pipeline. Every count claim in the docs names its rule set at the number;
> the docs gate counts each rule set from `references/ontology.jsonld`.

A decision model is not "sound" in the workflow sense — it has no start, no end and no token, so
S01–S17 and the WF-Net layer have no counterpart. What a DRG can be wrong about is its graph, the
shape of its tables, and whether the two agree with the specification.

### Layers and modes

| Layer | Default severity | Rules | In which mode |
|-------|-----------------|-------|---------------|
| `soundness` | ERROR | D01–D05, D09–D11 | both |
| `semantics` | WARNING | D06–D08 | both |
| `best_practice` | WARNING | B01–B06 | `best-practice` only |

Two modes, mirroring `document`/`optimize` on the BPMN side:

- **`semantic`** (default) — does the model hold together? Everything reported here is either
  invalid against the specification or points at something demonstrably wrong.
- **`best-practice`** — additionally readability and method. Everything B-prefixed produces a file
  that is valid DMN and that every engine evaluates correctly; what it will not do is stay
  comprehensible.

The split is the point: a model being documented *as it is* should not be nagged about how it ought
to look. Recording an existing decision practice and improving it are different jobs.

```js
runDmnRules(dc);                                 // semantic
runDmnRules(dc, { mode: 'best-practice' });
runDmnRules(dc, { profile: loadRuleProfile('rules/custom/<profile>.json'), mode: 'best-practice' });
```

A profile is more specific than a mode, so an explicit `enabled` in a profile wins over what the
mode would set. Profiles: `rules/dmn-default-profile.json`, `rules/dmn-best-practice-profile.json`,
and your own under [`rules/custom/`](../rules/custom/README.md) — loaded by path, never scanned.

Thresholds are parameters in the rule register (`references/rulesets/generator-dmn/rules/`), not in the
rule code: `maxRulesPerTable` of B02 and `maxDrgDepth` of B06. `BPMN_CONFIG` (block `dmn`) and rule sets
override them.

### Soundness (ERROR)

| ID | Rule | Reference |
|----|------|-----------|
| D01 | Every requirement connects two declared nodes | `tDMNElementReference/@href` |
| D02 | The requirement graph is acyclic | DMN 1.3 §6.1.2 |
| D03 | Requirements connect element types DMN permits, with the type the pair implies | DMN 1.3 §6.2.3, Table 2 |
| D04 | A decision table has at least one output clause | `tDecisionTable/output` — no `minOccurs`, so it defaults to 1 |
| D05 | Every rule has one entry per input, output and annotation column | DMN 1.3 §8.2 |
| D09 | A Collect operator needs a single output | DMN 1.3 §8.2.11 |
| D10 | `PRIORITY` and `OUTPUT ORDER` need output values | DMN 1.3 §8.2.11 |
| D11 | A crosstab is always `UNIQUE` | DMN 1.3 §8.1 |

### Semantics (WARNING)

| ID | Rule | Reference |
|----|------|-----------|
| D06 | A decision should carry decision logic | DMN 1.3 §6.3.1 |
| D07 | Every input data element feeds something | — |
| D08 | `aggregation` only means something with hit policy `COLLECT` | DMN 1.3 §8.2.11 |

### Best practice (WARNING, opt-in)

| ID | Rule | Reference |
|----|------|-----------|
| B01 | Avoid the `FIRST` hit policy | DMN 1.3 §8.2.11 — the spec's own words, see below |
| B02 | A decision table should stay small enough to read | Parameter `maxRulesPerTable` (20) in the register; `BPMN_CONFIG` and rule sets override it |
| B03 | A decision should state the question it answers | DMN 1.3 §6.3.6, Table 11 |
| B04 | Input data should declare its type | — |
| B05 | A knowledge source should say what it is and where it lives | DMN 1.3 §6.3.12, Table 19 |
| B06 | The requirement chain should not run too deep | Parameter `maxDrgDepth` (5) in the register; `BPMN_CONFIG` and rule sets override it |

### Why these severities

**D03 checks pairs, not endpoints.** §6.2.3 states that "the type of the requirement is uniquely
determined by the types of the two elements connected", and Table 2 lists every permitted pair. That
sentence is why the rule is a lookup table rather than two lists of allowed sources and targets: an
endpoint check has holes in both directions. It accepts `decision → decision` labelled *authority*
(each end is individually legal for one) although Table 2 says that pair is unambiguously
*information*; and the first version of this rule rejected `knowledgeSource →
businessKnowledgeModel`, which Table 2 explicitly permits, because that target had been left off the
authority list. Both cases are now covered by tests.

**D05 is an error, not a warning,** because decision-table entries are *positional*. A row with one
input entry where the table has two columns does not leave a blank — it shifts every later entry, so
the table silently means something other than it reads.

**D09 is an error while the neighbouring D08 is a warning.** The specification says compound-output
tables support "Collect **without** operator, because the collect operator is undefined over multiple
outputs". Undefined, not merely unusual. An `aggregation` on a non-`COLLECT` table (D08) is by
contrast simply ignored — wrong, but harmless.

**D06 is only a warning.** A decision without logic is legal DMN and often deliberate: early in
modelling a DRD documents *which* decisions exist and what they depend on, before anyone has written
a single rule. Reporting that as an error would make the tool useless for exactly the phase it is
most helpful in.

**B01 is not our opinion.** DMN 1.3 §8.2.11 says of first-hit tables: *"first hit tables are not
considered good practice because they do not offer a clear overview of the decision logic"*. It sits
in the opt-in layer rather than in `semantics` because such a table is still valid and still
evaluates correctly.

### Not in this set

Completeness ("does every input combination hit a rule?") and overlap ("does `UNIQUE` actually
hold?") are not checked by `scripts/dmn/rules.js`: both need interval algebra over the input
domains. They are SC04 and SC05 — part of the DMN rule set, run by the scenario pipeline over tables
a BPMN `decisionRef` invokes (see "Scenario rules SC01–SC06" above).

Also absent, and deliberately: `decisionService` (a grouping construct with four reference lists and
its own DI divider line), the boxed-expression types beyond decision table and literal expression,
and `itemDefinition`.

---

## Erweiterung

### Step 0 — the register first (English)

Before step 1 below: add the rule file `references/rulesets/<set>/rules/<ID>.json` (title and
description in German and English, `category`, `notation`, `layer`, `runsIn`, `severity`, `check`,
sources), list it in the `set.json` of that set, and run `node rulesets/derive.mjs --write` in
`scripts/` so the ontology follows. The code entry from step 1 then carries only `id`, `scope` (BPMN)
and `check`; the import of the rule module and the parity tests
(`scripts/shared/rule-catalog.test.js`, `scripts/shared/rule-registers.test.js`) fail until both
sides agree.

1. Neues Regel-Objekt (`id`, `scope`, `check`) in das passende `*_CHECKS`-Array in `rules.js` einfuegen
2. `check`-Funktion implementieren (Platzhalter: `() => ({ pass: true })`). Rueckgabe ist
   entweder `{ pass: true }` oder — bei einem Befund — `{ pass: false, message }` fuer **genau
   einen** Befund bzw. `{ pass: false, messages: [...] }` fuer **mehrere**. `message` wird
   woertlich als ein einziger Befund uebernommen, auch wenn `'; '` darin vorkommt.

   Mehrere Befunde gehoeren in `messages`, niemals in einen mit `'; '` zusammengefuegten String.
   Frueher war genau das der stillschweigende Vertrag: die Regeln fuegten mit `'; '` zusammen und
   `classifyResult` trennte an derselben Stelle wieder auf. Eine Regel, deren *einzelne* Meldung
   ein `'; '` enthielt, wurde dadurch als zwei Befunde ausgegeben — der zweite ein Fragment ohne
   Id und ohne Element, das bis in `validation.errors`, die HTTP-Antwort und `--strict`
   durchschlug und die Fehlerzahl fuer einen Defekt verdoppelte (S10 hat das real getroffen).
   `classifyResult` trennt seit dieser Aenderung nicht mehr auf. Ein Test ueber den Quelltext
   haette die Falle nie schliessen koennen: Meldungen entstehen zur Laufzeit aus Knoten- und
   Lane-Namen, eine Aufgabe namens „Pruefen; freigeben" loest sie also aus den *Daten* aus.
3. Tests schreiben
4. OMG-Compliance-Mapping in `references/omg-compliance.md` aktualisieren
5. Dieses Dokument nachziehen — Zeile in der Layer-Tabelle, bei Bedarf ein Langtext-Abschnitt.
   **Sprache:** ein *neuer* Abschnitt ist englisch, eine *Änderung* an einem vorhandenen
   deutschen Abschnitt bleibt deutsch (Volltext der Konvention oben unter „Architektur"). Auch
   eine vollständige Neufassung eines Bestandsabschnitts ist eine Änderung, keine Neuanlage.
   Die Tabellenzeile ist eine deutsche Zusammenfassung; maßgeblich ist der Registereintrag
   unter `references/rulesets/`.
