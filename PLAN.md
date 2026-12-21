# Preistracker – Planung

Stand: 21.12.2026 · Repo: `paulflacko/preistracker` · App: `https://paulflacko.github.io/preistracker/`

## 1. Ziel

Ein eigener, unabhängiger Preistracker als Web-App auf GitHub Pages, optimiert fürs Tablet (auch Handy und PC):

- beliebige Produkte suchen und den Preisverlauf der letzten Zeit sehen
- Flugpreise für Strecken oder bestimmte Flüge verfolgen
- Auto-Preise getrennt für Gebrauchtwagen und Neuwagen beobachten
- Merkliste, Preisalarm, Vergleich und Statistik für alles

„Unabhängig“ heißt: keine Fremd-App, kein Konto bei einem Preisportal. Die Daten kommen aus mehreren Quellen, zusätzlich zeichnet die App eigene Verläufe im eigenen Repo auf, die auch dann bleiben, wenn eine Quelle wegfällt.

## 2. Bausteine (Architektur)

| Baustein | Technik | Aufgabe | Kosten |
|---|---|---|---|
| App | HTML/CSS/JS, Chart.js, PWA | Oberfläche, Merkliste (im Browser), Diagramme | – |
| Hosting | GitHub Pages (Actions-Deploy) | App ausliefern | kostenlos |
| Proxy | Cloudflare Worker | Quellen abfragen (Browser darf das wegen CORS nicht), 30 min Cache | kostenlos (100.000 Anfragen/Tag) |
| Aufzeichnung | GitHub Action, täglich | Preise der beobachteten Einträge speichern, Preisalarm als Issue | kostenlos |
| Datenablage | `data/` im Repo (JSON) | eigene Verläufe, Liste der aufgezeichneten Einträge | – |

Ablauf: App → Worker → Quelle. Für die eigenen Verläufe liest die App `data/history/*.json` direkt aus dem Repo.

## 3. Datenquellen

| Bereich | Quelle | Was sie liefert | Einschränkung |
|---|---|---|---|
| Gebraucht + Neu | eBay Browse API (offiziell) | Sofort-Kaufen-Angebote mit Zustand, Preis, Versand | kostenloser Entwicklerzugang, kein Verlauf je Angebot (nur eigene Aufzeichnung) |
| Amazon | Keepa API | Amazon- und Drittanbieter-Preisverlauf | kostenpflichtiger Schlüssel |
| Beliebige Shops | Produktseite (schema.org-Preis) | aktueller Preis | manche Shops blockieren, Verlauf nur durch eigene Aufzeichnung |
| Flüge | Travelpayouts / Aviasales Data API | günstigste Preise je Strecke und Tag, Flugnummern | kostenloser Token, Preise aus Suchen der letzten Tage (kein Live-Preis) |
| Autos | AutoScout24 (inoffiziell) | Inserate mit Preis, km, Erstzulassung; Gebraucht und Neu getrennt | keine offizielle Schnittstelle |
| Eigene Daten | GitHub Action | tägliche Werte für alle beobachteten Einträge | Verlauf beginnt mit dem Tag der Aufnahme |

Bewusst nicht eingebunden: Geizhals (Live-Test 21.12.: Bot-Prüfseite, sperrt automatische Abfragen – nur noch als Link zum Selbst-Ansehen), mobile.de und Kleinanzeigen (sperren automatische Abfragen, keine offene Schnittstelle), idealo und billiger.de (keine Schnittstelle), Google Flights (keine Schnittstelle). Grundsatz: neue Quellen nur über offizielle Schnittstellen oder Seiten, die automatische Abfragen nicht sperren.

## 4. Funktionen

### 4.1 Produkte
- Mehrquellen-Suche mit Schaltern: eBay, Amazon (Keepa) – einzeln an- und abwählbar; Zustand Neu / Gebraucht / Beides
- Ergebnisse nach Quelle gruppiert, günstigstes Angebot über alle Quellen hervorgehoben; nicht eingerichtete Quellen ausgegraut
- Alternativ: Shop-Link einfügen
- Links „Selbst vergleichen“ zu Geizhals und idealo (deren Verläufe im Browser ansehen)
- Produktansicht: aktueller Preis, Preisverlauf (Keepa bzw. eigene Aufzeichnung) mit Zeiträumen 30 T / 3 M / 6 M / 1 J / Alles
- Statistik: Tiefst-, Höchst- und Durchschnittspreis mit Datum, Veränderung im Zeitraum, Einordnung („Tiefstpreis“, „über Durchschnitt“ …)

### 4.2 Flüge (eigener Bereich)
- Von/Nach mit Flughafen-Vorschlägen, Tausch-Knopf
- Hinflug als Datum oder „ganzer Monat (flexibel)“, Rückflug optional, nur Direktflüge, Flugnummer optional
- Monatsdiagramm: günstigster Preis pro Abflugtag, Antippen springt zum Tag
- Fluglisten mit Abflugzeit, Flugnummer, Umstiegen, Preis und Link
- Beobachten, Wunschpreis, tägliche Aufzeichnung (vergangene Flüge werden nicht mehr abgefragt)

### 4.3 Autos (eigener Bereich, Gebraucht und Neu getrennt)
- Umschalter Gebrauchtwagen / Neuwagen (Neu inkl. Tageszulassung; Gebraucht inkl. Jahres- und Vorführwagen)
- Filter: Marke, Modell, Antrieb (Elektro, Plug-in-Hybrid …), Preis bis, km bis, Erstzulassung ab, PLZ und Umkreis
- Markt-Übersicht: günstigstes Angebot, untere 25 %, Median, obere 25 %
- Diagramm Preis nach Kilometerstand (Neuwagen: Preise der Angebote)
- Ganze Suche beobachten (Verlauf von günstigstem Angebot, Median und Anzahl) oder einzelne Inserate merken

### 4.4 Übergreifend
- Merkliste mit aktuellem Preis, Trendpfeil und Wunschpreis
- Preisalarm: in der App beim Öffnen (optional Browser-Benachrichtigung) und per GitHub-Issue für aufgezeichnete Einträge
- Vergleich bis 6 Einträge in einem Diagramm, absolut oder in %
- Einstellungen: Worker-Adresse, App-Schlüssel, Benachrichtigungen, Export/Import der Merkliste
- Installierbar auf dem Home-Bildschirm, funktioniert in hellem und dunklem Modus

## 5. Datenmodell

- Schlüssel je Eintrag: `e-<Hash der eBay-ID>`, `k-<ASIN>`, `u-<Hash der URL>`, `f-<Hash der Flugsuche>`, `a-<Hash der Autosuche>`
- `data/tracked.json`: Liste `{key, source, id, name, target}` – wird von der App über den Worker gepflegt
- `data/history/<key>.json`: `{key, name, source, points: [[Datum, Preis, …Zusatz]]}`; Autos: `[Datum, günstigstes, Median, Anzahl]`
- `data/alerts.json`: schon gemeldete Alarme (damit nicht jeden Tag ein neues Issue entsteht)
- Im Browser (localStorage): Merkliste, Vergleich, Einstellungen, zuletzt gewählter Zeitraum

## 6. Umsetzung in Phasen

### Phase 1 – Grundgerüst (erledigt im Code)
- [x] App mit Suche, Produktansicht, Verlauf, Statistik, Merkliste, Preisalarm, Vergleich
- [x] Worker für eBay, Keepa, Shop-Links, AutoScout24, Travelpayouts
- [x] Flugpreis-Tracker
- [x] Auto-Tracker Gebraucht/Neu
- [x] Tägliche Aufzeichnung + Issue-Alarm
- [x] Test aller Ansichten mit nachgebauten Daten

### Phase 2 – Inbetriebnahme (To-dos für P)
- [ ] Repo `preistracker` anlegen (öffentlich, leer) → Claude lädt den Code hoch
- [ ] Settings → Pages → Source „GitHub Actions“
- [ ] Cloudflare-Konto, Worker `preistracker` anlegen, `worker.js` einfügen
- [ ] Worker-Variablen: `ALLOWED_ORIGIN`, `GH_REPO`; Secrets: `TRAVELPAYOUTS_TOKEN`, `APP_KEY`, `GH_TOKEN`, optional `KEEPA_KEY`
- [ ] Travelpayouts-Konto anlegen und Token holen
- [ ] Optional: eBay-Entwicklerkonto, Production-Keyset → `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` im Worker
- [ ] GitHub Fine-grained Token (nur dieses Repo, Contents: Read and write)
- [ ] Repo-Secrets für Actions: `TRAVELPAYOUTS_TOKEN`, optional `KEEPA_KEY`; Repo-Variable `WORKER_URL`
- [ ] App öffnen, unter ⚙︎ Worker-Adresse und App-Schlüssel eintragen, Status prüfen
- [ ] Auf dem Tablet zum Home-Bildschirm hinzufügen
- [ ] Watch auf das Repo in der GitHub-App (für Alarm-Pushs)

### Phase 3 – Live-Test und Feinschliff
- [x] Live-Test per GitHub Actions (21.12.): AutoScout24 Gebraucht/Neu inkl. Filter ✓, Travelpayouts-Flughafensuche ✓, Geizhals ✗ (sperrt) → entfernt
- [x] Neuwagen-Suche: Anzeigenplätze mit Gebrauchten werden herausgefiltert
- [ ] eBay, Keepa und Flugpreise testen, sobald die Zugänge im Worker eingetragen sind
- [ ] AutoScout24: weitere Marken-/Modellschreibweisen prüfen, Alias-Liste erweitern
- [ ] Flüge: Monatsansicht und Flugnummernfilter mit echten Daten prüfen
- [ ] Erste Aufzeichnung per „Run workflow“ starten und Daten im Repo prüfen
- [ ] Eintrag in der Werkzeugübersicht `paulflacko.github.io`

### Phase 4 – Ausbau (Zukunftsperspektiven)
- Push-Benachrichtigungen ohne GitHub (z. B. ntfy oder Telegram-Bot über den Worker)
- Merkliste geräteübergreifend synchronisieren (Cloudflare KV statt nur localStorage)
- Autos: Preis-Bewertung je Inserat (Abweichung vom Median nach km und Baujahr), Alarm bei neuen günstigen Inseraten
- Flüge: mehrere Abflughäfen gleichzeitig (FRA/HHN/MUC), Wochenend-Suche, Preisprognose aus eigenem Verlauf
- Produkte: Prognose („jetzt kaufen oder warten?“) aus dem Verlauf, wie bei der RTX-5080-Frage
- Umzug von Worker und Aufzeichnung auf den geplanten Homeserver, um unabhängig von Cloudflare/GitHub Actions zu sein
- Export der Verläufe als CSV

## 7. Risiken und Gegenmaßnahmen

| Risiko | Auswirkung | Gegenmaßnahme |
|---|---|---|
| AutoScout24 ändert sein Layout | Suche liefert nichts | Auslese-Logik mit Rückfallweg, Fehlermeldung in der App, schnelle Anpassung im Worker |
| Quellen sperren Cloudflare-Adressen | Abfragen schlagen fehl | Cache, wenige Anfragen; Ausweichen auf Homeserver |
| Nutzungsbedingungen der Portale | Zugang kann entzogen werden | nur privater Gebrauch, sparsame Abfragen, keine Weitergabe der Daten |
| Travelpayouts-Preise sind Cache-Werte | Preis beim Buchen anders | Hinweis in der App, Link zur echten Suche |
| Öffentliches Repo | Merkliste der Aufzeichnung ist sichtbar | nur Produktnamen/Strecken, keine persönlichen Daten; alternativ privates Repo + Pages (GitHub Pro) |
| Token-Missbrauch | fremde Einträge in der Aufzeichnung | App-Schlüssel nötig, GitHub-Token nur für dieses Repo |

## 8. Offene Fragen

- Soll die Merkliste auf mehreren Geräten gleich sein (dann Phase 4 „Sync“ vorziehen)?
- Lohnt sich Keepa für Amazon-Preisverläufe (kostenpflichtig), oder reichen eBay und die eigene Aufzeichnung?
- Sollen Preisalarme lieber per Telegram/ntfy statt GitHub kommen?
