<p align="center">
  <img src="apps/frontend/src/assets/icons/kodierbox.svg" alt="Kodierbox-Logo" width="144" height="144">
</p>

![GitHub Release (latest SemVer)](https://img.shields.io/github/v/release/iqb-berlin/coding-box)
[![pipeline status](https://scm.cms.hu-berlin.de/iqb/studio-lite/badges/main/pipeline.svg)](https://scm.cms.hu-berlin.de/iqb/studio-lite/-/commits/main)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

# Kodierbox

Mit dieser Web-Anwendung werden Testergebnisse aus einem [Verona](https://verona-interfaces.github.io)-kompatiblen
Testsystem kodiert.
Die Dokumentation dazu finden Sie [hier](https://iqb-berlin.github.io/tba-info/).

Die [Übersicht der IQB-Schnittstellen](docs/architecture/iqb-plugin-interfaces.md) beschreibt die unterstützten Schemer-Versionen, die Variablenformate und die Prüfung von VOCS-Dateien.

## Player im Replay

Beim Start liest die Kodierbox die Schnittstellenversion aus der Ready-Nachricht des Players. Sie akzeptiert sowohl serialisierte JSON-Metadaten als auch das Metadatenobjekt bisheriger aspect-Player.

| Player-Schnittstelle | Start im Replay | Druckansicht |
| --- | --- | --- |
| Verona 1 | `vo.ToPlayer.DataTransfer` | gleicher Befehl ohne Druckparameter |
| Verona 2–6 | `vopStartCommand` mit `buttons` und Fortschritt `none` | `concat-scroll`, `on` |
| IQB plugin-player 7.0 | `vopStartCommand` mit `BUTTONS` und Fortschritt `NONE` | `CONCAT_SCROLL`, `ON` |

Die Kodierbox übersetzt die Protokollwerte beim Nachrichtenaustausch mit dem Player. Für bereits gespeicherte Antworten ist dafür keine Datenmigration erforderlich. [Spezifikation für plugin-player 7.0](https://github.com/iqb-specifications/plugin-player/blob/7.0/playerapi.yaml)

## Entwicklung

### Workflow

Dieses Repository folgt dem Git-Flow-Branching-Modell:

- **development**
  - Die gesamte aktive Entwicklung findet auf diesem Branch statt.

- **main**
  - Repräsentiert den Stand des aktuellsten Releases.

- **Release-Tags**
  - Werden auf dem `main`-Branch erstellt, um veröffentlichte Versionen zu markieren.

- **Feature-Branches**
  - Werden vom `development`-Branch erstellt, um neue Funktionen oder Verbesserungen zu implementieren.
  - Werden nach Fertigstellung und Review wieder in `development` gemerged.

- **Hotfix-Branches**
  - Werden vom `main`-Branch erstellt, um kritische Produktionsprobleme zu beheben.
  - Werden nach der Verifizierung sowohl in `main` als auch in `development` gemerged, um Konsistenz zu gewährleisten.

### Voraussetzungen

Stellen Sie sicher, dass die folgenden Tools auf Ihrem System installiert sind:

* Node.js 24.22.1 (`nvm use`, siehe `.nvmrc`)
* npm 11.19.1
* Docker
* Docker Compose
* Make

---

### Projekteinrichtung

1. Kopieren Sie die Vorlage der Entwicklungsumgebungsdatei und benennen Sie sie um:

   ```
   cp .env.dev.template .env.dev
   ```

2. Kopieren Sie die Vorlage der Keycloak-Realm-Konfiguration:

   ```
   cp config/keycloak/realm/coding-box-realm.config.template config/keycloak/realm/coding-box-realm.config
   ```

3. Ersetzen Sie den Shell-Befehl für den Timestamp durch einen numerischen Wert:

   Öffnen Sie die Datei `config/keycloak/realm/coding-box-realm.config` und ersetzen Sie
   `CODING_BOX_ADMIN_CREATED_TIMESTAMP=date --utc +"%s%3N"`
   durch einen aktuellen Timestamp in Millisekunden, z.B.:
   `CODING_BOX_ADMIN_CREATED_TIMESTAMP=1775907461877`

4. Installieren Sie die Abhängigkeiten:

   ```
   npm install
   ```

5. **Standard-Anmeldedaten für die Entwicklung**

   Nach dem Start der Umgebung sind folgende Standard-Anmeldedaten verfügbar:

   - **Keycloak Admin Console** (http://localhost:8080/admin):
     - Benutzername: `admin`
     - Passwort: `change_me`

   - **Kodierbox Realm** (http://localhost:8080/realms/coding-box):
     - Benutzername: `coding-box-admin`
     - Passwort: `change_me`

   **Wichtig:** Ändern Sie diese Passwörter nach dem ersten Login aus Sicherheitsgründen.

---

## Entwicklungsprozess

### Lokale Entwicklung
1. **Starten der Entwicklungsumgebung**
   Führen Sie folgenden Befehl aus, um die Entwicklungsumgebung zu starten:
   ```bash
   npm run start-app
   ```
   Standardmäßig ist die Anwendung unter `http://localhost:4200/` verfügbar. Änderungen im Quellcode lösen ein automatisches Neuladen der Anwendung aus.

2. **Starten des Backends (Optional)**
   Um das Backend auszuführen, verwenden Sie:
   ```bash
   npm run start-backend
   ```

---

### Ausführen des Projekts

Es stehen zwei Entwicklungsoptionen zur Verfügung:

#### **Option 1: Docker (Empfohlen)**

Alle Docker-Images bauen (Datenbank, Backend, Frontend):

```
make dev-build
```

Alle Docker-Container starten:

```
make dev-up
```

#### **Option 2: Docker (Nur Datenbank) + npm (Frontend/Backend)**

Das Docker-Image für die Datenbank bauen:

```
make dev-db-build
```

Den Docker-Container für die Datenbank starten:

```
make dev-db-up
```

Das Frontend lokal starten:

```
npm run start-frontend
```

Das Backend lokal starten:

```
npm run start-backend
```

---

### Zugriff auf die Anwendung

* Frontend: [http://localhost:4200](http://localhost:4200)
* Backend Swagger UI: [http://localhost:3333/api/docs](http://localhost:3333/api/docs)
* [API-Umstellung für Testcenter-Import und Hintergrundjobs](docs/backend-api-validation.md#workspace-client-migration)

---

### Stoppen des Projekts

Stoppen und Entfernen aller laufenden Container:

```
make dev-down
```

Löschen aller Projektdaten (Volumes):

```
make dev-volumes-clean
```

### Zusätzliche Befehle

* Das Verzeichnis `scripts/make` enthält zusätzliche Makefile-Befehle.
* Die Datei `package.json` enthält weitere npm-Skripte.


## Installation (Produktivumgebung)

Neuinstallationen verwenden PostgreSQL 17. Bestehende Installationen auf PostgreSQL 14
können Sie im eigenen Wartungsfenster umstellen. [Kurzanleitung zum Wechsel auf PostgreSQL 17](docs/postgresql-17-migration.md)

Um das Kodiersystem zu verwenden, muss es auf einem Server installiert sein.
Die technische Basis hierfür ist [Docker](https://www.docker.com/).
Die Installation, Aktualisierung und Bedienung des Servers kann durch die Ansteuerung sogenannter Make-Targets erfolgen,
die die dazu notwendigen Docker-Befehle kapseln.
Dies setzt das Programm `Make` voraus, das zuvor ebenfalls installiert sein sollte.
Sie können aber auch alle Befehle für Docker manuell aufrufen.

### Account
Sie benötigen auf dem Server einen Account mit dem Recht, Docker auszuführen.

### Automatische Installation
Laden Sie bitte die Skript-Datei `install.sh` in der gewünschten Version herunter
(zu finden beim jeweiligen Release bzw. im Projektverzeichnis `scripts/`) und
starten Sie sie mit dem Befehl `bash install.sh` auf der Kommandozeile.
Folgen Sie danach den Anweisungen des Skripts.

Zu Beginn der Installation wird u.a. geprüft, ob bereits IQB-Infrastruktur auf dem Server installiert wurde.
Falls dies noch nicht geschehen sein sollte empfehlen wir diese zu installieren. Sie enthält den Edge-Router
[Traefik](https://traefik.io/), der alle Anfragen an Anwendung entgegennimmt und an die passenden Stellen weiterleitet,
und die Monitoring-Dienste [Prometheus](https://prometheus.io/) und [Grafana](https://grafana.com/) zur Überwachung der
Anwendung.
Kodierbox wurde für die Verwendung dieser Infrastruktur vorkonfiguriert. Die Install- und Update-Skripte führen alle
notwendigen Konfigurationsschritte automatisch durch.
Kodierbox kann aber auch ohne die IQB-Infrastruktur verwendet werden. Es müssen dann weitere Konfigurationsschritte,
die das Routing oder die Freigabe von Ports betreffen manuell in den Docker-Compose-Dateien und der Konfigurationsdatei
`default.conf.template` des Nginx-Servers, die Sie im Installationsverzeichnis unter dem Pfad `config/frontend` finden,
vorgenommen werden.

Die IQB-Infrastruktur sorgt auch dafür das eingehende HTTP-Anfragen automatisch auf HTTPS umgeleitet werden.
Falls Sie eine Zertifikats- und Schlüsseldatei besitzen,
legen Sie in diese bitte im Installationsverzeichnis der IQB-Infrastruktur unter `secrets/traefik` ab.
Benennen Sie dann den Schlüssel in `privkey.pem` und das Zertifikat in `certificate.pem` um.
Sollten Sie kein Zertifikat besitzen, kann mithilfe der Install- und Update-Skripte ein selbst-signiertes Zertifikat
erzeugt werden.
Sollte ein Zertifikat ungültig (geworden) sein, stellt Traefik automatisch ein neues selbst-signierte Zertifikat bereit.
Bitte beachten Sie hierbei, dass selbst-signierte Zertifikate nur eine Notlösung sind und höchstwahrscheinlich zu einer
**Sicherheitswarnung** in Ihrem Browser führen werden.

### Automatische Updates

**Vor dem Wechsel auf 2.0.0** die bestehende Installation sichern und die
[OIDC-Einstellungen in `.env.coding-box` manuell ergänzen](docs/auth-upgrade-and-restore.md).
Das gilt auch für die Vorlage aus 1.17.4. Der Updater prüft die Angaben und
ersetzt bei Bedarf einen unsicheren Workspace-Signaturschlüssel.

Um weiterentwickelte Software-Versionen von Kodierbox oder der IQB-Infrastruktur zu installieren,
ein abgelaufenes selbst-signiertes TLS-Zertifikat zu erneuern
oder die Login-Daten für die Infrastruktur zu ändern,
rufen Sie bitte das Update-Skript aus dem Installationsverzeichnis mit `make coding-box-update` auf.

Bei einem Anwendungsupdate vergleicht das Skript die aktive Nginx-Konfiguration
`config/frontend/default.conf.template` mit der veröffentlichten HTTP-Vorlage der installierten Version.
Stimmen die Dateien bytegenau überein, übernimmt es die neue Vorlage und sichert die bisherige Datei als
`default.conf.template.old`. Eigene Anpassungen, HTTPS-Konfigurationen und symbolische Links bleiben erhalten.
Falls das Skript zum Vergleich auffordert, prüfen Sie die neue HTTP-Vorlage und übernehmen Sie gewünschte
Änderungen wie die Komprimierung und die Cache-Regeln für statische Dateien in Ihre Konfiguration.

### Starten und Stoppen der Anwendung mit  `make`
Zur Steuerung der Anwendungslandschaft existieren eine Reihe von Make-Targets,
die das Arbeiten mit Docker auf dem Server angenehmer machen.
Sie befinden sich im Verzeichnis `scripts` in Dateien mit dem Typ 'mk' und
werden in Datei `Makefile` des Anwendungsverzeichnisses gebündelt.
Die Ansteuerung eines Make-Targets erfolgt im Installationsverzeichnis der Anwendung mit `make <cmd>`,
wobei jedes 'cmd' bzgl. der IQB-Infrastruktur mit dem Präfix 'traefik-' beginnt und
alle 'cmd' bzgl. der Koiderbox-Anwendung mit 'coding-box-' anfangen.

Um die Kodierbox-Webanwendung hochzufahren, starten Sie zunächst die IQB-Infrastruktur,
falls dies noch nicht geschehen sein sollte, mit
```
make traefik-up
```
und geben Sie danach folgenden Befehl zum Hochfahren der Webanwendung ein:
```
make coding-box-up
```

## Authentication

### Keycloak Auth Flow (OIDC + PKCE)

Die Anwendung nutzt **Keycloak** als Identity Provider mit dem **OAuth2 Authorization Code Flow** und **PKCE**:

1. **Login starten** (`GET /api/auth/login`): Backend erzeugt `state` und PKCE (`code_verifier`, `code_challenge`) und leitet zum Keycloak‑Login weiter.
2. **Benutzer‑Login**: Nutzer meldet sich bei Keycloak an (Passwort, SSO, etc.).
3. **Callback** (`GET /api/auth/callback`): Keycloak liefert `code` und `state` zurück.
4. **Token‑Exchange**: Backend tauscht `code` gegen Tokens am Keycloak‑Token‑Endpoint, mit PKCE `code_verifier` (ohne Client‑Secret).
5. **Userinfo**: Backend ruft User‑Profil via `userinfo`‑Endpoint ab.
6. **User‑Persistenz**: Nutzer wird in der lokalen DB gespeichert (Identität über `sub`).
7. **Token‑Weitergabe**: Backend leitet den Nutzer zur Frontend‑URL zurück und hängt `token`, `id_token`, `refresh_token` als Query‑Params an.
8. **Frontend‑Session**: Frontend speichert Tokens in `localStorage` und lädt `auth-data` (Arbeitsbereiche).

Details:
- `state` enthält optional die Ziel‑URL (`redirect_uri`) und wird serverseitig geprüft.
- PKCE‑Verifier wird serverseitig kurzzeitig gespeichert (TTL 5 Minuten).
- API‑Requests senden den Access‑Token als `Authorization: Bearer <token>`.
- Logout nutzt `POST /api/auth/logout` und invalidiert die SSO‑Session bei Keycloak.

---

## Additional Information
Nachdem die Prozesse dieser Befehle beendet sind, ist der Edge-Router und das Monitoring aktiv, die Kodierbox
Datenbank eingerichtet, die Kodierbox API und Web-Site ansprechbar.
Ein Zugriff auf den Server über einen Browser sollte dann sofort möglich sein.

Falls Sie die aktuellen Log-Informationen der Anwendungslandschaft einsehen möchten,
führen Sie folgenden Befehl aus:
````
make coding-box-logs
````

Und wenn Sie die Webanwendung vollständig herunterzufahren und alle alten Docker Container der Anwendung löschen möchten,
verwenden Sie bitte*:

````
make coding-box-down
````
_(*) die IQB-Infrastruktur-Container brauchen in der Regel nicht gestoppt zu werden und können auch für weitere
Anwendungen außer dem Kodierbox verwendet werden._

Nun haben Sie die drei wichtigsten Befehle der Anwendungssteuerung kennengelernt.
Alle weiteren Befehle, mit kurzen Erläuterungen finden Sie in den im `Makefile` inkludierten 'MK'-Dateien.

## Erste Schritte
Nach der Installation ist kein User-Account angelegt. Sie bekommen beim Aufruf der Webanwendung die Aufforderung,
einen solchen Account anzulegen.
Bitte notieren Sie sich die Daten, da dieser Account über besondere Rechte verfügt.
Bitte nehmen Sie folgende globale Einstellungen vor:

1. Anlegen von Nutzern: Jede Person, die mit dem System Aufgaben entwickeln soll, benötigt einen Account.
2. Anlegen von Gruppen für Arbeitsbereiche und Zuweisen von Zugriffsrechten hierfür
3. Hochladen von Verona-Modulen - zumindest ein Editor- und ein Playermodul
4. Ändern von Texten: Startseite und Impressum/Datenschutz.
   Sie sind dazu verpflichtet, wenn Ihr Server öffentlich erreichbar ist.

Gehen Sie dann zur Startseite zurück (Klick auf das Logo links oben) und
rufen Sie die Admin-Funktion einer Arbeitsbereichsgruppe auf (Zahnrad-Symbol neben dem Gruppennamen).

5. Fügen Sie einen Arbeitsbereich hinzu.
6. Weisen Sie vorhandenen Nutzern Zugriffsrechte dafür zu.

Jetzt (zurück zur Startseite) ist man in der Lage, einen Arbeitsbereich aufzurufen und Aufgaben zu definieren.

### GeoGebra-Paket für Ressourcen hochladen

Für GeoGebra-Aufgaben benötigt die Kodierbox kein Desktop-Installationspaket,
sondern das **GeoGebra Math Apps Bundle** für selbst gehostete Web-Einbettungen.
GeoGebra dokumentiert dieses Paket unter
[GeoGebra Apps Embedding](https://geogebra.github.io/docs/reference/en/GeoGebra_Apps_Embedding/)
als "GeoGebra Math Apps Bundle"; der Standard-Download liegt unter
<https://download.geogebra.org/package/geogebra-math-apps-bundle>. Falls
GeoGebra diese Adresse ändert, kann der Backend-Download per
`GEOGEBRA_BUNDLE_DOWNLOAD_URL` überschrieben werden.

Das heruntergeladene ZIP enthält üblicherweise den benötigten Ordner
`GeoGebra/` mit Dateien wie `GeoGebra/deployggb.js` und
`GeoGebra/HTML5/5.0/...`. Kodierbox akzeptiert auch ZIPs, in denen dieser
Bundle-Ordner unter einem zusätzlichen obersten Ordner liegt, und normalisiert
die Dateien serverseitig wieder auf `GeoGebra/...`. Damit Kodierbox das Paket
als Ressourcen-Paket akzeptiert, muss die Datei die Endung `.itcr.zip` haben.
Für die vorhandenen GeoGebra-Pfade wird der Dateiname `Geogebra.itcr.zip`
empfohlen:

```bash
curl -L -o geogebra-math-apps-bundle.zip \
  https://download.geogebra.org/package/geogebra-math-apps-bundle
cp geogebra-math-apps-bundle.zip Geogebra.itcr.zip
unzip -l Geogebra.itcr.zip | head
```

Falls das Paket vorher entpackt und neu gepackt wird, sollte der Ordner
`GeoGebra/` im ZIP ganz oben liegen. Das ist weiterhin die klarste Struktur,
auch wenn Kodierbox zusätzlich verschachtelte Bundle-Ordner erkennt:

```bash
zip -r Geogebra.itcr.zip GeoGebra
```

Das Paket wird in der Kodierbox im Arbeitsbereich über **Testdateien** →
**Pakete** → **Paket(e) hochladen** hochgeladen. Serverseitig wird es nach
`./packages/Geogebra` entpackt und anschließend über `/api/packages/...`
ausgeliefert. Die Anwendung enthält zusätzlich eine Kompatibilitätsroute für
historische GeoGebra-Pfade unter `/api/packages/GeoGebra/...`.

Bitte beachten Sie die GeoGebra-Lizenzbedingungen unter
<https://www.geogebra.org/license>; insbesondere ist die freie Nutzung auf
nicht-kommerzielle Zwecke beschränkt.

### HTTPS-Verbindungen zum Testcenter

Die Kodierbox prüft Zertifikate und Hostnamen aller Testcenter-Verbindungen.
Für individuelle HTTPS-Adressen mit privater Zertifizierungsstelle muss deren
CA vor dem Upgrade im Backend hinterlegt werden. Die
[Testcenter-TLS-Anleitung](docs/testcenter-tls-de.md) beschreibt die optionale
Docker-Konfiguration, den Neustart und die Prüfung der Verbindung.

## Update/Anpassen
Achtung: Sorgen Sie vor einem Update stets für ein Backup (z. B. Snapshot-Funktion des Servers).
Sie sollten das Zurückspielen eines Backups (sog. Restore) zumindest einmal erprobt haben,
um auf diese Situation vorbereitet zu sein.

Die Steuerung der Installation erfolgt vor allem durch die Einstellungen der Datei `.env.coding-box`.
Hier finden Sie z.B. den Servernamen oder die Ports, mit denen das Frontend arbeitet.

Für die Festlegung, welche Version installiert werden soll, ist in dieser Datei der Eintrag `TAG` verantwortlich.
Bei der Erstinstallation ist hier `latest` eingetragen.
Das bedeutet, dass die jeweils letzte stabile Version installiert wird.
Man kann aber auch manuell eine andere Version eintragen.
Darüber ist es möglich, eine Vorversion im Entwicklungsstadium (sog. Pre-release) festzulegen.
Die Liste aller Releases finden Sie [hier](https://github.com/iqb-berlin/coding-box/releases).

Für das Update ist dann erneut `make coding-box-up` aufzurufen.
Die vorhandenen Docker-Container werden gestoppt,
neue Docker-Images eingespielt und dann wieder gestartet.
Dieser Prozess sollte nicht länger als eine Minute dauern.
Da die Daten nicht Teil der Container sind,
sondern dauerhaft auf dem Server in speziellen Verzeichnissen gespeichert sind (z.B. die Datenbank),
wird hierdurch nur die Programmierung ausgetauscht.
Die Arbeit kann unmittelbar fortgesetzt werden.

**Achtung:** Sollten bei einem Update Änderungen an der Datenbankstruktur nötig sein,
erfolgt dies automatisch.
Allerdings trifft dies nur zu, wenn Sie zu einer neueren Version wechseln.
Wenn Sie eine ältere Programmierung als die aktuell installierte abrufen,
kann die alte Datenbankstruktur eventuell nicht mehr hergestellt werden.
