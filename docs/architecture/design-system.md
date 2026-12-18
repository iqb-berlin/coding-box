# Designsystem der Kodierbox

Die Oberfläche verwendet das helle Material-3-Theme der Kodierbox. Anwendung und Cypress laden ausschließlich [styles.scss](../../apps/frontend/src/styles.scss). Die Gestaltung gilt für Startseite, Arbeitsbereiche, Systemverwaltung und die außerhalb der Seite gerenderten CDK-Overlays. Der [Komponentenkatalog](../../cypress/component/design-system.cy.ts) rendert echte Angular-Komponenten im Cypress-Testfenster. Er verwendet lokale Beispieldaten und ist nicht Teil des ausgelieferten Frontends.

## Theme und Erscheinungsbild

[Material 3](../../apps/frontend/src/styles/_material.scss) verbindet die IQB-Farben mit den Material-Systemrollen über `mat.theme` und `mat.theme-overrides`. Anwendungsfarben, Radien, Abstände und Schriftgrößen kommen aus [den zentralen Designwerten](../../apps/frontend/src/styles/_tokens.scss). Für abweichende Maße wie die Höhe der Schaltflächen, Dialogbreite und den Dialogschatten gibt es öffentliche Komponenten-Overrides. Die Überschriften und Absatzabstände sind Teil der eigenen Texthierarchie.

Die vorhandenen `color`-Eingaben der Schaltflächen und Symbole behalten ihre Bedeutung durch die Zuordnung im Theme. Das gilt auch beim Wechsel von Herunterladen zu Abbrechen. Für Warnaktionen mit weißer Schrift und die Fehlersymbole fehlgeschlagener Aufträge auf hellem Hintergrund wird das dunklere Fehlerrot verwendet. Hellgrün ist für Akzente auf dunklem Hintergrund und Flächen mit dunkler Schrift vorgesehen.

## Komponenten ansehen

1. Im Repository mit der Node-Version aus `.nvmrc` die Abhängigkeiten über `npm ci` installieren.
2. `npm run cypress:open-ct` aufrufen und Electron auswählen.
3. `design-system.cy.ts` öffnen. Die Beispiele heißen Desktop, Tablet und Phone. In der Befehlsliste lassen sich die Zustände vor und nach der Eingabe sowie der geöffnete Dialog ansehen.
4. Zum interaktiven Ausprobieren im letzten Zustand das Feld **Aufgabe** öffnen und **B2** wählen. Mit `[` erscheint die Fehlermeldung. **Dialog öffnen** und **Abbrechen** erhalten die Eingabe. **Verwerfen** setzt sie zurück.

Die Bausteine liegen in [shared/components](../../apps/frontend/src/app/shared/components). Neue Bausteine bekommen ein funktionierendes Beispiel, einen Test für den Fehler- oder Leerzustand und einen Test für die Bedienung auf schmalen Bildschirmen.

| Zweck | Baustein | Verbindliches Verhalten |
| --- | --- | --- |
| Einfache Dialoge | `coding-box-dialog` | `titleText` benennt das Fenster. Aktionen mit `dialogAction` markieren. Die aufrufende Komponente entscheidet über Rückgabewert und Schließen. Texte als Text interpolieren. |
| Arbeitsbereich | `coding-box-workspace-actions` | Mit `primaryAction`, `listAction` und `detailAction` die Reihenfolge festlegen. Jede Aktion bleibt bei Umbruch erreichbar. |
| Zusammengehörige Aktionen | `coding-box-action-group` | Einen übersetzten Gruppennamen über `label` übergeben. Schaltflächen bleiben native Buttons mit Material-Direktiven. |
| Tabelle | `coding-box-table-region` | `label` beschreibt den Inhalt. Die Tabelle behält ihre Spaltenüberschriften. Nur überlaufende Bereiche bekommen einen zusätzlichen Tabstopp. |
| Filter mit Vorschlägen | `coding-box-autocomplete-filter` | `label`, `value` und `options` binden. `valueChange` übernimmt Eingaben. `selected` meldet die Auswahl. `errorText` verbindet die Meldung mit dem Eingabefeld. |
| Ladezustand | `coding-box-loading-state` | Den aktuellen Vorgang als kurzen übersetzten Text übergeben. Der Spinner ist dekorativ. Keine zweite Live-Region um denselben Text legen. |
| Meldung oder Leerzustand | `coding-box-feedback` | `kind` ist `empty`, `info`, `warning` oder `error`. Die Meldung als übersetzten Text übergeben. Nur Fehler unterbrechen über `role="alert"` die Sprachausgabe. |
| Status | `coding-box-status-badge` | Bei `tone` zwischen `info`, `success`, `warning` und `error` wählen. Ein optionales Symbol ergänzt die sichtbare Beschriftung. |
| Fortschritt | `coding-box-progress` | Den Vorgang mit `label` benennen. `percent` weglassen, solange der Fortschritt unbekannt ist. Der Wert 0 bedeutet einen bekannten Start bei null Prozent. |

Für Seitenköpfe, Filterleisten und geteilte Arbeitsansichten die [Layout-Mixins](../../apps/frontend/src/app/shared/styles/_layout.scss) `page-header`, `filter-bar` und `split-view` am jeweiligen Element verwenden. Die Filterleiste der flachen Ergebnistabelle nutzt einen benannten Suchbereich. Die Tabellenaktionen darin bilden eine eigene `coding-box-action-group`. Der Replay-Player behält seine Größensteuerung und wechselt bei höchstens 1200 Pixeln zur vertikalen Ansicht.

Komplexe Dialoge mit Tabs, Tabellen oder eingebetteten Editoren behalten ihren eigenen Aufbau. Die gemeinsamen [Overlay-Regeln](../../apps/frontend/src/styles/_workspace-overlays.scss) gelten auch dort. Genau ein Bereich soll den Inhalt scrollen. Titel und Aktionen müssen erreichbar bleiben.

## Verbindliche Gestaltungsregeln

- [Designwerte](../../apps/frontend/src/styles/_tokens.scss) werden auf `:root` bereitgestellt. Neue Oberflächen verwenden `--ui-surface`, `--ui-canvas`, `--ui-ink`, `--ui-muted` und `--ui-line`. Kontrastpaare wie `--ui-error` auf `--ui-error-bg` gemeinsam prüfen. Akzentfarben sind für grafische Markierungen vorgesehen. Status immer zusätzlich als Text ausgeben.
- `--type-body` für Fließtext, `--type-label` für kompakte Tabellen, `--type-caption` für Hinweise und `--type-title` für Karten verwenden. Schriftgrößen sind in rem definiert. Bei 200 % Zoom müssen Umbruch und Tastaturbedienung funktionieren.
- `--space-xs`, `--space-sm`, `--space-compact`, `--space-md` und `--space-lg` entsprechen 4, 8, 12, 16 und 24 Pixeln. Für Karten `--radius-card` und für Bedienelemente `--radius-control` verwenden. `--ws-inset`, `--ws-gutter` und `--ws-gap` passen die Dichte an die Fensterbreite an.
- Maße für die Geometrie einer Tabelle, Breakpoints, gedrehte Beschriftungen, eingebettete Player und vom Betreiber vorgegebene Logos oder Farben haben eigene Anforderungen. Die Farben eines Datensatzes bleiben Nutzdaten. Canvas liest die aufgelöste Palette aus `--ui-chart-series`. Der Replay-Player läuft in einem getrennten Dokument.
- Zuerst öffentliche Material-APIs und Sass-Overrides verwenden. Fehlermeldungen mit `mat-error` und einem passenden Fehlerzustand verbinden. Für variable Hinweishöhen `subscriptSizing="dynamic"` verwenden. Der Designcheck verbietet `::ng-deep`, direkte Material-Variablendefinitionen und interne MDC-Selektoren in Komponentenstilen. Globale Ausnahmen betreffen die Dialogfläche, die [Scrollbereiche der Tabs](../../apps/frontend/src/styles/_tab-layout.scss) und die Paginierung. Die verbliebenen `!important`-Regeln begrenzen Inline-Maße von Dialogen und der verstellbaren Kodierspalte auf kleinen Bildschirmen. Beim Entfernen einer Altlast den entsprechenden Wert in [material-overrides.json](../../scripts/quality/material-overrides.json) absenken.
- Benutzertexte kommen aus dem deutschen Übersetzungskatalog. Bei reinen Symbolschaltflächen einen verständlichen Namen angeben. Fokus nach dem Schließen zum Auslöser zurückführen. Sichtbare Fokusringe, logische Reihenfolge und sinnvolle Beschriftungen zusätzlich mit der Tastatur prüfen.

## Regressionen prüfen

```sh
npx nx run frontend:test-quality-gates
npx nx lint frontend
npx nx test frontend --maxWorkers=2
npx nx build frontend -c production
npx nx run frontend:component-test --browser=electron
npx nx run frontend:e2e:ci --browser=electron
```

Der [Designcheck](../../scripts/quality/design-system.test.mjs) untersucht Stylesheets, Komponentenstile und statische Style-Attribute auf lokale Gestaltungswerte und unbekannte Tokens. Er prüft außerdem den Textkontrast ausgewählter Farbpaare und die bisherigen Ausnahmen je Datei. Die [Browserprüfung](../../cypress/e2e/design-system.cy.ts) verwendet simulierte API-Antworten. Sie erfasst die Systemeinstellungen, das Testcenter-Formular, den Benutzerdialog und die Testgruppenkodierung bei 1366 × 900, 768 × 1024 und 390 × 844 Pixeln. Die Gruppenbeschriftung wird zusätzlich bei 320 Pixeln geprüft.

axe läuft auf der gerenderten Seite einschließlich geöffneter Dialoge mit den Tags für WCAG 2.0, 2.1 und 2.2 bis AA. Automatisierte Ergebnisse ersetzen keine Prüfung mit Screenreader, Tastatur, Vergrößerung und echten Fachdaten. Bei einem Fehler zeigt der Test die Regel und die betroffenen Elemente.

### Referenzbilder pflegen

Für den Vergleich die im Projekt installierte Electron-Version im Headless-Modus verwenden. Die [Referenzen](../../cypress/fixtures/design-system) sind PNG-Dateien. Der Test prüft das Seitenverhältnis und vergleicht ein auf 96 Spalten verkleinertes Bild. Er scheitert ab einer mittleren Kanalabweichung von 3 auf der Skala von 0 bis 255 oder wenn mindestens 2,5 % der Zellen im Mittel mehr als 24 Stufen abweichen. Damit werden Unterschiede bei der Kantenglättung toleriert. Gezielte Tests für Umbruch, Fokus und sichtbare Aktionen ergänzen den Vergleich.

Unter Linux belegen die Scrollleisten Platz und verändern bei schmalen Ansichten die Zeilenumbrüche. Cypress liest und aktualisiert auf Linux (auch in GitHub Actions) die Bilder in `cypress/fixtures/design-system/linux/`. Auf macOS und anderen Systemen verwendet Cypress weiterhin die Bilder direkt in `cypress/fixtures/design-system/`. Beide Sätze verwenden dieselben Grenzwerte.

1. Bei Abweichungen das aktuelle Bild aus `cypress/screenshots` neben die gleichnamige Referenz für das jeweilige System legen. Schriftarten, Daten, abgeschnittene Inhalte und Ladezustände kontrollieren.
2. Bei einer beabsichtigten Änderung zuerst einen Produktionsbuild erstellen. Die Referenzen nur lokal und ausdrücklich aktualisieren.
3. Die geänderten PNGs einzeln prüfen und denselben Test ohne Aktualisierung erneut ausführen. Bei plattformübergreifenden Layoutänderungen beide Bildsätze auf dem jeweiligen System prüfen. Bilder zusammen mit der begründeten Änderung einchecken.

```sh
CYPRESS_updateDesignSnapshots=true npx nx run frontend:e2e:ci --spec=cypress/e2e/design-system.cy.ts --skip-nx-cache
npx nx run frontend:e2e:ci --spec=cypress/e2e/design-system.cy.ts --skip-nx-cache
```

## Prüfung der sechs bislang unverbundenen Komponenten

Geprüft wurden Routen, dynamische Imports, Selektoren in Templates und Dialogaufrufe im Frontend. Testinstanzen belegen keinen Einstieg in der Anwendung. Die folgenden Klassen bleiben vorerst erhalten. Vor einem Ausbau die fachliche Zuständigkeit und mögliche externe Nutzung klären.

| Klasse | Ergebnis und Entscheidung |
| --- | --- |
| `CoderListComponent` | Separate Liste mit `CoderService`, ohne nachgewiesenen Aufruf. Vor einer Entfernung klären, ob eine eigenständige Verwaltung von Kodierenden weiterhin gebraucht wird. |
| `CodingManualComponent` | Kombiniert Replay, Aufträge und Navigation. Die Routen `coding-manual` und `coding/manual` laden `CodingManagementManualComponent`. Die alte Kombination nicht erneut verlinken. |
| `CodingManualNavigationComponent` | Nur im Template der unverbundenen `CodingManualComponent` nachgewiesen. Über beide Komponenten zusammen entscheiden. |
| `WsRolesHeaderComponent` | Die Symbollegende hat keinen nachgewiesenen Einbau. Vor einer Wiederverwendung die Erläuterungen mit der aktuellen Rechteverwaltung abgleichen. |
| `ExportSelectionDialogComponent` | Kein Aufruf über `MatDialog` nachgewiesen. Das Modell bündelt Definitions-, Schulungs- und Kodierenden-IDs. Den Bedarf für die kombinierte Auswahl vor einer Entfernung klären. |
| `VariableAnalysisJobsDialogComponent` | Kein eigenständiger Dialogaufruf nachgewiesen. Der aktive Dialog im Arbeitsbereich zeigt die Aufträge bereits in einem eigenen Tab. Vor einer Entfernung verfügbare Aktionen vergleichen. |
