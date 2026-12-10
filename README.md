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

## Status

Aktuell: **M0** abgeschlossen, **M1** implementiert (Panel, WebSocket-Bridge,
Token-Handshake, Reconnect) – Verifikation in der Foundry-Desktop-App steht aus.
Nächste Schritte: M1 im Foundry abnehmen, danach M2 (PC-Import, Checks, Chat).
