# Replay mit Basisvariablen

[Umsetzung #502](https://github.com/iqb-berlin/coding-box/issues/502) · [Gemeinsamer Rollout #503](https://github.com/iqb-berlin/coding-box/issues/503)

## Welche Player den Auftrag erhalten

Die Versionsangabe in der Ready-Nachricht beschreibt den Vertrag. Ob ein konkreter Player die Hervorhebung tatsächlich umsetzt, muss vor der Freigabe mit diesem Build geprüft werden. Die Kodierbox kann bei der Playersuche eine andere Patchversion laden.

1. Auf einer isolierten Testinstanz den SHA-256-Wert der tatsächlich ausgelieferten UTF-8-HTML-Datei ermitteln, zum Beispiel mit `shasum -a 256 player.html`.
2. Den Wert für die API in `REPLAY_HIGHLIGHT_PLAYER_SHA256` eintragen und die Konfiguration übernehmen. Mehrere Werte durch Komma trennen. Bereits zwischengespeicherte Replay-Daten auslaufen lassen oder ein neues Browserprofil verwenden.
3. Mit diesem Build normale Ansicht, Wechsel, Leeren und bei Bedarf reduzierte Ansicht prüfen. Die getestete Kombination im Rollout festhalten. Erst danach den Hash für den Betrieb übernehmen. Bei einem neuen Build erneut prüfen.
4. Zum Abschalten den Hash entfernen, die API-Konfiguration übernehmen und das Replay neu öffnen.

Die Liste ist standardmäßig leer. Zusätzlich muss der Player mit `vopReadyNotification` einen passenden Vertrag melden. Der Host verwendet folgende Einstellungen.

| Vertrag | Normales Replay | Option `selectedElementsOnly=true` im Replay-Link |
| --- | --- | --- |
| Verona 6 ab 6.3 | `buttons` | `concat-scroll` und `selected-elements-only` |
| IQB plugin-player 7.x | `BUTTONS` | `CONCAT_SCROLL` und `SELECTED_ELEMENTS_ONLY` |

Die Option greift nur bei mindestens einer aufgelösten Basisvariable. Der normale Druck aller Seiten bleibt verfügbar. Die Tabelle beschreibt die Nachrichten des Hosts. Für Aspect stehen die gemeinsame Prüfung und die Freigabe eines konkreten Builds aus ([#1042](https://github.com/iqb-berlin/verona-modules-aspect/issues/1042)).

## Daten und Lebensdauer

- Der Schemer kann mit `vosSchemeChangedNotification` das Array `derivedVariables` melden. Der Dialog übernimmt es nur aus dem aktuellen iframe und der aktuellen Sitzung. Ein neuer Bericht ersetzt den alten auch bei unverändertem Schematext. Beim Speichern geht das Array als separates JSON-Feld im Multipart-Upload genau einer VOCS-Datei mit.
- Die Kodierbox speichert den Bericht im selben Datenbanksatz wie die Ressource, unter `structured_data.extractedInfo`. Sie prüft vor der Ausgabe den SHA-256-Wert des Schematexts. Ein regulärer Datei-Upload ohne Bericht ersetzt die Zusatzdaten. Die VOCS selbst bleibt unverändert.
- Beim Laden verwendet das Replay die Basisvariablen aus der Unit-XML und das über `CodingSchemeRef` referenzierte Schema. Fehlt der Verweis, gilt die bisherige Namenskonvention `<Unit>.vocs`. Die beiden Replay-Endpunkte liefern für freigegebene Player zusätzlich `highlightBaseVariables`. Diese Assets werden beim erneuten Öffnen frisch geladen. Innerhalb einer geöffneten Unit bleiben Antworten und Zuordnung beim selben geladenen Stand. Nach einem Austausch die Ansicht neu öffnen.
- Bestehende Jobs und Reviews verwenden wie bisher den aktuellen Dateistand des Arbeitsbereichs. Es gibt keine historischen Kopien pro Job und keine Pflichtmigration. Für eine historische Wiedergabe muss der passende Dateistand verfügbar sein.
- Beim ZIP-Download eines Arbeitsbereichs erhält jede VOCS mit gültigem Bericht eine Begleitdatei unter `.coding-box/replay/<Pfad der VOCS>.json`. Sie enthält `schemeHash` und `derivedVariables`. Beim erneuten ZIP-Upload prüft die Kodierbox Pfad, Inhalt und Hash. Die Begleitdatei erscheint nicht als eigene Ressource. Bei einer Weitergabe an andere Systeme ist deren Umgang mit zusätzlichen ZIP-Einträgen zu prüfen.
- Ein einzelner VOCS-Download enthält nur das Schema. Bei vollständigen XML-Paketen ohne passenden Bericht rekonstruiert das Replay die Zuordnung aus den `deriveSources` des IQB-Schemas. Eigene Zuordnungen anderer Schemer lassen sich dann nur erhalten, soweit das Schema diese Informationen enthält. Ein allgemeiner Import des JSON-Unit-Index mit `vova.json` und ein zusätzlicher XML-Transport für Pakete ohne Schema bleiben offen ([Studio #2398](https://github.com/iqb-berlin/studio-lite/issues/2398)).

## Auswahl und Rückfall

Bei der Auswahl einer Kodier-Variable gilt wie im Kodierpanel zuerst der eindeutige öffentliche Schema-Alias. Teilt eine unbenutzte Zustandsvariable ihren Alias mit der technischen ID der abgeleiteten Ausgabe, gilt dieselbe Regel wie im Autocoder. Bei MMB102 gehört die Ausgabe `01` zur Summenvariable mit den Quellen `01a` bis `01d`. Innerhalb von Ableitungen haben technische IDs Vorrang vor Aliasnamen. Eine Basisvariable muss in der Unit vorkommen. Bei Ableitungen gilt der gespeicherte Bericht, sofern vorhanden. Fehlende Einträge darin bleiben unaufgelöst. Verschachtelte Quellen werden in der Reihenfolge des ersten Auftretens aufgelöst. Zustandsvariablen (`BASE_NO_VALUE`) tragen keine Antwortstelle bei. Eine ausdrücklich leere Liste bleibt gültig.

Bei einem fehlgeschlagenen Fallwechsel entfernt die Kodierbox die bisherige Wiedergabe und behält die Kodierdaten.

Bei vollständiger Auflösung erhält der Player `playerConfig.elementsToHighlight`, auch für eine gültige leere Liste. Er entscheidet über Seite, Sichtbarkeit, Scrollen und Darstellung. Die Kodierbox lässt `startPage`, die Prüfung dieser Seite und eigene DOM-Markierungen einschließlich Bündelmarkierungen weg. Beim Wechsel in diesen Pfad, zwischen solchen Fällen und beim Verlassen startet ein neuer iframe mit den passenden Antworten. Beim Leeren ohne neue Auswahl startet er ohne alte Markierungen.

Bei fehlenden Quellen, Mehrdeutigkeit, Zyklen, ungeprüftem Build oder älterem Vertrag bleibt der bisherige Seiten- und Ankerpfad erhalten. Neue Direktlinks führen die bekannte Kodier-Variable als `variableId` mit. Bei älteren Sitzungslinks sucht das Replay zuerst nach einer passenden Variablen-ID, anschließend nach dem Anker. Bei alten Links, die nur einen Anker enthalten, ist eine abweichende Kodier-Variable unter Umständen nicht rekonstruierbar.

## Technische Prüfung

Die Jest-Tests prüfen unter anderem Schemer-Nachrichten, Upload, Ersetzen, erneutes Lesen, Zuordnung, Jobs, Reviews und die Startbefehle beider Verträge. Der PostgreSQL-Test in `workspace-file-workflows.postgres.spec.ts` prüft außerdem den ZIP-Transfer in einen zweiten Arbeitsbereich mit eigener Datenbank-Testumgebung und Redis. Der Cypress-Fall in `cypress/zoneless/replay-lifecycle.cy.ts` verwendet vorbereitete HTTP-Antworten und einen Testplayer im iframe. Er prüft die Übergabe und den Fallwechsel. Die sichtbare Umsetzung in Aspect und der Austausch zwischen veröffentlichten Anwendungen müssen separat geprüft werden.

Die allgemeine Schnittstellenmigration läuft unter [#1078](https://github.com/iqb-berlin/coding-box/issues/1078). Beim Zusammenführen insbesondere die gemeinsamen Nachrichtentypen und den Handler für `vosSchemeChangedNotification` abgleichen. Die Player-Grundkompatibilität aus [#1209](https://github.com/iqb-berlin/coding-box/pull/1209) bleibt Voraussetzung.

### Zusammenführung mit #1078

Ein lokaler Merge-Test gegen den Stand `8435345a3` von #1078 zeigt zwei Konflikte im Schemer-Verzeichnis.

- In `message-types.interface.ts` braucht `VosSchemeChangedNotification` sowohl den Sitzungs- und Zeitstempelvertrag aus #1078 als auch das optionale Feld `derivedVariables` aus #502.
- In `unit-schemer.component.ts` müssen die Herkunfts-, Sitzungs- und Zeitstempelprüfungen einschließlich `acceptsChange` vor der Übernahme des Berichts erhalten bleiben. Beide Importe für den Typ und die Laufzeitprüfung ergänzen.

Danach die Schemer- und Replay-Tests gemeinsam auf dem zusammengeführten Stand wiederholen. Die beiden Zweige lassen sich unabhängig prüfen. Für den durchgängigen Test mit Schemer API 4 wird die Migration benötigt.
