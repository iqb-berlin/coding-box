# Hinweise zum nächsten Release

Neuinstallationen verwenden PostgreSQL 17.12. Bestehende Installationen laufen mit ihrer bisherigen Konfiguration auf PostgreSQL 14 weiter. Den Wechsel planen und führen die Betreiber selbst durch. [Kurzanleitung zum Wechsel auf PostgreSQL 17](postgresql-17-migration.md)

**Vor dem Update 15 Pflichtfelder und die Zuordnung der Testpersonen prüfen.**
Die [Vorabprüfung](database-nullability.md) gilt für PostgreSQL 14 und 17.
Fehlende Pflichtwerte oder ungültige Arbeitsbereichs-IDs bei Personen stoppen
den neuen Migrationsschritt. Er ergänzt und löscht keine Daten. Für die Prüfung
der sechs Tabellen durch PostgreSQL ein Wartungsfenster einplanen.
