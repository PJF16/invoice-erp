# Lagerverwaltung (invoice-erp)

Modernes Lagerverwaltungs- und Rechnungsprogramm für ein österreichisches Unternehmen: Mehrbenutzer-Login, mehrere Lager, Lieferanten-Erfassung, vollständige Bewegungshistorie, Lieferscheine, Angebote, Rechnungserstellung mit korrekter USt (inkl. Reverse Charge) und automatische wiederkehrende Rechnungen. Dazu eine iOS-App mit Barcode-Scanner und Paketmodus ([ios/](ios/README.md)).

## Funktionen

- **Bestand**: Alle Artikel mit Menge, filterbar nach Lager, mit Verteilung über alle Lager und Volltextsuche
- **Ein-/Ausbuchen** direkt aus der Bestandsliste (Ausbuchen unter 0 wird abgelehnt)
- **Artikel**: Bezeichnung, SKU, Barcode (vorbereitet für den Scanner der iOS-App), Beschreibung
- **Lager**: beliebig viele Standorte
- **Historie**: jede Bewegung mit Zeitpunkt, Typ (Eingang/Ausgang/Korrektur), Menge, Lager und Benutzer
- **Benutzer**: Admin kann Mitarbeiter-Konten anlegen (Rollen: Admin / Mitarbeiter)
- **REST-API** unter `/api/…` — dieselben Endpunkte nutzt die iOS-App (inkl. `GET /api/items/by-barcode/{code}`)
- **Lieferscheine** mit eigenem Nummernkreis und PDF; beim Erstellen werden alle Positionen atomar aus dem jeweiligen Lager ausgebucht, dauerhaft mit dem Lieferschein verknüpft und können ohne erneute Lagerbuchung in eine Rechnung übernommen werden
- **Paketmodus in der iOS-App**: Kunde und Lager wählen, mehrere Artikel nacheinander scannen, Mengen korrigieren und daraus direkt einen Lieferschein samt Lagerausbuchungen erstellen

### Rechnungen

- **Angebote** mit eigenem Nummernkreis und PDF: Entwurf → offen → angenommen/abgelehnt; angenommene Angebote lassen sich ohne Doppelerfassung in einen verknüpften Rechnungsentwurf umwandeln
- **Rechnungserstellung** mit Positionen aus Softwareartikeln, Hardware (bucht beim Finalisieren automatisch aus dem Lager aus) und Freitext
- **USt pro Position** (20/13/10/0%) und **Steuerbehandlung pro Rechnung**: Standard, Reverse Charge (EU-B2B, z.B. deutsches Unternehmen), innergemeinschaftliche Lieferung, Ausfuhr — jeweils mit gesetzlichem Hinweis auf dem PDF
- **Fortlaufende Rechnungsnummern** pro Jahr, Präfix in den Einstellungen konfigurierbar (z.B. `RE-2026-001`)
- **Workflow**: Entwurf → Finalisieren (Nummer + Ausbuchung) → per E-Mail senden (PDF-Anhang) → bezahlt / storniert
- **Stornorechnungen**: Stornieren erzeugt einen eigenen Beleg mit eigener Nummer und negierten Beträgen (buchhalterisch korrekt), bucht Hardware zurück und verknüpft beide Belege
- **Dashboard** (Startseite): Monatsumsatz, offene Posten, Überfälliges, Umsatz der letzten 6 Monate, Top-Kunden, letzte Rechnungen
- **Mahnwesen**: Überfällige Rechnungen mit Mahnstufen; Zahlungserinnerungen manuell per Klick oder automatisch (Einstellungen: erste Erinnerung nach X Tagen, Wiederholung im selben Abstand, Maximalanzahl; Vorlagen mit Platzhaltern)
- **Export**: Rechnungen und Gutschriften gefiltert nach Zeitraum, Status und Kunde als ZIP herunterladen; zusätzlich **geplante Exporte**, die zu einem festen Zeitpunkt automatisch erzeugt und per E-Mail versendet werden (z.B. „alle Rechnungen des Vormonats" monatlich am 1. an die Steuerberatung)
- **Wiederkehrende Rechnungen** (monatlich/quartalsweise/jährlich): werden vom eingebauten Scheduler automatisch erzeugt und versendet; **Softwareartikel-Preise werden bei jeder Erzeugung neu gelesen** — Preisänderungen wirken automatisch auf alle künftigen Rechnungen
- **Kundenverwaltung** mit UID, Standard-Steuerbehandlung und optionalem kundenspezifischem Zahlungsziel; Kundenauswahlfelder sind nach Name und Kundennummer durchsuchbar
- **Einstellungen**: Firmendaten, UID, Bankverbindung (erscheint auf dem PDF), Zahlungsziel, E-Mail-Vorlagen
- **Automatische Backups**: komprimierte PostgreSQL-Dumps täglich, wöchentlich oder monatlich auf eine SMB2/3-Freigabe oder in einen lokalen, persistenten Ordner; SMB-Zugangsdaten werden verschlüsselt gespeichert

### E-Mail-Versand (SMTP)

Admins können SMTP-Server, Port, Verschlüsselung, Zugangsdaten und Absender direkt unter **Einstellungen → SMTP-Einstellungen** hinterlegen und dort Verbindung sowie Anmeldung testen. Das Passwort wird verschlüsselt gespeichert; `SMTP_ENCRYPTION_KEY` oder ersatzweise `AUTH_SECRET` dient als Schlüssel.

Alternativ bleibt die Konfiguration über `.env` möglich:

```bash
SMTP_HOST="smtp.example.com"
SMTP_PORT="587"
SMTP_USER="rechnung@firma.at"
SMTP_PASS="…"
SMTP_FROM="Firma GmbH <rechnung@firma.at>"
```

Gespeicherte Backend-Einstellungen haben Vorrang vor den SMTP-Umgebungsvariablen. Ein Schlüsselwechsel macht eine erneute Eingabe des SMTP-Passworts erforderlich.

Der Scheduler prüft stündlich auf fällige wiederkehrende Rechnungen, Mahnungen, Exporte und Backups (deaktivierbar mit `DISABLE_RECURRING_SCHEDULER=1`). Ohne SMTP-Konfiguration werden Rechnungen trotzdem erzeugt, nur nicht versendet.

### Backups

Admins konfigurieren Ziel, Intervall und nächsten Lauf unter **Einstellungen → Automatische Backups**. Ein Backup kann dort auch sofort gestartet werden. Das Docker-Image enthält `pg_dump` und `smbclient`; für lokale Entwicklung müssen diese Programme auf dem Host installiert sein.

Für lokale Backups ist `/backups` als Docker-Volume eingebunden. SMB-Passwörter werden mit `BACKUP_ENCRYPTION_KEY` verschlüsselt; ist er leer, dient `AUTH_SECRET` als Schlüssel. Ein Schlüsselwechsel macht eine erneute Eingabe des SMB-Passworts erforderlich.

Die erzeugten Dateien verwenden das PostgreSQL-Custom-Format. Wiederherstellung in eine leere Datenbank:

```bash
pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" invoice-erp_2026-07-24T12-00-00-000Z.dump
```

## Entwicklung

Voraussetzungen: Node.js ≥ 20, Docker.

```bash
cp .env.example .env        # AUTH_SECRET eintragen: openssl rand -base64 32
npm install                 # generiert auch den Prisma-Client
docker compose up -d db     # Postgres (Host-Port 5433)
npm run db:migrate          # Migrationen anwenden
npm run db:seed             # Admin-User + Hauptlager anlegen
npm run dev
```

Danach auf <http://localhost:3000> mit `admin@example.com` / `admin1234` anmelden (**Passwort nach dem ersten Login ändern** bzw. per `SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD` in `.env` setzen, bevor geseedet wird).

CI führt die Integrationstests gegen eine eigene PostgreSQL-17-Datenbank aus. Lokal lässt sich dieselbe Suite mit `npm run test:integration` ausführen. Dazu `TEST_DATABASE_URL` auf eine migrierte Testdatenbank mit dem Namenssuffix `_test` setzen.

## Produktion (Docker auf eigenem Server)

```bash
cp .env.example .env        # sichere Werte setzen: POSTGRES_PASSWORD, AUTH_SECRET
docker compose up -d --build
```

Der App-Container führt beim Start automatisch `prisma migrate deploy` aus und lauscht auf Port 3000. Für den ersten Admin-User einmalig seeden:

```bash
docker compose exec app npx prisma db seed 2>/dev/null || true
```

Falls das Image kein Seed-Tooling enthält, alternativ lokal mit `DATABASE_URL` auf den Server zeigen und `npm run db:seed` ausführen. Davor ggf. `SEED_ADMIN_EMAIL` und `SEED_ADMIN_PASSWORD` setzen.

> **Hinweis:** Für den Betrieb über das Internet einen Reverse-Proxy mit HTTPS davorschalten (z.B. Caddy oder Traefik).

Für das Kundenportal in Produktion die öffentliche HTTPS-Adresse in `PORTAL_BASE_URL` oder `AUTH_URL` hinterlegen. Magic Links und Portal-Weiterleitungen verwenden diese Adresse. Ohne Konfiguration nutzt der Entwicklungsserver `http://localhost:3000`.

Geplante Exporte holen fällige Zeiträume nach einem Ausfall chronologisch nach. Ein manueller Versand vor dem Plantermin lässt diesen Termin bestehen. Erscheint „Versand prüfen“, lässt sich im Mail-Monitoring klären, ob der Mailserver die Nachricht bereits angenommen hat.

## API-Überblick

Die HTML-Übersicht ist nach dem Login unter **`/api-docs`** erreichbar. Die vollständige
OpenAPI-3.1-Spezifikation steht unter **`GET /api/openapi`**, ein ausführlicher
Integrationsleitfaden unter **`/docs/API.md`**.

Für externe Integrationen kann unter **API & Integrationen** ein persönlicher Schlüssel
erzeugt werden. Er wird als Bearer-Token mitgesendet und übernimmt Rolle und Modulrechte des Benutzers:

```http
Authorization: Bearer ierp_...
```

| Endpunkt | Methoden | Beschreibung |
| --- | --- | --- |
| `/api/items` | GET, POST | Artikel suchen/anlegen |
| `/api/items/{id}` | GET, PATCH, DELETE | Artikel lesen/ändern/löschen |
| `/api/items/by-barcode/{code}` | GET | Artikel per Barcode (für Scanner) |
| `/api/warehouses` | GET, POST | Lager |
| `/api/warehouses/{id}` | PATCH, DELETE | Lager ändern/löschen |
| `/api/stock` | GET | Bestand, Filter: `?warehouseId=`, `?q=` |
| `/api/suppliers` | GET | Alle bisher verwendeten Lieferanten |
| `/api/movements` | GET, POST | Historie / Buchung (`type`: `IN`, `OUT`, `ADJUST`) |
| `/api/delivery-notes` | GET, POST | Lieferscheine suchen bzw. mit atomaren Lagerausbuchungen erstellen |
| `/api/delivery-notes/{id}` | GET | Lieferschein mit Positionen und Buchungsverweisen abrufen |
| `/api/delivery-notes/{id}/pdf` | GET | Lieferschein-PDF abrufen |
| `/api/users` | GET, POST | Benutzer (nur Admin) |
| `/api/customers`, `/api/customers/{id}` | GET, POST, PATCH, DELETE | Kunden |
| `/api/software-items`, `/api/software-items/{id}` | GET, POST, PATCH, DELETE | Softwareartikel |
| `/api/offers`, `/api/offers/{id}` | GET, POST, PATCH, DELETE | Angebote (Bearbeiten/Löschen nur Entwurf) |
| `/api/offers/{id}/finalize` | POST | Angebotsnummer vergeben und Kundendaten einfrieren |
| `/api/offers/{id}/status` | POST | Angebot offen/angenommen/abgelehnt setzen |
| `/api/offers/{id}/convert` | POST | Angenommenes Angebot in Rechnungsentwurf umwandeln |
| `/api/offers/{id}/pdf` | GET | Angebots-PDF abrufen |
| `/api/invoices` | GET, POST | Rechnungen (POST erzeugt Entwurf) |
| `/api/invoices/{id}` | GET, PATCH, DELETE | Rechnung (Bearbeiten/Löschen nur Entwurf) |
| `/api/invoices/{id}/finalize` | POST | Nummer vergeben + Hardware ausbuchen |
| `/api/invoices/{id}/send` | POST | Per E-Mail versenden (PDF-Anhang) |
| `/api/invoices/{id}/pdf` | GET | PDF abrufen |
| `/api/invoices/{id}/status` | POST | Bezahlt/Offen; `CANCELED` erzeugt eine Stornorechnung |
| `/api/payments` | POST | Teil- oder Vollzahlung per Rechnungsnummer erfassen |
| `/api/invoices/{id}/payments` | GET, POST | Zahlungen einer Rechnung abrufen oder erfassen |
| `/api/open-banking/settings` | PUT, DELETE | Zugang und Importbeginn verwalten (nur Admin) |
| `/api/open-banking/accounts` | GET | Verbundene Bankkonten auflisten |
| `/api/open-banking/import` | POST | Gebuchte EUR-Umsätze eines Kontos importieren |
| `/api/bank-transactions` | GET | Kontoübersicht mit Filtern und Summen |
| `/api/bank-exclusions` | GET, POST, DELETE | Ausschlussregeln verwalten (nur Admin) |
| `/api/bank-reconciliation` | GET | Zahlungseingänge und Zuordnungsvorschläge abrufen |
| `/api/bank-reconciliation/{id}` | POST | Umsatz zuordnen, ignorieren oder erneut prüfen |
| `/api/invoices/{id}/remind` | POST | Zahlungserinnerung senden |
| `/api/recurring-invoices`, `…/{id}` | GET, POST, PATCH, DELETE | Wiederkehrende Rechnungen |
| `/api/recurring-invoices/{id}/run` | POST | Sofort eine Rechnung erzeugen |
| `/api/settings` | GET, PUT | Firmeneinstellungen (PUT nur Admin) |
| `/api/backup-settings` | GET, PUT | Backup-Ziel und Zeitplan (nur Admin) |
| `/api/backups/run` | POST | Datenbank-Backup sofort ausführen (nur Admin) |
| `/api/export` | POST | Belege gefiltert als ZIP herunterladen |
| `/api/export-schedules`, `…/{id}` | GET, POST, PATCH, DELETE | Geplante Exporte |
| `/api/export-schedules/{id}/run` | POST | Sofort ausführen und versenden |

Alle fachlichen Endpunkte erfordern eine angemeldete Session oder einen gültigen API-Schlüssel.
`GET /api/openapi` ist absichtlich öffentlich, damit API-Werkzeuge die Spezifikation laden können.

## open-banking.io einrichten

1. Geschäftskonten bei open-banking.io verbinden und unter [Developers](https://open-banking.io/en/developers) die JSON-Datei mit dem privaten Schlüssel exportieren.
2. Als Administrator unter **Einstellungen → Open Banking** die Datei auswählen. Falls der API-Schlüssel fehlt, diesen separat eintragen. **Zugang prüfen und speichern** ruft die Konten ab und speichert die Zugangsdaten bei Erfolg verschlüsselt. Alle Benutzer und API-Schlüssel mit Rechnungsrechten können die Kontoliste und importierte Ein- und Ausgänge sehen.
3. Unter **Importbeginn je Konto** für jedes EUR-Konto bei Bedarf den frühesten Buchungstag eintragen und speichern. Der 01.10.2026 schließt den 1. Oktober ein. Ein leeres Feld hebt die Grenze auf. Änderungen betreffen nur neue Importe.
4. Der tägliche Abgleich startet automatisch. Unter **Bankabgleich** sind der letzte Lauf, Fehler und offene Vorschläge sichtbar. Mit **Konten laden** lassen sich zusätzliche Zeiträume manuell aus dem bei open-banking.io verfügbaren Kontoauszug einlesen.

Das ERP verschlüsselt die Zugangsdaten mit einem aus `OPEN_BANKING_ENCRYPTION_KEY` oder ersatzweise `AUTH_SECRET` abgeleiteten Schlüssel. Diesen Wert bei Sicherung und Wiederherstellung beibehalten. Nach einem Schlüsselwechsel die Zugangsdaten neu hinterlegen. Die Migration für die Bankeinstellungen läuft beim Docker-Start automatisch. Bei manueller Bereitstellung `npx prisma migrate deploy` und `npx prisma generate` ausführen.

Optional bleibt `OPEN_BANKING_CREDENTIALS` als serverseitiger Dateipfad oder einzeiliges JSON verfügbar. Die Web-Konfiguration hat Vorrang. Beim Entfernen der gespeicherten Zugangsdaten wird eine bestehende Serverkonfiguration wieder aktiv. Die Starttermine bleiben erhalten.

Der Import speichert gebuchte EUR-Ein- und -Ausgänge. Wiederholte Abrufe desselben Kontos erkennen bereits importierte Umsatz-IDs. ELBA-Dateien verwenden andere Kennungen. Für denselben Zeitraum und dasselbe Konto nur eine Quelle verwenden. Beispiele für die REST-API stehen im [Integrationsleitfaden](public/docs/API.md).

### Täglicher Bankabgleich

Der Server prüft beim Start und danach stündlich, ob der Abgleich für den aktuellen Tag in Wien noch aussteht. Wie bei den anderen geplanten Aufgaben muss der Server laufen und `DISABLE_RECURRING_SCHEDULER` darf nicht auf `1` stehen. Der Banklauf erfolgt vor den automatischen Mahnungen. Er aktualisiert jedes fällige EUR-Konto bei der Bank und liest ab dem konfigurierten Startdatum, ohne Datum zunächst 30 Kalendertage. Anschließend liest der Server den Zeitraum ab diesem ersten Tag in Abschnitten von bis zu 30 Tagen erneut, soweit der Anbieter die Daten bereitstellt. Bei einer Störung wird die Synchronisierung der fehlgeschlagenen Konten stündlich wiederholt. Erst wenn alle EUR-Konten erfolgreich abgerufen wurden, ordnet der Tageslauf Eingänge zu. Bei eingerichtetem Open Banking pausieren automatische Mahnungen bis zum erfolgreichen Tageslauf. Offene Eingänge mit passender Rechnungsnummer oder gleichem Auftraggebernamen sperren die betroffenen Mahnungen ebenfalls.

Für eine automatische Buchung müssen die alleinstehende Rechnungsreferenz, der Auftraggebername, das Buchungsdatum und der Restbetrag oder fristgerechte Skontobetrag passen. Konkurrierende offene Eingänge über alle importierten Konten bleiben zur Prüfung. Nur manuell bestätigte, unveränderte Zahlungen fließen in die IBAN-Historie ein. Der Tageslauf speichert keinen persönlichen Benutzer. Automatische Zahlungen sind über das Feld `automatic` und die Zahlungsnotiz erkennbar.

Auch manuelle Abrufe können unmittelbar Zahlungen auslösen. Bewusst wieder geöffnete oder korrigierte Zuordnungen bleiben manuell. Der ELBA-Import erwartet Beträge mit Dezimalkomma wie `1.234,56` oder ganze Beträge ohne Tausendertrennzeichen. Bei unklaren Formaten wird die Datei abgelehnt.

**Bankkorrekturen und mögliche Rückbuchungen** erscheinen gesondert im Bankabgleich. Hinweise sind etwa eine Rechnungsnummer im Ausgang, ein Rücklastschrifttext oder ein passender Gegenumsatz mit gleicher IBAN und gleichem Betrag. Bitte verknüpfte Rechnungen prüfen und bei Bedarf die bisherige Zahlung entfernen. Anschließend die Prüfung bestätigen und einen korrigierten Eingang gegebenenfalls neu zuordnen. Die Bestätigung selbst ändert keine Zahlung.

### Kontoübersicht und Ausschlüsse

Unter **Rechnungen → Kontoübersicht** sind importierte Umsätze beider Richtungen sichtbar. Für ältere Ausgänge den gewünschten Zeitraum erneut über die bisherige Quelle einlesen. Über die Filter lassen sich einzelne Konten, Zeiträume, Ein- und Ausgänge, Buchungsstatus und Text eingrenzen. Die EUR-Summen gelten für die gesamte gefilterte Auswahl. „Verbucht“ bedeutet mit einer ERP-Rechnung verknüpft. „Nicht verbucht“ enthält auch Ausgänge und ausgeschlossene Eingänge. „Zu prüfen“ zeigt nur offene Eingänge.

Eigenüberweisungen erkennt das ERP an bekannten eigenen IBANs (Firmendaten, verbundene Konten beim Bankabruf und bisher importierte Konten) sowie den Begriffen Eigenüberweisung und Eigenübertrag. Administratoren können weitere Regeln für alle Konten oder ein bestimmtes Konto erstellen. Die Gegen-IBAN muss vollständig übereinstimmen, für Name und Buchungstext reicht ein Teilstring. Jede Regel wirkt einzeln auf bestehende und neue Umsätze ohne Rechnungszuordnung. Ein ausgeschlossener Eingang lässt sich über **Wieder öffnen** dauerhaft ausnehmen und manuell zuordnen. Beim Entfernen einer Regel werden betroffene Umsätze ohne weiteren Ausschlussgrund zur manuellen Prüfung geöffnet.

## TD SYNNEX / StreamOne Ion

### Lokaler Test

Mit Docker Desktop und den installierten Projektabhängigkeiten `npm run dev:synnex` ausführen.
Die Testinstanz läuft auf <http://127.0.0.1:3109/synnex>. Login mit
`admin@synnex.test` und `Demo-Synnex-3109`. Der Zugang ist ausschließlich für die lokale Demo bestimmt.
Das Skript verwendet eine eigene PostgreSQL-Datenbank `synnex_test` auf
`127.0.0.1:55439`, ein eigenes Compose-Volume und ein zufälliges Auth-Secret.
Scheduler, echter Mailversand und StreamOne-Netzwerkabrufe sind im Demo-Modus ausgeschaltet.
Mit Strg+C den Server und mit `docker compose -f compose.synnex.yml stop` die Testdatenbank stoppen.
Das Volume und die Teständerungen bleiben erhalten. „Demo-Abos aktualisieren“ lädt die
vier fiktiven Abos erneut und behält Zuordnungen bei.

1. Bei Nordlicht sind neun von zwölf Standard-Lizenzen eingeplant.
   Einen Entwurf über die drei fehlenden Lizenzen anlegen und den Leistungszeitraum prüfen.
2. Für Exchange eine inaktive Jahresvorlage erstellen und den nächsten Termin prüfen.
   Beim Aktivieren die vorhandenen Belege berücksichtigen. Der reguläre Scheduler
   finalisiert fällige aktive Vorlagen auch bei ausgeschaltetem Versand.
3. Das Premium-Abo Seeblick KG und Microsoft 365 Business Premium zuordnen.
   Als monatlichen Netto-Einkaufspreis 18 Euro bestätigen. Den Rohertrag vergleichen.

### Eigenes StreamOne-Konto

Für die reguläre App die Migrationen einspielen, `SYNNEX_ACCOUNT_ID` und
`SYNNEX_ACCESS_TOKEN` serverseitig setzen und den Server neu starten.
Nur Administratoren sehen **Verwaltung → TD SYNNEX**. „Abos importieren“ liest
[StreamOne Ion v3](https://www.tdsynnex.com/ion/v3api/) über
`GET /api/v3/accounts/{accountId}/subscriptions` seitenweise. Bei Ablauf den
Bearer-Token ersetzen. Die App hat keinen Zugriff auf die Anmeldung des Chat-Connectors.
Es gibt keinen automatischen Hintergrundimport oder Schreibzugriff bei TD SYNNEX.
Bei einem Fehler bleibt der vorherige Datenstand erhalten. Abos außerhalb der aktuellen
Liste bleiben zur Kontrolle sichtbar. Geänderte Produkt-, Kunden- oder Intervallangaben
erfordern eine erneute Zuordnung. Ein geänderter Kostenwert löscht die Preisbestätigung.

Nur aktive, nicht abgelaufene Abos mit unterstütztem Zyklus und positiver Lizenzmenge
werden ausgewertet. Für jedes Intervall einen eigenen Softwareartikel mit dem passenden
Netto-Verkaufspreis wählen. Der gemeldete Kostenwert wird nicht automatisch als
EUR-Stückpreis interpretiert. Monatliche Planwerte basieren auf aktiven Vorlagen und
werden bei Quartals- und Jahresabrechnung durch drei bzw. zwölf geteilt.
Der Belegabgleich verwendet Kunde und Artikel, keine Freitexte. Er ist ein Prüfhinweis.
Belege ohne Leistungsbeginn zählen nur im aktuellen Monat. Entwürfe starten heute.
Vor Finalisierung Steuersatz, Zeitraum und mögliche Überschneidungen prüfen.
