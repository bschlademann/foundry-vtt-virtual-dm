# ADR-0001: Foundry-Modul als Brücke plus externer lokaler Server

- **Status:** akzeptiert
- **Datum:** 2026-12-10

## Kontext

Der Virtual DM soll Szenen aus Markdown-Abenteuern leiten, NPCs verkörpern und
Würfe sowie Regelauswertung in Foundry VTT ausführen. Foundry läuft als
Desktop-App auf demselben Rechner wie der DM-Server.

Zur Debatte standen zwei grundsätzliche Varianten:

1. **Alles im Foundry-Modul** – Logik, KI-Aufrufe und Zustand leben im
   Electron-Renderer.
2. **Foundry-Modul als Brücke + externer lokaler Server** – das Modul bleibt
   dünn, die Orchestrierung läuft in einem eigenen Node-Prozess.

## Entscheidung

Wir setzen auf **Variante 2**:

- Das Foundry-Modul stellt ein Chat-Panel bereit, importiert Spielercharaktere,
  führt Würfe über die Foundry-API aus und postet Nachrichten in den Foundry-Chat.
- Ein externer Server (Node/TypeScript) verbindet sich per WebSocket mit dem
  Modul. Er baut den Prompt-Kontext, ruft das Sprachmodell auf, validiert die
  Antwort, verwaltet den Kampagnenzustand und persistiert ihn als JSON.
- Das Modell formuliert Prosa und schlägt Checks vor. **Würfel, Regelauswertung
  und Zustandsänderungen entscheidet der Server bzw. Foundry.**

## Konsequenzen

**Positiv**

- KI-Keys und Modellaufrufe bleiben außerhalb des Foundry-Clients.
- Orchestrierung, Parser und Zustand sind in normalem TypeScript testbar.
- Weitere Clients (Web, Discord) und andere Modelle sind später leicht anbindbar.
- Das Foundry-Modul bleibt klein und wartbar.

**Negativ / Aufwand**

- Zwei Prozesse statt einem: Der DM-Server muss zusätzlich gestartet werden.
- Eine WebSocket-Brücke mit Handshake, Token und Reconnect muss gebaut werden.
- Für den Solo-MVP muss die Foundry-Desktop-App offen bleiben.

## Alternativen

- **Alles im Modul:** verworfen, weil Modell-Keys, Logik und Tests im
  Browser-Kontext schlechter beherrschbar sind und der Electron-Renderer kein
  guter Ort für einen Orchestrator ist.
