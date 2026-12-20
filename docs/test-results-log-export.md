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

Die Prüfliste priorisiert offene Zustände. Ein letzter eindeutiger Controller-Status `ERROR` ergibt `controller_error`. Auf einen früheren Fehler mit datierter Folgemeldung weist `controller_error_earlier` hin. Bei nicht eindeutiger Reihenfolge erscheint `controller_error_unclear`. Alle drei Fälle zählen die ausdrücklich protokollierten Fehlerereignisse. Der Sammelfilter `controller_errors` findet sie gemeinsam.

Bei einem letzten datierten Start ohne nachfolgenden Abschluss erscheint `missing_termination`. Folgt auf den Start zum Beispiel ein Fehler oder eine Pause, bleibt das fehlende Ende als Zusatzhinweis `end_not_recorded` sichtbar. Ein vorhandenes Ende mit unklarer Reihenfolge ergibt `termination_order_unknown`. Verschiedene Geräteuhren können die Reihenfolge verfälschen. Mehrere Controller-Ladestarts zählen `LOADING`-Meldungen zu unterschiedlichen Zeitpunkten. Zeitgleiche Wiederholungen werden separat ausgewiesen.

Der Heftdialog zeigt die Zeitspanne vom frühesten datierten `RUNNING` bis zum letzten datierten `TERMINATED` oder `TERMINATED_PAUSED`. Sie enthält auch Pausen und Unterbrechungen zwischen Läufen. Die Dauerfilter werten einzelne Läufe aus. Die Regel `session_span_long` betrachtet die Spanne datierter Heft- und Sitzungsereignisse. Erst durch berücksichtigte Aufgabenereignisse erreichte Schwellen erscheinen als `unit_time_span`. Zum Filtern der Gesamtspanne beide Regeln auswählen.

Ein durch Rückkehr im selben Lauf belegter Fokusverlust erscheint als `focus_lost_long`. Bei offenen oder sitzungsübergreifenden Intervallen steht `focus_interval_open`. Die Schätzung reicht bei fehlender Rückkehr bis zum letzten bekannten Heft- oder Sitzungsereignis. Der Filter `focus` umfasst beide Fälle.

Die Einstellungen gelten für Übersicht, Detailansicht, Tabelle und Antwortexport. Standardwerte sind 30 Sekunden für die Ressourcenladezeit und die Aufgabenspanne, fünf Minuten für den Fokusverlust, 24 Stunden für die Gesamtspanne und drei verschiedene Startzeitpunkte. Eine im Browser gespeicherte Einstellung hat Vorrang.

| Quelle | Ab der eingestellten Schwelle und unter 60 Sekunden | Ab der Schwelle und mindestens 60 Sekunden |
|---|---|---|
| Gemeldete Ressourcenladezeit der Sitzung (`LOADCOMPLETE`) | `long_loading` | `very_long_loading` |
| Spanne vom ersten `STARTED` bis zum letzten `ENDED` derselben Aufgabe, einschließlich möglicher Unterbrechungen | `unit_duration_long` | `unit_duration_very_long` |

Die Regelcodes filtern Person-Testhefte. Der Tabellenfilter `longLoading=resource` berücksichtigt alle Antwortzeilen passender Sitzungen im Heft. Mit `longLoading=unit` werden die Zeilen der betreffenden Aufgabe ausgewählt. `longLoading=true` umfasst beide Quellen.

Ein Zeitstempel von 0 erscheint als „Zeitpunkt unbekannt“. Ein `LOST` kann auch beim Neuladen oder regulären Beenden entstehen. Ein quittiertes `resume` belegt die Verarbeitung des Befehls. Ob die Aufgabe anschließend geöffnet wurde, lässt sich daraus allein nicht ableiten.

## Hinweise zur Umstellung

Das frühere `log_anomaly_count` summierte je nach Regel unterschiedliche Größen, etwa Fehlerereignisse und Aufgaben. Neue Exporte verwenden die getrennten Felder für Regelanzahl und Controller-Fehler. Historische Summen lassen sich ohne die einzelnen Regelbefunde nicht in diese beiden Zahlen umrechnen.

| Bisherige oder alternative Kennung | Regel im Export | Beobachtung |
|---|---|---|
| `player_stuck_loading` | `player_stuck_loading`, `player_run_unclear`, `player_loading_exceeds_running` | Offener Player-Start, zeitlich unklare Zuordnung und Überzahl der Lademeldungen werden getrennt ausgewiesen. Für den früheren Zählvergleich den letzten Code verwenden. |
| `unit_progress_incomplete` | `navigation_not_recorded` | Für eine berücksichtigte importierte Aufgabe fehlt bei vorhandenen Logdaten die Navigation mit ihrer Kennung im Heft. |
| `last_timer_value_positive` | `timer_left_on_exit` | Jeder als letzter infrage kommende Timerstand enthält einen positiven Wert. |
| `timer_never_finished` | `timer_zero_not_recorded` | Die Logs enthalten einen positiven Timerstand und keinen protokollierten Nullwert. |
| `progress_incomplete`, `last_progress_some_or_none` | `presentation_incomplete`, `response_incomplete` | Für mindestens eine Aufgabe und Fortschrittsart lauten alle als letzte infrage kommenden Meldungen `some` oder `none`. |

Die Kennungen in der ersten Spalte bleiben als API-Filter verfügbar. `player_stuck_loading` wählt ausschließlich offene Starts aus. Eine fehlende Meldung zur Darstellung oder Antwort wird separat als `progress_missing` ausgewiesen. Widersprüchliche oder unbekannte letzte Meldungen erscheinen unter `progress_unclear`.

Die technischen Regeln liefern allein keine Aussage darüber, welche Antwort erwartet wurde oder verloren ging.
