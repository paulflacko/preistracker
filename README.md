# 📉 Preistracker

Eigener Preistracker als Web-App (GitHub Pages) für Tablet, Handy und PC:

- **Amazon direkt** über Keepa (optional, eigener API-Schlüssel)
- **eBay neu und gebraucht** über die offizielle eBay-API (kostenloser Entwicklerzugang)
- **Quellen an- und abwählbar**, Zustand Neu / Gebraucht / Beides, günstigstes Angebot über alle Quellen
- **Beliebige Shop-Links** – Preis wird von der Produktseite gelesen
- **✈ Flugpreis-Tracker**: Strecke Flughafen → Flughafen, ganzer Monat (Preis pro Tag) oder bestimmter Flug
- **🚗 Auto-Tracker**: Gebrauchtwagen und separat Neuwagen (AutoScout24) – Marktpreise, Preis-nach-km-Diagramm, Suchen und einzelne Inserate beobachten
- **Merkliste**, **Preisalarm** (Wunschpreis), **Vergleich** bis 6 Produkte, **Statistik** (Tief/Hoch/Ø pro Zeitraum)
- **Eigene tägliche Aufzeichnung** per GitHub Actions – auch für eBay-Angebote, Flüge, Autosuchen und Shop-Links

## Aufbau

```
Browser (index.html, app.js)  ──►  Cloudflare Worker (worker/worker.js)  ──►  eBay · Keepa · AutoScout24 · Travelpayouts · Shops
          │
          └── liest data/history/*.json  ◄──  GitHub Action (scripts/record.mjs, täglich)
```

Der Worker ist nötig, weil Browser fremde Schnittstellen nicht direkt abfragen dürfen (CORS) und die Zugangsschlüssel nicht in der App stehen sollen.

## Einrichten

Alle Zugänge stehen an **einer Stelle**: als GitHub-Secrets im Repo. Den Rest erledigt der Workflow **„Einrichten (Worker + App)“** –
er legt den Cloudflare Worker an, überträgt die Schlüssel, trägt die Worker-Adresse in die App ein, veröffentlicht die Seite
und prüft jede Quelle.

### 1. Zugänge besorgen

| Secret | Woher | Pflicht? |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | [dash.cloudflare.com](https://dash.cloudflare.com) → Profil → *API Tokens* → *Create Token* → Vorlage **„Edit Cloudflare Workers“** | ja |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare-Dashboard → *Workers & Pages* → rechts „Account ID“ | ja |
| `TRAVELPAYOUTS_TOKEN` | [travelpayouts.com](https://www.travelpayouts.com) (kostenlos) → *Profil → API token* | für Flüge |
| `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` | [developer.ebay.com](https://developer.ebay.com) (kostenlos) → *Application Keys* → **Production**-Keyset (App ID = Client ID, Cert ID = Client Secret) | für die Produktsuche |
| `APP_KEY` | selbst ausgedacht, langes Passwort – schützt „Täglich aufzeichnen“ | für Aufzeichnung |
| `GH_TOKEN` | GitHub → *Settings → Developer settings → Fine-grained tokens*, nur Repo `preistracker`, Rechte **Contents**, **Pages** und **Administration** jeweils *Read and write* | für Aufzeichnung + schaltet Pages automatisch ein |
| `KEEPA_KEY` | [keepa.com](https://keepa.com/#!api) (kostenpflichtig) | optional, Amazon-Verläufe |

Neues Cloudflare-Konto? Einmal *Workers & Pages* öffnen und eine **workers.dev-Subdomain** wählen.

### 2. Secrets eintragen
Repo → **Settings → Secrets and variables → Actions → New repository secret** – jeden Eintrag aus der Tabelle anlegen.

### 3. Einrichten starten
Repo → **Actions → „Einrichten (Worker + App)“ → Run workflow**. Nach 1–2 Minuten steht in der Zusammenfassung des Laufs, welche
Quellen funktionieren (auch gespeichert in `data/setup-check.json`). Bei neuen oder geänderten Schlüsseln einfach erneut starten.

Ohne `GH_TOKEN` einmal von Hand: *Settings → Pages → Source: GitHub Actions*.

### 4. Auf dem Tablet
`https://paulflacko.github.io/preistracker/` öffnen → **Teilen → Zum Home-Bildschirm**. Unter ⚙︎ den `APP_KEY` eintragen,
damit „Täglich aufzeichnen“ funktioniert.

### Preisalarm aufs Handy
- **In der App:** Wunschpreis setzen; beim Öffnen werden die Preise geprüft (optional Browser-Benachrichtigung).
- **Auch wenn die App zu ist:** Für aufgezeichnete Einträge legt die tägliche Action ein GitHub-Issue „Preisalarm: …“ an.
  Mit der GitHub-App und *Watch → All Activity* auf dieses Repo kommt das als Push-Nachricht.

## Hinweise
- **Geizhals und idealo** sperren automatische Abfragen (Live-Test 21.12.2026: Geizhals antwortet mit einer Bot-Prüfseite). Sie sind deshalb keine Datenquelle; die App verlinkt die Suche dort zum Selbst-Ansehen der Preisverläufe.
- Flugpreise von Travelpayouts stammen aus Suchen der letzten Tage (Cache) und sind keine Live-Buchungspreise.
- Autos: AutoScout24 hat keine offene Schnittstelle; der Worker liest die öffentlichen Suchseiten. Marke/Modell so schreiben wie bei AutoScout24 (z. B. „Volkswagen“, „ID.3“). Mobile.de blockiert automatische Abfragen und ist deshalb nicht eingebunden.
  Bei aufgezeichneten Autosuchen wird täglich das günstigste Angebot, der Median und die Anzahl gespeichert; der Preisalarm bezieht sich auf das günstigste Angebot.
- Viele Shops blockieren automatische Abfragen (z. B. Amazon) – dafür gibt es den Keepa-Weg.
- Merkliste und Einstellungen liegen im Browser des jeweiligen Geräts; mit Export/Import unter ⚙︎ ziehst du sie um.

## Dateien
| Datei | Zweck |
|---|---|
| `index.html`, `app.js`, `app.css` | die App |
| `config.js` | Worker-Adresse und Repo |
| `worker/worker.js` | Cloudflare Worker (Proxy) |
| `scripts/record.mjs` | tägliche Aufzeichnung + Preisalarm-Issues |
| `data/tracked.json` | Liste der aufgezeichneten Produkte/Flüge |
| `data/history/*.json` | eigene Preisverläufe |
