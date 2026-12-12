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
