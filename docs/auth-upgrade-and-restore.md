# Bestehende Auth-Konfiguration aktualisieren und zurücknehmen

[English](auth-upgrade-and-restore.en.md)

Bezug: #565, Grundlage für #571. Die fachliche Abnahme erfolgt separat.

## Unterstützter Umfang

Vor dem Update auf 2.0.0 die Installation wie unten beschrieben sichern.
Anschließend die Anmeldung in `.env.coding-box` manuell konfigurieren.
Wer bereits alle Werte gesetzt hat, kann direkt zur Prüfung gehen.

`scripts/migration/2.0.0.sh` prüft die lokalen Pflichtangaben und ersetzt bei
Bedarf einen fehlenden oder unsicheren `JWT_SECRET`. Alle OIDC-Werte bleiben
unverändert. Das Skript liest die Datei als Bash. Nur vertrauenswürdige
Betreiberdateien verwenden. Bei doppelten Auth-Schlüsseln, fehlenden Pflichtwerten
oder einem Symlink bricht es ab. Realm, Clients, Nutzer und Sitzungen bleiben erhalten.

## Vorbedingungen und Sicherung

1. Wartungsfenster, verantwortliche Person und ausreichend freien Speicher
   festlegen. Laufende und pausierte Hintergrundaufträge vor einem zusätzlichen
   Anwendungs-/Queue-Upgrade nach `backend-hardening.md` klären.
2. Exakte Image-Digests, Compose-Dateien, effektive Konfiguration, Realm/Client,
   interne und öffentliche Endpunkte sowie Callback-Allowlist dokumentieren.
   Geheimnisse und Token gehören ausschließlich in zugriffsbeschränkte Dateien.
3. Schreibende API/Worker und Keycloak für einen zusammengehörigen Sicherungspunkt
   anhalten. Die tatsächlich verwendeten Datenbanken, Assets und gegebenenfalls
   Redis sichern, nicht bloß die Realm-JSON-Vorlage. Vorhandene Sicherungen erhalten.
4. PostgreSQL mit `pg_dump --format=custom` sichern: getrennt Anwendungsdatenbank
   und Keycloak-Datenbank, jeweils gegen den überprüften Compose-Service und dessen
   konfigurierte Datenbank/User. Rollen/Extensions und externe Providerkonfiguration
   separat berücksichtigen. Dumps mit `pg_restore --list` und einem tatsächlichen
   isolierten Restore prüfen. Ein Verzeichnis-Tar allein sichert keinen externen Realm.
5. `.env.coding-box`, Compose-/Proxy-/Realm-Konfiguration, Themes und verwendete
   Signaturschlüssel geschützt mitsichern. Asset-Volumes passend zum DB-Snapshot
   archivieren. Backups mit `umask 077`, Hashes und eindeutiger neuer Zielkennung
   anlegen; keine bestehenden Sicherungen überschreiben.

Wenn das Skript den Workspace-Schlüssel ersetzt, sichert es die Datei zuvor
in `.auth-upgrade-2.0.0.XXXXXX/.env.coding-box`. Diese enthält bereits
die manuellen Änderungen. Für die Rücknahme die Sicherung aus Schritt 5 verwenden. Bei einer unveränderten
Konfiguration entsteht keine weitere Sicherung. Diese Verzeichnisse sind
Git-ignoriert und werden nicht automatisch entfernt.

## Anmeldung vor dem Update manuell einrichten

1. Nach der Sicherung die bestehende `.env.coding-box` bearbeiten. Die Vorlage aus
   1.17.4 enthält bereits `OIDC_ISSUER` und `OIDC_JWKS_URI`. Vorhandene Einträge
   prüfen und die fehlenden Angaben ergänzen. Jeden Auth-Schlüssel nur einmal
   setzen. Im OIDC-Block Variablen vor ihrer ersten Verwendung definieren.
2. Die Werte mit dem bestehenden Provider abgleichen. Für Keycloak stehen sie
   unter `<Issuer>/.well-known/openid-configuration`. Eigene Realm-Namen,
   Pfadpräfixe und interne Adressen beibehalten. Andere Provider benötigen ihre
   eigenen Endpunkte. Die Kontoadresse dient der Profilverwaltung.
3. Die bisherige Client-ID aus `KEYCLOAK_CLIENT_ID` übernehmen. Bei einem
   vertraulichen Client das gültige Geheimnis aus der bisherigen Konfiguration
   übernehmen. Nur bei einem öffentlichen Client bleibt `OAUTH2_CLIENT_SECRET=`
   leer. Alte `KEYCLOAK_*`-Einträge können für eine Rücknahme erhalten bleiben.
4. Die Callback-Adresse mit führendem `//` eintragen und im bestehenden Client
   die vollständige HTTPS-Adresse einschließlich Port und Pfad freigeben.

### Beispiel für einen öffentlichen Keycloak-Client

```dotenv
OIDC_PROVIDER_URL=https://keycloak.example.org
OIDC_ISSUER=https://keycloak.example.org/realms/coding-box
OIDC_ACCOUNT_ENDPOINT=${OIDC_ISSUER}/account
OIDC_AUTHORIZATION_ENDPOINT=${OIDC_ISSUER}/protocol/openid-connect/auth
OIDC_TOKEN_ENDPOINT=${OIDC_ISSUER}/protocol/openid-connect/token
OIDC_USERINFO_ENDPOINT=${OIDC_ISSUER}/protocol/openid-connect/userinfo
OIDC_END_SESSION_ENDPOINT=${OIDC_ISSUER}/protocol/openid-connect/logout
OIDC_JWKS_URI=${OIDC_ISSUER}/protocol/openid-connect/certs
OAUTH2_CLIENT_ID=coding-box
OAUTH2_CLIENT_SECRET=
OAUTH2_REDIRECT_URL=//box.example.org/api/auth/callback
```

## Ausführung und Fehlerfall

Vor dem Update mit `make coding-box-config` die bisher wirksamen Werte für den
Vergleich sichern. Die Ausgabe enthält Geheimnisse. Erst die Compose-Dateien
von 2.0.0 zeigen alle neuen OIDC-Einstellungen.

Beim regulären Update die Prüfung durch das Migrationsskript ausführen lassen.
Falls das Skript aus 2.0.0 bereits vorliegt, kann es im Installationsverzeichnis
auch separat ausgeführt werden.

```bash
bash scripts/migration/2.0.0.sh
```

Nach dem Update vor dem Start erneut `make coding-box-config` ausführen.
Datenbank, Issuer, Endpunkte, Client, Geheimnis und Callback mit den Sollwerten
vergleichen. Make und Compose können Anführungszeichen und Variablen unterschiedlich
auswerten. Bei Abweichungen abbrechen. Geheimnisse nicht in Tickets oder CI-Logs
ausgeben. Erst danach gezielt die betroffenen Anwendungsdienste starten,
Gesundheit und einen vollständigen Login inklusive geschützter API prüfen.
Ein zweiter Migrationslauf muss dieselbe Datei ergeben. Für eine angepasste
bestehende Realm-Konfiguration ist kein erneuter JSON-Import erforderlich.
Insbesondere kein `kc.sh import --override` gegen einen bestehenden Realm ausführen.

Bei einer fehlgeschlagenen Migration wird die aktive Datei nicht ersetzt.
`scripts/update.sh` bricht nach fehlgeschlagener Migration standardmäßig ab;
nur ein ausdrücklich eingegebenes `y` übergeht dies. Die Ursache vor jedem
Fortsetzen klären. Bei fehlgeschlagenem Login keine wiederholten Realm-Imports
versuchen: konkrete Endpunkte, Client und Callback gegen den gesicherten Stand
vergleichen. Bei mehreren Migrationsskripten können frühere erfolgreiche Schritte
bereits Änderungen vorgenommen haben; deren Sicherungen berücksichtigen.

## Konkreter Restore-Ablauf

1. Betroffene API/Worker und Keycloak anhalten. Bestehende oder seit der Sicherung
   hinzugekommene Daten vor einer Rücknahme erneut gesondert sichern. Alle Aktionen
   auf überprüften Projektnamen, Container-IDs und Ziel-Datenbanken begrenzen.
2. Für eine reine Konfigurationsänderung die vor der manuellen Änderung
   gesicherte `.env.coding-box` mit privaten Berechtigungen zurückkopieren und den vorherigen Image-/Compose-Stand
   starten. Die von der Migration nicht angefassten Realm-Daten benötigen keinen
   Import. Gesundheit, vollständigen Login und Arbeitsplatzzuordnung prüfen.
3. War auch ein DB-/Realm-Restore nötig: bei gestoppten Clients die geprüften
   Dumps in die ausdrücklich ausgewählten Zieldatenbanken einspielen, zum Beispiel
   `pg_restore --clean --if-exists --no-owner --exit-on-error --dbname=...`.
   Das überschreibt Daten im Ziel; zuerst in einer eigenen isolierten Datenbank
   ausführen und nie einen ungeprüften Standard-Service/Projekt verwenden.
   Assets konsistent zum gleichen Sicherungspunkt wiederherstellen.
4. Redis enthält temporäre Auth-Zustände. Einen alten Auth-Cache nicht über neue
   Sitzungen legen. Bei vollständigem Restore eine neue, leere, ausschließlich
   diesem Projekt gehörende Redis-Instanz verwenden; laufende Logins müssen dann
   neu begonnen werden. Produktive Queue-Daten verlangen einen gesondert geprüften
   Queue-Restore, kein pauschales Flush oder Löschen eines gemeinsamen Volumes.
5. Provider, API/Worker und Frontend auf dem gesicherten Stand starten. Prüfen:
   Gesundheit, neue Anmeldung, geschützte API, Benutzeridentität, Arbeitsbereichs-
   zuordnung und erhaltene Client-/Realm-Einstellungen. Sicherungen behalten.

## Auswirkungen auf Tokens

- Ein bestehender sicherer `JWT_SECRET` bleibt erhalten, auch bei einer
  `export JWT_SECRET=...`-Zuweisung. Damit bleiben korrekt
  ausgestellte Workspace-Tokens bis Ablauf und vorbehaltlich ihrer übrigen Rechte
  gültig. Der Schlüssel ist unabhängig vom RSA-Schlüssel des OIDC-Providers.
- Fehlender/leer vorkonfigurierter bzw. bekannter Platzhalter `JWT_SECRET` wird
  durch einen zufälligen Schlüssel ersetzt. Workspace-Tokens mit dem alten
  Schlüssel müssen neu ausgestellt werden. Einen unsicheren Schlüssel nicht zur
  Wiederherstellung alter Tokens produktiv zurückspielen.
- Ein reines Konfigurationsupgrade ändert keine OIDC-Signaturschlüssel oder
  Provider-Sitzungen. Bereits ausgestellte Access-Tokens werden weiterhin anhand
  von Issuer, Client, Signatur und Ablauf geprüft.
- Ein Keycloak-Neustart oder DB-Restore kann Refresh-/Browser-Sitzungen verlieren.
  Access-Tokens sind eigenständige signierte Daten und können bis zum Ablauf weiter
  gültig sein, wenn Signaturschlüssel und Prüfungskonfiguration erhalten bleiben.
  Ein Restore ist deshalb kein zuverlässiger globaler Tokenwiderruf. Bei Bedarf
  Schlüssel-/Sitzungswiderruf ausdrücklich planen und neu anmelden.
- Seit dem Sicherungspunkt erzeugte Nutzer, Berechtigungen oder Änderungen können
  beim vollständigen DB-Restore verloren gehen. Dies ist ein Wartungs-/Restore-
  Schritt mit eigenem Sicherungsbedarf, keine normale wiederholbare Migration.

## Prüfnachweise

Die Regression `scripts/tests/install-migration-regression.sh` prüft den Abbruch
bei unvollständigen Altdateien, die manuelle Ergänzung, externe Endpunkte,
Schlüsselwechsel, Sicherung und Wiederholbarkeit. Sie ruft weder Docker noch
den Provider auf. Das [frühere Live-Protokoll](qa/auth-upgrade-565-2026-10-25.md)
belegt den damaligen Ablauf. Die manuelle Umstellung erfordert eine eigene Loginprüfung.
