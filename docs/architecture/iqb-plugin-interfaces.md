# IQB-Schnittstellen in der Kodierbox

Die Modulversion, die Version des Metadatenformats und die unterstützte Schnittstelle können sich unabhängig voneinander ändern. Für die Kommunikation zählt die vom Modul gemeldete Schnittstelle. Die Version einer VOCS-Datei beschreibt wiederum ihr Datenformat.

## Zuordnung und Paketstand

| Bisheriger Vertrag | Ziel und Verwendung |
| --- | --- |
| Verona Player 1 bis 6 | [plugin-player 7.0](https://github.com/iqb-specifications/plugin-player/blob/7.0/playerapi.yaml). Die [Replay-Übersicht](../../README.md#player-im-replay) beschreibt Start, Fortschritt und Druck für ältere und neue Player. |
| Verona Schemer, einschließlich 3.x | [plugin-schemer 4.0](https://github.com/iqb-specifications/plugin-schemer/blob/7e0b6579c3df9e1cf37dafe2b73983e66d04f99e/schemerapi.yaml). Die Kodierbox bildet die verwendeten Nachrichten lokal in TypeScript ab. |
| Bisherige HTML-Modulmetadaten | [plugin-metadata 3.1](https://github.com/iqb-specifications/plugin-metadata/blob/3.1/plugin-metadata.schema.json). Upload und Auswahl unterstützen bisherige Kennungen sowie die deklarierte Modul-ID und Version. |
| VariableInfo 1.3.0 | Der direkte Import bleibt für Bestandsdaten und ältere Verbraucher erhalten. Der Schemer erhält bei API 4 [VariableInfo 2.1](https://github.com/iqb-specifications/variable-info/blob/2072eb58c56dfa3869e00e2990e53cd354cc386b/variable-info.schema.json). |
| Response 1.5.1 | Direkter Vertrag für bestehende Antworten und Statusanzeigen. Response 2.0.0 wird innerhalb von Responses verwendet. 2.0 enthält weder `CODE_SELECTION_PENDING` noch das Feld `codes` aus 1.5.1. |
| Coding-Scheme 3.4 | `@iqbspecs/coding-scheme` 3.6.0 laut Lockdatei. Beide mitgelieferten JSON-Schemata entsprechen dem Paket. Ein Test vergleicht sie beim nächsten Paketwechsel. |

Ein separates npm-Paket für die alten Verona-Interfaces ist im Abhängigkeitsbaum nicht vorhanden. Die Pakete für Datenformate stammen bereits aus `@iqbspecs`. Die Lockdatei hält zwei Generationen parallel.

- `@iqb/responses` 5.6.0 bringt VariableInfo 2.1.0 und Response 2.0.0 mit. Der Schemer-Adapter nutzt die exportierten Typen und die Umwandlung von Typ- und Formatnamen aus diesem Paket.
- `@iqb/ngx-coding-components` 5.1.0-dev.3a8edbd8 verlangt VariableInfo 1.3.x als Peer und akzeptiert beide Response-Generationen. Ein globaler Wechsel von VariableInfo setzt eine kompatible Komponentenversion voraus. Vor einem Wechsel der direkten Response-Abhängigkeit müssen Mehrfachcodes und der zugehörige Status weiterhin lesbar sein.
- `@iqbspecs/metadata-profile` 0.12.0 und `@iqbspecs/metadata-values` 3.0.1 betreffen fachliche Metadaten. Die HTML-Modulbeschreibung folgt dem eigenen Vertrag plugin-metadata.
- Die [automatische Kodierung](../autocoder-solver-compatibility.md) ruft `CodingSchemeFactory.code` aus `@iqb/responses` direkt auf.

Der aktuelle Paketstand reicht für die Übersetzung an der Schnittstelle aus. Es gibt keine Umschreibung gespeicherter Units, Antworten oder Kodierschemata beim Öffnen.

## Ablauf im Schemer

1. Der Dialog lädt Modul und Variablen. Er erzeugt den iframe erst, wenn die Variablenabfrage beendet ist. Bei einem HTTP-Fehler bleibt das bisherige Öffnen mit Warnung möglich.
2. Für die Bearbeitung liest die Kodierbox technische IDs, optionale Aliase, Formate, Werte und Positionsbeschriftungen aus den Basisvariablen der Unit-XML. Fehlt der Alias, dient die ID auch als Alias. Die separate Auswahl des Autocoders bleibt unverändert.
3. In `vosReadyNotification.metadata` erkennt die Kodierbox `specVersion` als JSON-Text oder Objekt. Ohne erkennbare 4.x-Angabe bleibt der bisherige Start mit Rolle und Meldeverhalten erhalten. Eine unbekannte künftige Hauptversion ist damit nicht als unterstützt ausgewiesen.
4. Für API 4 enthält `vosStartCommand` die Sitzung, das Schema, dessen Typ und die Variablen. Die optionalen Einstellungen für gemeinsame Parameter und Downloads werden nicht benötigt. Die Rollen der alten Konfiguration entfallen. Im Lesemodus verwirft der Dialog Änderungen und bietet kein Speichern an.
5. Nur für die Nachricht werden etwa `no-value` und `text-selection` in `NO_VALUE` und `TEXT_SELECTION` übersetzt. Die 2.1-Spezifikation erlaubt keine zusätzlichen Felder wie `page` oder `visualAnchor`. Bei ungültiger Kennung oder unbekanntem Typ bzw. Format startet die Kodierbox keine unvollständige Sitzung.
6. Änderungen müssen vom geöffneten iframe und aus der aktiven Sitzung stammen. Bei API 4 zählt der Pflichtzeitstempel `timeStamp`. Ältere Änderungen werden verworfen. Bei gleicher Millisekunde gilt die Empfangsreihenfolge. Eine neue Sitzung beginnt ohne vorherigen Zeitstand. Ältere Module dürfen Änderungen weiterhin ohne Zeitstempel melden.
7. Die bestehende Prüfung vor dem Speichern verhindert ein Zurückstufen der VOCS-Version. Die Dateivalidierung erkennt die Quelloptionen aus 3.5 und 3.6 und lehnt unbekannte Optionen weiterhin ab. Die neue Cache-Version löst eine erneute Prüfung aus. Mit `TAKE_NOT_REACHED_AS_ZERO_IF_PARTIAL` zählt eine nicht erreichte Quelle bei mindestens einer regulär kodierten Quelle für Summen als 0 und für `CONCAT_CODE` als `x`. Ihr ursprünglicher Status bleibt erhalten.

## Grenzen und Prüfung

Die Dateisuche verwendet weiterhin die bestehende Zuordnung über den normalisierten Unit-Dateinamen. Die Schemer-Schnittstelle allein stellt keine fachliche Zuordnung für das Replay her. Die Übergabe an den Player gehört zu [#502](https://github.com/iqb-berlin/coding-box/issues/502). [#503](https://github.com/iqb-berlin/coding-box/issues/503) koordiniert die gemeinsame Erprobung.

Mit der Node-Version aus `.nvmrc` und `npm ci` lassen sich die relevanten Prüfungen einzeln ausführen. Die beiden Browserprüfungen nutzen vorbereitete HTTP-Antworten und eingebettete Testmodule.

```sh
npm ls @iqbspecs/variable-info @iqbspecs/response @iqbspecs/coding-scheme @iqb/responses @iqb/ngx-coding-components
npx nx test frontend --runInBand --testPathPatterns='unit-schemer|scheme-editor-dialog|coding-scheme-reference|post-message.service'
npx nx test backend --runInBand --testPathPatterns='workspace-test-files-validation.service|workspace-file-metadata.service|workspace-files.service|workspace-file-parsing.service|autocoder-adapter.service'
npx nx e2e frontend --port=cypress-auto --spec=cypress/zoneless/scheme-preview.cy.ts
npx nx e2e frontend --port=cypress-auto --spec=cypress/zoneless/replay-lifecycle.cy.ts
```
