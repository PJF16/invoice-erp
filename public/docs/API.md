# invoice-erp REST API

Die vollständige, maschinenlesbare Beschreibung steht unter `GET /api/openapi` (OpenAPI 3.1). Eine HTML-Übersicht ist unter `/api-docs` verfügbar.

## Authentifizierung

Erzeuge unter **API & Integrationen** einen Schlüssel. Der Klartext wird genau einmal angezeigt und serverseitig ausschließlich als SHA-256-Hash gespeichert.

```http
Authorization: Bearer ierp_...
```

Ein Schlüssel hat stets dieselbe Rolle und dieselben Modulrechte (`STOCK`, `INVOICES`) wie sein Benutzer. Ändern sich die Benutzerrechte, wirkt dies sofort. Ein optionales Ablaufdatum und der letzte Nutzungszeitpunkt sind in der Schlüsselverwaltung sichtbar. Bestehende Auth.js-Session-Cookies bleiben für Weboberfläche und iOS-App vollständig kompatibel.

Test:

```bash
curl https://erp.example.com/api/me \
  -H 'Authorization: Bearer ierp_IHR_SCHLUESSEL'
```

## Konventionen

- Request- und Response-Daten sind JSON, außer PDF-, ZIP- und Datei-Downloads sowie `multipart/form-data` beim Nachweis-Upload.
- Datumswerte sind ISO-8601 (`2026-09-10` oder ein ISO-Zeitstempel).
- Geldbeträge sind Dezimalzahlen in EUR. Prisma-Decimal-Werte können in Antworten als JSON-Strings erscheinen; Integrationen sollten beides akzeptieren und nicht mit binären Fließkommazahlen summieren.
- Erfolgreiches Anlegen antwortet mit HTTP 201, sonstige erfolgreiche Aktionen mit 200.
- Fehler haben mindestens die Form `{ "error": "Deutsche Fehlermeldung" }`; `code` kann zusätzlich vorhanden sein.
- Typische Statuscodes: 400 Eingabe/Workflow, 401 Authentifizierung, 403 Berechtigung, 404 nicht gefunden, 409 Konflikt.
- Große Listen unterstützen `limit` (maximal 500) und `offset`. Unterstützte Filter stehen in OpenAPI.

## Rechnung erstellen und herunterladen

1. Kunde über `POST /api/customers` anlegen oder über `GET /api/customers` auswählen.
2. Entwurf über `POST /api/invoices` erstellen.
3. Entwurf über `POST /api/invoices/{id}/finalize` finalisieren. Hier werden Nummer, Kundensnapshot und gegebenenfalls Hardware-Lagerbuchungen atomar erzeugt.
4. PDF über `GET /api/invoices/{id}/pdf` herunterladen.
5. Optional über `POST /api/invoices/{id}/send` per E-Mail senden.

Beispiel:

```bash
curl https://erp.example.com/api/invoices \
  -H 'Authorization: Bearer ierp_IHR_SCHLUESSEL' \
  -H 'Content-Type: application/json' \
  -d '{
    "customerId": "KUNDEN_ID",
    "issueDate": "2026-09-10",
    "dueDate": "2026-09-24",
    "taxTreatment": "STANDARD",
    "lines": [{
      "description": "Beratung",
      "quantity": 2,
      "unit": "Std",
      "unitPrice": 120,
      "taxRate": 20,
      "supplyKind": "SERVICE"
    }]
  }'
```

Eine Rechnung wird niemals durch simples Setzen eines Felds storniert. `POST /api/invoices/{id}/status` mit `{ "status": "CANCELED" }` erzeugt eine verknüpfte Gutschrift mit negierten Beträgen und bucht Hardware zurück.

## Angebot erstellen und umwandeln

1. `POST /api/offers` erzeugt einen Entwurf.
2. `POST /api/offers/{id}/finalize` vergibt die Angebotsnummer.
3. `POST /api/offers/{id}/status` mit `ACCEPTED` nimmt das Angebot an.
4. `POST /api/offers/{id}/convert` erzeugt einen verknüpften Rechnungsentwurf.
5. `GET /api/offers/{id}/pdf` liefert das PDF.

## Lager und Lieferscheine

Bestandsänderungen laufen ausschließlich über `POST /api/movements`, `POST /api/delivery-notes` oder beim Finalisieren einer Hardware-Rechnung. `OUT` kann den Bestand nicht unter null senken. Bei `ADJUST` ist `quantity` der neue absolute Bestand, bei `IN` und `OUT` die positive Buchungsmenge.

Ein Lieferschein mit `deliveryMethod: STOCK` bucht seine Positionen atomar aus den angegebenen Lagern. `DISTRIBUTOR_DIRECT` verlangt einen Distributor und benötigt kein Lager. Stornos erfolgen über `POST /api/delivery-notes/{id}/cancel`; optionale `lines` ermöglichen Teilstornos.

## Zahlungen und Mahnungen

- `POST /api/invoices/{id}/payments` erfasst Teil- oder Vollzahlungen.
- `DELETE /api/invoices/{id}/payments/{paymentId}` entfernt eine Zahlung und berechnet den Status neu.
- Der Rechnungsstatus `PAID` bucht den gesamten offenen Restbetrag als Zahlung; `OPEN` entfernt alle Zahlungen.
- `POST /api/invoices/{id}/remind` versendet eine Zahlungserinnerung nach den konfigurierten Vorlagen.

Mit `POST /api/payments` kann die Integration die Rechnungsnummer verwenden. Der Betrag ist in EUR mit maximal zwei Nachkommastellen anzugeben.

```json
{
  "invoiceNumber": "RE-2026/0042",
  "amount": 59.90,
  "date": "2026-12-10",
  "method": "BANK_TRANSFER",
  "reference": "Überweisung 123"
}
```

Die Antwort enthält die aktualisierte Rechnung (HTTP 201). Bei Verwendung von `POST /api/invoices/{id}/payments` entfällt das Feld `invoiceNumber`. Jede Anfrage erfasst eine eigene Zahlung. Bei einem Verbindungsabbruch zuerst über `GET /api/invoices/{id}/payments` prüfen, ob die Zahlung bereits erfasst wurde.

## Bankabgleich mit open-banking.io

Administratoren verwalten den Zugang unter **Einstellungen → Open Banking**. Alternativ prüft `PUT /api/open-banking/settings` mit `credentials` (Inhalt der JSON-Datei als Zeichenkette) und optionalem `apiKey` den Zugang vor dem Speichern. Der Server gibt keine Schlüssel zurück. `DELETE /api/open-banking/settings` entfernt die gespeicherten Zugangsdaten. Eine vorhandene Serverkonfiguration wird wieder aktiv.

Für die Starttermine verwendet derselbe PUT-Endpunkt einen separaten Request.

```json
{"accounts":[{"accountId":"KONTO_A","importFrom":"2026-10-01"},{"accountId":"KONTO_B","importFrom":null}]}
```

Der reguläre Import beginnt frühestens am angegebenen Buchungstag. Bei einem früheren `from` verkürzt das ERP den Zeitraum automatisch. Liegt auch `to` davor, antwortet es mit HTTP 400. `null` entfernt die Grenze. Nicht aufgeführte Konten und bereits importierte Umsätze bleiben unverändert.

**Historische Umsätze (Admin).** Vor der ersten Übernahme eine Datenbanksicherung erstellen. Unter Einstellungen → Open Banking ist der einmalige Abruf unabhängig vom Importbeginn möglich. Für die Vorschau liest `POST /api/open-banking/history` mit `{"query":{"accountId":"KONTO_ID","from":"2026-01-01","to":"2026-01-31"}}` den verfügbaren Auszug. Die Antwort enthält `preview.token` und `preview.items`. Zum Übernehmen dieselbe Anfrage um `"confirmation":{"token":"…","choices":{}}` ergänzen. Änderungen seit der Vorschau führen zu HTTP 409.

- `known` bleibt unverändert. `new` wird importiert. `merge` aktualisiert einen eindeutigen CSV-Umsatz unter seiner bisherigen ID. Zahlungszuordnungen und der ursprüngliche CSV-Datensatz bleiben erhalten. Historische Umsätze werden nur manuell einer Rechnung zugeordnet.
- Als mögliche Überschneidung gelten gleicher Buchungstag, Währung und vorzeichenrichtiger Betrag bei passendem oder unbekanntem Konto. Eindeutige Treffer erfordern zusätzlich eine eindeutige Paarung, bekannte übereinstimmende Konto- und Gegenkonto-IBAN, Valuta und Zahlungsreferenz. Abweichende Buchungstage bitte selbst prüfen.
- `review` bleibt standardmäßig offen. In `choices` pro Fingerprint eine angebotene CSV-ID oder `new` für einen separaten Umsatz angeben. Mit `skip` lassen sich auch eindeutige Treffer und neue Umsätze auslassen. Reguläre Importe melden zurückgestellte Überschneidungen in `held`.


Die folgenden Aufrufe benötigen Rechnungsrechte. Das ERP verwendet serverseitig die konfigurierten Zugangsdaten. Für die ERP-API gilt weiterhin der persönliche ERP-Schlüssel.

1. `GET /api/open-banking/accounts` liefert eine Liste mit `id`, `name`, `bank`, `iban`, `currency`, `importFrom` und `needsReconnect`. Bei fehlender Konfiguration antwortet der Server mit HTTP 503.
2. `POST /api/open-banking/import` mit `{"accountId":"KONTO_ID","from":"2026-12-01","to":"2026-12-31"}` liest den bei open-banking.io verfügbaren Auszug (maximal 10.000 Umsätze). Die Antwort nennt unter anderem neue Ein- und Ausgänge in `importedRows` und bereits bekannte in `duplicateRows`. Eindeutige Treffer werden sofort gebucht. `automaticMatches` zählt diese Zahlungen, `corrected` die Änderungen bereits bekannter Bankumsätze.
3. `GET /api/bank-reconciliation` liefert offene Rechnungen in `invoices` und bis zu 500 ungeklärte sowie 30 zuletzt bearbeitete Umsätze in `transactions`. Bei ungeklärten Umsätzen sind `payment` und `ignoredAt` leer. `suggestions` enthält mögliche Zuordnungen mit Begründung.
4. Zum Bestätigen `POST /api/bank-reconciliation/{id}` mit der ERP-Umsatz-ID und `{"action":"MATCH","invoiceId":"RECHNUNGS_ID","grantSkonto":false}` senden. Das ERP übernimmt Betrag und Buchungsdatum. Bei bereits zugeordneten Umsätzen oder Überschreitung des offenen Betrags folgt HTTP 409. Alternativ sind `{"action":"IGNORE"}` und `{"action":"REOPEN"}` möglich.

Der tägliche Serverlauf synchronisiert EUR-Konten vor den Mahnungen und bucht eindeutig referenzierte Voll- und Restzahlungen einschließlich gültigem Skonto. Der Tageslauf wartet auf alle EUR-Konten. Automatische Zahlungen tragen `automatic: true`, beim Tageslauf sind `userId` und `user` leer. `GET /api/bank-reconciliation` liefert unter `lastRun` den Status mit `finishedAt`, `running`, `imported`, `matched` und `error`. Vor dem ersten Lauf ist `lastRun` leer.

Unter `reviews` stehen mögliche Rückbuchungen und geänderte Bankumsätze. Nach Prüfung und gegebenenfalls Korrektur der Zahlung bestätigt `POST /api/bank-reconciliation/{id}` mit `{"action":"REVIEW","revision":1}` die angezeigte Version. Die aktuelle `revision` aus der Antwort verwenden und auch bei MATCH mitsenden. Eine veraltete Version führt zu HTTP 409.

Für dieselbe Bankbuchung nur einen Weg wählen. Manuelle Zahlungen, ELBA-Dateien und open-banking.io haben keine gemeinsame Umsatz-ID.

## Dateien und Exporte

PDF-Endpunkte antworten mit `application/pdf`. `POST /api/export` liefert `application/zip` und enthält nur finalisierte Belege. Nachweise werden per `multipart/form-data` mit den Feldern `file`, `type` und optional `note` an `/api/invoices/{id}/evidences` gesendet; maximal 10 MB.

```bash
curl https://erp.example.com/api/invoices/RECHNUNGS_ID/pdf \
  -H 'Authorization: Bearer ierp_IHR_SCHLUESSEL' \
  --output rechnung.pdf
```

## Rückwärtskompatibilität

Die bestehenden Endpunkte unter `/api` bleiben unverändert, damit die iOS-App weiterarbeitet. Neue optionale Felder und neue Endpunkte sind additive Änderungen. Breaking Changes werden künftig unter einem neuen Basispfad versioniert.

## Kontoübersicht und Ausschlussregeln

`GET /api/bank-transactions` liefert die importierten Umsätze, 50 pro Seite. Die Antwort enthält `total`, `page`, `pageSize`, EUR-Summen `incoming` und `outgoing` (negativ) und `transactions`. Der optionale Filter `account` entspricht dem Feld `accountKey` der Umsätze. Weitere Filter sind `from`, `to` (inklusive Buchungstage), `direction` (IN, OUT), `q`, `page` ab 1 und `status` (BOOKED, UNBOOKED, OPEN, EXCLUDED, IGNORED). UNBOOKED erfasst alle Umsätze ohne Zahlung, OPEN nur noch zu prüfende Eingänge. Ausgänge werden nicht als Rechnungszahlungen verbucht.

Administratoren können Regeln mit `GET /api/bank-exclusions` abrufen und mit `POST /api/bank-exclusions` speichern. Beispiel für alle Konten:

```json
{"field":"TEXT","value":"Rücklagenkonto"}
```

`field` unterstützt TEXT und NAME für Teilstrings sowie IBAN für ein exaktes Gegenkonto. Optional begrenzt `accountKey` die Regel auf ein Konto. Bestehende und neue Treffer werden ausgeschlossen. `DELETE /api/bank-exclusions?id=REGEL_ID` öffnet die betroffenen Umsätze ohne weiteren Ausschlussgrund zur manuellen Prüfung. REOPEN über den Bankabgleich hebt einen einzelnen Ausschluss dauerhaft auf.
