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
  • Würfe / ChatMessage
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

Voraussetzungen: Node ≥ 22 und pnpm.

```bash
pnpm install
pnpm test        # Vitest
pnpm typecheck   # tsc über alle Pakete
pnpm build:module # Foundry-Modul nach packages/module/dist bündeln
pnpm dev:server   # WebSocket-Server starten
```

Konfiguration: `.env.example` nach `.env` kopieren, `TOKEN` setzen und in den
Moduleinstellungen denselben Token eintragen.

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
3. **Check testen** schickt eine Wurf-Anfrage an den Server. Der Server klemmt den
   SG auf 5–30, das Modul würfelt über die dnd5e-API, postet die Würfelkarte in
   den Foundry-Chat und meldet nur das Ergebnis zurück. Der Server leitet daraus
   Erfolg/Misserfolg ab und postet die Auswertung als „Spielleiter“.

Das Modul liest in M2 ausschließlich (kein Schreiben auf HP, Zustände oder
Inventar) und darf nur würfeln.

Pro Check entstehen genau zwei Chat-Nachrichten: die dnd5e-Würfelkarte und die
„Spielleiter“-Auswertung. Erscheint ein zweiter `1d20 + X`-Wurf, läuft noch ein
alter Modulstand im Speicher – Foundry neu laden (F5), notfalls komplett neu
starten.

### M3-Smoke-Test (Big Pickle und Turn-JSON)

Der OpenCode-Adapter nutzt die lokale v2-HTTP-API des OpenCode-Dienstes
(`/api/experimental/generate/text`) mit Basic Auth. Ohne `OPENCODE_URL` fragt der
Server `opencode service status` und liest das Passwort aus
`~/.config/opencode/service.json`. Der Dienst löst Modelle pro Projektordner auf,
deshalb sendet der Adapter `x-opencode-directory` (Default: Arbeitsverzeichnis,
überschreibbar mit `OPENCODE_DIRECTORY`).

```bash
pnpm --filter @virtual-dm/server smoke
```

Der Befehl macht einen echten Modell-Call, validiert die Antwort gegen den
Turn-Contract und gibt Turn plus Rohantwort aus. Bei ungültigem JSON gibt es
einen Retry mit Fehlermeldung, danach einen sicheren Fallback-Turn. Ist die
Free-Quote des Modells erschöpft, endet der Test mit `LLM rate_limit` und der
verbleibenden Wartezeit; das ist kein Codefehler.

## Status

Aktuell: **M0–M2** abgeschlossen und in der Foundry-Desktop-App abgenommen
(PC-Import über `actor.toObject()`, normalisierte Charakter-Sicht,
server-getriggerter Skill-Check mit genau einer dnd5e-Würfelkarte, DM-Auswertung
im Chat). **M3** ist implementiert (Turn-Vertrag, Adapter für Mock/OpenCode/
OpenAI-kompatibel, Retry + Fallback, Smoke-Test); der echte Big-Pickle-Call
wartet noch auf freie Free-Quote.
