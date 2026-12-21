# Integration des gemeinsamen Codebooks

## Paket und Tiptap

Die Kodierbox verwendet aus `@iqb/ngx-coding-components` 5.1.0-dev.3a8edbd8 die
Einstiegspunkte `codebook-export`, `codebook-models`, `codebook-generator` und
`translations`. Exportdialog und Generator kommen ohne Tiptap aus. Die
Bibliothek deklariert Tiptap für ihren Rich-Text-Editor als Peer-Abhängigkeit.
Deshalb installiert npm Tiptap beim Auflösen der Bibliothek mit. Die Kodierbox
braucht dafür keinen eigenen Eintrag in der `package.json`.

Das Archiv unter `vendor/` ist ein lokaler Entwicklungsbuild aus
[3a8edbd8](https://github.com/iqb-berlin/coding-components/commit/3a8edbd847b60c09e8d07f590dce487ea9d3e705).
Es verwendet Responses 5.6.0 und Coding-Scheme 3.6.0. Für die Auswahl der
Teilbewertung bei nicht erreichten Antworten muss der Arbeitsbereich auch
ein passendes Schemer-HTML-Modul verwenden. Der Bibliothekswechsel lässt
hochgeladene Module unverändert.

Die [automatische Kodierung](autocoder-solver-compatibility.md) verwendet
`@iqb/responses` direkt. Die folgenden Berichte dokumentieren frühere
Paketstände und die damals verwendete SOLVER-Anpassung.

## Paketupdate vom 20.10.2026

Der damalige Stand verwendete die veröffentlichte Bibliothek **4.1.0**,
Responses **5.4.0** und Coding-Scheme **3.5.0**. Der
[aktuelle Prüfbericht](codebook-npm-update-2026-10-20.md) nennt Paketprüfsumme,
Autocoder-Abgleich und Prüfgrenzen. Die nachfolgenden Berichte gehören
zu ihren jeweils bezeichneten früheren Artefakten.

## Aktueller Entwicklungsstand vom 17.10.2026

Beide Anwendungen verwenden jetzt denselben korrigierten Entwicklungsbuild
`4.1.0-dev.ff15d6d` aus Bibliothekscommit
`ff15d6d882417db26bc81fc88a09074eab74d57d`.
Der [Integrationsbericht](codebook-integration-2026-10-17.md) dokumentiert Paket,
Übersetzungseinbindung und aktuelle Prüfungen. Es wurde kein neuer Alpha-Kandidat
oder Registry-Release erstellt. Die folgenden Abnahmeberichte beziehen sich auf
ihre jeweils genannten früheren Artefakte.

## Windows-Desktop-Word-Abnahme des aktuellen Paketstands

Die [Abnahme vom 15.10.2026](codebook-word-windows-2026-10-15.md) bestätigt
16 synthetische Dokumente mit 32 vollständig gesichteten Seiten in Word LTSC 2024
(Build 16.0.17932.21000, 64 Bit). Alle sieben aktuellen Studio-/Kodierbox-Paare
sind pixelgleich; die unveränderten alten Studio-Referenzen bleiben abgesehen
von vereinbarter Kennzeichnung und dokumentierter 18pt-Korrektur erhalten.
Der geprüfte Tarball ist der nachfolgend bezeichnete aktuelle SOLVER-Paketstand.

## Frühere SOLVER-Kompatibilität und Mindestversion

Der [Nachtrag vom 15.10.2026](codebook-solver-compatibility-2026-10-15.md) erhält
Kodierboxs bisherige SOLVER-Ergebnisse mit Engine-Code aus Responses 5.3.1 und
isolierter bisheriger Mathematik. Die Bibliothek verlangt nun den Peer `^5.3.1`
und prüft Chemieformate auch in gespeicherter Kleinschreibung. Aktueller Tarball-
SHA256: `2df79a7b18196d7c25d7e02e15d5b148200d75ba2a315214ccfb8386536dd0a6`.
Frühere Abschnitte und Berichte unten beziehen sich auf damalige Paketstände.

## Vorheriger Responses-Abgleich

Die [Prüfung vom 15.10.2026](codebook-responses-2026-10-15.md) verwendet überall
`@iqb/responses` 5.3.1, die beim Abgleich aktuelle Patchversion der 5.3-Reihe.
Die Bibliothek bezieht Responses als Peer (`^5.3.0`); Schemer, Validierung und
Generator verwenden dieselbe Installation wie der Host. Es gibt keine private
5.2.2-Installation mehr. 1.285 Generator-Tests und 4.694 installierte Exportpaare
bestehen einschließlich der unveränderten Studio-Referenzen. Aktueller Tarball-
SHA256: `9a0e75158dcc70e821c6a481d431ec6a0429e248afb85bd27991b1ae1af22d7a`.
Frühere Berichte unten beziehen sich auf ihre damaligen Paketstände.

## Vorherige Inlinebild-Korrektur

Die [Prüfung vom 15.10.2026](codebook-inline-images-2026-10-15.md) behebt Textverlust bei defekten Inlinebildern. 1.285 Generator-Tests und 4.694 installierte Exportpaare bestehen. Dabei verwendeten beide Anwendungen den Tarball mit SHA256 `1340db41e6493cca3d4395426c14f156319c3bbbf0b81d01f84c233a56a5091a`. Eine neue Word-Abnahme wurde für diesen Paketstand nicht ausgeführt.

## Format- und Aspect-Abnahme vom 13.10.2026

Die [Browser- und Word-Abnahme vom 13.10.2026](codebook-aspect-acceptance-2026-10-13.md) ergänzt die frühere Leerzeichen-Abnahme um bestätigte Formatierungsfixes und den bidirektionalen Formel-Austausch. Damals geprüftes Paket-SHA256: `0e355c3896799ae765cb6e90b00147da0359c56f5fdc90d36b7caf40fbe59ab8`. 1.245 Generator-Tests, 4.654 installierte Exportpaare und 262 tatsächliche Microsoft-Word-Web-Seiten sind geprüft. Die explizite 18pt-Schriftgröße des alten `Farbe`-Referenzfalls wird bewusst korrigiert; alle übrigen alten Dokumentbestandteile bleiben streng verglichen. Angaben zu früheren Paketständen weiter unten sind historische Nachweise.

Die Codebook-UI und der JSON-/DOCX-Generator kommen aus
`@iqb/ngx-coding-components` 4.1.0. Studio bildet die Bedien- und Ausgabereferenz.
Die vollständigen Regeln und Referenztests stehen in
`coding-components/docs/shared-codebook.md`.

Schulungsbedarf wird in beiden Anwendungen im gemeinsamen Formular ausgewählt
und im gemeinsamen Generator anhand von CODER_TRAINING_REQUIRED gefiltert.
Der Kodierbox-Wrapper ergänzt den Jobdefinitionsfilter. Die Gruppenspalte und
der zusätzliche Variablenbündel-Filter werden hier nicht angezeigt (Issue #176).
Der bestehende serverseitige Variablenbündel-Vertrag bleibt erhalten; Bündeldaten
werden weiterhin zur korrekten Auflösung von Jobdefinitionen geladen.
Workspace-Prüfung und serverseitige Schnittmengenbildung bleiben bestehen.
Sowohl synchroner Export als auch Queue-Prozessor verwenden über den vorhandenen
Generation-Service denselben gemeinsamen Generator. Jobstart, Statusabfrage,
Fortschritt und Download bleiben ausschließlich in der Kodierbox. Schließen
beendet die Statusabfrage, nicht den Serverjob.
Der Wrapper meldet asynchrone Daten- und Statusänderungen an Angular und ist mit
OnPush und zoneless Change Detection getestet.

## Veröffentlichtes Paket vom 20.10.2026

Root-Abhängigkeit und Lock verwenden die veröffentlichte Version
`@iqb/ngx-coding-components@4.1.0`. Das von Nx generierte Runtime-Manifest nennt
ebenfalls `4.1.0`; das Backend-Dockerfile installiert dieses Registry-Paket.
Die frühere Tarball-Kopie und die lokale Pfadüberschreibung entfallen.

Die Kodierengine verwendet wie Schemer, Validierung und Codebook-Regeltexte
Responses `5.4.0` mit Coding-Scheme `3.5.0`. Die damals erzeugte Autocoder-Kopie
verwendete eine eigene mathjs-Version für SOLVER. Die beiden neuen Teilantwort-Optionen
sind über die echte Factory mit und ohne Aktivierung getestet.
Der Anwendungs- und Persistenzvertrag bleibt bei response-Spezifikation `1.5.1`;
der Engine-Regressionstest erhält auch den alten Status CODE_SELECTION_PENDING.
Rollback erfolgt durch die vorherige Anwendungsversion, ohne Datenmigration.
