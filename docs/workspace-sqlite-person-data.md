# Personendaten im vollständigen SQLite-Export

Die Tabelle `persons` enthält Identität und Importdaten einer Testperson. Ihre Spalte `booklets` enthält die beim Import gespeicherte Testheftstruktur als JSON. Dazu gehören unter anderem Aufgaben, Teilformulare, Antworten, Zustände, Sitzungen und Logs. Ein vollständiger SQLite-Export enthält sowohl diese Spalte als auch die relationalen Ergebnistabellen.

## Warum das JSON erhalten bleibt

[PersonPersistenceService](../apps/backend/src/app/database/services/test-results/person-persistence.service.ts) speichert die importierte Personenstruktur und liest sie für die Verarbeitung der Testhefte wieder ein. Die relationalen Tabellen entstehen mit eigenen Umwandlungen. Beispielsweise speichert die Antworttabelle sowohl den ursprünglichen Zahlenwert `0` als auch die ursprüngliche Zeichenfolge `"0"` als Text `0`. Beim Speichern von Chunks werden Variablennamen getrimmt und Duplikate entfernt. Bereits vorhandene Aufgaben können je nach Importmodus übersprungen werden. Auch die Reihenfolge der ursprünglichen JSON-Arrays ist aus den normalisierten Tabellen nicht generell rekonstruierbar.

Die strukturellen Überschneidungen erlauben daher keine verlustfreie Ersetzung. Der [SQLite-Integrationstest](../apps/backend/src/app/admin/database/database-export.postgres.spec.ts) prüft ausdrücklich, dass große JSON-Inhalte in der Exportdatei erhalten bleiben. Welche Felder externe Auswertungsskripte verwenden, lässt sich aus dem Anwendungsrepository nicht vollständig ermitteln.

## Konsequenzen für den Betrieb

In einem gemessenen Arbeitsbereich enthielten 4.120 Personen zusammen 3,85 GB JSONB. PostgreSQL benötigte beim separaten Auslesen mit Textausgabe 162 bis 206 Sekunden. Ohne die JSON-Spalte dauerte dieselbe Auswahl rund 3 Millisekunden. Die Laufzeit hängt wesentlich von Datenmenge und Datenträger ab. Die Personenanzahl ist dafür allein kein sinnvoller Maßstab.

Bei einem vollständigen Export müssen diese Daten weiterhin gelesen werden. Ein fachlich gewünschter kompakter Analyseexport wäre ein eigenständiges Format mit dokumentierten Auslassungen und einem eigenen Vertrag für die Anwender. Er darf den bisherigen vollständigen Download nicht stillschweigend ersetzen.
