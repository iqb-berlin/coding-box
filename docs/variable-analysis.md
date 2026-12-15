# Antwortwert- und Codehäufigkeiten

Unter **Testergebnisse → Antwortwertanalyse** wird vor dem Start eines Auftrags
die Auswertungsgrundlage gewählt:

- **Antwortwerte und Kategorien**: gespeicherte Rohwerte; Mehrfachantworten werden
  in einzelne Antwortkategorien aufgelöst. Labels stammen aus passenden Kodierregeln oder den Wert- und
  Positionsmetadaten der Unit. Eine passende Kodierregel ergänzt Code, Score und
  die Kennzeichnung „Schema-Regel“, auch bei beobachteten Werten aus einem Zahlenbereich.
  Greift die automatische Restkategorie, etwa vom Typ `RESIDUAL_AUTO` oder
  `INTENDED_INCOMPLETE`, erscheint „Restkategorie“ mit deren Label, Code und Score.
  Dabei wird die Regel auf den Antwortwert angewendet; eine bloße Übereinstimmung
  zwischen Rohwert und Code-ID begründet keine Zuordnung. Nicht beobachtete,
  ausdrücklich hinterlegte Antwortalternativen können mit Anzahl 0 ergänzt werden.
  Bei Mehrfachantworten zeigt jede Kategorie ihr Wert- oder Positionslabel.
  Code und Score erscheinen nur, wenn alle zugehörigen vollständigen Antworten
  denselben Schema-Code und Punktwert erhalten. Dabei bleibt ein Sondercode
  wie `INTENDED_INCOMPLETE` von der numerischen Code-ID `0` unterscheidbar.
  Ergänzte Kategorien mit Anzahl 0 haben weder Code noch Score.

  Nennt eine Regel den Auswahlwert ausdrücklich, hat „Explizit im Schema“
  Vorrang. Für andere Werte erscheint neben einem eindeutigen Code die
  Kennzeichnung „Restkategorie“ oder „Schema-Regel“, wenn die Zuordnung bei
  allen Antworten auf dieselbe Weise zustande kam. Bei gemischter Zuordnung
  bleiben Code und Score sichtbar, die Kennzeichnung entfällt.

  Bei numerischen Mehrfachantworten fasst die Analyse gleichwertige Schreibweisen
  eines im Schema numerisch verglichenen Wertes zusammen. Beispielsweise zählen
  `1`, `1,0` und `1.00` pro Antwort zusammen höchstens einmal. Ausdrücklich als
  Text verglichene Schreibweisen und Werte von Textvariablen bleiben erhalten.
  Vergleicht etwa eine Textregel ausdrücklich mit `1` und eine Zahlenregel mit
  `1.0`, bleibt `1` eine eigene Kategorie. Die Schreibweisen `1.0` und `1,00`
  zählen dann gemeinsam unter `1.0`. Sind alle im Schema genannten Schreibweisen
  bereits durch Textregeln belegt, verwendet die Analyse für weitere beobachtete
  Zahlenformen eine eigene Dezimalschreibweise. Ohne solche Antworten entfällt
  diese zusätzliche Zeile. Beim Textvergleich berücksichtigt die Analyse auch
  die Einstellungen für Leerzeichen. Einzeln gespeicherte Zahlen behalten für
  diesen Vergleich ihre Schreibweise. Die Zahl `0.0000001` bleibt bei einer
  passenden Zahlenregel vom Text `1e-7` getrennt, den die Regel nicht erkennt.
- **Vergebene Codes**: `code_v1`, `code_v2` oder `code_v3` des ausgewählten
  Kodierlaufs. Labels und optionale Scores stammen aus den Code-Definitionen des
  Kodierschemas. Eine Mehrfachantwort liefert in dieser Auswertung einen
  vergebenen Code, unabhängig von ihren einzelnen Antwortkategorien.

Auch beim ersten Öffnen ohne vorhandene Aufträge beginnt die Berechnung erst mit
**Neue Analyse starten**. Grundlage und Kodierlauf können vorher gewählt werden.

Jeder Auftrag speichert seine Grundlage und seinen Kodierlauf. Beim Laden eines
vorhandenen Ergebnisses bleibt diese Zuordnung erhalten. Eine geänderte Auswahl
gilt für den nächsten Auftrag. Alte Aufträge ohne Auswertungsgrundlage werden in
der Auftragsliste als Antwortwertanalysen behandelt. Bei einem veralteten Ergebnis
fordert die Oberfläche eine neue Analyse an.

## Zählung und Gültigkeit

Die bestehenden Ausschlussregeln und die Auswahl eines Datensatzes je Person,
Booklet, Aufgabe, Variable und Subform gelten für beide Auswertungen. Bevorzugt
wird ein nicht leerer Rohwert, anschließend die jüngste Antwort-ID.

| Angabe | Bedeutung |
| --- | --- |
| Anzahl Antworten | Alle Vorkommen des Antwortwerts, der Kategorie oder des Codes |
| Anzahl gültiger Antworten | Davon gültige Vorkommen |
| Antworten gesamt | Alle berücksichtigten Antwortdatensätze für Aufgabe/Variable |
| Gültige Antworten | Davon für die gewählte Auswertung gültige Datensätze |
| Fehlend/ungültig | Antworten gesamt minus gültige Antworten |
| Leere Rohwerte | Unabhängig davon gezählte leere Rohantworten |

Für Antwortwerte gelten SQL-`NULL`, leere oder nur aus Leerzeichen bestehende
Zeichenketten und leere Listen als leer. Der eingegebene Text `null` ist ein
regulärer Antwortwert; der Import speichert ihn getrennt von fehlenden Nullwerten.
Boolesche Listen ohne ausgewählte Option gelten ebenfalls als leer.
Bei Mehrfachantworten zählen auch Antworten ohne ausgewählte Kategorie
als leer, einschließlich `[null]` und `["", null]`. Diese Rohwertzählung gilt
unabhängig von der Auswertungsgrundlage und dem gewählten Kodierlauf.
Textkategorien wie `"[]"` oder `"[false]"` bleiben nach dem Auflösen einer
Mehrfachantwort erhalten. Beispielsweise enthält `["[]"]` eine ausgewählte
Textkategorie; `[]` enthält dagegen keine Kategorie. Boolesche Optionen ohne
hinterlegten Antwortwert erscheinen als „Position 1“, „Position 2“ usw.
Die Position ergibt sich aus der Stelle im Antwortarray und bleibt über
verschiedene Analysen gleich. In CSV und XLSX steht ihre Nummer in der Spalte
„Antwortposition“. Bei Textkategorien wie `"1"` bleibt diese Spalte leer.
Nicht leere Antworten sind gültig, wenn ihr ursprünglicher Status nicht
`UNSET`, `NOT_REACHED`, `DISPLAYED`, `DERIVE_ERROR`, `INVALID`, `CODING_ERROR` oder
`PARTLY_DISPLAYED` ist. Kodierergebnisse verändern diese Rohwertgültigkeit nicht.

Für Codes sind ein vorhandener Code und der Status `CODING_COMPLETE` oder
`INTENDED_INCOMPLETE` im ausgewählten Kodierlauf erforderlich. Code 0, Score 0 und
Codes ohne Score werden berücksichtigt. Andere Status und fehlende Codes zählen
zu Fehlend/ungültig. Ein leerer Rohwert und ein gültiges Kodierergebnis können
gleichzeitig vorliegen.

Code und Kodierstatus bestimmen gemeinsam die Häufigkeitszeile. Regulärer Code
`0` mit Status `CODING_COMPLETE` bleibt getrennt von `0 (INTENDED_INCOMPLETE)`
und `0 (INVALID)`. Die Sondercodes `INTENDED_INCOMPLETE` und `INVALID` aus dem
Schema werden mit dem tatsächlich gespeicherten Code 0 und Score 0 zugeordnet.
Numerische Restkategorien vom Typ `INTENDED_INCOMPLETE` behalten ihre eigene
Code-ID und ihren Schema-Score. Bei manueller Vergabe werden sie mit
`CODING_COMPLETE` gespeichert und erhalten auch für diese Kombination Label und Score.
Beobachtete Kombinationen mit `INTENDED_INCOMPLETE` bleiben getrennt erhalten.
Nicht beobachtete Restcodes werden in v2 als manuell abgeschlossene Codes ergänzt,
in v1 und v3 mit `INTENDED_INCOMPLETE`; der jeweils andere Status erzeugt keine
zusätzliche Nullzeile. Können mehrere Schema-Definitionen dieselbe
gespeicherte Kombination aus Code und Status erzeugen, bleibt die gemeinsame
Häufigkeit erhalten; Label und Score bleiben dann leer. Diese Darstellung gilt
auch für CSV und XLSX.

`Prozent gesamt = Anzahl Antworten / Antworten gesamt × 100`.
`Prozent gültig = Anzahl gültiger Antworten / Gültige Antworten × 100`.
Bei null gültigen Antworten wird kein gültiger Prozentwert ausgegeben.
Bei Mehrfachantworten wird jede Kategorie höchstens einmal pro Antwort gezählt;
die Kategorieprozente können sich deshalb zu mehr als 100 % summieren. Eine Antwort
mit `["A","B"]` zählt sowohl bei A als auch bei B. Deshalb muss auch die Summe aus
Kategoriehäufigkeiten und leeren Antworten nicht der Zahl der Antwortdatensätze entsprechen.

Mehrfachantworten ohne ausgewählte Kategorie erhalten eine eigene Zeile `[Leer]`
mit ihrer tatsächlichen Häufigkeit. Sie zählt einmal je leerer Antwort und bleibt
auch zusätzlich zu den 20 häufigsten Kategorien enthalten. Das gilt ebenso, wenn
alle Antworten leer sind. Leere Antworten zählen in der Antwortwertanalyse nicht
als gültig; ihr Anteil an gültigen Antworten ist 0 %, bei fehlendem gültigem Nenner
bleibt er ohne Wert. Die Spalte „Leere Rohwerte“ bleibt als Angabe zur gesamten
Variable erhalten. CSV und XLSX enthalten dieselbe Leerzeile als leeren Wert mit
„Wert ist leer = ja“.

Beispiel: `["A","B"]`, `["B"]`, `[]` ergeben drei Antworten, davon zwei gültige
(bei gültigem ursprünglichem Antwortstatus). Die Wertzeilen zeigen A einmal,
B zweimal und `[Leer]` einmal. Die Summe der Wertzeilen ist vier.

Die Statusübersicht zeigt pro Variable einmal die vollständige Verteilung auf
der aktuellen Ergebnisseite. Bei Antwortwerten verwendet sie den ursprünglichen
Antwortstatus, bei Codes den Status des gewählten Kodierlaufs. Sie ist keine
Statusverteilung einzelner Wertzeilen. CSV und XLSX kennzeichnen Grundlage und
Kodierlauf und enthalten dieselben Bezugsgrößen. Die Spalte „Art der Schema-Zuordnung“
gibt dieselbe Kennzeichnung wie die Tabelle aus. Der Dateiname wird beim Start des
Exports festgelegt und behält diese Zuordnung auch beim Wechsel zu einem anderen
Analyseergebnis während des Downloads.

„Fehlend/ungültig“ und „Leere Rohwerte“ dürfen gleich groß sein: zum Beispiel bei
100 Antworten mit 90 gültigen, nicht leeren Antworten und 10 leeren Antworten.
Dann sind beide Angaben 10. Hat zusätzlich eine nicht leere Antwort einen
ungültigen Status, bleiben 89 gültige Antworten; „Fehlend/ungültig“ beträgt dann
11 und „Leere Rohwerte“ weiterhin 10. Die konkreten Exporte von MGV090_01 und
MDV007 sind damit noch nicht als korrekt bestätigt; dafür müssen die verwendete
Version und die zugehörigen Antwortdatensätze geprüft werden.

## Tabellen und ausgelassene Werte

Oberfläche und Export ordnen zuerst Aufgabe/Variable und die Angaben zur gesamten
Variable an, danach den einzelnen Antwortwert bzw. Code und dessen Häufigkeiten.
Die Statusverteilung erscheint in der Oberfläche zusätzlich einmal je Variable
auf der aktuellen Seite. Im flachen Export werden die Angaben zur Variable je
Wertzeile wiederholt.

„Weitere Werte nicht enthalten“ zählt unterschiedliche beobachtete Werte ohne
eigene enthaltene Zeile, nicht die Anzahl der zugehörigen Antworten. Regulär
werden die 20 häufigsten Werte gespeichert. Beobachtete Werte aus den
hinterlegten Definitionen kommen zusätzlich hinzu, auch wenn sie in die
Restkategorie fallen. Beispiel: 25 unterschiedliche
Werte, davon 20 enthalten, ergeben 5 weitere Werte. Suche und Leerwertfilter wählen ganze Variablen aus. Alle berücksichtigten
Antwortdatensätze der jeweiligen Variable bleiben
in den Nennern für die Prozentwerte enthalten; die sichtbaren Häufigkeiten müssen
deshalb nicht 100 % ergeben. Bei Mehrfachantworten sind außerdem mehrere
Kategorien je Antwort möglich.

## Gemeinsame Auswertungsregeln

Leerwerte und gültige Status sind in `api-dto/coding/variable-analysis-rules.ts`
festgelegt. SQL, Mehrfachantwort-Verarbeitung, lokale Vorschau und Exporte verwenden
diese Regeln. Die Leerzeichendefinition schließt Unicode-Leerzeichen ein und hängt
nicht von der PostgreSQL-Locale ab. Mehrfachantworten werden in beiden
Auswertungsgrundlagen mit demselben Parser auf ausgewählte Kategorien geprüft.
Die Codeanalyse übernimmt daraus ausschließlich die Leerwertzählung; Codehäufigkeiten
und Gültigkeit richten sich weiterhin nach dem gewählten Kodierlauf.
Die Leerwertkennzeichnung jeder Zeile wird vor dem Kürzen langer Antwortwerte
gespeichert und für Oberfläche sowie CSV/XLSX übernommen. Auch mehr als 500
Leerzeichen bleiben damit als leer erkennbar; führende Leerzeichen allein machen
eine ansonsten gefüllte Antwort nicht leer.
Die zusätzliche Leerzeile erfordert Berechnungsversion 11. Ergebnisse bis einschließlich
Version 10 müssen nach der Bereitstellung neu berechnet werden. Für wartende Jobs
zählt die Version, mit der der Worker das Ergebnis tatsächlich berechnet.
Berechnungsversion 12 trennt boolesche Positionen von gleichlautenden Textwerten.
Ergebnisse bis einschließlich Version 11 müssen dafür neu berechnet werden.
Berechnungsversion 13 unterscheidet Regeltreffer und Restkategorien.
Berechnungsversion 14 ergänzt Schema-Angaben für Mehrfachantworten.
Berechnungsversion 15 unterscheidet Sondercodes und numerische Codes bei
Mehrfachantworten und fasst gleichwertige numerische Schreibweisen zusammen.
Berechnungsversion 16 korrigiert die Gruppierung bei Leerzeichen, einzeln
gespeicherten Zahlen und Exponentialschreibweise.
Berechnungsversion 17 kennzeichnet eindeutige Regeltreffer und Restkategorien
auch bei Mehrfachantworten.
Vorhandene Antwortwertanalysen bis einschließlich Version 16 müssen neu berechnet werden.
Ergebnisse für vergebene Codes aus den Versionen 12 bis 16 lassen sich bis zum
Cache-Ablauf öffnen und exportieren.

Codeanalysen gruppieren intern nach einem Schlüssel aus Kodierstatus und Code.
Erst nach Schema-Ergänzung und Prozentberechnung entsteht daraus der sichtbare
Wert wie `0 (INTENDED_INCOMPLETE)`. Tabelle, CSV und XLSX verwenden im Backend
dieselbe Projektion der Ergebniszeilen und Bezugsgrößen.

## Prüfung

Die Prozessor- und Servicetests prüfen Kategorien, Code-Metadaten, die drei
Kodierläufe, fehlende Werte, den Antworttext `null`, Null-Nenner sowie CSV/XLSX.
Die zusätzliche `variable-analysis.processor.integration.spec.ts` führt die erzeugten SQL-Abfragen
gegen PostgreSQL aus. `backend:test-integration` führt sie in der CI mit
`VARIABLE_ANALYSIS_TEST_DB_URL` gegen die temporäre Testdatenbank aus. Für einen
gezielten lokalen Lauf lässt sich die Variable auf eine Wegwerfdatenbank setzen.
Die Suite arbeitet ausschließlich mit temporären Tabellen.

Die fachliche Abnahme mit MGV090_01 und MDV007 im Testarbeitsbereich steht noch aus.
