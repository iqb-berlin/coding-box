# Logspalten im Antwortexport

Die optionalen Logspalten beschreiben das Person-Testheft. Jede Aufgabenzeile desselben Person-Testhefts wiederholt diese Angaben. Für eine Aggregation je Heft sind Gruppe, Login, Code und Testheft gemeinsam zu verwenden. Die Auswahl einer einzelnen Aufgabe im Export ändert den Heftbezug der Logspalten nicht.

| Spalte | Bedeutung |
|---|---|
| `log_anomaly_scope` | `person_booklet` bezeichnet den Bezug zur Person und zum Testheft. |
| `log_availability` | `imported` bedeutet, dass mindestens ein Heftlog, eine aus Logs importierte Sitzung oder ein Log einer berücksichtigten Aufgabe vorliegt. `no_logs` kennzeichnet fehlende Logdaten für diese Auswertung. |
| `log_rule_count` | Anzahl verschiedener ausgelöster Regeln. Dies ist die Zahl „Regeln“ in der Tabelle. Bei vorhandenen Logs ohne Treffer steht hier 0, bei fehlenden Logs bleibt das Feld leer. |
| `controller_error_event_count` | Anzahl ausdrücklich protokollierter `CONTROLLER=ERROR`-Meldungen im Heft. Bei fehlenden Logs bleibt das Feld leer. |
| `log_anomaly_max_severity` | Höchster technischer Schweregrad unter den ausgelösten Regeln. |
| `log_anomaly_codes`, `log_anomaly_labels` | Kennungen und Kurztexte der ausgelösten Regeln, je Feld mit `|` getrennt. |

## Welche Aufgaben berücksichtigt werden

Die optionalen Logspalten ändern die Auswahl der exportierten Antworten nicht. Auch Tabelle, Häufigkeiten, Personendetails und Kodierung behalten ihre bisherigen Auswahlregeln. Erst ein aktiv gewählter Logfilter schränkt die Tabellenzeilen anhand der Ereignisse ein.

Für die Auswertung von Aufgabenlogs gilt ein globaler Ausschluss für die Original-ID. Ein Testlet-Ausschluss betrifft nur die Vorkommen in diesem Testlet. Eine Aufgabe mit abweichender Vorkommenskennung kann daher als Antwort sichtbar sein, obwohl ihre Aufgabenlogs bei der Auswertung des Hefts nicht mitzählen. Die Spalten enthalten auch dann die Befunde zum gesamten berücksichtigten Person-Testheft.

## Was die Logdaten belegen

Ein Controllerfehler vor der ersten Aufgabe zählt mit, wenn das zugehörige Person-Testheft und der Heftlogeintrag importiert wurden. Fehlt beim Import die Zuordnung zum Person-Testheft, kann die Auswertung den Fehler nicht erfassen. Für ein Heft ohne exportierbare Aufgabenzeile gibt es im Antwortexport keine Zeile. Ein leerer Fehlerzähler bei fehlenden Logs hat deshalb eine andere Bedeutung als die Zahl 0 bei vorhandenen Logs.

Heftdialog und Navigationsfilter berücksichtigen dieselben importierten Aufgaben und Ausschlüsse. Sie vergleichen die Kennung des Vorkommens im Heft mit `CURRENT_UNIT_ID`. Eine Meldung für alle berücksichtigten Aufgaben belegt noch keine vollständige Bearbeitung des geplanten Hefts.

Die Regel `missing_termination` unterscheidet in der Beschriftung zwei Fälle. Entweder fehlt im Heftlog jedes Endereignis oder das letzte datierte Ende liegt laut Clientzeit vor einem weiteren Start. Im zweiten Fall können abweichende Geräteuhren die Reihenfolge verfälschen. Die Regel belegt daher keinen Abbruch. Mehrere Controller-Ladestarts zählen `LOADING`-Meldungen, die auch beim Neuladen entstehen können.

Der Heftdialog zeigt die Zeitspanne vom frühesten datierten `RUNNING` bis zum letzten datierten `TERMINATED` oder `TERMINATED_PAUSED`. Sie enthält auch Pausen und Unterbrechungen zwischen Läufen. Die Dauerfilter werten einzelne Läufe aus. Die Regel `session_span_long` betrachtet die Spanne aller datierten Heft-, Sitzungs- und berücksichtigten Aufgabenereignisse.

Ein Zeitstempel von 0 erscheint als „Zeitpunkt unbekannt“. Ein `LOST` kann auch beim Neuladen oder regulären Beenden entstehen. Ein quittiertes `resume` belegt die Verarbeitung des Befehls. Ob die Aufgabe anschließend geöffnet wurde, lässt sich daraus allein nicht ableiten.

## Hinweise zur Umstellung

Das frühere `log_anomaly_count` summierte je nach Regel unterschiedliche Größen, etwa Fehlerereignisse und Aufgaben. Neue Exporte verwenden die getrennten Felder für Regelanzahl und Controller-Fehler. Historische Summen lassen sich ohne die einzelnen Regelbefunde nicht in diese beiden Zahlen umrechnen.

| Frühere Kennung | Aktuelle Kennung | Beobachtung |
|---|---|---|
| `player_stuck_loading` | `player_loading_exceeds_running` | Bei mindestens einer berücksichtigten Aufgabe überwiegen Lade- gegenüber Bereitschaftsmeldungen. |
| `unit_progress_incomplete` | `navigation_not_recorded` | Für eine berücksichtigte importierte Aufgabe fehlt bei vorhandenen Logdaten die Navigation mit ihrem Testheft-Alias. |
| `timer_left_on_exit` | `last_timer_value_positive` | Jeder als letzter infrage kommende Timerstand enthält einen positiven Wert. |
| `timer_never_finished` | `timer_zero_not_recorded` | Die Logs enthalten einen positiven Timerstand und keinen protokollierten Nullwert. |
| `progress_incomplete` | `last_progress_some_or_none` | Für mindestens eine Aufgabe und Fortschrittsart lauten alle als letzte infrage kommenden Meldungen `some` oder `none`. |

Bestehende API-Filter mit alten Kennungen wählen die entsprechende aktuelle Regel. Bei einem vorhandenen, zeitlich nicht zuordenbaren Endereignis erscheint `termination_order_unknown`. Die technischen Regeln liefern allein keine Aussage darüber, welche Antwort erwartet wurde oder verloren ging.
