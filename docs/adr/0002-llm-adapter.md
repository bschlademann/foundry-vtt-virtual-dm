# ADR-0002: KI nur für Text, austauschbarer LLM-Adapter mit strukturiertem Output

- **Status:** akzeptiert
- **Datum:** 2026-12-10

## Kontext

Das Sprachmodell soll Dialog und Narration erzeugen. Alles, was deterministisch
lösbar ist – Würfeln, Erfolgsprüfung, Zustandsänderungen, Regelgrenzen – gehört
nicht ins Modell. Außerdem soll das Modell austauschbar bleiben: kostenlos über
Big Pickle/OpenCode, später optional lokal über Ollama oder über andere
OpenAI-kompatible Endpunkte.

## Entscheidung

1. **Trennung von Entscheidung und Formulierung.** Der Server entscheidet über
   Checks, validiert Grenzen (DC 5–30, Affinität −10…+10) und wendet
   Zustandsänderungen an. Das Modell liefert nur strukturierte Vorschläge als
   JSON und formuliert Prosa.
2. **Strukturierter Output.** Jede Modellantwort wird gegen ein Zod-Schema
   validiert. Bei ungültigem JSON gibt es genau einen Retry mit Fehlermeldung,
   danach einen kontrollierten Fallback.
3. **Adapter-Schnittstelle.** Der Server spricht nur mit einer
   `LlmAdapter`-Schnittstelle. Geplante Implementierungen:
   - `MockAdapter` – gescriptet, für Tests und Offline-Entwicklung.
   - `OpenCodeAdapter` – Big Pickle über OpenCode SDK/Server (Default).
   - `OpenAICompatibleAdapter` – Ollama, OpenRouter und ähnliche Endpunkte.
4. **Big Pickle als Default**, aber nicht als harte Abhängigkeit. Der Provider
   wird über `MODEL_PROVIDER` und `MODEL` konfiguriert.

## Konsequenzen

**Positiv**

- Das Modell kann keine Würfe fälschen und keine Regelgrenzen überschreiten.
- Tests laufen deterministisch mit dem `MockAdapter`, ohne Netzwerk.
- Ein Modellwechsel ist eine Konfigurationsfrage, keine Codeänderung.

**Negativ / Aufwand**

- Zwei Modellaufrufe bei Checks (Vorschlag + Narration des Ergebnisses).
- Prompt- und Schema-Pflege ist echte Arbeit und muss getestet werden.
- Big-Pickle-Free-Calls können Rate-Limits oder Datenverwertungshinweise haben;
  deshalb bleibt der Adapter austauschbar.
