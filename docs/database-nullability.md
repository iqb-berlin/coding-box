# Nullbarkeit im Datenbestand (#1163)

Das [Inventar](../database/legacy-nullability.json) enthält 14 Unterschiede. In allen
14 Fällen erwartet die Anwendung einen Wert, während PostgreSQL historisch SQL-NULL
zulässt. Der [Schema-Test](../apps/backend/src/app/database/orm-schema.postgres.spec.ts)
vergleicht die vollständige Liste mit dem migrierten Schema. Ein Eintrag beschreibt
eine vorläufige Ausnahme. Er garantiert keinen sicheren Umgang mit fehlenden Werten.

## Vor einem Upgrade

Auf einer aktuellen, isolierten Sicherung mit Leserechten im Schema `public` ausführen.
Die Abfrage liest acht Tabellen vollständig und gibt nur Anzahlen aus.

```sh
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/sql/legacy-nullability-audit.sql
```

Erwartet werden 18 Zeilen für die ursprünglichen Spalten. `total_rows` ist die
Tabellengröße in Zeilen, `null_rows` zählt SQL-NULL. JSON-`null`, leere Listen
und leere Zeichenketten sind eigene Werte. Eine leere Tabelle liefert keine
Erfahrung mit Bestandsdaten.

Am 07.12.2026 enthielt eine lokale Bestandskopie mit Changelogs bis 1.17.0
in allen 18 Spalten jeweils **0 SQL-NULL**. Geprüft wurden 13 Arbeitsbereiche,
5.004 Personen, 3.366 Kodierjobeinheiten, 8 Benutzer, 8.853 Dateien,
627 Replay-Einträge, 1 Ressourcenpaket und 30 Benutzerzuordnungen.
Eine zweite Stichprobe vom Testserver folgt unten. Für weitere Installationen
ist das Ergebnis offen.

### Personen ohne gültigen Arbeitsbereich

Vor dem gesamten Update zusätzlich verwaiste Verweise prüfen.

```sql
SELECT count(*) AS missing_workspace
FROM public.persons p
LEFT JOIN public.workspace w ON w.id = p.workspace_id
WHERE w.id IS NULL;
```

Erwartet wird 0. Bei Treffern das Update aussetzen, die Zuordnung anhand der
Importherkunft klären und die Prüfung wiederholen. Keine Zuordnung aus Login
oder Gruppe allein ableiten. Eine Sicherung vor dem Update aufbewahren.

Das [neue Changeset](../database/changelog/coding-box.changelog-1163-person-workspace.sql)
steht bewusst vor der [älteren Bereinigung](../database/changelog/coding-box.changelog-workspace-deletion.sql).
Es bricht bei SQL-NULL ab, ohne Personen zu ändern. Die ältere Bereinigung kann
weiterhin Personen mit einer **gesetzten, ungültigen ID** samt Folgedaten löschen,
falls sie auf dieser Installation noch aussteht. Bereits gelöschte Daten lassen
sich nur aus einer Sicherung rekonstruieren.

Für die Tabellenprüfung durch `SET NOT NULL` ein Wartungsfenster vorsehen.
PostgreSQL sperrt die Tabelle exklusiv. Nach fünf Sekunden Wartezeit auf die
Sperre bricht das Changeset ab. Diese Grenze gilt nur für das Warten. Nach
Beseitigung der Ursache Liquibase erneut starten. Bei Erfolg ist
`information_schema.columns.is_nullable` für `public.persons.workspace_id` gleich
`NO`. Der Rollback dieses Changesets hebt ausschließlich die Pflicht auf.
Bei einem Upgrade von älteren Versionen können danach weitere Changesets laufen.
Vor einem Rollback die tatsächlich angewandte Reihenfolge prüfen.

## Bestand auf dem Kodierbox-Testserver am 07.12.2026

Auf [Kodierbox TEST](https://kodierbox-test.iqb.hu-berlin.de) liefen Frontend und
Backend mit dem Image-Tag `develop-8e40f5b94` und PostgreSQL 17.12. Die Prüfung
um 10:45 Uhr MEZ las ausschließlich aggregierte Werte. Die Hauptabfrage lief
in einem konsistenten, schreibgeschützten Snapshot. Die Herkunft des Bestands
als Kopie einer bestimmten Produktivinstanz ist nicht bestätigt.

PostgreSQL erlaubte SQL-NULL in allen 14 verbleibenden Spalten. **Keine einzige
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

Auch die vier bereits im lokalen Änderungsvorschlag abgeglichenen Spalten
enthielten kein SQL-NULL. Alle Personen verwiesen auf einen vorhandenen
Arbeitsbereich. Im Testsystem waren 184 Changesets eingetragen. Das neue
Changeset `1163-person-workspace` war noch nicht eingespielt.

**Folgerung.** Für diesen Stand erfordert keine der 14 Spalten eine Nachpflege
wegen SQL-NULL. Als nächste einzelne Kandidaten bieten sich `is_open`, `isAdmin`
und der Replay-Zeitstempel an. Vor einer Pflicht die Schreibwege einschließlich
Import und Wiederherstellung mit ausgelassenen und explizit leeren Werten testen.
Für `consider` gezielt ausgeschlossene Personen und für Ressourcenpakete auch
arbeitsbereichsbezogene Pakete einbeziehen. Auf jeder weiteren Zielinstallation
die Bestandsabfrage vor dem Upgrade wiederholen. Auf dem Testserver wurden
weder Daten noch Schema geändert.

## Vier abgeglichene Felder

| Spalte | Entscheidung und Wirkung |
| --- | --- |
| `persons.workspace_id` | Pflicht. Import, Zugriff und Eindeutigkeit hängen am Arbeitsbereich. Ein Fremdschlüssel allein erlaubt SQL-NULL. Die Migration ergänzt die Pflicht. |
| `persons.booklets` | Die JSON-Importdaten dürfen fehlen. Die eigenständigen Testheftdatensätze bleiben erhalten. Die Verarbeitung in `PersonPersistenceService` überspringt fehlende Listen bereits. |
| `workspace.settings` | Einstellungen dürfen fehlen. Einzelansicht und Arbeitsbereichsliste liefern in diesem Fall wie die Einstellungsabfrage ein leeres Objekt. Gespeicherte Einstellungen bleiben erhalten. |
| `workspace_user.access_level` | Alte Zuordnungen können ohne Zugriffsstufe vorliegen. Die Zugriffsprüfung verweigert darüber den Zugang. Die Kodierverwaltung rechnet mit Stufe 0. Systemrechte bleiben unabhängig davon. Es wird keine Rolle nachgetragen. |

Für die letzten drei Felder bleibt das Datenbankschema unverändert. Die Anpassungen
am Modell und an der Ausgabe schreiben keine Bestandsdaten um.

## Begründung der 14 verbleibenden Ausnahmen

Die folgenden Felder bleiben vorerst im Inventar. Für eine spätere gezielte
Migration je Spalte den Zielbestand prüfen, Treffer nach den folgenden Regeln
klären und den jeweiligen Schreibweg mit Alt- und Neudaten testen. Ohne belastbare
Quelle bleibt die Bereinigung offen. Ein Standardwert für neue Zeilen belegt
keinen historischen Wert.

| Spalte | Verwendung und Umgang mit Treffern |
| --- | --- |
| `persons.uploaded_at` | Importzeit für Personenlisten und Sortierung. Aus Importbelegen rekonstruieren. Das Upgrade-Datum würde die Reihenfolge verfälschen. |
| `persons.consider` | Steuert die Einbeziehung in Auswertungen. Vor einer Pflicht die beabsichtigten Ausschlüsse klären. Der Vorgabewert `true` könnte Personen wieder einbeziehen. |
| `coding_job_unit.is_open` | Kennzeichnet bewusst offen gelassene Kodierungen. Mit Bearbeitungsstand und Kodierung abgleichen. SQL-Filter auf `false` und die JavaScript-Negation behandeln SQL-NULL unterschiedlich. |
| `user.isAdmin` | Systemweite Berechtigung. Fehlende Kennzeichen anhand der bestätigten Rollen prüfen. Niemals aus Arbeitsbereichsrechten eine Systemrolle ableiten. Vor einer Normalisierung auf `false` Anmeldung und Rechteentzug prüfen. |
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

Der Schema-Test erwartet exakt die inventarisierten Unterschiede, verweigert
Kodierverwaltung ohne Zugriffsstufe und prüft den Abbruch bei fehlender
Arbeitsbereichs-ID, die Korrektur und das erneute Anwenden. Er führt die
SQL-Anweisungen aus den Changelogs direkt aus.

Für den separaten Liquibase-Test eine wegwerfbare Kopie des bisherigen
`develop`-Schemas verwenden, auf der ausschließlich das neue Changeset fehlt.
Eine Person ohne Arbeitsbereich einfügen. `update` muss mit SQLSTATE `23502`
abbrechen und die Person erhalten. Ihr einen eigens angelegten Testarbeitsbereich
zuweisen und `update` wiederholen. Nach Erfolg die Zuordnung und die Spaltenpflicht
prüfen. Nur auf dieser Testkopie mit genau diesem zuletzt angewandten Changeset
`rollback-count --count=1` ausführen. Die Spalte muss wieder SQL-NULL erlauben.
Ein weiteres `update` muss die Pflicht erneut setzen und die Zuordnung erhalten.

## Lokale Ergebnisse vom 07.12.2026

- **Bestandsupgrade auf PostgreSQL 14.22.** Die oben beschriebene Kopie wurde
  per Dump in eine isolierte Datenbank eingespielt. Liquibase 4.28 validierte
  die Changelogs und führte das Update aus. Ein zweites Update fand keine
  ausstehenden Änderungen. Anzahl und Prüfsumme der sortierten Paare aus
  Personen-ID und Arbeitsbereichs-ID blieben gleich. Vorher und nachher gab
  es 1.358.278 Antworten. Der Vergleich umfasst keine Antwortinhalte.
- **Upgrade auf einem bereits aktuellen Entwicklungsschema unter PostgreSQL 17.12.**
  Ausgehend von `e3f278e17` scheiterte der Versuch mit fehlender Zuordnung wie
  erwartet. Nach Korrektur der Testzeile gelangen Update, Rollback und erneutes
  Update. Die Zuordnung blieb erhalten. Beide Versuche betreffen das Kodierbox-Schema.
  Ein PostgreSQL-Hauptversionswechsel ist separat zu prüfen.
- **Personenliste auf der Bestandskopie.** Im Arbeitsbereich mit den meisten
  berücksichtigten Personen (4.058) wurden die erste Seite mit 50 Einträgen
  nach Code und die Gesamtzahl gemessen. Auf derselben migrierten Kopie wurde
  die Spaltenpflicht in einer anschließend zurückgerollten Transaktion abwechselnd
  gesetzt und aufgehoben. Nach zwei Aufwärmdurchläufen ergaben fünf Messungen
  je Variante mit `EXPLAIN (ANALYZE, TIMING OFF)` folgende Medianwerte in ms.

| Abfrage mit Arbeitsbereich und `consider = true` | SQL-NULL erlaubt | Pflicht |
| --- | ---: | ---: |
| Erste Seite | 0,018 | 0,021 |
| Anzahl | 0,223 | 0,241 |

Die Messung erfasst nur die SQL-Ausführungszeit dieser zwei Abfragen ohne
Netzwerk, parallele Benutzer oder Sperrzeit des Updates. Die kleinen absoluten
Differenzen erlauben keine Prognose für andere Installationen.

**Weitere technische Prüfungen.** Backend-Lint, strikte Typprüfung und
Produktionsbuild bestanden. Die lokal gebaute ESM-API antwortete auf
`/api/health` mit HTTP 200 und der Export-Worker meldete seinen Start.
Im regulären Lauf bestanden 4.704 Tests. In den getrennten Integrationsläufen
mit Redis bestanden auf PostgreSQL 14.22 und 17.12 jeweils 265 Tests in
33 Testsuiten. Je zwei optionale Lastmessungen wurden übersprungen.
Ein vollständiger manueller Durchlauf von Import, Export und Replay auf einer
Zielinstanz war nicht Teil dieser Prüfung.
