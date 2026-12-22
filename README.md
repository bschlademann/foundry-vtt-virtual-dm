# Virtual DM für Foundry VTT

Ein virtueller Dungeon Master für **Foundry VTT v14 + D&D 5e**. Er leitet
Szenen aus Markdown-Abenteuern, verkörpert NPCs mit **OGAS**, Wissen und
gerichteten Beziehungen und führt Würfe über die Foundry-API aus.

Der vollständige Plan liegt in [`plan.md`](./plan.md).

## Architektur in Kurzform

```text
Foundry VTT (Desktop-App)          Virtual-DM Server (Node/TS)
  virtual-dm Modul        <--WS-->   Orchestrator + LLM-Adapter
  • Chat-Panel                       Campaign-Store (JSON)
  • PC-Import                        Markdown-Parser
  • Würfe / ChatMessage              Piper (offline, WAV) → ttsAudio
  • Audio-Queue
```

- **Das Modul** ist dünn: UI, Foundry-Aktionen, WebSocket-Brücke.
- **Der Server** entscheidet über Regeln, Würfe und Zustand und ruft das
  Sprachmodell auf.
- **Das Modell** schreibt Prosa und schlägt Checks vor – es würfelt nie selbst.

## Projektstruktur

```text
packages/
  shared/   Zod-Schemas, Typen, Turn-Contract, Utilities
  server/   WebSocket-Hub, Orchestrator, LLM-Adapter, Store, Parser
  module/   Foundry-Modul (ApplicationV2, esbuild)
campaigns/  Kampagnendaten (JSON)
docs/adr/   Architekturentscheidungen
```

## Entwicklung

Voraussetzungen: Node ≥ 22 und pnpm. Für das optionale Offline-Vorlesen zusätzlich
Python 3 (nur lokal).

```bash
pnpm install
pnpm test        # Vitest
pnpm typecheck   # tsc über alle Pakete
pnpm build:module # Foundry-Modul nach packages/module/dist bündeln
pnpm dev:server   # WebSocket-Server starten
```

Konfiguration: `.env.example` nach `.env` kopieren, `TOKEN` setzen und in den
Moduleinstellungen denselben Token eintragen. Mit `PROTOCOL_VERSION = 5` müssen
Server und Modul aus demselben Stand gebaut sein.

### Offline-TTS mit Piper einrichten

Der Server kann alle Texte, die bereits im Foundry-Chat oder im Panel stehen, mit
Piper lokal als WAV erzeugen. Es werden keine Texte an einen Cloud-Dienst
gesendet und kein API-Key benötigt. Das Modell liegt außerhalb des Repos unter
`$HOME/.cache/virtual-dm/piper` und landet damit nicht in Git.

Einmalig auf Windows (PowerShell):

```powershell
python -m pip install --user piper-tts==1.9.2

$voiceDir = "$HOME\.cache\virtual-dm\piper"
New-Item -ItemType Directory -Force $voiceDir | Out-Null
$base = "https://huggingface.co/rhasspy/piper-voices/resolve/main/de/de_DE/kerstin/medium"
Invoke-WebRequest "$base/de_DE-kerstin-medium.onnx" `
  -OutFile "$voiceDir\de_DE-kerstin-medium.onnx"
Invoke-WebRequest "$base/de_DE-kerstin-medium.onnx.json" `
  -OutFile "$voiceDir\de_DE-kerstin-medium.onnx.json"
```

In `.env` sind `TTS_ENGINE=piper` (Default), `TTS_MODEL` (Default: obiger Pfad),
`PIPER_PYTHON` (Default: `python`), `TTS_TIMEOUT_MS` (Default: `30000`),
`TTS_SENTENCE_SILENCE` (Default: `0.25` Sekunden), `TTS_LENGTH_SCALE` (Default:
`1.0`) und `TTS_MAX_CHARS` (Default: `500`) optional. Für ein anderes Python
kann `PIPER_PYTHON` ein absoluter Pfad sein. `TTS_ENGINE=off` schaltet die
Audio-Erzeugung auf dem Server komplett ab.

`TTS_SENTENCE_SILENCE` fügt nach `.`, `!` und `?` eine hörbare Pause ein; höhere
Werte wirken ruhiger, `0` nimmt die Pause wieder heraus. Die Pause steht auch am
Ende einer Chat-Zeile, damit der Übergang zum nächsten Sprecher nicht ohne
Zäsur passiert. `TTS_LENGTH_SCALE` über `1` verlangsamt die Stimme leicht.
`TTS_MAX_CHARS` begrenzt einen Synthese-Chunk konservativ, damit lange
Erzählungen und Check-Ergebnisse nicht zu große WAVs erzeugen, die über den
WebSocket verworfen würden. Der Server teilt Texte an Absatz-/Satz-/Wortgrenzen
und versucht bei zu großem oder fehlgeschlagenem Audio, den Chunk zu verkleinern
und erneut zu erzeugen. Sprecher behalten dabei einen stabilen, aus dem Namen
abgeleiteten Stimm-Charakter.

Danach in Foundry unter _Einstellungen → Moduleinstellungen → Virtual DM_
**Virtual DM: Vorlesen (TTS)** aktivieren und als **TTS-Quelle** _Piper (offline,
Server)_ wählen. _Systemstimmen (Web Speech)_ bleibt als Fallback ohne
Server-Modell verfügbar; _Aus_ deaktiviert das Vorlesen im Modul.

Der Python-Prozess wird beim ersten Bedarf gestartet und hält das Modell im
Speicher. Wiederholte Zeilen werden zwischengespeichert. Fehlt Piper oder das
Modell, laufen Chat und Spielflow normal weiter; es gibt dann nur keine
Audio-Nachrichten. Die Stimme `kerstin-medium` ist CC0, die Piper-Engine selbst
GPL.

`kerstin-medium` hat nur einen Sprecher; die frühere Emotions-Zuordnung pro NPC
entfällt damit und alle Charaktere klingen gleich. Wer die acht Stimmungen
zurückwill, setzt `TTS_MODEL` auf `de_DE-thorsten_emotional-medium.onnx` – diese
Dateien können neben der neuen Stimme im Cache liegen bleiben.

**Troubleshooting:** Klangen Umlaute früher wie „Tilde“ oder „Absatz“, lag das an
Pythons `cp1252`-Stdin unter Windows. Der Helper stellt stdin, stdout und stderr
jetzt auf UTF-8 um und wird zusätzlich mit `-X utf8` / `PYTHONUTF8=1` gestartet.
Nach dem Update oder einer Änderung der `TTS_*`-Werte den Server neu starten.
Bei einem eigenen Starter dieselben Flags verwenden.

### Modul in Foundry installieren

Foundry (Desktop-App) lädt Module aus `<User Data>/Data/modules`. Während der
Entwicklung wird der Modulordner dorthin verlinkt oder kopiert:

```powershell
# Foundry vorher schließen
New-Item -ItemType Junction `
  -Path "$env:LOCALAPPDATA\FoundryVTT\Data\modules\virtual-dm" `
  -Target "<Pfad zum Repo>\packages\module"
```

Danach Foundry starten, das Modul **Virtual DM** in einer D&D-5e-Welt aktivieren
und unter _Einstellungen → Moduleinstellungen → Virtual DM_ die Server-URL
(`ws://127.0.0.1:8787`) und den Token eintragen.

### M2 ausprobieren (PC-Import und Probe-Wurf)

1. Server starten (`pnpm dev:server`) und Foundry verbinden (`Alt+V`).
2. Im Panel einen Charakter auswählen und **PC importieren** klicken. Der Server
   bestätigt mit Name, Stufe, TP und RK.
3. **Wurf-Test** schickt eine Wurf-Anfrage an den Server. Der Server klemmt den
   SG auf 5–30, das Modul würfelt über die dnd5e-API, postet die Würfelkarte in
   den Foundry-Chat und meldet Würfel, Modifikator und Total zurück. Der Server
   leitet daraus Erfolg/Misserfolg ab und postet die Auswertung als „Spielleiter“.
   Dieser Button ist nur ein Entwicklungs-Spike und würfelt direkt; Checks aus
   dem Spiel laufen über das Angebot aus M5.6.

Das Modul liest in M2 ausschließlich (kein Schreiben auf HP, Zustände oder
Inventar) und darf nur würfeln.

Pro Check entstehen genau zwei Chat-Nachrichten: die dnd5e-Würfelkarte und die
„Spielleiter“-Auswertung. Erscheint ein zweiter `1d20 + X`-Wurf, läuft noch ein
alter Modulstand im Speicher – Foundry neu laden (F5), notfalls komplett neu
starten.

### M3-Smoke-Test (Big Pickle und Turn-JSON)

Der OpenCode-Adapter läuft standardmäßig über den **Session-Pfad** des lokalen
OpenCode-Dienstes: Er legt einmalig eine eigene DM-Session an
(`POST /api/session`) und generiert jeden Turn über
`POST /api/session/{id}/generate`. Der Call ist transient und verändert keine
Session-Historie. Der stateless Endpoint `/api/experimental/generate/text`
unterliegt dem Free-API-Limit des Dienstes (HTTP 429) und ist nur noch per
`OPENCODE_MODE=generate` aktiv.

Ohne `OPENCODE_URL` fragt der Server `opencode service status` und liest das
Passwort aus `~/.config/opencode/service.json`. Der Dienst löst Modelle pro
Projektordner auf, deshalb sendet der Adapter `x-opencode-directory`
(Default: Arbeitsverzeichnis, überschreibbar mit `OPENCODE_DIRECTORY`).

```bash
pnpm --filter @virtual-dm/server smoke
```

Der Befehl macht einen echten Modell-Call, validiert die Antwort gegen den
Turn-Contract und gibt Turn, Usage und Rohantwort aus. Bei ungültigem JSON gibt
es einen Retry mit Fehlermeldung, danach einen sicheren Fallback-Turn. Ein
`LLM rate_limit` im Generate-Modus ist kein Codefehler, sondern die Free-Quote
des Endpoints.

### M5 ausprobieren (Taverne mit dem Orchestrator)

1. Kampagnenordner aus der Taverne-Fixture anlegen:

   ```bash
   pnpm --filter @virtual-dm/server seed:tavern
   ```

   Das schreibt `campaign.json` und `adventure.md` nach `CAMPAIGN_DIR`
   (Default: `campaigns/fluesterwald`).

2. In `.env` `MODEL_PROVIDER=opencode`, `MODEL=big-pickle` und
   `CAMPAIGN_DIR=./campaigns/fluesterwald` setzen (relativ zur `.env`-Datei).

3. Server starten (`pnpm dev:server`), Modul bauen (`pnpm build:module`) und
   Foundry neu laden.

4. Im Panel verbinden, einen Charakter importieren und **Szene eröffnen**
   klicken. Danach Aktionen in das Eingabefeld schreiben.

Der Server baut aus Szene, anwesenden NPCs, OGAS, Beziehungen und Wissen ein
Kontextfenster, fragt das Modell nach einem Turn und validiert die Antwort.
Erzählung und NPC-Dialog erscheinen im Panel und als Chat-Nachrichten in
Foundry. Vorgeschlagene Checks werden als Angebot gepostet; gewürfelt wird erst
nach der Wahl von Normal/Vorteil/Nachteil. Erfolg/Misserfolg leitet der Server
aus dem gemeldeten Ergebnis ab. Das Modell schreibt nur Prosa und schlägt Checks
vor – es würfelt nie selbst.

Nach einem Check folgt eine **zweite Erzählung**: Sobald Foundry das Ergebnis
gemeldet hat, postet der Server zuerst die deterministische Auswertung und fragt
das Modell dann gezielt nach der unmittelbaren Konsequenz. Diese Folge-Erzählung
darf keinen neuen Check vorschlagen und keine Werte ändern; sie erscheint wie
jede andere DM-/NPC-Zeile im Panel und im Foundry-Chat. Vorschläge des Modells zu
Beziehungen, Wissen oder Szenenwechsel werden weiterhin protokolliert, aber erst
in M7 angewendet.

### M5.5 ausprobieren (Adressierung und OOC)

Das Eingabefeld kennt drei Absichten:

| Eingabe                         | Bedeutung                        |
| ------------------------------- | -------------------------------- |
| `Ich ziehe mein Schwert.`       | Aktion                           |
| `@Brok Wo warst du?`            | Rede an Brok                     |
| `@Brok, @Mara: Setzt euch.`     | eine gemeinsame Aussage an beide |
| `@DM Wie funktioniert Vorteil?` | OOC-Frage an den Spielleiter     |

- Tippe `@` am Zeilenanfang: Es öffnet sich ein Dropdown mit den anwesenden
  NPCs (Name, Beruf, Bild) und dem Eintrag **Spielleiter (OOC)**. Tippen filtert,
  Pfeiltasten/Enter wählen, `,` hängt direkt `, @` für das nächste Ziel an.
- Namen mit Leerzeichen oder Komma werden als `@[Alte Mara]` eingesetzt.
- `@DM` (auch `@sl`, `@spielleiter`) ist eine reine Regel-/Hintergrundfrage:
  Sie erscheint **nur im Panel**, nicht im Foundry-Chat, löst keinen Wurf aus und
  sieht keine Geheimnisse. OOC und NPC-Ziele lassen sich nicht mischen.
- Eine unbekannte, abwesende oder mehrdeutige Adresse lehnt die **ganze**
  Nachricht ab; der Text bleibt im Feld und das Panel nennt den Grund. Der
  Server parst dieselbe Zeile erneut und hat das letzte Wort.
- Eine Rede an NPCs wird einmal als PC-Chatzeile gepostet; nur die adressierten
  NPCs antworten. Ein führendes `\@` erzwingt eine Aktion mit wörtlichem
  At-Zeichen.

### M5.6/M6 ausprobieren (Check-Angebot, Folge-Erzählung, Farben, TTS)

- **Check-Angebot:** Schlägt das Modell einen Check vor, erscheint über dem Log
  eine Karte mit Label, SG und Grund sowie den Buttons **Normal**, **Vorteil**,
  **Nachteil** und **Abbrechen**. Erst der Klick auf einen Würfelmodus startet
  den Wurf; Abbrechen beendet den Check ohne Wurf. Eine neue Eingabe oder ein
  abgelaufenes Angebot verwirft es.
- **Wurfergebnis:** Nach dem Wurf postet der Spielleiter sofort Augen,
  Modifikator, Total und SG, z. B. „Einschüchtern — Wurf 17 + 4 = 21 gegen
  SG 15: Erfolg.“ Bei Vorteil/Nachteil stehen beide d20-Augen in der Zeile.
- **Folge-Erzählung (M6):** Direkt nach dem Wurfergebnis fragt der Server das
  Modell automatisch nach der Konsequenz. Erfolg und Misserfolg werden
  unterschiedlich erzählt, die NPCs reagieren, und die Folge steht in der
  Historie des nächsten Turns. Schlägt dieser zweite Call fehl, bleibt das
  Wurfergebnis stehen; es wird keine Konsequenz erfunden. Nach **Abbrechen**
  gibt es weder Wurf noch Folge-Erzählung.
- **Sprecherfarben:** PC, Spielleiter und NPCs haben unterschiedliche, feste
  bzw. deterministisch vergebene Farben. Der Log-Hintergrund ist bewusst dunkel,
  damit alle Farben lesbar bleiben.
- **TTS:** In den Moduleinstellungen gibt es **Virtual DM: Vorlesen (TTS)**
  (default aus) und **TTS-Quelle**. _Piper_ lässt den Server Narration,
  NPC-Dialog und OOC-Antworten offline als WAV erzeugen; das Modul spielt die
  Audio-Nachrichten in der Chat-Reihenfolge ab. _Systemstimmen_ nutzt weiterhin
  die Web Speech API (`de-DE`) direkt im Chromium-Renderer. Vertont wird nur, was
  schon im Chat oder Panel sichtbar ist.

Nach Änderungen am Modul `pnpm build:module` ausführen und Foundry neu laden
(F5), sonst läuft der alte Stand aus dem Speicher.

### M7/M8 ausprobieren (Beziehungen, Influence, Abnahme)

- **Beziehungen:** Der NPC-State enthält eine `disposition`
  (`friendly`/`indifferent`/`hostile`, Default `indifferent`) als primäre 5e-
  Haltung; `affinity` (`−10…+10`) bleibt ein sekundärer Verlaufswert. Wird ein
  Missverständnis geklärt, kann das Modell kontrolliert `label`/`notes` und die
  Disposition aktualisieren. Der Server schreibt eine `history` mit Grund und
  Zeitstempel und gibt veraltete Labels nicht mehr als aktuellen Stand in den
  Prompt. Affinität, Wissenszustand, Beziehungen und die öffentliche Turn-Historie
  werden in `campaigns/<name>/` persistiert und nach einem Neustart geladen.
- **Influence:** Bei sozialen Bitten liefert das Turn-JSON ein `influence`-Feld
  mit `npcId`, `interaction` (`per`/`dec`/`itm`/`prf`/`ani`), vorgeschlagener
  `feasibility` und `risk` aus NPC-Sicht (`none`/`minor`/`significant`). Der
  Server berechnet Machbarkeit und SG deterministisch aus Disposition und Risiko:
  `willing` und `unwilling` erzeugen **keinen** Check (das Panel zeigt eine kurze
  Nachricht), nur `hesitant` öffnet das bekannte Check-Angebot mit kanonischem
  SG 15 oder 20. Ein zusätzlicher Modell-Call findet nicht statt.
- **Öffentliche Historie:** `history.json` speichert höchstens 20 kompakte,
  öffentliche Turns; das Promptfenster bleibt auf die letzten 6 Einträge
  begrenzt. `@DM` nutzt dasselbe Fenster, antwortet aber nur im Panel und
  ausschließlich mit öffentlichem Kontext.

**Manuelle Abnahme (Taverne):** PC importieren, Szene starten, mit allen drei
NPCs sprechen, eine soziale Bitte mit `willing`/`hesitant`/`unwilling` auslösen,
Wurf und Folge prüfen, danach den Server neu starten und prüfen, ob
Disposition/Affinität/Wissen und die letzten Turns erhalten blieben. Geheimnisse
dürfen nur nach der definierten Bedingung erscheinen; Foundry würfelt, der DM
erfindet keine Ergebnisse. Im Register „Bekannte NPCs“ prüfen, dass Aussehen,
Kennungen, Begegnungen, Wissen und Quest-Links nach einem Neustart erhalten
bleiben und keine Secrets oder DM-only-Notizen enthalten.

## Status

Aktuell: **M0–M9** abgeschlossen. M1/M2 sind in der Foundry-Desktop-App
abgenommen (PC-Import über `actor.toObject()`, normalisierte Charakter-Sicht,
server-getriggerter Skill-Check mit genau einer dnd5e-Würfelkarte, DM-Auswertung
im Chat). **M3** ist verifiziert: Ein echter Big-Pickle-Call über den
Session-Adapter liefert ein valides Turn-JSON (`fallback: false`, 1 Versuch).
**M4** ist umgesetzt und getestet: Domain-Schemas für Kampagne, PC, NPCs,
Beziehungen, Wissen, Fakten und Szenen; ein dateibasierter Campaign-Store mit
atomaren JSON-Writes und JSONL-Log; ein Foundry-unabhängiger Markdown-Parser,
gegen die Taverne-Fixture getestet. Die Fixture parst ohne Warnungen.
**M5** ist umgesetzt und getestet: Der Orchestrator lädt `adventure.md`, baut
ein szenengroßes Kontextfenster, validiert den Turn-Contract, filtert Dialoge
auf anwesende NPCs, klemmt SG auf 5–30, fordert Würfe über die Bridge an und
protokolliert Aktionen und Turns. Ein Integrationstest führt Import,
Szenenstart, Spieleraktion und Foundry-gewürfelten Check über den echten
WebSocket-Hub aus. **M5.5** ist umgesetzt und getestet: ein gemeinsamer Parser
für Aktion/Rede/OOC, atomare Auflösung mehrerer Ziele, ein gefiltertes
`@`-Dropdown mit Verkettung und Szenenkopf, PC-Redechatzeile sowie ein eigener
OOC-Pfad ohne Geheimnisse, aber mit den letzten öffentlichen Turns als Bezug. **M5.6** ist umgesetzt und
getestet: Checks sind serverseitige Angebote mit Würfelwahl und Ablaufzeit,
Wurfergebnisse nennen alle d20-Augen und das Total, Sprecherfarben sind
kontrastreich, und TTS nutzt optionale Systemstimmen. **M6** ist umgesetzt und
getestet: Nach einem Wurf folgt ein zweiter, engerer Modell-Call, der nur die
unmittelbare Konsequenz erzählt (`TurnAftermathSchema`). Der Call sieht die
finalen Würfel, darf aber keinen neuen Check vorschlagen und keine Werte ändern;
sein Ergebnis wird als eigener `aftermath`-Eintrag in die Turn-Historie
übernommen. Scheitert er, bleibt das deterministische Wurfergebnis stehen.
**M7** ist umgesetzt und getestet: NPC-State (Affinität, Wissen, Disposition
und kontrollierte Beziehungs-/Label-Updates mit History) wird atomar
persistiert, veraltete Labels erscheinen nicht mehr im Prompt, soziale
Influence wird serverseitig aus Disposition und Risiko klassifiziert (Check nur
bei `hesitant`), und die öffentliche Turn-Historie überlebt einen Neustart in
einem begrenzten `history.json`-Ringpuffer. **M8** ist dokumentiert und durch
`pnpm typecheck`, `pnpm test` und `pnpm build` abgesichert; die Foundry-Abnahme
der Taverne steht als manuelle Checkliste oben. **M9** ist umgesetzt und
getestet: Das Turn-JSON darf öffentliche Profil-/Quest-Vorschläge enthalten, die
der Server gegen die tatsächliche Narration/Dialoge filtert. Profile und Quests
werden in `profiles/` bzw. `quests/` persistiert, als `knownNpcs` beim Connect und
nach Turns/Aftermath ans Panel gesendet und dort im Register „Bekannte NPCs“
dargestellt; GM-Geheimnisse, Ziele und verborgene Wissenszustände bleiben
ausgeschlossen. Die visuelle Foundry-Prüfung des Registers steht noch aus.
**Piper-TTS** ist umgesetzt und getestet: Der Server erzeugt öffentliche Chat-
und OOC-Zeilen offline mit dem lokalen Thorsten-Modell, sendet die WAVs in Chunks
als `ttsAudio` (Protokoll v5), und das Modul spielt sie in der richtigen
Reihenfolge ab. Die Systemstimme bleibt als `ttsMode: "system"`-Fallback erhalten.
Die akustische Abnahme in der Foundry-Desktop-App steht noch aus.
