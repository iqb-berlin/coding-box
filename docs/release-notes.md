# Hinweise zum nächsten Release

Neuinstallationen verwenden PostgreSQL 17.12. Bestehende Installationen laufen mit ihrer bisherigen Konfiguration auf PostgreSQL 14 weiter. Den Wechsel planen und führen die Betreiber selbst durch. [Kurzanleitung zum Wechsel auf PostgreSQL 17](postgresql-17-migration.md)

**Vor dem Update die Arbeitsbereiche der Testpersonen prüfen.** Jede Person benötigt eine gültige Arbeitsbereichs-ID. Bei SQL-NULL hält die Migration an. Eine noch ausstehende ältere Bereinigung kann Personen mit ungültiger ID löschen. Die [Vorabprüfung und Hinweise zum Wiederanlauf](database-nullability.md) gelten für PostgreSQL 14 und 17.
