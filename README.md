# 📉 Preistracker

Eigener Preistracker als Web-App (GitHub Pages) für Tablet, Handy und PC:

- **Produktsuche über Geizhals** (hunderte Shops inkl. Amazon, MediaMarkt, Alternate …) mit **Preisverlauf bis 5 Jahre**
- **Amazon direkt** über Keepa (optional, eigener API-Schlüssel)
- **eBay neu und gebraucht** über die offizielle eBay-API (kostenloser Entwicklerzugang)
- **Quellen an- und abwählbar**, Zustand Neu / Gebraucht / Beides, günstigstes Angebot über alle Quellen
- **Beliebige Shop-Links** – Preis wird von der Produktseite gelesen
- **✈ Flugpreis-Tracker**: Strecke Flughafen → Flughafen, ganzer Monat (Preis pro Tag) oder bestimmter Flug
- **🚗 Auto-Tracker**: Gebrauchtwagen und separat Neuwagen (AutoScout24) – Marktpreise, Preis-nach-km-Diagramm, Suchen und einzelne Inserate beobachten
- **Merkliste**, **Preisalarm** (Wunschpreis), **Vergleich** bis 6 Produkte, **Statistik** (Tief/Hoch/Ø pro Zeitraum)
- **Eigene tägliche Aufzeichnung** per GitHub Actions – unabhängig von Geizhals, auch für Flüge und Shop-Links

## Aufbau

```
Browser (index.html, app.js)  ──►  Cloudflare Worker (worker/worker.js)  ──►  Geizhals · Keepa · Travelpayouts · Shops
          │
          └── liest data/history/*.json  ◄──  GitHub Action (scripts/record.mjs, täglich)
```

Der Worker ist nötig, weil Browser fremde Seiten wie Geizhals nicht direkt abfragen dürfen (CORS).

## Einrichten

### 1. GitHub Pages
Repo → **Settings → Pages → Source: GitHub Actions**. Danach läuft die App unter
`https://paulflacko.github.io/preistracker/`.

### 2. Cloudflare Worker (kostenlos)
1. Auf [dash.cloudflare.com](https://dash.cloudflare.com) anmelden → **Workers & Pages → Create → Worker**, Name `preistracker`.
2. **Edit code** → Inhalt von `worker/worker.js` einfügen → **Deploy**.
   (Alternativ im Ordner `worker/`: `npx wrangler deploy`)
3. **Settings → Variables and Secrets**:

| Name | Art | Wert | Pflicht? |
|---|---|---|---|
| `ALLOWED_ORIGIN` | Text | `https://paulflacko.github.io` | ja |
| `TRAVELPAYOUTS_TOKEN` | Secret | API-Token von [travelpayouts.com](https://www.travelpayouts.com) (kostenlos, unter *Profil → API token*) | für Flüge |
| `EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET` | Secret | „Production“-Keyset von [developer.ebay.com](https://developer.ebay.com) (kostenlos, *Application Keys*) | für eBay |
| `KEEPA_KEY` | Secret | API-Schlüssel von [keepa.com](https://keepa.com/#!api) (kostenpflichtig) | für Amazon-Suche |
| `APP_KEY` | Secret | ein selbst ausgedachtes langes Passwort | für „Täglich aufzeichnen“ |
| `GH_TOKEN` | Secret | GitHub *Fine-grained token*, nur für dieses Repo, Recht **Contents: Read and write** | für „Täglich aufzeichnen“ |
| `GH_REPO` | Text | `paulflacko/preistracker` | für „Täglich aufzeichnen“ |

4. Die Worker-Adresse (z. B. `https://preistracker.DEINNAME.workers.dev`) in `config.js` eintragen **oder** in der App unter ⚙︎ Einstellungen.

### 3. Tägliche Aufzeichnung (GitHub Actions)
Repo → **Settings → Secrets and variables → Actions** → `TRAVELPAYOUTS_TOKEN` und optional `KEEPA_KEY` anlegen.
Für die Auto-Aufzeichnung zusätzlich unter *Variables* die Variable `WORKER_URL` mit der Worker-Adresse anlegen.
Die Action „Preise aufzeichnen“ läuft jeden Morgen und lässt sich unter *Actions* auch von Hand starten.

In der App tippst du bei einem Produkt oder Flug auf **„○ Täglich aufzeichnen“** – der Eintrag landet in `data/tracked.json`.
Beim ersten Mal unter ⚙︎ Einstellungen den `APP_KEY` eintragen.

### 4. Preisalarm aufs Handy
- **In der App:** Wunschpreis setzen. Beim Öffnen prüft die App die Preise und zeigt erreichte Alarme (optional als Benachrichtigung).
- **Auch wenn die App zu ist:** Für aufgezeichnete Einträge öffnet die Action ein GitHub-Issue „Preisalarm: …“. Mit der GitHub-App und
  *Watch → All Activity* auf dieses Repo kommt das als Push-Benachrichtigung bzw. E-Mail.

### 5. Auf dem Tablet installieren
Seite im Browser öffnen → **Teilen → Zum Home-Bildschirm** (iPad) bzw. **⋮ → App installieren** (Android).

## Hinweise
- Geizhals hat keine offizielle Schnittstelle. Der Worker liest die öffentlichen Seiten und den Preisverlauf, so wie dein Browser es tut,
  und speichert Antworten 30 Minuten zwischen. Ändert Geizhals sein Seitenlayout, muss `parseList`/`ghProduct` angepasst werden.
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
