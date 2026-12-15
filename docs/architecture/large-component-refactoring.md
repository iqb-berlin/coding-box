# Große Angular-Komponenten: Bestand und nächste Schnitte

## Verbesserungsplan vom 23.11.2026

Im Ausgangsstand `422e81f0e` haben **15 Angular-Komponentendateien mehr als
1.000 physische TypeScript-Zeilen**. Die manuelle Kodierverwaltung umfasst
1.691 Zeilen, Replay 1.591. Der Kodierhandbuch-Export ist mit 837 Zeilen
kleiner und eignet sich mit seinem klar begrenzten Dialogablauf als Pilot
für konsistente Anzeigezustände. Die Zeilenzahl hilft bei der Auswahl.
Fortschritt zeigt sich an klaren Zuständigkeiten und abgesicherten Abläufen.

| Reihenfolge | Arbeitspaket | Überprüfbares Ergebnis |
| --- | --- | --- |
| 1 | Kodierhandbuch-Export | Ladeanzeige, Fortschritt, Download und Fehler aktualisieren sich nach asynchronen Antworten zuverlässig. |
| 2 | Manuelle Kodierung | Planungsstatus und Tab-Laden haben jeweils einen klaren Besitzer. Cache, Rechte und Aktualisierungsverhalten bleiben anhand konkreter Szenarien nachvollziehbar. |
| 3 | Replay | Player-Darstellung und Navigation haben explizite Zuständigkeiten. Wechsel von Seite, Antwort und Aufgabe behalten ihre jeweiligen Lade- und Speicherregeln. |
| Danach | Weitere Komponenten bei fachlichen Änderungen | Je PR einen zusammenhängenden Ablauf verbessern und dessen Verträge gezielt absichern. |

### 1. Kodierhandbuch-Export

1. **Anzeige bereinigen.** Die an das Template gebundenen Lade- und
   Statuswerte im Dialog auf ihre Signalquellen zurückführen. Aus Aufgaben,
   Fehlwertprofilen, Jobdefinitionen und aktueller Auswahl abgeleitete Ansichten
   mit `computed()` bilden. Die Startwerte des geteilten Exportformulars als
   einmaligen Snapshot behandeln, damit nachgeladene Optionen laufende Eingaben
   erhalten. Die vorhandenen `markForCheck()`-Aufrufe je Callback prüfen und
   dort entfernen, wo Signaländerungen die Anzeige nachweislich aktualisieren.
   Das aktuelle Template bindet die Aufgabenauswahl über
   `ngx-codebook-export`. Vor einer Bereinigung des älteren Material-Tabellenpfads
   dessen Aufrufer prüfen.
2. **Exportauftrag bündeln.** Eine dialoglokale Fassade steuert Start, Statusabfrage
   und Download-Request über den vorhandenen `CodingExportService`. Sie hält
   Workspace, Aufgabenauswahl, Filter und Format beim Start fest und stellt einen
   lesbaren Auftragszustand bereit. Der Dialog bindet das bestehende Formular und
   löst den Browserdownload aus. Pro Auftrag läuft höchstens eine Statusabfrage
   gleichzeitig. Die Exportsperre endet nach Download oder Fehler. Prüfen, wie
   sich ein Workspace-Wechsel bei offenem Dialog heute verhält. Falls Aufträge
   und UI-Kontext auseinanderlaufen, die Verhaltenskorrektur separat prüfen.
3. **Regression absichern.** Die bestehende Zoneless-Spec und
   `cypress/zoneless/statistics-codebook.cy.ts` für verzögertes Laden,
   Fortschritt, Download und Fehler verwenden. Die Unit-Tests decken die
   Schnittmenge von Jobdefinition und Variablenbündel auf Variablenebene,
   die Exportparameter und das Ende laufender Abfragen beim Schließen ab.
   Ergänzen, was der Schnitt konkret gefährdet, etwa einen schnellen Doppelklick
   oder eine späte Antwort aus einem beendeten Dialog.

Quellen [Exportdialog](../../apps/frontend/src/app/coding/components/export-coding-book/export-coding-book.component.ts),
[Template](../../apps/frontend/src/app/coding/components/export-coding-book/export-coding-book.component.html),
[Zoneless-Tests](../../apps/frontend/src/app/coding/components/export-coding-book/export-coding-book.component.zoneless.spec.ts)

### 2. Manuelle Kodierung

1. **Planungsanzeige vereinfachen.** Die vorhandene `ManualCodingPlanning`-Logik
   weiterverwenden und Status, Warnungen und nächste Aktion als zusammenhängende
   lesbare Sicht ableiten. Die Planungsansicht erhält diese Werte und meldet
   Nutzeraktionen über ihre vorhandene Schnittstelle. Die Planungsfassade
   besitzt weiter Laden und Wiederherstellung des Snapshots.
2. **Tab-Laden als eigenen Schnitt behandeln.** In `loadManualTabData` die
   Entscheidung über fachliche Ladeaktionen von deren Ausführung lösen.
   Die Seite besitzt aktive Auswahl, Rechte und Lazy Rendering. Die bestehende
   Refresh-Fassade koordiniert Fokus, manuelles Nachladen und vorgemerkte
   Aktualisierungen. Die Joblisten-Fassade führt gezielte Reloads aus.
3. **Regression absichern.** Einen gespeicherten Planungsstand ohne neue
   Abfrage wiederherstellen. Bei deaktivierter Automatik und leerem Cache
   Planungsdaten erst auf manuelles Nachladen abfragen. Einen erzwungenen
   Refresh nach laufendem Laden ausführen.
   Nach einer Änderung nur die betroffene Jobliste aktualisieren, bei
   versteckter Liste erst beim Öffnen. Rechte für den Abschluss-Tab, die
   30-Sekunden-Drosselung bei Fokus und das Verwerfen alter Antworten beim
   Workspace-Wechsel einschließlich A → B → A in Komponententests und
   `cypress/zoneless/manual-preparation.cy.ts` prüfen.

Quellen [Manuelle Kodierverwaltung](../../apps/frontend/src/app/coding/components/coding-management-manual/coding-management-manual.component.ts),
[Planungslogik](../../apps/frontend/src/app/coding/components/coding-management-manual/manual-coding-planning.ts),
[Planungsfassade](../../apps/frontend/src/app/coding/components/coding-management-manual/manual-coding-planning.facade.ts),
[Refresh-Fassade](../../apps/frontend/src/app/coding/components/coding-management-manual/manual-coding-refresh-workflow.facade.ts)

### 3. Replay

1. **Bei der Player-Darstellung beginnen.** Anker-Markierung inklusive
   Wiederholungen und Bundle-Markern aus der Seitenkomponente lösen. Die
   Player-Ansicht besitzt den DOM-Zugriff und räumt beim Aufgabenwechsel und
   Verlassen der Ansicht auf. Wasserzeichen und Größenänderung als jeweils
   lokal begrenzte UI-Aufgaben behandeln. Die vorhandenen Tests für
   Anker-Markierung und abgebrochene Wiederholungen an der neuen Grenze erhalten.
2. **Navigation anschließend schärfen.** Den Wechsel über
   `applyUnitChanged` entlang der vorhandenen Navigationsstrategie ordnen.
   Direkten Seitenwechsel, Austausch der Antworten und vollständiges Laden
   einer Aufgabe einzeln prüfen. Vorhandene Fassaden für Payload, Sitzung,
   Authentifizierung und Recovery weiterverwenden. Die Codeauswahl prüft vor
   einem Fallwechsel den Speicherstatus und erforderliche Kommentare.
3. **Regression absichern.** In `cypress/zoneless/replay-lifecycle.cy.ts`
   verspätete Antworten, Token-Erneuerung und Wiederherstellung ungespeicherter
   Notizen prüfen. Änderungen an Navigation, Verona-Nachrichten oder
   Wiederanmeldung zusätzlich über die passenden
   [Live-Tests](../qa/e2e-coverage.md#lokal-prüfen) mit echtem Player bzw.
   Keycloak prüfen. Ein Speicherfehler sperrt den Fallwechsel, bis der
   bestehende Speicherablauf ihn wieder freigibt.

Quellen [Replay-Komponente](../../apps/frontend/src/app/replay/components/replay/replay.component.ts),
[Replay-Tests](../../apps/frontend/src/app/replay/components/replay/replay.component.spec.ts),
[Navigationsstrategie](../../apps/frontend/src/app/replay/utils/replay-navigation-strategy.ts)

### Weitere Kandidaten

| Auslöser | Nächster fachlicher Schnitt |
| --- | --- |
| Änderung an Kodierverwaltung, Jobliste oder Jobdefinitionsliste | Versionsaktionen der Kodierverwaltung und tabellenbezogene Filter und Auswahl der Listen jeweils bei ihrem Besitzer bündeln. Vorhandene Fassaden für Status, Polling und Jobaktionen nutzen. |
| Änderung an Jobdefinitionsdialog, Schulung oder Testcenter-Import | Die bereits ausgelagerten Ansichten nutzen. Als Nächstes den konkret betroffenen Speicher-, Wiederherstellungs- oder Importablauf verkleinern. |
| Änderung an Ergebnisvergleich, Doppelcodierungs-Review oder Codeauswahl | Die betroffenen Tabellen- bzw. Zeileneditorzustände bündeln. Fokus, Auswahl über Seitenwechsel und verzögerte Speicherantworten im jeweiligen Ablauf testen. |
| Änderung an Dateivalidierung, Testdateien, Testergebnissen oder Variablenanalyse | Bei Tabellenarbeit mit der Anzeigeprojektion beginnen, bei Änderungen an Aufträgen mit Fortschritt und Abbruch. Aktive Auswahl und Workspace-Kontext in den betroffenen Requests absichern. |

### Prüfrahmen pro PR

- Vor dem Schnitt die einschlägigen Tests auf dem Ausgangsstand ausführen.
  Die Regression jeweils am sichtbaren Verhalten oder an konkreten Requests
  messen. Bei asynchroner Anzeige nach der Initialisierung
  `fixture.whenStable()` verwenden, damit die Notifikation durch den
  Produktivcode geprüft wird.
- Eine schreibende Quelle pro UI-Zustand. Ableitungen als `computed()`,
  requestbezogene Abläufe mit RxJS und abonnierte UI-Zustände an ihre Dialog-,
  Ansichts- oder Workspace-Lebensdauer binden. Bei Formularen die vorhandenen
  typisierten Controls weitergeben. Zuständigkeiten sind im
  [Frontend-State-Leitfaden](frontend-state.md) beschrieben.
- Mit der Node-Version aus `.nvmrc` der Reihe nach
  `npx nx lint frontend`, `npx nx test frontend` sowie bei den hier
  betroffenen UI-Abläufen `npx nx build frontend --configuration=production`
  und `npx nx e2e frontend --configuration=ci --browser=electron` ausführen.
  Mit `--spec` lässt sich der jeweilige Browserfall für den lokalen Nachlauf
  eingrenzen. Die Befehle und CI-Nachweise stehen in den
  [Frontend Quality Gates](../qa/frontend-quality-gates.md).
- Vorhandene Struktur-Ausnahmen nach der Extraktion mit
  `npx nx run frontend:prune-structure-baseline` absenken, wenn ihre
  Messwerte sinken. Im PR benennen, welcher Ablauf einen klaren Besitzer
  erhalten hat und welche Regressionen geprüft wurden. Die physische
  Zeilenzahl als Verlauf dokumentieren; für Lint gilt die vorhandene
  Messung ohne Leer- und Kommentarzeilen.

### Umsetzung im Arbeitsstand

| Bereich | Umsetzung | TypeScript-Zeilen der Komponente |
| --- | --- | ---: |
| Kodierhandbuch-Export | Der Dialog leitet die sichtbaren Optionen aus Signals ab. `CodebookExportJobFacade` steuert Auftragsstart, Status und Download. Beim ersten Workspace-Wechsel schließt der Dialog und beendet laufende Dialoganfragen. | 837 → 629 |
| Manuelle Kodierung | Status, Warnungsvorschau und nächste Aktion stammen aus einer gemeinsamen Anzeigeableitung. Die Tab-Laderegeln liefern die Aktionen, die Seite führt sie über die vorhandenen Fassaden aus. | 1.691 → 1.631 |
| Replay | Der Ankerdienst verwaltet Markierungen und Wiederholungen. Direktiven besitzen Größenänderung und Wasserzeichenmessung. Die Navigation verwendet ihre bestehende Strategie und aktualisiert den Listenindex für den aktuellen Ladeversuch. | 1.591 → 1.401 |

Die Frontend-Strukturgrenzen wurden für zwei Bestandsdateien abgesenkt.
Die Komplexitätsausnahmen für Tab-Laden, Planungsstatus und
`applyUnitChanged` sind entfallen.

Der Exportdialog nutzt die Aufgabentabelle des gemeinsamen Exportformulars.
Die frühere lokale Material-Tabelle und die vom Template ungenutzten
Validierungsabonnements wurden entfernt.

| Lokale Prüfung auf Basis von `422e81f0e` unter Node 24.22.1 | Ergebnis |
| --- | --- |
| Frontend-Lint und Produktionsbuild | Bestanden. |
| Vollständige Frontend-Jest-Suite mit Coverage | 354 Suiten mit 3.896 Tests bestanden. Zeilenabdeckung 83,99 %, Branch-Abdeckung 82,61 %. |
| Frontend Quality Gates | 90 Prüfungen bestanden. |
| Cypress gegen den Produktionsbuild | 33 von 33 Fällen bestanden, verteilt auf `statistics-codebook.cy.ts`, `manual-preparation.cy.ts` und `replay-lifecycle.cy.ts`. |
| Live-Replay und Keycloak | Offen. Der lokale Docker-Daemon antwortete auf die Erreichbarkeitsprüfung nicht. Die Cypress-Fälle nutzten kontrollierte API-Antworten. |

Auf der PR-Basis `develop` bei `2274767a2` wurde die Strukturbaseline
erneut aus dem integrierten Quellstand erzeugt. Frontend-Lint,
Produktionsbuild, 400 gezielte Jest-Tests in 22 Suiten sowie alle 34
gezielten Cypress-Fälle gegen diesen Build bestanden. Die Neuinstallation
verwendete Node 24.22.1 und die in CI gepinnte npm-Version 11.19.1.

## Konflikt- und Review-Nachlauf zu PR #1149 (02.11.2026)

Geprüft wurde der PR-Stand `eebf7d1055f5050856c0fc6d685e644ee29ffda0`
gegen den aktuellen `develop`-Stand
`52b510ab26666178fb9d46e161a1fa3f000bc1bb` (einschließlich PR #1150).
Der Review umfasste die 17 ausgelagerten Verantwortungsbereiche,
Workspace-/Request-Lebensdauern, Replay-Tastatur und Authentisierung,
HTTP-Fehlergruppierung, Übersetzungen und deren Verbraucher sowie die
Test- und Qualitätskonfiguration. Ein zusätzlicher Vergleich expandiert
literale Übersetzungsaufrufe mit dem jeweiligen deutschen Katalog, um
Verhaltensänderungen von Textauslagerungen unterscheiden zu können.

### Korrekturen aus Integration und Review

- **Mergekonflikte:** Die neue Replay-Routen-/Session-Struktur aus #1150
  bleibt erhalten; der gemeinsame Token-Prüfpfad verwendet die übersetzte
  Schließen-Aktion. Die Qualitätskonfiguration führt sowohl Struktur- als
  auch Katalogprüfungen aus. Beide Risikoreferenzlisten wurden vereinigt,
  das Detailinventar aus dem integrierten Quellstand neu erzeugt.
- **Strukturprüfungen:** Der erste integrierte Lint-Lauf meldete 41 Fehler.
  Veraltete Bestandsgrenzen wurden abgesenkt oder entfernt. Der ausgelagerte
  Ergebnisfilter und die Importzählung erfüllen durch kleine fachlich
  zusammenhängende Hilfsfunktionen die Komplexitätsgrenze 20. Vier bereits
  freigestellte Import-Callbacks behalten exakt ihre bisherigen Messwerte
  und Grenzen; nur die durch Übersetzungsausdrücke veränderten
  Quelltextkennungen wurden zugeordnet. Es wurden keine Grenzwerte erhöht.
- **[P2] Konfigurierte Logo-Beschreibungen wurden übersetzt:** Die neue
  Übersetzung des gespeicherten Alternativtexts konnte einen Wert wie
  `error` in eine ganze Kataloggruppe und `home.home-page` in `Startseite`
  umwandeln. Das betraf Header, Tooltip und das Einstellungsfeld; beim
  erneuten Speichern konnte der ursprüngliche Text verloren gehen.
  Zwei native Tests reproduzierten beide Fälle zunächst mit Fehler.
  Konfigurierte Texte bleiben jetzt unverändert; nur das eingebaute
  Standardlogo erhält eine lokalisierte UI-Beschreibung. Der DTO-Wert des
  Standardlogos bleibt Klartext. Die Regression wird zusätzlich im Browser
  für Alternativtext und Tooltip geprüft.

Reviewurteil nach den Korrekturen: **APPROVE**, hohe Sicherheit für den
geprüften Umfang. Keine weiteren belastbaren P0-/P1-/P2-Befunde offen.
Die nachfolgenden Grenzen der technischen Prüfung bleiben bestehen.

### Lokale technische Prüfung

Node 24.22.1, lokale Nx-Installation mit `NX_DAEMON=false NX_NO_CLOUD=true`.
Frontend- und Backend-Validierungen wurden nicht gleichzeitig ausgeführt.
Der resultierende Diff gegen `develop` enthält keine Backend-, DTO-,
Datenbank- oder Paketversionsänderungen.

| Prüfung | Ergebnis |
| --- | --- |
| `npx nx lint frontend --skipNxCache` | Bestanden, keine Warnungen. |
| `npx nx test frontend --configuration=ci --maxWorkers=2 --skipNxCache --cache=false --coverageReporters=text-summary --coverageReporters=json-summary` | 350 Suiten, 3.800 Tests bestanden; 83,39 % Statements/Zeilen, 81,90 % Branches, 80,88 % Functions. Dieser Gesamtlauf startete vor dem Logo-Nachlauf; dessen abschließenden Stand sichert der folgende gezielte Lauf ab. |
| `npx nx test frontend --testPathPatterns='sys-admin-settings.component.spec\|app.component.spec\|coding-management.service.spec\|coding-job-result-table.spec\|test-center-import-results.spec' --maxWorkers=2 --skipNxCache --cache=false` | 5 Suiten, 61 Tests bestanden, einschließlich beider zuvor fehlgeschlagenen Logo-Regressionen. |
| `npx nx run frontend:test-quality-gates` | Alle 78 Prüfungen bestanden, einschließlich Struktur- und Katalogprüfungen. |
| `npx nx run frontend:zoneless-inventory --args=--update` und `npx nx run frontend:zoneless-approval` | Inventar mit 10.770 Einträgen; 6 Risikobereiche, 7 Mechanismen und Referenzen für 59 korrigierte Befunde geprüft. Keine vollständige Freigabe aller Inventarszenarien. |
| `npx nx run frontend:zoneless-inventory-test` | Beide Prüfungen bestanden. |
| `npx nx build frontend --configuration=production --skipNxCache` | Bestanden; initial 1,23 MB, geschätzter Transfer 264,26 kB. |
| `npx nx run frontend:e2e --configuration=ci --browser=electron --skipNxCache` | Gesamtlauf: 202 von 204 Fällen in 37 Spezifikationen bestanden. Zwei neue Logo-Fälle prüften wegen einer unvollständigen Startfixture das Standardlogo; der abschließende Nachlauf prüft das sichtbare Speichern und erneute Öffnen der Systemeinstellungen. Gezielter Nachlauf mit `--spec=cypress/zoneless/app.cy.ts`: alle 3 Fälle bestanden. Damit sind alle 204 Fälle abgedeckt; kein weiterer Produktcode musste geändert werden. Keine automatischen Retries oder übersprungenen Fälle. |
| `npx nx run frontend:component-test --browser=electron --skipNxCache` | Alle 37 Fälle in 11 Spezifikationen bestanden, keine Retries oder übersprungenen Fälle. |
| `git diff --check` | Bestanden. |

Fingerprint beim Start des E2E-Gesamtlaufs:
`eb35bfeea82182a2a5a40879d67da98ab2744a463df3aa076fc40730ae7e06e0`.
Nach den Komponententests wurde der unveränderte Quellstand erneut für
Produktion gebaut; abschließender Fingerprint:
`b8ea8697b2121e0368373c46dd29c1b4f1270913df6f7b60acd2acccc1702acf`.
Der abschließende Logo-Browser-Smoke-Test bestand mit allen 3 Fällen
gegen dieses Artefakt; sein Fingerprint blieb nach dem Lauf unverändert.
Browserprüfungen verwenden kontrollierte API-/Auth-Antworten. Live-Backend,
Keycloak, Produktionslast, Release, Deployment und fachliche Abnahme sind
separate Nachweise. Der PR wird mit diesem Nachlauf nicht gemergt; das
zugehörige Ticket bleibt offen. Remote-CI muss am neuen PR-Head geprüft werden.

## Folgeumbau vom 02.11.2026

Basis ist der live abgerufene Stand `origin/develop` bei
`a7bf3c6df80aaf69b1604bb06dee45c3ce73b62a`. Alle 17 großen Komponenten
sind in diesen Schritt einbezogen. Die folgende Tabelle beschreibt die neuen
Verantwortungsgrenzen; die historischen Prüfungen weiter unten beziehen sich
weiterhin auf ihre dort genannten Commits.

| Komponente | Neue lokale Verantwortung | Am UI-Besitzer verbleibt |
| --- | --- | --- |
| `TestResultsFlatTable` | Daten-Fassade für Seiten, Filteroptionen, Notizen und Häufigkeiten; Einstellungs-Fassade; Aktions-Fassade für Dialoge, Replay und Löschen | Filtereingaben, Debounce, Tabellenbindung und Ereignisse |
| `CodeSelector` | `ReplayUnitIndex`: Navigation nach Definition, Alias, Bündel, Response und Fall | Codeauswahl, Tastatur/Fokus und Navigationsemission |
| `CoderTraining` | `training-variable-groups`: Gruppierung und Überschneidungen derselben typisierten Controls | Formularlebensdauer, Auswahl, Speicherung |
| `CodingJobDefinitionDialog` | `job-variable-filter`: Text-/Verfügbarkeitsfilter mit der bestehenden Fallpolitik | Auswahl, Workload-Vorschau, Formular und Persistenz |
| `CodingJobDefinitions` | `job-definition-workflow`: unterscheidbare unbekannte/leere Jobanzahlen und Ablaufbeschreibung | Rechte, Definitionsaktionen, Laden und Dialoge |
| `CodingJobResultDialog` | `coding-job-result-table`: kombinierte Filter und Sortierung von Nullwerten und fehlenden Werten | Datenabruf, Material-Tabelle und Aktionen |
| `CodingJobs` | `coding-job-summary`: Variablenprojektion und Review-Hinweise einschließlich Cache-Fallback | Joblebenszyklus, Rechte und Aktionen |
| `CodingManagement` | `coding-response-row`: typisierte Response-zu-Tabellenprojektion | Suche, Paging, Statistik und Coding-Abläufe |
| `CodingManagementManual` | `manual-completion-readiness`: Vorrang von Übernahme, Bereitschaft, Review und offener Durchführung | vorhandene Ablauf-Fassaden und Ansichtsbindung |
| `CodingResultsComparison` | `training-comparison-warnings`: Kohorten-/Paarwarnungen ohne UI-Zugriff | Auswahl, Diskussion, Tabellen-/Export-Fassaden |
| `DoubleCodedReview` | `double-coding-code-options`: gültige Schema-/Allgemeincodes und Fallbacks | Entscheidung, Replay, Persistenz und Dialoge |
| `Replay` | `replay-keyboard-policy`: Navigation/Codeeingabe unter Fokus-, Auth-, Speicherfehler- und Leserechtsbedingungen | DOM-Fokus, Player, Codeauswahl und Ereignisse |
| `FilesValidation` | `testlet-exclusion-policy`: unveränderliche normalisierte Ausschlussänderung und Änderungsanzahl | Speicherung, Rollback, Rechte und Rückmeldung |
| `TestCenterImport` | `test-center-import-results`: Gruppendeltas gegenüber Workspace-Gesamtzahlen und Fehlerdetails | Anmeldung, Importsteuerung, Wiederaufnahme und Polling |
| `TestFiles` | `FileValidationProgressFacade`: Fortschritt, lokalisierte Schritte, ersetzbares kontextgebundenes Polling | Upload, Dateiliste, Validierungsstart und Ergebnisdialog |
| `TestResults` | `booklet-result-status`: Bearbeitungszeit, besuchte Aufgaben, Kurzzeit- und Antwortstatus | Personen-/Detailtabelle und bestehende Import-/Export-Fassaden |
| `VariableAnalysisDialog` (Workspace-Administration) | `variable-analysis-projection` für lokale Rohantworten und übersetzte Statustexte. `api-dto/coding/variable-analysis-rows` und `variable-analysis-sort` für gemeinsame Tabellenregeln | Seitenauswahl, Ergebnisabruf und Export |

Die reine Fach-/Projektionslogik erhält explizite Werte und bei Bedarf eine
Übersetzungsfunktion. Sie greift nicht auf Elternkomponenten oder globale
Ansichtszustände zu. Die Fassade der Ergebnistabelle und die
Validierungsfortschritts-Fassade sind komponentenlokale Provider. Nur lesbare
Signals und Observable-Ereignisse bilden ihre öffentliche Schnittstelle.
Die Zeilenzahl ist weiterhin eine Suchhilfe; dieser Schritt behauptet keine
vollständige Zerlegung sämtlicher UI-Orchestrierung oder eine Grenze von
1.000 Zeilen für jede Komponente.

### Behobene Lebensdauerfehler

- Ein neuer Filteroptionenabruf beendet seinen Vorgänger. Eine verspätete alte
  Antwort kann die Optionen eines neueren Abrufs nicht mehr überschreiben.
- Der erste Workspace-Wechsel beendet die Vorbereitung und das Ergebnisabonnement
  des Einstellungsdialogs und schließt den Dialog. Auch A → B → A reaktiviert
  keine alte Antwort oder Speicherentscheidung.
- Seiten-, Häufigkeits-, Notiz- und Zeilenaktionsanfragen sowie der kleine
  Personen-Cache sind an den ursprünglichen Workspace gebunden. Dialoge werden
  beim Kontextende geschlossen.
- Die Dateivalidierung verwendet `exhaustMap`: Eine langsame Statusanfrage wird
  nicht durch jeden 300-ms-Takt abgebrochen. Neue Validierung, Workspace-Wechsel
  und Zerstörung beenden das Polling; niedrigere Fortschrittswerte setzen die
  Anzeige nicht zurück.

### UI-Texte und Versionsrahmen

Verbliebene statische Beschriftungen, Tooltips, ARIA-Texte und Meldungen liegen
im deutschen Übersetzungskatalog. Dynamische Texte verwenden Parameter.
`injectUiTranslator` löst den Dienst erst beim ersten Textabruf auf, gibt
Übersetzungsereignisse an berechnete Labels weiter und beendet seine Listener
mit dem Besitzer. Fachliche Protokollwerte (etwa `Vollständig` im
Filtervertrag), importierte Inhalte und technische IDs bleiben Daten.
Die Browser- und Komponententests verwenden den wirklichen deutschen Katalog.

Angular bleibt auf der kompatiblen 21er-Linie des geprüften Develop-Stands.
Dieser Umbau ist kein Angular-22- oder Toolchain-Upgrade. Backend, DTOs und
Datenbankschema werden nicht geändert.

### Review-Nachlauf: HTTP-Fehlertexte

Der Review hat eine Regression der Übersetzungsumstellung reproduziert:
Ein lokalisierter Standardhinweis und ein individueller Servertext derselben
HTTP-Anfrage wurden als ein gemeinsamer Übersetzungsschlüssel behandelt.
Außerdem konnte ein Servertext wie `error` mit einer Kataloggruppe kollidieren.

`AppHttpError` speichert Meldungsteile deshalb ausdrücklich als
Übersetzungsschlüssel oder als Servertext. Die Gruppierung kopiert diese Teile
mit dem Fehlerzustand; Fehleranzeige und Journal übersetzen nur die dafür
vorgesehenen Teile. Die sichtbaren Meldungen, Diagnoseinformationen und die
Anzahl betroffener Anfragen bleiben erhalten.
Drei native Integrationstests reproduzierten die Fehler zuerst und bestehen
nach der Korrektur: beide Reihenfolgen von Standard-/Servermeldung sowie
Servertext mit dem Namen einer Kataloggruppe einschließlich Detailanzeige.
Ein weiterer Journal-Test prüft die unveränderte Wiedergabe dieses Servertexts.

### Schlüsselpflege nach dem Review

Die mit diesem Umbau eingeführten UI-Texte verwenden kurze, kontextbezogene
englische IDs, zum Beispiel `ui-text.coder-list.load-failed`. 1.541 IDs wurden
umbenannt; 78 bereits passende IDs bleiben erhalten. Sechs unbenutzte,
doppelt vorgehaltene Texte für Validierungsschritte wurden entfernt. Die
verwendeten deutschen Texte und ihre Interpolationsparameter bleiben gleich.
Der Bereich `coding-freshness-text` ist als verschachteltes JSON-Objekt
abgelegt; sein Objektname enthält keinen Punkt mehr.

`frontend:test-quality-gates` prüft zusätzlich die Katalogpflege:

- Doppelte JSON-Eigenschaften und mehrdeutige flache/verschachtelte IDs werden
  abgewiesen. Neue IDs unter `ui-text` verwenden kurze Namen ohne Hashsuffixe.
- Literale `ui-text`-Referenzen in TypeScript sowie externen und eingebetteten
  Angular-Templates müssen im Katalog vorhanden sein. Bei direkt angegebenen
  Parameterobjekten werden fehlende Interpolationsparameter gemeldet.
- Weitere Anwendungssprachen müssen dieselben IDs und Platzhalter wie der
  deutsche Katalog enthalten; die Wortreihenfolge darf abweichen. Vor dem
  Anlegen eines weiteren Sprachkatalogs wird keine zweite Sprache verlangt.

Die Prüfung wertet dynamisch ermittelte IDs und Parameterobjekte nicht aus.
Diese Fälle bleiben durch gezielte Integrations- und Browsertests abzusichern.
Die Konventionen stehen in `apps/frontend/AGENTS.md`. ngx-translate,
`GermanTranslationsTestingModule` und die deutsche Standardsprache bleiben
erhalten; eine englische Oberfläche ist damit noch nicht eingeführt.

### Technische Prüfung des ursprünglichen Umbaus

Stand `5fc6d8383960800d349958d868a7fcb539c1255c`, lokal im isolierten Worktree
auf `harden-frontend-workflows` mit Node 24.22.1 geprüft.
Alle Nx-Aufrufe verwenden die lokale Installation sowie
`NX_DAEMON=false NX_NO_CLOUD=true`; Validierungen liefen nacheinander.

| Prüfung | Ergebnis |
| --- | --- |
| `nx lint frontend` | Bestanden, keine Warnungen. Die abschließende Klammerung der Logo-Übersetzung zusätzlich mit `--lintFilePatterns=apps/frontend/src/app/app.component.html` geprüft. |
| `nx test frontend --configuration=ci --maxWorkers=2 --skipNxCache` | Alle 3.790 Tests in 349 Suiten bestanden. Coverage: 83,73 % Statements/Zeilen, 81,80 % Branches, 81,41 % Functions; alle 60-%-Grenzen bestanden. |
| `nx run frontend:test-quality-gates` | Alle 56 Prüfungen bestanden. |
| `nx run frontend:zoneless-inventory-test` | Beide Generierungs-/Konsistenzprüfungen bestanden. |
| `nx run frontend:zoneless-inventory --args=--update`, danach `nx run frontend:zoneless-approval` | Neu erzeugtes Inventar mit 10.759 Einträgen, 177 Komponenten und Referenzen für 59 korrigierte Befunde geprüft. Risikobezogene Prüfung, keine vollständige Freigabe aller Inventarszenarien. |
| `nx build frontend --configuration=production --skipNxCache` | Bestanden; initial 1,23 MB, geschätzter Transfer 264,60 kB, keine Budgetüberschreitung. |
| `nx run frontend:component-test --browser=electron --skipNxCache` | Vor dem HTTP-Meldungsnachlauf alle elf Spezifikationen ausgeführt: 36 Fälle bestanden; der Eingabetest der flachen Ergebnistabelle brauchte einen regulären Klick auf das Material-Label vor dem Tippen. Der gezielte Nachlauf mit `--spec=cypress/component/test-results-flat-table.component.cy.ts` bestand anschließend ebenfalls. Insgesamt 37 Fälle nachgeprüft; keine Test-Retries. |
| `nx run frontend:e2e --configuration=ci --browser=electron --skipNxCache` | Vor dem HTTP-Meldungsnachlauf alle 201 Fälle in 36 Spezifikationen bestanden, 8:32 Minuten reine Spezifikationslaufzeit; keine übersprungenen Fälle oder Test-Retries. Frisch gebautes Produktionsartefakt, einschließlich des übersetzten Logo-Alternativtexts. |
| Abschließende Browserregression nach HTTP-Meldungsnachlauf | Alle 35 Fälle aus `app.cy.ts`, `file-list.cy.ts`, `oidc-callback.cy.ts` und `zoneless-dialogs.cy.ts` gegen den neuen Produktionsbuild bestanden; keine Test-Retries oder übersprungenen Fälle. |
| `git diff --check` | Bestanden. |

Der Produktionsartefakt-Fingerprint aus
`node scripts/qa/hash-frontend-artifact.mjs` ist
`9ce333092672cb491216c0764fc7d249e580e863fd0d9ac62aa6b5ce5f65a73f`.
Browser-Komponententests und E2E verwenden kontrollierte API-/Auth-Antworten.
Reale Backend-Persistenz, externe Testcenter, Live-Keycloak und Produktionslast
sind damit nicht nachgewiesen. Der erste E2E-Start scheiterte vor der
Testausführung an einem lokalen Nx-Schreibfehler bei fast vollem Datenträger;
nach Entfernung ausschließlich des neu erzeugten Angular-Caches dieses
Worktrees startete der Lauf.
Entfernte CI, Merge, Release, Deployment und fachliche Abnahme stehen separat aus.

### Technische Prüfung der Schlüsselpflege

Nachlauf vom 02.11.2026 mit Node 24.22.1 im isolierten Worktree,
`NX_DAEMON=false NX_NO_CLOUD=true`; alle Nx-Prüfungen liefen nacheinander.

| Prüfung | Ergebnis |
| --- | --- |
| `npx nx lint frontend --skipNxCache` | Bestanden, keine Warnungen. Nach der abschließenden MIR/MCI-Benennung zusätzlich mit `--lintFilePatterns=apps/frontend/src/app/coding/components/code-selector/code-selector.component.ts` bestanden. |
| `npx nx test frontend --configuration=ci --maxWorkers=2 --skipNxCache` | Alle 3.790 Tests in 349 Suiten bestanden. Unveränderte Coverage: 83,73 % Statements/Zeilen, 81,80 % Branches, 81,41 % Functions. |
| `npx nx test frontend --testPathPatterns=code-selector.component --maxWorkers=2 --skipNxCache` | Alle 51 Fälle nach der abschließenden MIR/MCI-Benennung bestanden. |
| `npx nx run frontend:test-quality-gates` | Alle 63 Prüfungen bestanden, einschließlich sieben Prüfungen zur Katalogpflege. |
| `npx nx run frontend:zoneless-inventory --args=--update`, danach `npx nx run frontend:zoneless-approval` und `npx nx run frontend:zoneless-inventory-test` | Inventar mit 10.759 Einträgen aktualisiert; Risikoreferenzen und beide Inventartests bestanden. |
| `npx nx build frontend --configuration=production --skipNxCache` | Bestanden; initial 1,23 MB, geschätzter Transfer 264,23 kB, keine Budgetüberschreitung. |
| `npx nx run frontend:e2e --configuration=ci --browser=electron --skipNxCache` | Alle 201 Fälle in 36 Spezifikationen gegen den abschließenden Produktionsbuild bestanden; 8:17 Minuten reine Spezifikationslaufzeit, keine Retries oder übersprungenen Fälle. |
| `git diff --check` | Bestanden. |

Ein zusätzlicher Vergleich mit dem vorherigen PR-Stand bestätigt, dass an
1.879 Fundstellen in TypeScript und Templates ausschließlich IDs ersetzt
wurden. Alle erhaltenen deutschen Katalogwerte stimmen einschließlich
Leerzeichen und Interpolationsparametern mit dem vorherigen Stand überein.
Der Fingerprint des neuen Produktionsartefakts ist
`2cf97beb872d891befc9dc066707851f7e66b2512c2f73836b1a9fd0f1b89319`.
Die Browserprüfungen nutzen kontrollierte API-/Auth-Antworten. Remote-CI,
Merge, Release, Deployment und fachliche Abnahme sind separate Nachweise.

---


Ausgangspunkt: `develop` nach PR #1089, Commit
`cdc9f9b6dea0f80c00768157e025f2747aaa017c` (22.10.2026).
Gezählt werden physische Zeilen einschließlich Kommentaren und Leerzeilen in
`apps/frontend/src/app/**/*.component.ts`, ohne HTML und SCSS. Vor und nach der
Formularauslagerung überschreiten 17 Komponenten 1.000 Zeilen. Diese Grenze ist
eine Suchhilfe; entscheidend sind Verantwortlichkeiten und unabhängig prüfbares
Verhalten.

## In diesem Schritt umgesetzt

Die drei großen Besitzer komplexer Reactive Forms delegieren Aufbau, Typen und
Validierungsregeln an lokale Formularmodule:

- `coding-job-definition-form.ts`: Erstellungs-/Bearbeitungsmodus,
  Definitionsname, numerische Grenzen, Profilvorgaben, schreibgeschützte Felder.
- `coder-training-form.ts`: Hauptformular und Variablen-FormArray, bedingter
  Referenzmodus, Stichprobengrenzen und verfügbare Fälle einschließlich
  Ableitungsfehlern. Aktuelle Metadaten werden zusätzlich zu den im Control
  hinterlegten Grenzen geprüft.
- `test-center-import-form.ts`: Anmeldung und Importoptionen, bedingte
  individuelle Testcenter-Adresse sowie Auswahl-/Löschregeln für Importoptionen.

Die Komponenten behalten ihre bestehenden Abonnements und deren Lebensdauer,
Recovery, Rechteprüfung, UI-Rückmeldung und API-Aufrufe. API-Payloads,
Formularvorgaben und fachliche Entscheidungen bleiben erhalten. Die neuen
Formularregeln sind ohne Komponententemplate separat testbar. Einfache
Filter-Controls in anderen Ansichten werden nicht künstlich ausgelagert.

Lokal geprüft am 22.10.2026, Node 22.23.1:

- `nx lint frontend`: bestanden, keine Warnungen.
- `nx run frontend:test --configuration=ci --maxWorkers=2`: 294 Spezifikationen,
  3.246 Tests bestanden, einschließlich 26 neuer Tests der Formularregeln.
- `nx run frontend:zoneless-approval`: Inventar und risikobezogene
  Testreferenzen bestanden.
- `nx build frontend --configuration=production`: bestanden.
- `nx run frontend:e2e --configuration=ci --browser=electron` mit
  `manual-preparation.cy.ts` und `testcenter-import.cy.ts`: 20 Fälle gegen den
  frisch gebauten Produktionsstand bestanden, ohne Wiederholungen. API-Antworten
  sind in diesen Browserfällen synthetisch; reale Testcenter-Verbindungen und
  Backend-Persistenz sind damit nicht nachgewiesen.

Alle Nx-Aufrufe liefen über die lokale Installation mit
`NX_DAEMON=false npx --no-install nx`. Diese Ergebnisse belegen lokale Prüfungen;
die entfernte CI ist separat am jeweiligen PR-Head zu prüfen.

## Fachliche Aufteilung der vier priorisierten Ansichten

Die Folgeimplementierung basiert auf dem gepushten Formularstand
`962be95cd1762e0c56ad51bea1bc5076ea573d1b` von PR #1090, aktualisiert am
23.10.2026 auf `develop` bei `474dd5125f9962e4b4d8b60b3f23c0f5637bda9d`.
Der ursprüngliche Stand war `5cd02a0bccb0c52e5b7cddb573cdcb9a2210cfa0`;
PR #1090 wurde am 23.10.2026 mit `669f3fb2a802e6498171c5f96cc3754e9d957590`
in `develop` gemergt; #1091 wird jetzt gegen `develop` geprüft. Die vier Ansichten haben folgende lokale
Teilansichten; die anderen 13 Komponenten wurden nicht umgebaut:

| Ablaufbesitzer | Neue fachliche Teilansichten | Erhaltener Vertrag |
| --- | --- | --- |
| `CodingJobDefinitionDialog` | `JobVariableSelection`, `JobBundleSelection`, `JobCoderCapacity`, `JobDistributionPreview` | Auswahl-/Verfügbarkeitsentscheidungen, Kapazitätsnormalisierung, Recovery und Payload bleiben zentral. Die Vorschau erhält den vorhandenen Workload-Snapshot. |
| `CoderTraining` | `TrainingParticipantSelection`, `TrainingSampleEditor` | Dieselben typisierten Controls und dasselbe FormArray; keine zweite Variablenauswahl. Stichprobengrenzen und bedingter Referenzmodus kommen weiter aus dem Formularmodul. Create/Edit, Rechte und Recovery bleiben am Besitzer. |
| `TestCenterImport` | `TestCenterLoginStep`, `TestCenterOptionsStep`, `TestCenterGroupsStep`, `TestCenterImportProgress` | Anmeldung, Abfragen/Polling, Gruppenwahl, Import, Überschreibbestätigung, Retry und unklarer Ergebnisstatus werden weiterhin von einer Instanz koordiniert. |
| `CodingResultsComparison` | `TrainingComparisonSelection`, `TrainingComparisonTable`, `TrainingDiscussionEditor` | Tabelle meldet Paging/Sortierung; Diskussionsfelder melden Eingabe/Commit. Speicheraktionen, Recovery und der bestehende Reliabilitäts-SignalStore bleiben dialoglokal; Exporte beziehen sich auf die volle Kohorte. |

Die Grenzen sind über lesbare Eingaben und benannte Ereignisse verbunden. Die
Teilansichten haben keine eigenen Backend-Abonnements und greifen nicht über
eine injizierte Elternkomponente auf deren Interna zu. Vorhandene Styles sind
an die rendernde Teilansicht verschoben; gemeinsame Abschnitts-/Feedbackregeln
liegen in lokalen Sass-Mixins. Zuvor vom Besitzer angewendete Überschriften-,
Feldbreiten- und mobile Aktionsregeln liegen ebenfalls an der rendernden Ansicht.

Zusätzlich ist die Kontextannahme beim Vergleich gehärtet: Alte
Diskussionsabschlüsse werden auch nach Schulung A → B → A verworfen. Der erste
Workspace-Wechsel beendet die alten Dialogabonnements und schließt den Dialog.
Projektionszeilen der Tabelle besitzen eine stabile Response-ID; Eingaben
behalten beim Aktualisieren der Draft-Signals ihren DOM-Knoten und den Fokus.
Das Paging bleibt vom Reliabilitätsexport entkoppelt. Eine verspätete, unveränderte
Workspace-Einstellung für die Regex-Suche erzeugt keine zusätzliche Erstseitenabfrage
und setzt die aktuelle Seite nicht zurück.

Lokal geprüft am 22.10.2026 mit Node 22.23.1, ausschließlich im verwalteten
Worktree auf Branch `split-angular-feature-views`. Alle Nx-Aufrufe liefen über
`NX_DAEMON=false npx --no-install nx`:

| Prüfung | Ergebnis |
| --- | --- |
| `run frontend:test --configuration=ci --maxWorkers=2 --skipNxCache` | 3.256 Tests in 294 Spezifikationen bestanden; zehn zusätzliche Vertrags-/Verhaltensfälle gegenüber der Formularbasis. Erneuter vollständiger Lauf mit Coverage: 79,95 % Statements/Zeilen, 79,78 % Branches, 79,21 % Functions. |
| `lint frontend` | Bestanden, keine Warnungen. |
| `build frontend --configuration=production` | Bestanden, keine Budget-/Compilerwarnungen. |
| `run frontend:zoneless-approval` | Aktuelles Inventar und Risikoreferenzen bestanden; 9.065 Einträge, 172 Komponenten. Die 17 betroffenen Besitzer/Teilansichten haben konkrete Test- und Aufruferreferenzen. Keine vollständige Freigabe aller Inventarszenarien. |
| `run frontend:e2e --configuration=ci --browser=electron --spec=cypress/zoneless/manual-preparation.cy.ts,cypress/zoneless/testcenter-import.cy.ts,cypress/zoneless/training-comparison.cy.ts` | 27 Fälle bestanden: 18 manuelle Vorbereitung, zwei Testcenter-Dateiimport, sieben Ergebnisvergleich. Keine Retries oder übersprungenen Fälle; frisch gebautes Produktionsartefakt. |
| `run frontend:component-test --browser=electron --spec=cypress/component/test-center-import.component.cy.ts` | Fünf Browser-Komponentenfälle bestanden: Teilimport bei 1.200/420 px, Options-/Überschreibwechsel mit Retry ohne bestätigte Gruppen, abgewiesener Import und Bestätigung eines unklaren Serverstatus. Keine Retries oder übersprungenen Fälle. |
| `git diff --check` | Bestanden. |

Die zehn zusätzlichen Jest-Fälle prüfen die gemeinsame Formular-/Control- und
Workload-Identität, Referenzvalidierung und DERIVE_ERROR-Verfügbarkeit, die
Schrittbefehle und Rückkehr zu denselben Importoptionen, den gesperrten
Gruppenschritt bei unklarem Status, verspätete Diskussionsantworten nach
Schulung A → B → A (Erfolg und Fehler), Workspace-Abbruch, den Fokus beim Tippen
sowie die erhaltene Tabellenseite bei unveränderten verspäteten Einstellungen.
Bestehende Tests prüfen weiter Create/Edit, Rechte, Recovery, Filterersetzung,
Fehler/Retry und Schließen/Wiederöffnen. Der Browserfall zum offenen CSV-Export
über einen Seitenwechsel ist unverändert bestanden.

Eigene Vertrags- und Aufruferprüfung: keine offenen P0/P1-Befunde. Die
Komponentenscreenshots wurden bei 420 und 1.200 px auf lesbare Statushinweise und
Umbrüche geprüft. Die Browserfälle verwenden synthetische API-/Serviceantworten;
reale Testcenter-Verbindungen, Backend-Persistenz und fachliche Abnahme sind damit
nicht nachgewiesen. Die lokale Validierung ersetzt weder die entfernte CI am
PR-Head noch eine fachliche Abnahme. Die Formularbasis aus PR #1090 ist
inzwischen in `develop` integriert; die Folgeänderung wird gegen `develop` geprüft.

SHA-256 des Produktionsartefakts laut `scripts/qa/hash-frontend-artifact.mjs`:
`05ea821ef9cd951407bae21736c5aecba12d5a62cc92110de9d0e944061d5855`.
Während der Browserprüfung ergänzt der statische Server den SPA-Fallback
`404.html` (inhaltlich identisch zu `index.html`); damit lautet der Hash
`ec7ea3ab135e75a089d08cd0f76e8b3157bddfd53cb79ef472a9ab5d910becb9`.
Beim Beenden des Servers wird dieser Fallback wieder entfernt.

Nach Integration der aktualisierten Formularbasis und des aktuellen `develop` am
23.10.2026 bestanden erneut alle 160 E2E-Fälle in 29 Specs, ohne Retries oder
übersprungene Fälle. Zusätzlich bestanden 13 Tests der E2E-Helfer, 27
OIDC-HTTP-Tests und die Zoneless-Prüfung. Die Frontend-Quelldateien und das
Produktionsartefakt sind gegenüber dem geprüften Stand `18ddf2a8` unverändert.
Die übernommenen Tests sichern den Schließen-Button der festen Schulungsmaske
gegen äußeres Scrollen ab; der Kappa-Test wartet vor der Workspace-Navigation
auf die gerenderte Home-Ansicht. Die Remote-CI bleibt am neuen PR-Head separat
zu prüfen.

Pipeline [#105094](https://scm.cms.hu-berlin.de/iqb/coding-box/-/pipelines/105094)
bestand alle übrigen Jobs und 37 Komponentenfälle; im E2E-Lauf scheiterte einer
von 160 Fällen, weil die Workspace-Animation beim Schließen der Schulung noch
`opacity: 0` meldete. Der Browserhelfer beendet jetzt endliche Animationen entlang
der gesamten DOM-Vorfahrenkette des Dialogs. Endlose Animationen bleiben erhalten.
Der Regressionstest hält Workspace, Overlay und Modal am unsichtbaren Startbild
fest: Vor der Korrektur entstand derselbe Fehler wie in CI, danach bestanden alle
18 Fälle der manuellen Vorbereitung mit regulärer Sichtbarkeits-/Hit-Prüfung und
Klick. Die Anfragenabbruch- und Wiederöffnungsprüfungen bleiben unverändert.
Auch der anschließende vollständige Lauf bestand 160/160 E2E-Fälle in 29 Specs
ohne Retries oder übersprungene Fälle (6:45 Minuten).

Pipeline [#105107](https://scm.cms.hu-berlin.de/iqb/coding-box/-/pipelines/105107)
bestand 37 Komponentenfälle, zeigte aber nach dem Wiederöffnen eine weitere
Sichtbarkeitsstörung im Referenzmenü. Der Regressionstest hält nun auch dessen
endliche Eintrittsanimation an; der gemeinsame Helfer beendet sie vor der regulären
Sichtbarkeitsprüfung. Die gezielte Reproduktion scheiterte zuvor mit 17/18 Fällen,
anschließend bestanden 18/18. Ein späterer Electron-Renderer-Absturz in CI hat
keinen bestätigten lokalen Ursachenbefund; die Pipeline wurde nach dem nächsten
Push abgebrochen und liefert keine vollständige Freigabe. Der anschließende
lokale Gesamtlauf bestand 160/160 E2E-Fälle in 29 Specs ohne Retries,
übersprungene Fälle oder Renderer-Absturz (6:50 Minuten).

## Gemeinsame Tabelle der Antwortwertanalyse

Der HTTP-Client und der Controller verwenden die Ergebnistypen aus
`api-dto/coding/variable-analysis-result.dto.ts`. Die lokale Vorschau kennt
zusätzlich Statusnamen. Vor dem Begrenzen der Vorschau werden die Summen über
alle Antworten berechnet. Beim Aufbau einer Zeile haben mitgelieferte Summen
Vorrang. Reine Schemazeilen zählen nicht als beobachtete Werte.

Die Sortierfelder stehen in `VARIABLE_ANALYSIS_SORT_FIELDS`. Die API-Dokumentation
und beide Sortierwege verwenden diese Liste. Die lokale Tabelle, die vollständige
Serverseite und die seitenweise Auswahl aus zwischengespeicherten Blöcken
verwenden denselben Vergleich. Fehlende Werte stehen in beiden Richtungen zuletzt.
Bei Gleichstand greift eine aufsteigende Reihenfolge bis hin zu Antwortposition und
Label. Die Tests im Dialog und im Backend prüfen dieselben Grenzfälle.

## Paket 2: Aktualisierungsablauf der manuellen Kodierung

Aufbauend auf Paket 1, PR #1121 bei `82df61c97cc047f0ae9b8d1ef5fb0ef8caa0f741`,
bündelt die komponentenlokale `ManualCodingRefreshWorkflowFacade` die Zulassung
von Aktualisierungen: Fensterfokus mit 30-Sekunden-Drosselung, manuelles
Nachladen, Hintergrundjob-Guards sowie vorgemerkte Statistik- und
Freshness-Anforderungen. Wiederholte Anforderungen werden während eines Guards
zusammengefasst; ein Force-Flag bleibt dabei erhalten. Beim Freigeben des Guards
wird wie bisher der dann aktive Tab geladen, statt alle Statistiken pauschal
nachzuladen. Auf Planung löst Fokus weiterhin keine Abfragen aus.

Der `ManualCodingTabLoader` merkt sich das letzte Ziel während des Einstellungsabrufs.
Der `ManualCodingViewState` unterscheidet zwischen gerenderten Tabs und Tabs,
deren Inhalte bereits eingeblendet wurden. Die Fassade unterscheidet
zwischen einer angeforderten Aktualisierung und dem Nachladen beim Tabwechsel.
Erstere folgt dem aktiven Tab. Aufgeschobene Statusabfragen eines Tabwechsels
entfallen, wenn dieser Tab beim Ende des letzten Hintergrundauftrags nicht mehr
sichtbar ist. Auftragslisten bleiben währenddessen zugänglich. Beim Wechsel des
Arbeitsbereichs verfallen vorgemerkte Aktualisierungen. Bereits geöffnete
Auftragslisten bleiben sichtbar. Die Jobkomponente schließt alte Dialoge und
lädt die Daten des neuen Arbeitsbereichs.

Die Seite behält Tabnavigation, Berechtigungen, Anzeige, Dialoge und
Refresh-Einstellung. Die Fassade erhält schmale
Abfragen für aktuellen Tab, Ladeeinstellung und Definitionsansicht sowie den
bestehenden Tab-Ladebefehl. Sie injiziert keine Elternkomponente. Statistik-,
Planungs-, Export- und Joblistenfassaden behalten ihre Datenabfragen,
Cache-/Snapshot-Regeln und ausstehenden Listen-Reloads. Öffentliche
Komponenten-Einstiegspunkte und alle Defer-Grenzen bleiben erhalten.

Vorgemerkte Statusanforderungen und die Fokusfrist gehören zur aktuellen
Workspace-Instanz. Der erste Wechsel verwirft sie, auch bei A → B → A.
Ansichtsende entfernt Fokuslistener und Guard-Abonnement und verwirft offene
Anforderungen; laufende Serverjobs bleiben beim vorhandenen Hintergrundservice.
Die Tests verwenden den echten Guard-Service, kontrollierte Zeitwerte und die
bestehende native Zoneless-Konfiguration. Ein Host-Test prüft die fortgesetzte
Anzeige mit `whenStable()` ohne manuelle Change Detection. Der zusätzliche
Browserfall prüft sichtbare Fortschrittswerte, die 30-Sekunden-Grenze und das
Ausbleiben zusätzlicher Joblistenabfragen.

Paket 2 wurde zunächst als PR #1122 auf `refactor/manual-coding-orchestration`
gestapelt. PR #1121 wurde am 28.10.2026 in `develop` übernommen; PR #1122 wurde
anschließend nur in seinen bisherigen Zielbranch integriert. Der weitere PR
gegen `develop` übernimmt deshalb den verbleibenden Aktualisierungsablauf.
Seine Basis enthält nun auch die vollständigen Korrekturen aus #1120 sowie
Paket 1. Der Abgleich mit `develop` bei `3b9e7be94` war konfliktfrei.

Lokale Prüfung am 27.10.2026 mit Node 22.14.0 über die lokale Nx-Installation,
ausschließlich im verwalteten Worktree `manual-coding-refresh-workflow`:

- Frontend-Lint ohne Warnungen bestanden.
- Vollständiger Frontend-Testlauf mit `--runInBand --skipNxCache`: 309 Suites /
  3.421 Tests bestanden, darunter 29 neue Fälle der Workflow-Fassade.
- Produktionsbuild mit `--configuration=production --skipNxCache` bestanden:
  initial 1,23 MB, manuelle Verwaltungsroute 512,12 kB. Job- und Schulungslisten
  bleiben separate Lazy-Chunks. Die Hauptkomponente umfasst nun 1.810 statt
  2.010 TypeScript-Zeilen; die Verantwortung bestimmt den Schnitt.
- `frontend:zoneless-approval` nach Aktualisierung des Inventars und der
  Risikoreferenzen bestanden. Dies ist keine vollständige Freigabe aller
  Inventarszenarien und ersetzt keine entfernte CI.
- `frontend:e2e --configuration=ci --browser=electron --port=4530
  --spec=cypress/zoneless/manual-preparation.cy.ts --skipNxCache`: 25/25 Fälle
  gegen den eigenen frischen Produktionsbuild bestanden, ohne Retries oder
  übersprungene Fälle. API-Antworten verwenden Fixtures; Backend-Persistenz und
  reale Systemverbindungen werden damit nicht geprüft.
- `git diff --check` bestanden.

Der Browser-Einstieg verwendet auch für den Inhaltscontainer den bestehenden
Helfer zum Beenden endlicher Eintrittsanimationen. Der Definitionsfall wartet
auf beide Antworten des manuellen Refreshs, bevor er das Zeilenmenü öffnet.
Sichtbarkeitsprüfungen und reguläre Klicks bleiben erhalten. Der Fokusfall wartet
auf die Vorbereitungsanalyse und prüft zusätzliche produktive Listenabrufe
gegenüber dem abgeschlossenen Erstladen.

SHA-256 des frischen Produktionsartefakts vor und nach dem Browserlauf
(ohne den temporären SPA-Fallback `404.html`):
`dc4fb1a7a017d5668302157e32d39900f4277414a6e1ccc08fe83f052ee1566e`.

Die Integration gegen `develop` bei `3b9e7be94` wurde am 28.10.2026 mit
Node 22.23.1 erneut über lokale Nx-Ziele geprüft: 309 Testsuiten mit 3.425
bestandenen Tests, Frontend-Lint ohne Warnungen und Produktionsbuild bestanden.
Alle 25 Browserfälle aus `manual-preparation.cy.ts` bestanden gegen diesen
Build ohne Retries oder übersprungene Fälle. Alle 51 Quality-Gate-Tests sowie
das Zoneless-Inventar und seine Risikoreferenzen bestanden ebenfalls.
Die Browserprüfung verwendet
weiterhin API-Fixtures. SHA-256 des Produktionsartefakts vor und nach diesem
Browserlauf:
`04d5cb661c5d3dc3f1698e942d96aa4508d47ce534d4db0548778a2349b5ece1`.

## Bestandsaufnahme und weitere Schnitte

Die Tabelle behält die ursprüngliche Priorisierung bei und zeigt die aktuellen
Dateigrößen. Die vier P1-Ansichtsschnitte sind oben umgesetzt; die übrigen
Vorschläge bleiben mögliche Folgeänderungen.
P1 bedeutet zuerst, P2 anschließend, P3 nach den stärker vermischten Bereichen.
Pfade sind relativ zu `apps/frontend/src/app/`.

| Komponente / Pfad | Zeilen vorher → jetzt | Prio | Fachlicher Schnitt und zu erhaltender Vertrag |
| --- | ---: | :---: | --- |
| `coding/components/coding-management-manual/coding-management-manual.component.ts` | 2991 → 2991 | P2 | Vorhandene Import-/Export-/Einstellungs-/Statistik-Facades und Teilansichten weiterverwenden. Antwortanalyse mit Start, Fortschritt und Abbruch sowie Ausführungs-/Schulungsaktionen als eigene Bereiche abgrenzen. Workspace-Wechsel und verspätete Abschlüsse bleiben in der Ablaufsteuerung abgesichert. |
| `coding/components/coding-job-definition-dialog/coding-job-definition-dialog.component.ts` | 2680 → 2655 | P1 (umgesetzt) | Formularmodell, Variablen-/Bundle-Auswahl, Kodierer-Kapazitäten und Verteilungsvorschau sind getrennt. Gemeinsame Auswahl und Workload-Snapshot liefern konsistente Vorschau-/Speicherdaten; Recovery und Payload-Aufbau bleiben zentral geprüft. |
| `coding/components/coding-results-comparison/coding-results-comparison.component.ts` | 2464 → 2462 | P1 (umgesetzt) | Kodierer-/Trainingsauswahl, Vergleichstabelle und Diskussionsfelder sind getrennt. Kommentar-/Code-Speicherung und der vorhandene Reliabilitäts-SignalStore bleiben dialoglokal; der Exportkontext umfasst weiterhin die gesamte Kohorte unabhängig vom Paging. |
| `ws-admin/components/test-results/test-results.component.ts` | 2251 → 2251 | P2 | Testpersonenliste und Booklet-/Unit-Details mit Tags, Notizen, Logs und Medien abgrenzen. Bestehende Ergebnis-/Import-Facades nutzen; aktive Auswahl und kontextgebundene Detailanfragen zentral koordinieren. |
| `replay/components/replay/replay.component.ts` | 2211 → 2211 | P2 | Sitzungs-/Token-Erneuerung und Unit-Ladevorgang in eine Replay-Facade bündeln, Navigation und Aktionsleiste als Teilansichten schneiden. Player-Nachrichtenvertrag und Schutz ungespeicherter Kodierungen haben Vorrang; zuerst gezielte Lebensdauer-/Reauth-Tests. |
| `ws-admin/components/files-validation-result/files-validation.component.ts` | 1915 → 1915 | P2 | Abgeleitete Validierungsübersicht und Gruppierungen als reines View Model berechnen. Fehlende, doppelte und unbenutzte Dateien in eigene Abschnitte schneiden; Auswahl und Bereinigungsbefehle getrennt halten. Ignorierte Testlets/Booklets müssen identisch berücksichtigt werden. |
| `coding/components/coding-management/coding-management.component.ts` | 1842 → 1842 | P2 | Status-/Aktualitätsabfrage, Polling und Cache-Verantwortung bündeln. Automatische Kodierung mit Start, Zurücksetzen und Download als Aktionsbereich abgrenzen. Versionswechsel und angenommene Hintergrundjobs bleiben kontextgebunden. |
| `ws-admin/components/test-results/test-results-flat-table.component.ts` | 1825 → 1825 | P2 | Filterleiste einschließlich Mediengrenzen und gespeicherter Einstellungen vom Tabellenteil trennen. Häufigkeits-/Filteroptionsabfragen separat koordinieren; Filter-/Paging-Wechsel dürfen keine alten Antworten anzeigen. |
| `coding/components/coding-jobs/coding-jobs.component.ts` | 1751 → 1751 | P2 | Filter-/Auswahlleiste von Tabelle und Jobaktionen trennen. Neustart, Review, Übertragung und Ergebnisübernahme in einem Aktionskoordinator bündeln; Auswahl, Rechte und laufende Aktionen über Seitenwechsel erhalten. |
| `coding/components/coder-training/coder-training.component.ts` | 1778 → 1727 | P1 (umgesetzt) | Formularregeln, Variablen-/Bundle-Stichprobeneditor und Kodierer-/Referenzauswahl sind getrennt. Das bestehende FormArray bleibt einzige Quelle der Variablenauswahl; Recovery, Rechte und Create-/Edit-Payloads bleiben am Ablaufbesitzer geprüft. |
| `ws-admin/components/test-files/test-files.component.ts` | 1550 → 1550 | P2 | Upload-/Content-Pool-Bereich, Filter-/Dateitabelle und Dateiaktionen abgrenzen. Konfliktbehandlung, Metadaten und Download-/Löschaktionen behalten ihre Rechte- und Workspace-Grenzen. |
| `ws-admin/components/variable-analysis-dialog/variable-analysis-dialog.component.ts` | 1488 → 1488 | P2 | Analyseauftrag mit Fortschritt/Abbruch und Historie von Ergebniskennzahlen, Filtern und Ergebnistabelle trennen. Polling nach Schließen stoppen; späte Antworten dürfen keinen anderen Auftrag ersetzen. |
| `coding/components/double-coded-review/double-coded-review.component.ts` | 1401 → 1401 | P3 | Vorhandene Review-Facade samt Auswahlformular weiterverwenden. Filterleiste und Zeileneditor für Entscheidungen/Kommentare abgrenzen; dynamische Spalten und seitenübergreifende Auswahl bleiben erhalten. |
| `coding/components/coding-job-definitions/coding-job-definitions.component.ts` | 1218 → 1218 | P3 | Freigabe-/Ablehnungsaktionen sowie Verteilungs-/Bulk-Anlagebereich aus der Liste herauslösen. Bestehende Bestätigungen, Berechtigungen und Wiederherstellung beibehalten; keine neue parallele Jobanlage einführen. |
| `coding/components/code-selector/code-selector.component.ts` | 1115 → 1115 | P3 | Codeliste, Problem-/Kommentar-/Notizeditor und Variablen-/Bundle-Navigation abgrenzen. Tastenkürzel und Wechsel mit ungespeicherten Angaben müssen über die Teilansichten hinweg funktionieren. |
| `ws-admin/components/test-center-import/test-center-import.component.ts` | 1154 → 1083 | P1 (umgesetzt) | Anmeldung, Optionen, Gruppenauswahl und Fortschritt/Ergebnis sind getrennte Teilansichten. Laufender Import, Wiederholung, Überschreibentscheidung und unklarer Ergebnisstatus behalten einen gemeinsamen Ablaufbesitzer. |
| `coding/components/coding-jobs/coding-job-result-dialog/coding-job-result-dialog.component.ts` | 1037 → 1037 | P3 | Ergebnisfilter, Zeilenaktionen/Details und Aktualisierungssteuerung abgrenzen. Fokus-/Timer-Refresh darf manuelle Auswahl nicht überschreiben; Review, Übernahme, Schemaänderung und Replay behalten denselben Auftragskontext. |

Die vier priorisierten Schnitte sind umgesetzt. Die übrigen 13 Vorschläge sind
weiterhin eigenständige Folgearbeiten. Jeder weitere Schnitt soll separat
reviewbar bleiben und Verhaltenstests für seinen Auswahl-, Speicher- und
Lebensdauervertrag mitbringen. Die verbleibende Zeilenzahl ist kein
Abnahmekriterium.


## Paket 3: Replay-Sitzung, Wiederherstellung und Player-Abfragen

Stand 28.10.2026, Basis `b551329189357095f5eca7a4ccb54a1cce4f8a07`
auf `angular21-toolchain-type-safety` (PR #1128). Der erste Folge-PR richtet
sich bis zur Übernahme dieser Basis gegen denselben Branch.

| Lokaler Besitzer | Fachliche Verantwortung |
| --- | --- |
| `ReplayAuthSessionService` | Replay-Token prüfen/erneuern, Refreshs nach Workspace und normalisierten Scopes teilen, ungültige Versuche abbrechen und erneuerte Tokens aus der URL entfernen. |
| `ReplayRecoveryService` | Unvollständige Kodierungen erfassen, Draft-Kontext prüfen, gespeicherte Änderungen bestätigen und Entscheidungsnachrichten an den Opener senden. Ein alter Abschluss löscht keinen neueren Draft. |
| `ReplayPayloadFacade` | Vollständige Player-Daten und reine Antwortwechsel mit einer gemeinsamen ersetzbaren Anfrage verwalten; abhängige Schema-Ladevorgänge an dieselbe Lebensdauer binden. |
| Vorhandene `ReplaySessionLoaderService` / `ReplayCodingService` | Replay-Sitzungsendpunkt samt 404/405-Rückfall, Kodierungszustand und Speichervorgänge weiterverwenden. Der Sitzungsloader meldet ersetzte Anfragen jetzt ab. |
| `ReplayComponent` | Route, Modus, sichtbare Auswahl, Navigation, Player-Darstellung, Tastatur, Dialoge und Statistiken miteinander verbinden. |

Alle drei neuen Besitzer werden pro Replay-Komponente bereitgestellt. Sie
injizieren keine Elternkomponente. Recovery erhält einen typisierten Snapshot
und meldet die wiederherzustellende Position über einen schmalen Callback.
Routerparameter, Draft-Schlüssel, Opener-Nachrichten und Verona-Protokoll sind
unverändert. Direkte Seitennavigation, Antwortwechsel innerhalb derselben Unit
und vollständiger Payloadwechsel bleiben getrennte Strategien.

Ein Workspace-Wechsel verwirft offene Versuche sofort, auch bei A → B → A.
Die zentrale Reauthentifizierung behält weiterhin den vorhandenen Recovery-
Service und den bisherigen Speicherablauf. Beim Ansichtsende enden lokale
Token-, Sitzungs- und Payload-Anfragen. Der bestehende globale Asset-Cache
behält seine eigene Lebensdauer. Ein gescheiterter Recovery-Speicherversuch
lässt den Draft verfügbar; ein älterer Versuch überschreibt keinen neueren.

Die neuen Service- und Komponententests verwenden die native Zoneless-
Konfiguration. Verzögerte Player-Eingaben und Workspace-Wechsel werden mit
`whenStable()` ohne nachträgliches `detectChanges()` geprüft. Die Browser-Spec
`cypress/zoneless/replay-lifecycle.cy.ts` nutzt synthetische API-Antworten und
einen kleinen Verona-Protokollplayer. Sie ergänzt die vorhandenen realen
Keycloak-/Aspect-Suites, ersetzt deren Systemnachweis aber nicht.

### Erneute Bestandsaufnahme

Gezählt wurde erneut am Basiscommit: 17 Komponenten mit mehr als 1.000
physischen TypeScript-Zeilen. Die Tabelle zeigt den Ausgangsstand dieses Pakets,
nicht die historischen Zahlen der älteren Abschnitte. Alle Methodenlisten
wurden erneut gegen die aktuellen Quelldateien geprüft.

| Komponente | Basiszeilen | Nächste fachliche Grenze |
| --- | ---: | --- |
| Replay | 2215 | Obiges Paket; anschließend gegebenenfalls reine Routeninterpretation und die verbleibenden Ansichtsaktionen separat beurteilen. |
| Ergebnisvergleich | 2105 | Diskussionsübernahme mit Vorschau/Fehlern; vorhandene Daten-, Recovery- und Reliabilitätsfassaden erhalten. |
| Testergebnisse | 2026 | Auswahl und kontextgebundene Tags-/Notizen-/Booklet-Details; vorhandene Import-/Export-/Statistikbesitzer nutzen. |
| Jobdefinitionsdialog | 2016 | Definitionsänderung mit Verwendungs-/Refresh-Vorschau und Review-Einreichung; bestehende Form-/Variablen-/Persistence-Module nutzen. |
| Dateivalidierung | 1915 | Reine Ableitung von Zusammenfassung, fehlenden Referenzen und Beziehungen aus dem Validierungsergebnis; danach getrennt von Ausschluss-/Löschaktionen prüfen. |
| Kodierverwaltung | 1842 | Freshness-/Readiness-Abfragen und Hintergrundjob-Polling; Filter und Download als eigene Abläufe. |
| Flache Testergebnistabelle | 1825 | Filteroptionen/Häufigkeiten mit Anfrageersetzung; vorhandene Tabelle und seitenübergreifende Auswahl erhalten. |
| Manuelle Kodierverwaltung | 1810 | Manuelle Exportkonfiguration mit Größenschätzung und Ergebnisübernahme; vorhandene Workflow-/Statistik-/Importbesitzer nutzen. |
| Kodierjobs | 1810 | Einzel-/Sammelübernahme und Löschaktionen samt Rechten/Bestätigung; Listenabfragen und Auswahl getrennt halten. |
| Kodiertraining | 1705 | Referenz-/Definitionsimport gegenüber Trainingsanlage; bestehendes FormArray und Recovery erhalten. |
| Testdateien | 1550 | Content-Pool-Übertragung gegenüber Dateiaktionen; vorhandene Uploadverfolgung und Berechtigungen nutzen. |
| Variablenanalyse | 1488 | Analyseauftrag/Polling/Abbruch gegenüber paginierten Resultaten und reiner Transformation. |
| Doppelkodierungsprüfung | 1401 | Entscheidungen und Kommentare gegenüber Filtern/Paging; vorhandene Review-Fassade und Replay-Entscheidungen erhalten. |
| Jobdefinitionen | 1218 | Freigabe/Review und Distributionsexport gegenüber Listenpflege und Anlage. |
| Codeauswahl | 1131 | Navigations-/Indexbildung gegenüber Code-/Notizeditor; Kommentarpflicht und Tastenkürzel erhalten. |
| Testcenter-Import | 1083 | Import-/Fortschrittslebensdauer gegenüber den bereits geschnittenen Ansichten; unklaren Serverstatus erhalten. |
| Jobergebnisdialog | 1037 | Aktualisierungs-/Filterabfragen gegenüber Schema-/Replay-Aktionen mit demselben Auftragskontext. |

Die Grenze dient weiterhin nur der Suche. Ein sinnvoller Schnitt bekommt einen
kleinen fachlichen Vertrag und gezielte Regressionen; die verbleibende
Komponentengröße entscheidet nicht über die Abnahme.

### Lokale Prüfung von Paket 3

Am endgültigen Stand, Node 22.23.1, über die lokalen Nx-Ziele:

| Prüfung | Ergebnis |
| --- | --- |
| Frontend-Lint | Bestanden, keine Warnungen. |
| Vollständige native Zoneless-Suite | 320 Suites, 3.521 Tests bestanden; 35 zusätzliche Regressionen gegenüber der Basis. |
| Frontend-Produktionsbuild | Bestanden, initial 1,23 MB. Normale Projektoptionen, keine zusätzlichen Node-Symlink-Flags. |
| Backend-Produktionsbuild | Anschließend separat bestanden. Backend und DTOs wurden nicht geändert. |
| `frontend:test-quality-gates` | Alle 51 Tests bestanden. |
| `frontend:zoneless-inventory-test` / `frontend:zoneless-approval` | Beide Inventartests und Risikoreferenzen bestanden; 411 Quelldateien, 9.363 Einträge. Keine vollständige Einzelabnahme des gesamten Inventars. |
| Browser: `replay-lifecycle.cy.ts`, `oidc-replay-callback.cy.ts` | 4/4 in Chrome gegen den frischen Produktionsbuild bestanden, ohne Retries oder übersprungene Fälle. |
| `git diff --check` | Bestanden. |

Das eigene Review fand und korrigierte eine zusätzliche Promise-Grenze zwischen
Fassade und Komponente. Zwei Regressionen reproduzierten zunächst die Annahme
veralteter Ergebnisse; unmittelbar vor deren Übernahme wird die aktuelle
Anfrage nun erneut geprüft. Weitere Tests prüfen Abbruch zwischen 404 und
Legacy-Rückfall sowie verspätete beziehungsweise entprellte Opener-Nachrichten
nach Workspace-Wechseln. Das abschließende Eigenreview hat keine offenen
Befunde. Remote-CI und fachliche Abnahme bleiben separat am PR zu prüfen.

## Statusabfragen und Hintergrundjobs der Kodierverwaltung (01.11.2026)

Basis ist `origin/develop` bei `d28ab3485`. Dieses Paket ist unabhängig von
PR #1144. `CodingManagementComponent` sinkt von 1.842 auf 1.655 physische Zeilen.
Die fachlichen Grenzen sind wichtiger als diese Zählung:

- `CodingStatusDataFacade` besitzt Freshness, betroffene Gruppen, Readiness und
  die Übernahmeübersicht manueller Ergebnisse samt Lade-/Fehlerzuständen und
  daraus abgeleiteten Warnungen. Der leichte Erstaufruf und die Wiederverwendung
  eines vollständigen Cache-Snapshots bleiben erhalten. Ersetzte Abfragen sowie
  Antworten nach Arbeitsbereichswechsel A → B → A oder Zerstörung werden
  verworfen. Eine ausstehende Cache-Abfrage überschreibt keinen erzwungenen
  Readiness-Check; alte Gruppenabfragen überleben keine neuere Freshness-Abfrage.
- `CodingFreshnessPollingFacade` besitzt den lokalen Auftragskontext,
  Fortschritt und die Abfragelebensdauer. Während der Auftragsdialog offen ist,
  bleibt dessen Polling zuständig. Nach dessen Schließen fragt die Fassade im
  bisherigen Zwei-Sekunden-Takt ab. Langsame Antworten überlappen sich nicht
  mehr. Zusammenhängende Abfragefehler erzeugen nur eine Meldung; nach Erholung
  ist erneutes Fehlerfeedback möglich. Beim Verlassen des Arbeitsbereichs oder
  der Ansicht geht der laufende Auftrag an die vorhandene persistente
  Guard-Verfolgung über. Alte Antworten und Timer enden dabei.

Die Komponente behält Dialogaktionen, Rechte, Snackbar-Texte und die bestehende
Koordination entprellter beziehungsweise aufgeschobener Aktualisierungen von
Statistik, Tabelle und Status. Die Fassaden sind komponentenlokale Provider;
es entsteht kein zweiter globaler Daten- oder Job-Store. Ihre Tests prüfen die
Abfrage- und Lebensdauerverträge ohne das große Komponententemplate. Bestehende
Komponententests sichern Abschluss-/Refresh-Reihenfolge und Dialogübernahme;
zusätzliche Fälle verwerfen verspätete Startantworten nach Kontextende.

Zwei zusätzliche HTTP-Vertragstests verwenden den echten `TestPersonCodingService`
mit dem Angular-Testbackend. Sie reproduzierten zunächst einen verlorenen
Readiness-Cache nach Anfrageersetzung: Das vorzeitig angeforderte Observable war
noch die geteilte alte Anfrage. Die Fassade erstellt den Nachfolger jetzt erst
nach deren Abonnementende. Beide Fälle (Cache-Abfrage und reguläre Readiness)
bestehen danach und verlangen bei der nächsten Abfrage keinen weiteren
HTTP-Request. Auch die übrigen 152 fokussierten Fälle bestehen.

### Validierung der Status-/Polling-Aufteilung

Lokal unter Node 24.22.1, jeweils nacheinander über die lokale Nx-Installation
mit `NX_DAEMON=false`:

| Prüfung | Ergebnis |
| --- | --- |
| `npx nx lint frontend --fix --skipNxCache` | Bestanden, keine Warnungen. |
| `npx nx test frontend --configuration=ci --maxWorkers=2 --cache=false --skipNxCache` | 329 Suites, 3.727 Tests bestanden; 83,15 % Zeilen und 81,14 % Branches. |
| `npx nx build frontend --configuration=production --skipNxCache` | Bestanden; initial 1,23 MB. |
| `npx nx e2e frontend --configuration=ci --port=cypress-auto --browser=chrome --spec=cypress/zoneless/async-coding-dialogs.cy.ts,cypress/zoneless/test-person-coding-feedback.cy.ts --skipNxCache` | 10/10 Fälle gegen den frischen Produktionsbuild bestanden, ohne Retries oder übersprungene Fälle. |
| `npx nx run frontend:zoneless-inventory --args=--update --skipNxCache` und `npx nx run frontend:zoneless-approval --skipNxCache` | Inventar regeneriert und Risikoreferenzen geprüft; 423 Quelldateien, 9.385 Einträge. |
| `npx nx run frontend:zoneless-inventory-test --skipNxCache` | Beide Inventar-/Risikomatrix-Regressionen bestanden. |
| `git diff --check` | Bestanden. |

Die Browserfälle verwenden synthetische API-Fixtures. Remote-CI am endgültigen
PR-Head, Deployment und fachliche Abnahme bleiben eigenständige Nachweise. Die
Inventarprüfung ist eine risikobezogene Referenzprüfung und keine vollständige
Einzelabnahme aller Inventarszenarien.

## Speicherabläufe, Übersetzungen und Frame-Namen (01.11.2026)

Basis ist `origin/develop` bei `a4de123ca949e2a3215ad11f15f1e720dd2e9675`.
Der Jobdefinitionsdialog delegiert Einzeljob-Speicherung, Definitionsanlage,
Review-Einreichung, Änderungen mit Refresh-Vorschau und Bulk-Erstellung an
`JobDefinitionSaveFacade`. Formularaufbau, Auswahl und Payload-Ableitung bleiben
in ihren bisherigen Besitzern. Die bestehende Persistence-Schicht übernimmt
weiterhin die Job-Speicherung mit anschließender Kodiererzuweisung und deren
Teilfehlerrückgabe.

Die Fassade gehört zur Lebensdauer des Dialogs und stellt ihren Speicherzustand
als schreibgeschütztes Signal bereit. Ausstehende Requests enden bei Zerstörung
oder Arbeitsbereichswechsel; asynchrone Fortsetzungen prüfen zusätzlich den
aktuellen Kontext einschließlich A → B → A. Eigene Bestätigungsdialoge werden
bei Kontextabbruch geschlossen. Recovery-Daten werden nach erfolgreichem
Definitionsabschluss entfernt und bleiben bei Fehler oder Abbruch erhalten.

Die flache Testergebnistabelle verwendet für Beschriftungen, Hilfetexte,
Dialogtitel und Rückmeldungen die deutsche Übersetzungsdatei. Platzhalter wie
Antwortname, Aufgabennummer und Backend-Warnungen werden als Parameter
übergeben. Der Auth-Interceptor nutzt dieselbe Übersetzungslösung für
Berechtigungs- und Verfügbarkeitsmeldungen. Er löst den Übersetzungsdienst erst
im Fehlerfall auf, damit dessen eigener HTTP-Ladevorgang beim Initialisieren
der Standardsprache keine zyklische Abhängigkeit erzeugt.

Aufgabenplayer und Review-Vorschau haben übersetzte Frame-Titel; mehrere
Review-Vorschauen erhalten unterscheidbare Nummern. Eine Template-Lintregel
verlangt für Frames eine zugängliche Bezeichnung. Ihre Regressionen prüfen
externe und Inline-Templates mit fehlenden, leeren, statischen und gebundenen
Bezeichnungen. Der Player-Test prüft den Titel auch nach einem Sprachwechsel.

### Validierung dieses Pakets

Alle lokalen Prüfungen laufen nacheinander unter Node 24.22.1 über die lokale
Nx-Installation. Der neue Fassadentest prüft insbesondere doppelte Saves,
Teilfehlerrückgaben bei Kodiererzuweisung, Fehler mit Retry, direkte gegenüber
strukturellen Definitionsänderungen, Bestätigung/Abbruch, Kontextwechsel und
Zerstörung sowie die Parameter der Bulk-Erstellung. Bestehende Komponententests
prüfen die Integration und Payloads weiterhin.

| Prüfung | Ergebnis |
| --- | --- |
| `npx nx lint frontend --skipNxCache` | Bestanden, keine Warnungen. |
| `npx nx run frontend:test-quality-gates` | 56 Prüfungen bestanden. |
| `npx nx test frontend --configuration=ci --maxWorkers=2 --skipNxCache` | 328 Suites, 3.714 Tests bestanden; 83,15 % Zeilen und 81,08 % Branches. |
| `npx nx build frontend --configuration=production --skipNxCache` | Bestanden; initial 1,23 MB. |
| `npx nx e2e frontend --configuration=ci --port=cypress-auto --browser=chrome --spec=cypress/zoneless/manual-preparation.cy.ts,cypress/zoneless/test-results-view.cy.ts,cypress/zoneless/replay-lifecycle.cy.ts,cypress/zoneless/app.cy.ts --skipNxCache` | 33/33 Fälle in vier Suites bestanden. |
| `npx nx e2e frontend --configuration=ci --port=cypress-auto --browser=chrome --spec=cypress/zoneless/info-dialogs.cy.ts --skipNxCache` | 4/4 Fälle bestanden; insgesamt 37 Browserfälle ohne Retries oder übersprungene Fälle. |
| `npx nx run frontend:zoneless-approval --skipNxCache` | Bestanden; 422 Quelldateien und 9.450 Einträge. |

Die erste Remote-Pipeline #106791 zeigte eine fehlende Übersetzungsinitialisierung
im isolierten Komponenten-Browsertest der flachen Ergebnistabelle. Der Test lädt
nun die echte deutsche Übersetzungsdatei und aktiviert `de`, wie die übrigen
übersetzten Komponentenfälle. Die Prüfung des sichtbaren Labels „Antwortstatus“
und des daraus entstehenden Filterrequests bleibt erhalten.
Der anschließende vollständige lokale Lauf von `frontend:component-test`
unter Chrome bestand 37/37 Fälle in elf Specs ohne Retries oder übersprungene
Fälle. Ein vorheriger lokaler Gesamtlauf war nach dem erfolgreichen Tabellenfall
mit `ENOSPC` beim Schreiben von Screenshots abgebrochen.

Die Folgepipeline [#106836](https://scm.cms.hu-berlin.de/iqb/coding-box/-/pipelines/106836)
bestand 17 von 18 Jobs einschließlich der Komponenten-Browsertests. Im
E2E-Teil von `test-browser` bestanden 198 von 201 Fällen; drei Testcenter-Fälle
scheiterten am 5-Sekunden-Budget für den Auth-Start beziehungsweise an einer
in Electron bei `opacity: 0` stehenden Einblendanimation des Importformulars.
Der Test wartet nun bis zu 30 Sekunden auf den Auth-Request und beendet nur
endliche Animationen am Formular und seinen Vorfahren, entsprechend dem
vorhandenen Harness der manuellen Vorbereitung. Der erste Importfall hält
eine Einblendanimation ausdrücklich bei `opacity: 0` an und prüft damit diese
Absicherung. Netzwerkverzögerungen, Fortschrittsanzeige, Fehler und erneuter
Upload werden weiterhin ohne Retries geprüft. Der gezielte lokale Lauf mit
Node 24.22.1 und Electron bestand 12/12 Fälle ohne Retries oder übersprungene
Fälle gegen das vorhandene Produktionsartefakt (`frontend:e2e --configuration=ci
--browser=electron --spec=cypress/zoneless/testcenter-import.cy.ts --skip-nx-cache`).
Ein neuer Remote-Lauf steht aus.

Remote-CI, Deployment und fachliche Abnahme sind separate Nachweise. Die
Browserprüfungen dieses Pakets verwenden synthetische API-Fixtures; sie belegen
keine reale Backend-Persistenz oder Verbindung zu Keycloak beziehungsweise
Testcenter. Bereits dokumentierte fachliche Abnahmen bleiben erhalten.
