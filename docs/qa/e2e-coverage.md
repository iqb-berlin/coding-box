# E2E-Abdeckung und Ergebnisse

`docs/qa/e2e-workflows.json` ist der versionierte Katalog zentraler fachlicher
Abläufe. Er enthält 15 kritische Workflows mit Live-Testreferenzen und zwei
bekannte Lücken bei externen Integrationen. Dieser erste Katalog ist keine
vollständige Bestandsaufnahme aller Funktionen oder Kombinationen von Rollen.
Bei neuen Kernfunktionen oder kritischen Regressionen wird er mitgepflegt.

Jeder Workflow benennt Risiko, Priorität und sämtliche für seinen Nachweis
erforderlichen Tests. Referenzen bestehen aus Suite, Dateipfad und eindeutigem
Testtitel. Die Prüfung liest den TypeScript-Syntaxbaum: umbenannte, entfernte,
doppelte sowie mit `skip` oder `only` markierte Nachweise sind ungültig. Alle
referenzierten Tests laufen in den vorhandenen Live-Suiten mit echtem Backend.
Diese kombinieren Browser-, API- und PostgreSQL-Prüfungen; etwa die atomare
Löschung ist ein direkter Datenbanknachweis über den Test-Harness.

Es gibt zwei verschiedene Messungen:

- **Planabdeckung:** Workflows mit gültigen Live-Testreferenzen / alle Workflows
  im Katalog, zusätzlich separat für kritische Workflows.
- **Bestätigte Abdeckung:** Workflows, für die alle referenzierten Tests in den
  vorliegenden Ergebnissen bestanden haben / derselbe Nenner. Fehlende,
  fehlgeschlagene oder übersprungene Tests bestätigen keinen Workflow.

Ein erfolgreicher Katalogcheck bestätigt die Zuordnung. Er führt keine
Browser-Tests aus. Die 60-%-Grenzen der Jest-Code-Coverage bleiben eigenständige
Unit-Test-Gates. Die Zoneless-Risikomatrix bleibt für ihren technischen Umfang
zuständig. Externer Testcenter und Content Pool sind ausdrücklich als Lücken
erfasst; simulierte Gegenstellen werden nicht als Live-Nachweise gezählt.

## Lokal prüfen

Mit der Node-Version aus `.nvmrc`, jeweils nacheinander:

```sh
NX_DAEMON=false npx nx run frontend:test-e2e-quality
NX_DAEMON=false npx nx run frontend:e2e-coverage
NX_DAEMON=false npx nx run frontend:e2e-replay-live --configuration=production
NX_DAEMON=false npx nx run frontend:e2e-auth-live --configuration=production
NX_DAEMON=false npx nx run frontend:e2e-workflows --configuration=production
NX_DAEMON=false npx nx run frontend:e2e-report --suites=auth-live,replay-live,workflows-live
```

Die Live-Ziele erstellen und entfernen ausschließlich ihre eigenen temporären
Compose-Stacks. Die Auth-Suite bereitet vor **jedem** Test einen frischen
Workspace mit einem eigenen Kodierauftrag vor. Speicherung/Navigation/Abschluss,
Sitzungswarnung, Provider-Ausfall, konkurrierende Speicherantworten und
Wiederanmeldung sind eigenständige Tests. Der Verwaltungstest bereitet seine
benötigten abgeschlossenen Ergebnisse selbst vor. Kein Fall benötigt den Erfolg
eines vorigen Tests. Der durchgängige Import-bis-CSV-Test bleibt als gemeinsamer
fachlicher Ablauf erhalten, damit die Identität der Daten über alle Schritte
geprüft wird.

## Barrierefreiheit im Browsertest

Die Cypress-Suite `browser` prüft mit axe-core fünf Zustände der Kodierbox
mit simulierten API-Antworten. Die Startseite vor der Anmeldung, der geöffnete
Datenschutzdialog und die Arbeitsbereichsauswahl laufen in `cypress/e2e/app.cy.ts`.
Replay mit Seitennavigation und manuelle Kodierung mit geöffneten Notizen
laufen in `cypress/zoneless/replay-lifecycle.cy.ts`. Die Prüfung umfasst das
iframe-Element der Kodierbox. Der Inhalt des Aufgabenplayers bleibt außerhalb
des Prüfumfangs, daher ist die Regel `frame-tested` deaktiviert.

Für einen frischen lokalen Bericht nach `npm ci` mit der Node-Version aus
`.nvmrc` und installiertem Cypress-Browser die Befehle nacheinander ausführen.

```sh
NX_DAEMON=false npx nx build frontend --configuration=production
NX_DAEMON=false npx nx run frontend:e2e --configuration=ci --browser=electron --spec='cypress/e2e/app.cy.ts,cypress/zoneless/replay-lifecycle.cy.ts' --skip-nx-cache
```

In `coverage/cypress/browser/` fasst `accessibility.md` die Befunde zusammen.
`accessibility.json` enthält alle betroffenen Elementpositionen als CSS-Pfade
ohne IDs, Attributwerte oder Seiteninhalte. GitHub Actions zeigt den Bericht
in der Jobübersicht und stellt beide Dateien als Artefakt `accessibility-report`
bereit. GitLab übernimmt sie mit den vorhandenen Artefakten von `test-browser`.

- Die Tabelle zählt jede auffällige Regel einmal je Ansicht. Empfehlungen
  von axe-core sind als „Best Practice“ gekennzeichnet. Offene Prüfpunkte
  (`incomplete`) brauchen eine manuelle Bewertung und werden separat gezählt.
- Die Scanzeit erfasst nur `axe.run`. Sie enthält weder den Seitenaufbau noch
  das Laden des Prüfskripts oder die Berichtserstellung.
- Fehlende Ansichten erscheinen bei Teilläufen und abgebrochenen Tests
  gesondert. Jeder neue Browserlauf ersetzt den vorherigen Bericht.
- Befunde und offene Prüfpunkte ändern den Teststatus nicht. Technische
  Fehler bei der Ausführung und fehlgeschlagene Cypress-Assertions bleiben
  sichtbar und können die CI stoppen.

Für einen weiteren Prüfpunkt einen Schlüssel und eine Beschreibung in
`cypress/support/accessibility-states.json` ergänzen und `scanAccessibility`
nach dem sichtbaren Aufbau der Ansicht aufrufen. Bei mehreren Messungen
desselben Schlüssels zählt die letzte. Tastatur- und Screenreader-Tests
bleiben für eine umfassende Bewertung erforderlich.

## Berichte und CI

Alle fünf Cypress-Suiten schreiben unter `coverage/cypress/<suite>/`:

- `junit.xml`: Testnamen, Laufzeiten, Fehler und übersprungene Tests für GitLab.
- `results.json`: dieselben Zustände, Versuche, Commit und CI-Pipeline als
  maschinenlesbare Grundlage. Browser-Diagnosen und Request-Inhalte werden
  nicht übernommen; Details stehen im vorhandenen Joblog und in Screenshots.

Neue Läufe entfernen veraltete Dateien der jeweiligen Suite. Die Berichte
werden auch bei Testfehlern und fehlgeschlagener Fixture-Bereinigung geschrieben.
Browser- und Komponentenberichte gehören zu den Nx-Ausgaben. Die CI-Pipeline-ID
gehört zu deren Cache-Eingaben, damit jede Pipeline eigene Messungen erhält.

Die bestehenden Browserjobs veröffentlichen JUnit und Artefakte auch bei
Fehlern. `test-e2e-report` sammelt die Ergebnisse der drei verpflichtenden
Live-Jobs und schreibt `coverage/cypress/summary.json` und `summary.md`.
Dieses zusätzliche Gate läuft auch nach fehlgeschlagenen Tests und blockiert
die Veröffentlichung bei fehlenden Suiten, Fehlern, übersprungenen kritischen
Nachweisen oder Ergebnissen aus verschiedenen Commits/Pipelines. Die vorhandene
Auswahl der Mock- und Komponentensuite auf Feature-Branches/PRs bleibt erhalten;
ihre eigene Auswertung läuft in `test-browser`.

Die Auswertung nennt ausgeführte und übersprungene Tests, Fehlerrate unter
ausgeführten Tests, Laufzeit der Suiten und die zehn langsamsten Fälle.
`retriedPasses` zählt Tests mit einem fehlgeschlagenen Versuch und anschließendem
Erfolg. Die vorhandenen Test-Retries werden nicht erhöht. Ein einzelner grüner
Lauf liefert keine historische Flakiness-Rate. Für Zeitvergleiche können die
30 Tage aufbewahrten JSON-Artefakte nach Commit und Pipeline verglichen werden;
es wird keine nicht gemessene Stabilitätsquote behauptet.

Für eine Teilmenge kann `frontend:e2e-report --suites=auth-live` verwendet werden.
Dann werden nur die in dieser Teilmenge vollständig nachweisbaren kritischen
Workflows als Gate geprüft; der Bericht kennzeichnet andere Abläufe als nicht
bestätigt. `frontend:e2e-coverage` schreibt den reinen Plan unter
`coverage/cypress/workflow-plan.json` und `workflow-plan.md`.
