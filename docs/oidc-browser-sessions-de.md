# Kontozuordnung, Systemadministration und Browsersitzungen

## Vor dem Update

1. Datenbank sichern und Wiederherstellung testen. Mindestens einen funktionsfähigen Keycloak-Administrator mit aktueller Realm-Rolle `admin` oder ein geprüftes lokales Administrationsrecht für den Wiederanlauf vorsehen.
2. In einer Kopie die bisherigen Admin-Konten und Mehrfachzuordnungen prüfen. Die alten Daten enthalten keine verlässliche Information zur Herkunft eines Adminrechts. Die Entscheidung je Konto mit der verantwortlichen Stelle festhalten. Stimmen Name und E-Mail überein, ist das allein kein Nachweis einer Identität.

```sql
SELECT id, username, issuer, identity, "isAdmin" FROM public."user" ORDER BY id;
SELECT id, username, issuer, identity FROM public."user"
WHERE (issuer = '') <> (identity = '');
SELECT issuer, identity, count(*) FROM public."user"
WHERE issuer <> '' AND identity <> '' GROUP BY issuer, identity HAVING count(*) > 1;
SELECT username, count(*) FROM public."user" GROUP BY username HAVING count(*) > 1;
```

3. Die zweite Abfrage zeigt unvollständige Altzuordnungen. Sie erscheinen in Inventar und Vorschau als `partial_binding = t`. Vor jeder Änderung die beiden Originalwerte einschließlich leerer Felder und die lokale ID für den Rückweg sichern. Bei Dubletten stoppen und die fachlich korrekten Zuordnungen einzeln klären. Die Datenbank erzwingt eindeutige Anmeldenamen und vollständige Aussteller-Subjekt-Paare. Es gibt keine automatische Zusammenführung.
4. Zugriffe und Importe anhalten. Die Liquibase-Änderung `coding-box.changelog-oidc-access.sql` über den regulären Updateweg einspielen. Sie markiert jedes bisherige Adminrecht als ungeklärt und setzt die **lokale** Berechtigung bis zur Entscheidung aus. Eine gültige Keycloak-Rolle wird unabhängig davon beim Anmelden berücksichtigt.
5. Die folgenden Schritte vor der Freigabe auf der richtigen Datenbank als Migrationsverantwortliche durchführen. Die Beispiele benutzen die üblichen PostgreSQL-Verbindungsvariablen und Platzhalter für die geprüften Werte.

## Vorschau und Bestätigung

```sh
psql -X -f scripts/migration/oidc-account.sql
psql -X -v account_id="$ID" -v new_issuer="$ISSUER" -v new_subject="$SUB" \
  -v decision=local -f scripts/migration/oidc-account.sql
```

Die Vorschau zeigt lokale ID, aktuellen Namen, altes und geplantes Paar, Sitzungsstand und Entscheidung. Für eine reine Rechteentscheidung dasselbe Paar erneut angeben. `local` bestätigt eine unabhängig vergebene dauerhafte Berechtigung. `provider` übernimmt ausschließlich die aktuelle Rolle bei der nächsten Anmeldung. `none` entfernt den lokalen Anspruch. Eine bestehende Rolle muss zusätzlich in Keycloak entzogen werden. Alte lokale Ausnahmen immer ausdrücklich bestätigen.

```sh
psql -X -v account_id="$ID" -v new_issuer="$ISSUER" -v new_subject="$SUB" \
  -v decision=local -v confirm="$NAME" -v old_issuer="$ALT_ISSUER" \
  -v old_subject="$ALT_SUB" -v expected_version="$VERSION" -f scripts/migration/oidc-account.sql
```

Die Bestätigung prüft den gesperrten Datensatz. Bei veralteten Angaben oder einer bereits vergebenen Zuordnung bricht die Transaktion ab. Für den Rückweg die aufbewahrten alten Werte als neues Ziel einsetzen, den aktuellen Stand erneut anzeigen und bestätigen. Die lokale ID bleibt bestehen. Alte Sitzungen bleiben ungültig. Eine leere Altbindung lässt sich mit zwei leeren Werten und `none` wiederherstellen. Bei einem vollständigen Versionsrückwechsel die gesicherte Datenbank und die bisherige Anwendung gemeinsam zurückspielen. Keine parallelen alten und neuen API-Replikate betreiben.

### Rückweg für eine unvollständige Altzuordnung

War früher genau ein Feld leer, die gesicherten Originalwerte mit der lokalen ID abgleichen. Nur für diesen Rückweg von einem vollständigen Paar bei der Vorschau und der Bestätigung zusätzlich `-v restore_partial=true` und `-v decision=none` verwenden. Den ursprünglich leeren Wert ausdrücklich als `-v new_issuer=''` oder `-v new_subject=''` angeben. Die Bestätigung benötigt wie oben die aktuell gespeicherten Werte, den Namen und die aktuelle Sitzungsnummer. Der Rückweg widerruft bestehende Sitzungen, entfernt lokale und übernommene Adminrechte und protokolliert `partial-binding-restored`. Vor einer erneuten OIDC-Anmeldung muss eine vollständige Zuordnung bestätigt werden.

Vor Freigabe prüfen, dass die folgende Abfrage keine ungeklärten Rechte mehr zeigt. Das Journal ist arbeitsbereichsübergreifend und für die Betriebsprüfung bestimmt.

```sql
SELECT id FROM public."user" WHERE admin_review_required;
SELECT changed_at, user_id, source, result, valid_until FROM public.system_access_journal ORDER BY id DESC;
```

## Laufender Betrieb

- Nur ein signiertes Zugriffstoken des konfigurierten Ausstellers und Clients liefert die Rolle. Sie endet spätestens fünf Minuten nach Ausstellung oder mit dem früheren Tokenablauf. Fehlende Rollen wirken wie ein Entzug. Eine neuere Ablehnung gewinnt auch gegen ältere Anfragen, bei gleichem Ausstellungszeitpunkt hat der Entzug Vorrang. Ein späteres Token kann die Rolle erneut vergeben. Die explizite lokale Berechtigung bleibt bestehen. Uhren von API, Datenbank und Keycloak synchronisieren.
- Die lokale Benutzerverwaltung bearbeitet das lokale Recht. Das Systemjournal protokolliert Vergaben, Entzüge, Erneuerungen mit Ablaufzeit und Sitzungswiderrufe transaktional. Ablauf ohne weitere Anfrage lässt sich an der Gültigkeitsgrenze ablesen.
- Die Weboberfläche und `/api` müssen denselben Ursprung verwenden. HTTPS ist für den Betrieb erforderlich. Die Anmeldung tauscht den browsergebundenen Einmalcode gegen ein Secure-, HttpOnly- und SameSite=Lax-Cookie mit Hostbindung. Die öffentlich sichtbare Anmeldegeneration wählt das Cookie und koordiniert Tabs. Allein erlaubt sie keinen Zugriff. Die API verlangt für Cookie-Anfragen eigene Header und einen gleichursprünglichen Browserkontext. Die Proxy-Konfiguration muss Cookie, Set-Cookie und Fetch-Metadaten durchreichen. Diese Daten nicht protokollieren.
- Die API verschlüsselt die Sitzungskennung im Cookie und den Sitzungsdatensatz in Redis mit AES-256-GCM. Sie leitet dafür getrennte Schlüssel aus `JWT_SECRET` ab. Alle API-Replikate müssen denselben Wert nutzen. Eine Rotation erfordert eine neue Anmeldung. Redis enthält auch kurzlebige Anmeldedaten und muss auf die Anwendung beschränkt sein. Serverdatensätze verfallen nach acht Stunden, auch nach einer Erneuerung. Beim Inaktivitätslimit des Arbeitsbereichs sperrt die Oberfläche den Zugriff und fordert die Löschung der Anwendungssitzung an. Bei fehlender Verbindung gilt serverseitig weiterhin die absolute Ablaufzeit. Die Browserkennung steht nur im Cookie. Beim Upgrade werden alte persönliche Tokens aus beiden Webspeichern entfernt. Bestehende Browser melden sich einmal erneut an. Arbeitsbereichs- und Replay-Tokens bleiben gesonderte Bearer-Zugänge. Die bisherigen expliziten Token-Endpunkte für API-Clients lesen keine Browser-Cookies.
- Abmelden entfernt zuerst die serverseitige Sitzung. Scheitert die Bestätigung beim Anbieter, zeigt die Anwendung beim Rücksprung einen Hinweis. Unter „Mein Konto“ lässt sich eine andere Keycloak-Sitzung beenden. Die Systemadministration kann alle bestehenden Anwendungssitzungen eines Kontos über `DELETE /api/admin/users/{userId}/sessions` widerrufen. Der nächste Zugriff wird abgewiesen. Für eine Sperre auch die Anmeldung beim Anbieter unterbinden.
- Der Abgleich mit Keycloak erfolgt bei Rückkehr zum Tab und bei der Erneuerung. Ausfälle des Anbieters führen zu einem wiederholbaren Fehler. Für die Wiederherstellung müssen Aussteller und Subjekt zum Entwurf passen. Bei geändertem Aussteller Entwürfe vor der Umstellung abschließen.

## Regressionstests

`bash scripts/tests/oidc-account-migration.sh` benötigt die lokalen PostgreSQL-Werkzeuge und eine unprivilegierte Benutzerkennung. Das Skript startet eine eigene Datenbank ohne TCP. Die Jest-Integrationstests verwenden die Testvariablen `KAPPA_QUERY_TEST_DATABASE_URL`, `BULLMQ_TEST_REDIS_HOST` und `BULLMQ_TEST_REDIS_PORT` der CI. Ausschließlich isolierte Testdienste verwenden. Die Cypress-Prüfungen decken den Anmelderücksprung, den Tab-Abgleich, die Kontoverwaltung und Replay ab.
