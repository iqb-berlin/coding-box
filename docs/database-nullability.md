# Nullbarkeit im Datenbestand (#1163)

Das [Changeset 1163-required-columns](../database/changelog/coding-box.changelog-1163-required-columns.sql)
macht 15 Spalten in sechs Tabellen verpflichtend. Drei weitere Felder bleiben
optional und sind im TypeORM-Modell entsprechend gekennzeichnet. Damit ist das
[Inventar](../database/legacy-nullability.json) leer. Der
[Schema-Test](../apps/backend/src/app/database/orm-schema.postgres.spec.ts)
vergleicht die Nullbarkeit der gemappten Spalten mit PostgreSQL.

## Vor dem Update jeder Installation

1. Eine wiederherstellbare Sicherung erstellen. Auf einer aktuellen Kopie mit
   Leserechten im Schema `public` die folgende Bestandsabfrage aus dem
   Repository-Stamm ausführen. Sie liest acht Tabellen und gibt nur Summen
   und die Einstufung der Spalten aus.

   ```sh
   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/sql/legacy-nullability-audit.sql
   ```

   Erwartet werden 18 Zeilen. Für alle 15 Zeilen mit `required = t` muss
   `null_rows = 0` gelten. `total_rows` nennt die Tabellengröße in Zeilen.
   Leere Zeichenketten, leere Listen, JSON-`null`, 0 und `false` bleiben
   eigenständige Werte. Eine leere Tabelle liefert keine Erfahrung mit Altdaten.

2. Zusätzlich die Zuordnung aller Personen prüfen. Erwartet wird 0.

   ```sql
   SELECT count(*) AS missing_workspace
   FROM public.persons p
   LEFT JOIN public.workspace w ON w.id = p.workspace_id
   WHERE w.id IS NULL;
   ```

3. Bei Treffern das Update aussetzen. Die betroffenen Werte anhand der unten
   genannten Quellen klären und beide Prüfungen wiederholen. Ungeklärte
   Pflichtwerte blockieren das Update. Aus Login oder Gruppe allein lässt
   sich kein Arbeitsbereich ableiten.
4. Ein Wartungsfenster planen. Schreibzugriffe einschließlich Worker anhalten
   und die Prüfung auf dem aktuellen Zielbestand wiederholen. Die
   [ältere Bereinigung](../database/changelog/coding-box.changelog-workspace-deletion.sql)
   kann bei noch ausstehenden Updates verwaiste Einträge anderer Tabellen
   entfernen. Ihr Umfang ist separat zu prüfen.
5. Das reguläre Liquibase-Update ausführen. Das neue Changeset steht vor dieser
   Bereinigung. PostgreSQL prüft pro Tabelle alle neuen Pflichten zusammen
   und hält exklusive Tabellensperren bis zum Transaktionsende. Die Wartezeit
   auf jede Sperre ist auf fünf Sekunden begrenzt. Die Laufzeit der
   Tabellenprüfungen hängt vom Bestand ab.
6. Nach Erfolg muss Liquibase das Changeset als ausgeführt führen. Für alle
   15 Pflichtspalten muss `information_schema.columns.is_nullable` gleich
   `NO` sein. Bei unverändertem Release darf ein zweites Update keine
   weiteren Changesets ausführen.

### Abbruch und Rückweg

Bei SQL-NULL nennt PostgreSQL Tabelle und Spalte (SQLSTATE `23502`). Eine
ungültige Arbeitsbereichs-ID stoppt das Changeset mit `23503`. Auch bei einem
Sperrtimeout bleibt keine teilweise Verschärfung dieses Changesets zurück.
Es ersetzt und löscht keine Daten. Bereits vorher abgeschlossene Changesets
bleiben wirksam. Nach Klärung und erneuter Vorabprüfung das Update wiederholen.

Der Liquibase-Rollback hebt die 15 Pflichten wieder auf. Standardwerte und
Daten bleiben erhalten. Vor einem Rückweg die tatsächlich angewandte
Reihenfolge und eventuell lokal verschärfte Spalten prüfen. Auf älteren
Installationen können weitere Changesets nach diesem Schritt gelaufen sein.
Für die Rückkehr zu einem früheren Gesamtbestand die geprüfte Sicherung verwenden.
Ein vollständiger Restore setzt auch das gesicherte Schema zurück. Anschließend
den Migrationsstand erneut prüfen.

## Entscheidungen je Spalte

| Spalte | Fachliche Regel |
| --- | --- |
| `persons.workspace_id` | Pflicht. Import, Zugriffsprüfung und Eindeutigkeit hängen vom Arbeitsbereich ab. Bei fehlender oder verwaister ID die Importherkunft prüfen. |
| `persons.booklets` | Optional. Die JSON-Importdaten können fehlen. Die eigenständigen Testheftdatensätze bleiben erhalten. Die Personenverarbeitung überspringt fehlende Listen. |
| `workspace.settings` | Optional. Einzelansicht und Arbeitsbereichsliste liefern bei fehlenden Einstellungen ein leeres Objekt. |
| `workspace_user.access_level` | Optional für Altzuordnungen. Ohne Stufe entsteht kein Arbeitsbereichsrecht. Die Kodierverwaltung rechnet mit Stufe 0. Systemrechte bleiben unabhängig davon. |

Für die folgenden 14 Pflichtfelder gilt bei Altbeständen mit SQL-NULL die
jeweilige Einzelprüfung. Ein Standardwert für neue Zeilen belegt keinen
historischen Wert.

| Spalte | Verwendung und Umgang mit Treffern |
| --- | --- |
| `persons.uploaded_at` | Importzeit für Personenlisten und Sortierung. Aus Importbelegen rekonstruieren. Das Upgrade-Datum würde die Reihenfolge verfälschen. |
| `persons.consider` | Steuert die Einbeziehung in Auswertungen. Die beabsichtigten Ausschlüsse klären. Der Vorgabewert `true` könnte Personen wieder einbeziehen. |
| `coding_job_unit.is_open` | Kennzeichnet bewusst offen gelassene Kodierungen. Mit Bearbeitungsstand und Kodierung abgleichen. SQL-Filter auf `false` und die JavaScript-Negation behandeln SQL-NULL unterschiedlich. |
| `user.isAdmin` | Systemweite Berechtigung. Fehlende Kennzeichen anhand der bestätigten Rollen prüfen. Niemals aus Arbeitsbereichsrechten eine Systemrolle ableiten. Anmeldung und Rechteentzug prüfen. |
| `file_upload.filename` | Upload und Download verwenden den Originalnamen. Aus dem Quellarchiv ermitteln. Die fachliche Datei-ID kann davon abweichen. |
| `file_upload.file_size` | Größenangabe aus dem Upload. Nur aus den ursprünglichen Bytes ableiten. Die Zeichenlänge gespeicherter Daten kann abweichen. |
| `file_upload.file_type` | Bestimmt Verarbeitung und Auswahl. Mit dem Importparser am Original prüfen. Eine Endung allein ist mehrdeutig. |
| `file_upload.file_id` | Identifiziert Dateien innerhalb des Arbeitsbereichs. Aus der Quelle bestimmen und vor Übernahme auf Kollisionen sowie Referenzen prüfen. |
| `file_upload.created_at` | Historischer Uploadzeitpunkt. Mit Importbelegen abgleichen und bei unbekannter Herkunft die Anzeige eines fehlenden Datums klären. |
| `file_upload.data` | Originalinhalt für Verarbeitung und Replay. Quelle oder Sicherung wiederherstellen. Ein leerer Text würde einen fehlenden Inhalt verdecken. |
| `replay_statistics.timestamp` | Grundlage für Zeitfilter und Tagesstatistik. Nur mit belegter Ereigniszeit ergänzen. Sonst den Umgang mit undatierten Ereignissen klären. |
| `resource_package.name` | Verzeichnisname und Referenz beim Laden und Löschen. Gegen Paketverzeichnis, Geltungsbereich und andere Referenzen prüfen. |
| `resource_package.elements` | Dateiliste im Paket und Grundlage der GeoGebra-Prüfung. Aus geprüftem Archiv rekonstruieren. Eine leere Liste würde ein tatsächlich leeres Paket ausdrücken. |
| `resource_package.created_at` | Sortiert Pakete bei der Auswahl. Installationszeit belegen, insbesondere bei mehreren gleichnamigen Paketen. |

Maßgebliche Schreib- und Lesewege sind die Dienste für
[Personenimporte](../apps/backend/src/app/database/services/test-results/person-persistence.service.ts),
[Kodierfortschritt](../apps/backend/src/app/database/services/coding/coding-job-progress.service.ts),
[Benutzer](../apps/backend/src/app/database/services/users/users.service.ts),
[Dateiuploads](../apps/backend/src/app/database/services/workspace/workspace-resource-file-upload.service.ts),
[Replay-Statistik](../apps/backend/src/app/database/services/test-results/replay-statistics.service.ts)
und [Ressourcenpakete](../apps/backend/src/app/database/services/workspace/resource-package.service.ts).

Die Upload-Dienste schreiben Dateiname, Größe, Typ, ID und Inhalt. Beim
Testcenter-Import und bei automatisch erzeugten XML-Dateien kann PostgreSQL
den Erstellungszeitpunkt setzen. Die Paketinstallation speichert Namen,
Dateiliste und Erstellungszeit auch für arbeitsbereichsbezogene Referenzen.
Die bestehenden Datenbankvorgaben für Zeitangaben und Schalter bleiben erhalten.
Ein explizites SQL-NULL in diesen Pflichtfeldern führt auch beim Import oder
bei einer reinen Datenwiederherstellung zu einem Fehler. Alte Sicherungen
daher zunächst mit ihrem ursprünglichen Schema isoliert wiederherstellen,
prüfen und anschließend migrieren.

## Bestand auf dem Kodierbox-Testserver am 07.12.2026

Auf [Kodierbox TEST](https://kodierbox-test.iqb.hu-berlin.de) liefen Frontend und
Backend mit dem Image-Tag `develop-8e40f5b94` und PostgreSQL 17.12. Die Prüfung
um 10:45 Uhr MEZ las ausschließlich aggregierte Werte. Die Hauptabfrage lief
in einem konsistenten, schreibgeschützten Snapshot. Ob der Bestand eine bestimmte
Produktivinstanz abbildet, ist ungeklärt.

PostgreSQL erlaubte SQL-NULL in den folgenden 14 Spalten. **Keine einzige
Zeile enthielt dort SQL-NULL.** Die Zeilenzahl gilt jeweils für jede genannte Spalte.

| Tabelle | Spalten | Geprüfte Zeilen je Spalte | Beobachtung |
| --- | --- | ---: | --- |
| `persons` | `uploaded_at`, `consider` | 19.048 | 21 Arbeitsbereiche. Alle Personen waren einbezogen. Der Fall `consider = false` fehlt. |
| `coding_job_unit` | `is_open` | 149.470 | 30.747 offene und 118.723 nicht als offen markierte Einheiten. |
| `user` | `isAdmin` | 48 | Beide Wahrheitswerte kamen vor. |
| `file_upload` | `filename`, `file_size`, `file_type`, `file_id`, `created_at`, `data` | 10.535 | Sechs Dateitypen. Namen, Typen und IDs waren nach Entfernen äußerer Leerzeichen befüllt. Größen waren positiv und Inhalte hatten mindestens ein Byte. |
| `replay_statistics` | `timestamp` | 148.210 | Alle Ereignisse hatten einen Zeitstempel. |
| `resource_package` | `name`, `elements`, `created_at` | 7 | Nur globale Pakete eines Typs. Namen und Dateilisten waren befüllt. Kein Listenelement war SQL-NULL. |

Alle geprüften Zeitangaben waren endlich. Die Zusatzprüfungen belegen weder
die Richtigkeit der Zeitangaben noch die Übereinstimmung der Größen mit den
Originaldateien.

Auch `persons.workspace_id` und die drei optionalen Felder enthielten kein
SQL-NULL. Alle Personen hatten einen gültigen Arbeitsbereich. Zum Prüfzeitpunkt
waren 184 Changesets eingespielt. Das neue Changeset war auf dem Testserver
noch nicht verfügbar. Die Prüfung hat dort weder Daten noch Schema geändert.

## Lokaler Bestand

Am 07.12.2026 enthielt eine lokale Bestandskopie mit Changelogs bis 1.17.0
in allen 18 Spalten jeweils **0 SQL-NULL**. Geprüft wurden 13 Arbeitsbereiche,
5.004 Personen, 3.366 Kodierjobeinheiten, 8 Benutzer, 8.853 Dateien,
627 Replay-Einträge, 1 Ressourcenpaket und 30 Benutzerzuordnungen.

## Technische Prüfung wiederholen

Mit der Node-Version aus `.nvmrc`, installierten Abhängigkeiten, `psql` im Suchpfad
und einem isolierten PostgreSQL-Testserver ausführen. Der Testbenutzer muss
temporäre Datenbanken anlegen und löschen dürfen. Für den vollständigen Lauf
zusätzlich ein eigenes Test-Redis verwenden.

```sh
KAPPA_QUERY_TEST_DATABASE_URL="$TEST_POSTGRES_URL" \
  npx nx test backend --runInBand --testPathPatterns=orm-schema.postgres

BACKEND_INTEGRATION_TEST_DATABASE_URL="$TEST_POSTGRES_URL" \
  BULLMQ_TEST_REDIS_HOST="$TEST_REDIS_HOST" BULLMQ_TEST_REDIS_PORT="$TEST_REDIS_PORT" \
  npx nx run backend:test-integration
```

Der Schema-Test hebt die Pflichten in einer Testtransaktion auf und setzt
jede der 15 Spalten einzeln auf SQL-NULL. Das Update muss jeweils scheitern
und den Datensatz erhalten. Nach Korrektur muss es gelingen. Danach muss
PostgreSQL jeden expliziten NULL-Schreibversuch zurückweisen. Eine weitere
Gegenprobe simuliert eine ungültige Arbeitsbereichs-ID vor Einführung des
Fremdschlüssels. Die Tests führen die SQL-Anweisungen der Changelogs direkt aus.

### Separater Liquibase-Test für PostgreSQL 14 und 17

Nur eine isolierte Testdatenbank mit dem Schema von `e3f278e17` und
Testdaten verwenden. Liquibase 4.28 mit `database/changelog` im Suchpfad
und `coding-box.changelog-root.xml` als Changelog konfigurieren.

1. Für einen vorhandenen Testarbeitsbereich ein Ressourcenpaket mit Namen
   und `elements = NULL` anlegen. Zusätzlich eine ausgeschlossene Person
   und eine Datei mit leerem Inhalt und Größe 0 anlegen.
2. `update` ausführen. Es muss bei `resource_package.elements` abbrechen.
   Alle 15 Spalten müssen weiterhin SQL-NULL erlauben. Das Paket muss erhalten sein.
3. Die belegte Dateiliste des Testpakets eintragen. `update` muss gelingen.
   Alle 15 Spalten müssen nun verpflichtend sein.
4. Nur wenn dieses Changeset zuletzt lief, `rollback-count --count=1` ausführen.
   Alle 15 Spalten müssen wieder SQL-NULL erlauben. Dann zweimal `update`
   ausführen. Der zweite Lauf darf keine Änderung melden.
5. Mit `pg_dump -Fc` sichern und mit `pg_restore --exit-on-error` in eine
   weitere leere Testdatenbank einspielen. Ausschluss, Arbeitsbereich,
   Dateigröße, leerer Inhalt und Paketliste müssen erhalten bleiben.

## Ergebnisse mit dem gemeinsamen Changeset am 07.12.2026

**Bestandsupgrade.** Liquibase 4.28 validierte die Changelogs auf einer
isolierten Kopie des oben beschriebenen lokalen Bestands unter PostgreSQL
14.22. Das Upgrade gelang. Ein zweiter Lauf fand keine ausstehenden
Änderungen. Für jede der sechs Tabellen stimmten Zeilenzahl und Prüfsumme
über IDs und zugehörige Pflichtwerte in ID-Reihenfolge vor und nach dem Upgrade
überein. Die Zahl der Antworten blieb bei 1.358.278. Antwortinhalte waren
kein Bestandteil dieses Vergleichs.

**Abbruch, Rückweg und Wiederherstellung.** Der separate Liquibase-Test oben
bestand auf PostgreSQL 14.22 und 17.12. Bei fehlender Dateiliste
(`resource_package.elements`) blieb auch die
zuvor geprüfte Personentabelle unverändert. Auf 17.12 wurde zusätzlich die
Pakettabelle durch eine zweite Verbindung gesperrt. Die Migration brach mit
Sperrtimeout ab und gelang nach Freigabe der Sperre.

**Laufzeiten.** Auf der migrierten lokalen Kopie wurden die 15 Pflichten in
einer anschließend zurückgerollten Transaktion abwechselnd aufgehoben und
gesetzt. Pro Abfrage wurde der Arbeitsbereich mit den meisten zugehörigen
Zeilen gewählt, bei Personen nur unter den einbezogenen Personen. Nach zwei
Aufwärmdurchläufen ergaben fünf Messungen je Variante mit
`EXPLAIN (ANALYZE, TIMING OFF)` folgende Medianwerte in Millisekunden.

| Abfrage | Zeilen im betrachteten Bestand | SQL-NULL erlaubt | Pflicht |
| --- | ---: | ---: | ---: |
| Erste 50 einbezogene Personen nach Code | 4.058 | 0,048 | 0,046 |
| Anzahl einbezogener Personen | 4.058 | 0,221 | 0,238 |
| Erste 50 Dateien nach Dateiname | 1.381 | 0,678 | 0,721 |
| Anzahl offener Kodierjobeinheiten | 2.056 | 0,377 | 0,369 |
| Anzahl datierter Replay-Ereignisse | 225 | 0,092 | 0,095 |

Die Messung erfasst nur die SQL-Ausführungszeit dieser Abfragen. Sie erlaubt
keine Aussage über die Dauer der Tabellensperren beim Upgrade oder über die
Last auf anderen Installationen.

**Backend und Schreibwege.** Lint, strikte Typprüfung und Produktionsbuild
bestanden. Die lokal gebaute ESM-API antwortete auf `/api/health` mit HTTP 200.
Der Export-Worker startete. Im regulären Lauf bestanden 4.704 Tests. Die
separaten Integrationsläufe mit Redis auf PostgreSQL 14.22 und 17.12 bestanden
jeweils mit 266 Tests in 33 Testsuiten. Je zwei optionale Lastmessungen wurden
übersprungen. Geprüft wurden unter anderem Testcenter-Import und Überschreiben,
automatisch erzeugte Testhefte und Testtaker-Dateien, arbeitsbereichsbezogene
Paketreferenzen, ausgeschlossene Personen sowie Import-, Export- und Replay-Pfade.

Ein manueller Gesamtdurchlauf auf einer aktualisierten Zielinstanz und die
Prüfung weiterer produktiver Bestände stehen aus. Der Wechsel der
PostgreSQL-Hauptversion ist ein eigener Betriebsschritt.
