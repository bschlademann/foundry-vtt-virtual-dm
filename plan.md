# Virtual DM für Foundry VTT – Plan

**Status:** v1.1, entschieden (Foundry Desktop-App präzisiert)  
**Datum:** 2026-12-10  
**Ziel:** Ein virtueller DM für Foundry VTT v14 + D&D 5e, der eine Szene end-to-end leitet, NPCs mit OGAS und Gedächtnis verkörpert und Würfe in Foundry ausführt.

---

## 1. Leitentscheidungen

| Bereich | Entscheidung |
|---|---|
| System | Foundry VTT **14.371** + **D&D 5e (5.x)** |
| Architektur | Foundry-Modul als Brücke + externer lokaler Server |
| KI | **Big Pickle** via OpenCode SDK/Server, Adapter austauschbar |
| MVP | **Eine Szene end-to-end** (Taverne), **ein PC** |
| Spielerzahl | **Solo** – Foundry-Desktop-App ist GM und Spieler |
| Eingabe | Eigenes Chat-Panel im Modul |
| Ausgabe | Panel **und** Foundry-Chat (Sprecher = NPC/GM) |
| Sheet-Zugriff | **Nur lesen + würfeln** |
| Persistenz | JSON im Kampagnenordner |
| Sprache | Deutsch, englische Regelbegriffe erlaubt |
| NPCs | **OGAS** Pflicht, gerichtete Beziehungen, Fakten + Überzeugungen |
| Abenteuer | **Markdown + Mini-Parser** |
| Versionierung | **Git**, atomare Commits, **Conventional Commits** |

### OGAS

Jeder NPC braucht vier Pflichtfelder:

- **Occupation** – Was tut die Person standardmäßig?
- **Goal** – Welches Ziel verfolgt sie, auch über die Occupation hinaus?
- **Attitude** – Wie verhält sie sich, wenn weder Occupation noch Goal sie lenken?
- **Stake** – Wie stark weicht sie von den drei anderen Faktoren ab, wenn etwas auf dem Spiel steht?

---

## 2. Ziele und Nicht-Ziele

### Ziele (MVP)

- Einen D&D-5e-Charakter aus Foundry importieren.
- Eine vorbereitete Szene aus Markdown laden und spielen.
- NPCs mit OGAS, Beziehungen und Wissen glaubwürdig verkörpern.
- Spieleraktionen über ein eigenes Panel entgegennehmen.
- Notwendige Würfe **in Foundry** ausführen und Ergebnisse in die Narration einbinden.
- Narration und Dialoge im Panel **und** im Foundry-Chat ausgeben.
- Zustände (Affinität, Wissen) persistent speichern.

### Nicht-Ziele (MVP)

- Mehrere Szenen oder Szenenübergänge.
- Vollständiger Abenteuer-Parser für beliebige Markdown-Abenteuer.
- Schreibzugriff auf Charakterbögen (HP, Zustände, Inventar).
- Kampf mit Initiative, Trefferpunkten und Gegnern.
- Mehrere Spieler oder Remote-Clients.
- Voice, Bilder, Embeddings/Retrieval.
- Verteilung als öffentliches Foundry-Modul.

---

## 3. Architektur

```text
┌──────────────────────────────────────────────┐
│ Foundry VTT v14 Desktop-App (Electron, Solo) │
│  virtual-dm Modul                            │
│   • Chat-Panel (ApplicationV2)               │
│   • Actor-Import (PC)                        │
│   • Würfe ausführen (dnd5e / Roll)           │
│   • ChatMessage posten (Sprecher = NPC/GM)   │
└──────────────────┬───────────────────────────┘
                   │ WebSocket 127.0.0.1 + Token
┌──────────────────▼───────────────────────────┐
│ Virtual-DM Server (Node/Bun + TypeScript)    │
│   • WS-Hub & Command-Handler                 │
│   • Orchestrator (Turn-Loop)                 │
│   • Context-Builder                          │
│   • LLM-Adapter (Mock/OpenCode/OpenAI-kompat.)│
│   • Campaign-Store (JSON) + Markdown-Parser  │
└──────────────────┬───────────────────────────┘
                   │ OpenCode SDK / API
             Big Pickle (kostenlos)
```

**Prinzip:** Der Server entscheidet über Regeln, Würfe und State. Das Modell formuliert Prosa und schlägt Checks vor. Das Modul führt Foundry-Aktionen aus und zeigt Texte an.

**Warum externer Server?**

- KI-Aufrufe und Keys bleiben aus dem Foundry-Client (Electron-Renderer).
- Orchestrierung, Parser und State sind in normalem TypeScript testbar.
- Später sind weitere Clients (Web, Discord) möglich.
- Das Foundry-Modul bleibt dünn und wartbar.

---

## 4. Datenmodell

**Grundsatz: Daten lokal, Kontext auf Abruf.** NPC-Dossiers, Beziehungen,
Fakten und Historie sind der Speicher der Kampagne und liegen vollständig auf
der Platte. Pro Turn bekommt das Modell nur den Ausschnitt, der für die aktuelle
Szene relevant ist. Nichts bleibt „nur im Kontext“: Was das Modell wissen soll,
wird aus lokalen Daten ausgewählt und bei Bedarf nachgeladen. Das hält Prompts
klein, macht Wissen prüfbar und erlaubt später Retrieval (Szenenbezug, Tags,
Beziehungen) statt alles dauerhaft mitzuschleppen.

### 4.1 Kampagne

```json
{
  "schemaVersion": 1,
  "id": "fluesterwald",
  "name": "Der Flüsterwald",
  "system": "dnd5e",
  "systemVersion": "5.x",
  "foundryVersion": "14.371",
  "currentSceneId": "taverne",
  "createdAt": "2026-12-10T18:00:00Z"
}
```

### 4.2 Spielercharakter (PC)

Aus Foundry importiert:

- `foundryActorId`
- `importedAt`
- `foundryVersion`
- `raw` – vollständiges `actor.toObject()` für Re-Imports
- `sheet` – normalisierte Sicht für Prompts:
  - Name, Bild, Level, Klasse, Spezies
  - HP, AC, Attribute, Rettungswürfe
  - Skills und Übungen
  - relevante Items/Ausrüstung

Der Prompt bekommt nur `sheet`, nie das rohe Foundry-Objekt.

### 4.3 NPC

```json
{
  "id": "brok",
  "name": "Brok",
  "img": "assets/brok.webp",
  "foundryActorId": null,
  "ogas": {
    "occupation": "Söldner, angeheuert als Karawanenwache",
    "goal": "Schulden bei der Wirtin begleichen und neue Arbeit finden",
    "attitude": "Mürrisch, misstrauisch; wird laut, wenn er sich bedrängt fühlt",
    "stake": "Verliert er sein Gesicht vor den Gästen, wird er handgreiflich"
  },
  "secrets": ["Hat die Karawane selbst verraten"],
  "locationId": "taverne",
  "present": true
}
```

`ogas.attitude` beschreibt Persönlichkeit/Spielweise (OGAS), **nicht** die
mechanische 5e-Sozialhaltung. Die soziale Haltung gegenüber dem SC steht als
`disposition` in der Beziehung (§4.4).

### 4.4 Beziehung (gerichtet)

```json
{
  "fromId": "brok",
  "toId": "pc-aelin",
  "disposition": "indifferent",
  "affinity": -2,
  "kind": "rivalry",
  "label": "hält sie für eine Stadtwache",
  "notes": "Wurde von ihr vor der Wirtin bloßgestellt",
  "history": [
    {
      "disposition": "indifferent",
      "delta": -2,
      "reason": "Vor der Wirtin gedemütigt",
      "at": "2026-12-10T19:12:00Z"
    }
  ]
}
```

Regeln:

- **Disposition (primär, 5e):** soziale Haltung des NPC zum SC. Erlaubte Werte:
  `friendly`, `indifferent`, `hostile`. Default `indifferent`.
  - `friendly`: will helfen/Erfolg des SC; kleine Risiken/Opfer oft ohne Check,
    größere brauchen einen passenden Influence-Check.
  - `indifferent`: kein Grund zu helfen oder zu schaden; Hilfe hängt von Bitte,
    Risiko und überzeugender Interaktion ab.
  - `hostile`: arbeitet gegen den SC oder verweigert Hilfe; manche Bitten sind
    bis zu einem Haltungswechsel unmöglich (kein sinnvoller Influence-Check).
- **Affinität (sekundär):** −10 … +10, Default 0. Langsamer Verlaufswert über
  mehrere Interaktionen/starke Momente; kann einen Dispositionswechsel begründen,
  ersetzt ihn aber nicht. (Nicht bei jeder kleinen Interaktion „zählen“.)
- **Beziehungstyp:** getrennt von Disposition/Affinität.
  - `kind`: `kinship`, `employment`, `debt`, `rivalry`, `romance`, `other`
  - `label`: freier Text, z. B. „Vater", „Arbeitgeber", „schuldet Geld"
- **Gerichtet:** Brok → Aelin ist nicht dasselbe wie Aelin → Brok.
- Für gegenseitige Beziehungen werden zwei Kanten angelegt.
- **Aktualisierung:** Wird ein Missverständnis geklärt oder die Haltung ändert
  sich, aktualisiert der Server `disposition` und bei Bedarf `label`/`notes`
  kontrolliert und schreibt einen `history`-Eintrag (`reason`, `at`, ggf. Delta/
  Disposition). Veraltete Labels (z. B. „hält SC für Stadtwache“) dürfen nicht
  als aktueller Stand im Prompt verbleiben.
- Jeder NPC hat eine Liste der Personen, die er kennt – die „Liste mit NPCs, die sie kennen".

### 4.5 Fakten und Wissen

**Fakt (kampagnenweit):**

```json
{
  "id": "karawane-ziel",
  "text": "Die Karawane wollte nach Thornwald.",
  "truth": true,
  "secret": true
}
```

**Wissen eines NPCs:**

```json
{
  "npcId": "brok",
  "factId": "karawane-ziel",
  "state": "knows",
  "source": "selbst gesehen"
}
```

Zustände:

- `knows` – weiß es und glaubt, dass es wahr ist
- `believes` – glaubt etwas Falsches
- `suspects` – ahnt es, ist unsicher
- `unaware` – weiß nichts davon

So können NPCs irren oder lügen, ohne die objektive Wahrheit zu verlieren.

### 4.6 Szene

```json
{
  "id": "taverne",
  "name": "Taverne „Zum Grünen Drachen“",
  "location": "Gasthaus am Waldrand",
  "objective": "Finde heraus, wohin die Karawane wollte.",
  "mood": "Rauchig, angespannt, Regen gegen die Fenster.",
  "description": "Der Regen prasselt gegen die Butzenscheiben...",
  "presentNpcIds": ["brok", "mara", "vael"],
  "secrets": ["Vael ist ein Spitzel der Waldräuber"],
  "ended": false
}
```

### 4.7 LLM-Turn-Contract

```json
{
  "narration": "Brok mustert dich von oben bis unten.",
  "dialogue": [
    { "npcId": "brok", "text": "Was willst du, Stadtwache?" }
  ],
  "check": {
    "actorId": "pc-aelin",
    "type": "skill",
    "skill": "itm",
    "dc": 14,
    "reason": "Brok einschüchtern"
  },
  "state": {
    "affinity": [
      {
        "fromId": "brok",
        "toId": "pc-aelin",
        "delta": -1,
        "reason": "Fühlt sich bedroht"
      }
    ],
    "knowledge": [
      {
        "npcId": "brok",
        "factId": "karawane-ziel",
        "state": "suspects"
      }
    ]
  },
  "scene": {
    "ended": false
  }
}
```

- Zod-validiert.
- Skill- und Attribut-Keys folgen dem Wire-Protokoll (`itm`, `prc`, `str`, …), nicht freien englischen Namen.
- Bei ungültigem JSON: ein Retry mit Fehlermeldung, danach kontrollierter Fallback.
- `check` ist optional.
- `state` ist optional, aber strikt validiert.
- IDs müssen auf bekannte Entitäten verweisen.

**Erweiterung für M7 (Influence/Beziehung, schema-spezifiziert):**

- `state.affinity[]` bleibt für kleine, nachvollziehbare Affinitätsdeltas.
- Zusätzlich kann das Modell kontrollierte Beziehungsupdates vorschlagen (z. B.
  `disposition`, `label`, `notes`, `reason`), damit geklärte Missverständnisse
  nicht als veraltetes Label im NPC-State hängen bleiben.
- Für Influence-Checks kann das Modell die Interaktion strukturiert einordnen
  (`interaction`: `per`/`dec`/`itm`/`prf`/`ani` gemäß Skill-Whitelist,
  `feasibility`: willing/hesitant/unwilling, `risk`: none/minor/significant).
  Der Server validiert und setzt daraus deterministisch die Konsequenz fest
  (kein Check bei willing/unwilling, Check nur bei hesitant, DC 15/20).

### 4.8 PC-sichtbares NPC-Gedächtnis (M9)

Problem: Der DM darf nicht „der Zwerg“ sagen, wenn sowohl der PC als auch ein
NPC Zwerge sind. Der SC wird immer als **du** (oder beim Namen, wenn eindeutig)
bezeichnet. Ein NPC wird beim **ersten Auftreten in einer Szene** namentlich und
mit einer kurzen, öffentlichen Beschreibung eingeführt; danach dürfen etablierte
Kennungen („der Zwerg am Wandtisch“) benutzt werden, solange sie eindeutig
bleiben. Das ist eine Prompt-Regel (kein Retry, kein Ablehnen des Turns).

Der Spieler soll sich nach einer Pause schnell wieder zurechtfinden. Dafür gibt
es getrennt vom DM-NPC-State ein **PC-sichtbares Profil** pro NPC:

```json
{
  "npcId": "brok",
  "appearance": "Kräftiger Zwerg mit wettergegerbtem Gesicht und rußiger Kleidung.",
  "aliases": ["der Zwerg am Wandtisch"],
  "firstSeen": { "sceneId": "taverne", "at": "2026-12-19T18:12:00Z", "turnId": "turn_..." },
  "lastSeen": { "sceneId": "taverne", "at": "2026-12-19T18:20:00Z", "turnId": "turn_..." },
  "knowledge": [
    {
      "text": "Brok bewacht die Karawane und sitzt am Wandtisch.",
      "sceneId": "taverne",
      "at": "2026-12-19T18:12:00Z",
      "turnId": "turn_..."
    }
  ],
  "questIds": ["q-karawane"]
}
```

- Gespeichert als `campaigns/<id>/profiles/<npcId>.json`, Zod-validiert und
  atomar geschrieben. Das Profil enthält **nur öffentliche** Informationen;
  `secrets`, `ogas.goal/stake`, NPC-Wissenszustände und DM-Notizen bleiben
  vollständig draußen.
- `appearance` und `aliases` werden beim ersten Auftreten aus der Narration
  übernommen (fehlt die Beschreibung, bleibt das Feld „noch nicht beschrieben“).
  `knowledge` ist eine kurze, deduplizierte Liste mit Szene/Zeit/Turn-Quelle.
- Quests sind eine eigene Entität in `campaigns/<id>/quests/<id>.json`:

```json
{
  "id": "q-karawane",
  "title": "Wohin fuhr die Karawane?",
  "status": "open",
  "summary": "Öffentlich bekannter Auftrag: Das Ziel der Karawane herausfinden.",
  "npcIds": ["brok", "mara"],
  "sceneId": "taverne"
}
```

- `status`: `open | active | completed | failed`. `summary` ist öffentlich;
  geheime Quest-Ziele gehören in `facts`/`secrets`, nicht hierher. Das Profil
  zeigt nur die verknüpften Titel/Status, nicht den vollen Quest-Text.
- Das Turn-JSON darf Profile/Quests **vorschlagen**, nie selbst setzen:

```json
"state": {
  "profiles": [
    {
      "npcId": "brok",
      "appearance": "Kräftiger Zwerg mit wettergegerbtem Gesicht.",
      "aliases": ["der Zwerg am Wandtisch"],
      "knowledge": ["Brok sitzt bewaffnet am Wandtisch."],
      "questIds": ["q-karawane"]
    }
  ],
  "quests": [
    {
      "id": "q-karawane",
      "title": "Wohin fuhr die Karawane?",
      "status": "open",
      "summary": "Das Ziel der Karawane herausfinden.",
      "npcIds": ["brok"]
    }
  ]
}
```

- Der Server validiert IDs, klemmt Längen/Anzahlen, verwirft Duplikate und
  filtert alles, was nicht aus öffentlichem Kontext stammt. Änderungen werden
  mit `reason`/`at` geloggt; es gibt keinen zusätzlichen LLM-Call.
- Das Foundry-Panel erhält ein Register **„Bekannte NPCs“** mit Liste und
  Detailansicht: Aussehen, Kennungen, erste/last Begegnung, „Was ich weiß“ und
  verknüpfte Quests. Die Daten kommen als `knownNpcs`-Nachricht beim Connect und
  nach jedem Turn/Aftermath; ein Neustart ändert nichts daran.

---

## 5. Abenteuer-Markdown

### 5.1 Zielformat

````markdown
---
format: virtual-dm-adventure
version: 1
title: "Der Flüsterwald"
system: dnd5e
language: de
start: taverne
---

# Taverne „Zum Grünen Drachen“

```yaml
type: scene
id: taverne
objective: "Finde heraus, wohin die Karawane wollte."
mood: "Rauchig, angespannt, Regen gegen die Fenster."
present: [brok, mara, vael]
```

Der Regen prasselt gegen die Butzenscheiben. Hinter dem Tresen...

## NPC: Brok

```yaml
type: npc
id: brok
ogas:
  occupation: "Söldner, angeheuert als Karawanenwache"
  goal: "Schulden bei der Wirtin begleichen"
  attitude: "Mürrisch, misstrauisch, laut wenn bedrängt"
  stake: "Gesichtsverlust vor den Gästen"
knowledge:
  - fact: karawane-ziel
    state: knows
relationships:
  - to: pc
    affinity: -2
    kind: rivalry
    label: "hält den SC für eine Stadtwache"
secrets:
  - "Hat die Karawane verraten."
```

Brok sitzt mit dem Rücken zur Wand, die Hand am Krug.

## Fakten

```yaml
type: facts
items:
  - id: karawane-ziel
    text: "Die Karawane wollte nach Thornwald."
    truth: true
    secret: true
```
````

### 5.2 Parser-Regeln

Der Mini-Parser nutzt `gray-matter` für Frontmatter und einen einfachen Scanner für Überschriften und YAML-Blöcke. Kein vollständiger Markdown-AST.

1. YAML-Frontmatter → Abenteuer-Metadaten.
2. `#` → Szene; der folgende YAML-Block muss `type: scene` haben.
3. `##` → Entität; der folgende YAML-Block hat `type: npc | location | check | facts`.
4. Prosa nach dem YAML-Block → Beschreibung/Vorlesetext.
5. `pc` ist ein Platzhalter und wird beim Szenenstart auf den importierten SC aufgelöst.
6. Nach dem Parsen werden Referenzen validiert:
   - `present` → bekannte NPC-IDs
   - `to` → bekannte PC-/NPC-IDs
   - `fact` → bekannte Fakt-IDs
7. Unbekannte Felder → Warnung.
8. Unbekannte Typen → übersprungen, mit Warnung.
9. `version` ermöglicht Migrationen.
10. Der Parser ist Foundry-unabhängig und wird gegen die Taverne getestet.

### 5.3 Generik und Import

- Parser, Store und Orchestrator enthalten keine inhaltlich fest verdrahteten
  Abenteuerdetails (keine festen NPC-/Szenen-/Fakt-IDs eines konkreten
  Abenteuers). Sie arbeiten formatbasiert nach 5.1/5.2 und lesen Daten aus dem
  konfigurierten `CAMPAIGN_DIR`.
- Ein neues Abenteuer wird als eigener Kampagnenordner
  (`campaigns/<slug>/campaign.json` + `adventure.md`, optional persistierte
  State-Dateien) angelegt und über `CAMPAIGN_DIR` geladen. Der Import ist damit
  nicht auf „Flüsterwald/Taverne“ festgelegt, sondern auf das dokumentierte
  Format.
- Konkrete Tavernendetails („Zum Grünen Drachen“, Brok/Mara/Vael usw.) gehören
  nur in Beispieldaten, Fixtures, Seed-Skripte und Tests (z. B.
  `packages/server/src/adventure/fixtures/taverne.md`,
  `packages/server/src/scripts/seed-tavern.ts`), nicht in Parser-/Store-/
  Orchestrator-Laufzeitcode.
- Der Config-Default `CAMPAIGN_DIR=./campaigns/fluesterwald` ist nur ein
  Beispiel-Default und muss für andere Abenteuer überschrieben werden.

---

## 6. Turn-Loop

1. Spieler tippt eine Aktion ins Panel.
2. Modul sendet `playerAction` per WebSocket.
3. Server baut den Kontext:
   - Szene und Ziel
   - anwesende NPCs inkl. OGAS
   - Beziehungen der anwesenden NPCs zum SC
   - relevantes Wissen und Geheimnisse
   - letzte 6–10 Turns
4. **LLM-Call #1** → strukturierte Antwort.
5. Wenn `check` gesetzt ist:
   - Server postet Narration/Dialog und danach ein `checkOffer` (Label, SG, Grund,
     Ablaufzeit) an das Panel.
   - Das Panel zeigt **Normal / Vorteil / Nachteil / Abbrechen**; gewürfelt wird
     erst nach der Wahl.
   - Modul sendet `checkDecision`; bei `cancel` endet der Check ohne Wurf.
   - Server sendet `rollCheck` inklusive Modus ans Modul.
   - Modul würfelt über die Foundry-/dnd5e-API.
   - Modul postet eine Würfelkarte in den Foundry-Chat.
   - Modul sendet alle d20-Augen, Modifikator, Total und Modus zurück.
   - Server postet sofort die Wurfdetails (Augen, Modifikator, Total, SG) und das
     Verdikt als DM-Chatzeile und Panel-Eintrag.
6. **LLM-Call #2** mit dem Wurfergebnis → nur Narration/Dialog der unmittelbaren
   Konsequenz (kein neuer Check, keine State-Änderung).
7. Server validiert das Ergebnis, wendet erlaubte State-Änderungen an (M7) und persistiert sie atomar.
8. Modul zeigt die Antwort im Panel und postet sie als Foundry-Chatnachricht mit korrektem Sprecher.

Ohne Check: nur ein LLM-Call.

**Kontext ist ein Fenster, kein Speicher.** Der Context-Builder liest NPCs,
Beziehungen und Fakten aus den lokalen Kampagnendaten und nimmt nur auf, was für
diese Szene und diese Aktion gebraucht wird. Die Historie bleibt auf die letzten
6–10 Turns begrenzt; ältere Ereignisse werden zusammengefasst oder als Fakten
persistiert und später gezielt nachgeladen.

Für OOC-Rückfragen und Neustarts wird ein **kompakter öffentlicher Turn-Verlauf**
separat persistiert (nur öffentliche Felder: Aktion/Rede, DM-Narration, NPC-Dialog,
Check-Outcome; keine Secrets, keine Wissenszustände/Goals/Stakes, keine Roh-Prompts).
Persistenz ist ein begrenzter Ringpuffer, das Prompt-Fenster bleibt trotzdem klein
(z. B. letzte 6 Turns pro Anfrage). Dadurch kann `@DM` nach Neustart auf jüngste
öffentliche Aussagen Bezug nehmen, ohne den kompletten Chat mitzusenden.

Zusätzlich wird die Historie in eine **wiki-ähnliche Wissensstruktur** überführt
(Personen, Orte, Szenen, Quests/Fakten) mit gegenseitigen Verlinkungen. Für
Fragen nach Vergangenem oder zu bekannten NPCs werden nur passende Wiki-Seiten
und wenige relevante Turn-Ausschnitte geladen, nicht die komplette History.

### 6.1 Adressierung im Panel (`@`)

Eine Panel-Zeile hat genau eine Absicht. Der führende `@`-Block entscheidet sie:

| Eingabe | Bedeutung |
|---|---|
| `Ich ziehe mein Schwert.` | Aktion (keine Adresse) |
| `@Brok Wo warst du?` | Rede an Brok |
| `@Brok, @Mara: Setzt euch.` | **eine** gemeinsame Aussage an beide |
| `@[Alte Mara] Hallo` | Name mit Leerzeichen/Komma in Klammern |
| `@DM Wie funktioniert Vorteil?` | OOC-Frage an den Spielleiter |
| `\@Brok ist nur ein Name.` | wörtliches `@` in einer Aktion |

- Mentions zählen **nur am Zeilenanfang**. `Ich sage @Brok, dass …` bleibt eine
  Aktion; die Unterscheidung Aktion/Rede ist damit eindeutig.
- Mehrere Ziele werden mit Komma getrennt (max. 10) und als **eine** Aussage
  behandelt: eine PC-Chatzeile, ein sozialer Check, alle Ziele im Prompt und in
  der Historie.
- `@dm`, `@DM`, `@sl` und `@spielleiter` sind reserviert (case-insensitiv) und
  nicht mit NPC-Zielen kombinierbar.
- Treffer: exakte ID, dann exakter Name (case-insensitiv), dann eindeutiger
  Präfix. Unbekannt, mehrdeutig, abwesend oder doppelt → die **ganze** Nachricht
  wird abgelehnt; es wird nie teilweise gesendet.
- Das Dropdown öffnet nur am Eingabestart bei `@`, filtert beim Tippen, blendet
  bereits gewählte NPCs aus und bietet „Spielleiter (OOC)“ separat an. Auswahl
  setzt `@Name ` bzw. `@[Name] ` ein; `,` oder Klick auf ein weiteres Ziel hängt
  `, @` an (Verkettung).
- Das Panel prüft die Zeile lokal (gleicher Parser wie der Server), behält sie
  bei Fehlern im Feld und zeigt den Grund. Der Server parst autoritativ erneut.

**Rede:** Die exakt gesprochenen Worte werden **einmal** als PC-Chatzeile
(Alias/Actor/Bild des importierten SC) gepostet. Nur die adressierten NPCs dürfen
im Turn antworten; andere reagieren höchstens über Narration.

**OOC:** `@DM` startet keinen Turn. Der Server ruft das Modell ohne Turn-JSON
auf (kein Wurf, keine State-/Szenenänderung) und antwortet nur im Panel
(`dmAnswer`). Der Prompt enthält ausschließlich öffentlichen Kontext: die
Szenenbeschreibung, öffentliche NPC-Infos und die letzten öffentlichen Turns
(Narration/Dialog/Ergebnis) als Gesprächsbezug, aber keine `secret: true`-Fakten,
keine NPC-`secrets`, keine Wissenszustände und keine Ziele/Stakes. Da PC-Wissen
erst in M7 modelliert wird, formuliert die Antwort vorsichtig, was der SC wissen
könnte.

**Harte Regeln:**

- Das Modell würfelt nie selbst.
- Das Modell erfindet keine Wurfergebnisse.
- Das Modell darf Checks nur vorschlagen.
- Der Server prüft die Skill-Whitelist und klemmt DC auf 5–30.
- Geheimnisse werden nur preisgegeben, wenn die Szene es erlaubt.

### 6.2 Check-Angebot und Wurfdetails

Ein vorgeschlagener Check wird **nie automatisch** gewürfelt. Der Server hält das
Angebot als eigenen Zustand:

- `checkOffer` enthält `requestId`, Art, Skill/Ability, SG, Label, Grund und
  `expiresAt`. Das Modell würfelt nicht; es schlägt nur vor.
- Das Panel zeigt das Angebot als Karte mit **Normal**, **Vorteil**,
  **Nachteil** und **Abbrechen**. Die Buttons sind die einzige Stelle, an der
  ein Wurf startet.
- `checkDecision` trägt `requestId` und `choice`. `cancel` lehnt ab, ohne zu
  würfeln; jede andere Wahl wird zum `mode` des `rollCheck`.
- Eine neue Spielereingabe, ein Szenenstart oder ein neues Angebot verwirft ein
  offenes Angebot. Abgelaufene Angebote werden auch serverseitig abgelehnt,
  selbst wenn das Panel sie noch zeigt.
- Nach dem Wurf meldet das Modul `mode`, alle d20-Augen (`dice`), das gewertete
  Auge (`die`), Modifikator, Total und Formel. Der Server berechnet Erfolg nur
  aus `total >= dc` und postet **sofort** eine lesbare Zeile wie
  „Einschüchtern — Wurf 17 + 4 = 21 gegen SG 15: Erfolg." Bei Vorteil/Nachteil
  stehen beide d20-Augen in der Zeile.

### 6.3 Influence / soziale Interaktion (5e, M7)

Soziale Einflussnahmen folgen der 5e-Logik (Attitüde + Influence-Prozedur),
aber **deterministisch ausgewertet**: Das Modell schlägt nur vor, der Server
setzt die Machbarkeit/DC-Regeln durch. Kein zusätzlicher LLM-Call.

**1. Disposition zuerst (persistent).** Jede relevante NPC→PC-Beziehung hat eine
`disposition` (`friendly | indifferent | hostile`, Default `indifferent`).
`ogas.attitude` bleibt Persönlichkeit; `affinity` ist nur sekundärer
Verlaufswert.

**2. Anfrage einstufen (pro Versuch).** Vor einem Check wird die konkrete Bitte
eingeordnet:

- **willing** – passt zu Zielen/Wünschen des NPC oder kostet ihn praktisch nichts.
  Kein Check; der NPC erfüllt die Bitte narrativ.
- **unwilling** – abstoßend, gegen Interessen/Alignment, oder unter der aktuellen
  Disposition nicht zumutbar. Kein Check; die Bitte scheitert narrativ (kein
  erzwungener Wurf).
- **hesitant** – möglich, aber unsicher. Genau hier ist ein Influence-Check
  zulässig.

**3. Risiko/Opfer bewerten (aus NPC-Sicht).** Das Modell schlägt `risk` vor; der
Server nutzt die Stufe für Machbarkeit/DC:

- `none` – kein nennbarer Nachteil (Auskunft ohne Folgen, kleine Höflichkeit).
- `minor` – begrenzter Nachteil (kleine Kosten/Peinlichkeit/Regelbeugung, wenig
  Risiko, nicht-kritische Info).
- `significant` – ernste Konsequenz (Gefahr, großer Verlust, Verrat,
  Existenz/Ruf/Freiheit/Beziehung, echtes Geheimnis). Geheimnisse sind mindestens
  `minor`, oft `significant` und unterliegen zusätzlich der Geheimnisregel.

**4. Machbarkeit/DC (kanonische MVP-Matrix).**

| Disposition | none (kein Risiko/Opfer) | minor (kleines Risiko/Opfer) | significant (großes Risiko/Opfer) |
|---|---|---|---|
| friendly | willing/kein Check | hesitant, DC 15 | hesitant, DC 20 |
| indifferent | hesitant, DC 15 | hesitant, DC 20 | unwilling (bis Haltungswechsel) |
| hostile | hesitant, DC 20 (keine Hilfe, kein Schaden) | unwilling (bis Haltungswechsel) | unwilling (bis Haltungswechsel) |

- DCs sind Bänder (15/20), serverseitig auf 5–30 geklemmt. Wenn später
  NPC-Statblocks genutzt werden, kann die Regel auf `max(Band, 15 bzw. INT)`
  erweitert werden; MVP bleibt bei der Matrix.
- Bei „so ill-disposed“, dass keine Bitte dieser Art realistisch ist: `unwilling`,
  erster Versuch scheitert automatisch, kein Folge-Check ohne echten
  Haltungswechsel/Kontextwechsel.

**5. Check-Art / Vorteil-Nachteil.**

- Interaktion bestimmt den Skill: Deception, Intimidation, Performance,
  Persuasion; Animal Handling nur für Beast/Monstrosity.
- Passt die Ansprache besonders gut/schlecht zur Situation oder Disposition,
  kann das Modell Vorteil/Nachteil empfehlen (Spieler wählt im bestehenden
  Check-Angebot). Eine besonders passende/störende Interaktion kann auch eine
  *temporäre oder dauerhafte* Dispositionsänderung als State-Änderung vorschlagen;
  der Server validiert/persistiert sie.
- Bei Fehlschlag kein sofortiger gleicher Hebel: narrativer Cooldown („jetzt nicht
  so“), kein Echtzeit-24h-Timer im MVP.

**6. Grenzen.**

- Keine Interaktions-Zählmechanik, kein DC-Stacking, kein Pflicht-Opposed-Roll.
- Keine neuen Fakten/Schuldenrichtungen erfinden; Aussagen müssen zu Fakten,
  Wissen und Beziehung passen.
- `influence` ist nur für soziale Einflussversuche (Überreden, Täuschen,
  Einschüchtern, Auftreten, Tierführung). Körperliche Angriffe, Drohgebärden mit
  unmittelbarer Gewalt oder offene Kampfhandlungen sind keine „Bitte“ und dürfen
  nicht als höfliche Influence-Ablehnung formuliert werden; sie folgen dem
  Gewalt-/Konfliktpfad (narrativ bzw. später Kampf/Check-Regeln).

### 6.4 Folge-Erzählung nach dem Wurf (M6)

Der Wurf beendet den Turn nicht. Direkt nach der deterministischen Auswertung
startet ein zweiter, engerer Modell-Call. Der Server sendet dabei sofort den
normalen Status „Der DM überlegt …“ (wie bei anderen Prompts), damit der
Panel-Verlauf während der Folge-Erzählung nicht eingefroren wirkt:

- Das Briefing enthält Szene, anwesende NPCs, den Setup-Turn sowie das **finale**
  Ergebnis (Label, Grund, SG, Modus, alle d20-Augen, Modifikator, Total,
  Erfolg/Misserfolg). Es ist dieselbe szenengroße Auswahl wie im ersten Call.
- Das Antwort-Schema ist nur `narration` + `dialogue`. Es gibt bewusst **kein**
  `check`, `state` oder `scene`: Der DM darf keinen zweiten Check vorschlagen und
  keine Werte ändern.
- Der Prompt verlangt die unmittelbare Konsequenz: beim Erfolg das Ergebnis der
  Aktion, beim Misserfolg einen konkreten Preis, eine Komplikation oder eine
  Weigerung. Das Setup wird nicht wiederholt, und nur anwesende NPCs sprechen.
- Die Folge wird wie jede andere DM-/NPC-Zeile gepostet und als eigener
  `aftermath`-Eintrag in die Turn-Historie übernommen, damit der nächste Turn den
  Ausgang kennt.
- Schlägt der zweite Call fehl (Provider-Fehler oder zwei ungültige Antworten),
  bleibt das Wurfergebnis stehen. Der Server postet eine kurze neutrale Meldung
  statt einer erfundenen Konsequenz.
- Nach **Abbrechen** oder einem Wurf-Fehler gibt es keine Folge-Erzählung.
  Der Dev-Button **Wurf-Test** bleibt ein einpassiger Spike ohne Folge.

### 6.5 Eindeutige Referenzen (M9)

Der aktive SC ist in Narration und Dialog nie nur „der Zwerg“, „die
Halbelfin“ oder ein anderes Merkmal, das auch ein anwesender NPC tragen kann.
Gemeint ist immer **du**; der Name des SCs nur, wenn dadurch keine Mehrdeutigkeit
entsteht.

- Beim ersten Auftreten eines NPCs in einer Szene nennt die Narration seinen
  Namen und eine kurze, öffentliche Beschreibung, bevor ein Pronomen oder eine
  Kennung benutzt wird.
- Kennungen wie „der Zwerg am Wandtisch“ dürfen erst nach etablierter
  Beschreibung verwendet werden und müssen eindeutig bleiben. Bei Kollisionen
  (zwei Zwerge, zwei Wirtinnen) wird der Name oder ein unterscheidender Ort
  ergänzt.
- Der Server prüft das nicht technisch und lehnt keinen Turn ab; die Regel steht
  im System-Prompt und wird über Mock-/Integrationstests abgesichert.

### 6.6 NPC-Reaktionen bei Gefahr, Gewalt und öffentlichen Krisen (generisch)

Diese Regeln gelten für alle Abenteuer (Engine/Prompt), nicht nur für ein
bestimmtes Setting. Die konkrete soziale Wahrheit kommt aus den Abenteuerdaten
(OGAS, Beziehungen, Stakes, Secrets, Szene).

- **Alle anwesenden NPCs dürfen reagieren.** Es gibt keine feste Obergrenze wie
  „nur 1–3 NPCs“. Bei einem öffentlichen Ereignis im selben Raum (z. B. Gewalt,
  Drohung, lauter Streit, Unfall, enthüllte Spur) ist Passivität nur plausibel,
  wenn sie bewusst zum NPC passt (Angst, Schock, Lähmung, Berechnung) und als
  solche sichtbar wird.
- **Reaktion ≠ nur Dialog.** Eine Reaktion kann gesprochene `dialogue` sein oder
  nonverbal in der `narration` erscheinen (stellt sich schützend davor, erstarrt,
  zieht jemanden weg, holt Hilfe, greift ein, flieht, beobachtet angespannt).
  So können viele Personen berücksichtigt werden, ohne viele lange Monologe zu
  erzwingen.
- **Priorität für Reihenfolge/Detail, nicht als Limit:** direkt Betroffene/
  Bedrohte zuerst, dann Schutz-/Autoritäts-/Bezugspersonen, dann übrige Zeugen.
  Pro Reaktion kurz und konkret (1 Satz/Geste) statt weniger langer Reden.
- **Keine unpassende Höflichkeit nach Gewalt.** Nach offensichtlicher Gewalt,
  Drohung oder Erpressung reagieren NPCs nicht mit höflichem Smalltalk/normalem
  Weiter, außer die Szene begründet das explizit (z. B. Dissoziation, erzwungene
  Fassade) und spielt es sichtbar aus.
- **Direkt angesprochen vs. öffentliches Ereignis:** Die Regel „nur adressierte
  NPCs sprechen“ gilt für harmlose, klar adressierte Rede. Bei gefährlichen/
  gewalttätigen/öffentlich eskalierenden Aktionen dürfen und sollen betroffene
  Zeugen ebenfalls sprechen oder handeln.
- **Beobachter ohne Direktinteraktion:** Ein öffentliches Ereignis kann sofort
  Zustandsänderungen bei anwesenden NPCs auslösen (z. B. Affinität/Disposition
  zum SC, Beziehung zu einem anderen NPC), wenn die Fiktion das trägt. Das Modell
  darf solche Änderungen nur als kleine, begründete, aus der aktuellen Szene
  ableitbare State-Änderungen vorschlagen; der Server validiert sie.
- **Kampf vs. unerwartete Gewalt (D&D):** Diese Regeln regeln narrative/
  soziale Glaubwürdigkeit, nicht die Kampfauflösung. Bei **unerwarteter Gewalt
  außerhalb** eines etablierten Kampfes sind Schock, Schutz, Flucht, Eingreifen,
  Deeskalation oder erstarrte Angst je nach NPC plausibel. In einem
  **aktiven/etablierten Kampf** folgen Reaktionen der Kampfrolle, Taktik,
  Erfahrung und aktuellen Bedrohung (kampferfahrene NPCs müssen nicht „schockiert“
  spielen, sondern können kontrolliert handeln).
- **Physische Angriffe sind kein Influence.** Körperliche Angriffe/Kampfaktionen
  laufen über den Konflikt-/Kampf- bzw. Check-Pfad (später §16 Stufe 3/4), nicht
  über `influence`. Witness-/Beobachter-State-Updates dürfen dabei nur soziale
  Zustände, Beziehungen, Wissen oder PC-Journal betreffen – nie HP, Inventar,
  Conditions oder andere Foundry-Dokumentwerte.
- **NPC↔NPC-Beziehungen sind Teil des Kontexts.** Der Turn-Context muss nicht nur
  NPC→PC-Beziehungen enthalten, sondern auch relevante NPC↔NPC-Beziehungen unter
  anwesenden/bekannten NPCs, damit Schutz, Loyalität, Angst, Abhängigkeit oder
  Rivalität nachvollziehbar gespielt werden können.
- **Abenteuerdaten müssen das tragen.** Pro Abenteuer/NPC sind plausible
  Beziehungen (Familie, Ehe, Schutz, Abhängigkeit, Rivalität usw.) und OGAS/
  Stakes so zu authorn, dass Reaktionen nicht generisch wirken. Die Engine gibt
  die Reaktionspflicht vor; die Figuren liefern die Richtung.

---

## 7. Foundry-Modul

- Manifest `module.json` mit:
  - `compatibility.verified: "14"`
  - `system: ["dnd5e"]`
  - `esmodules: ["dist/main.js"]`
- **ApplicationV2-Panel:**
  - Verbindungsstatus
  - Szenenkopf mit anwesenden NPCs
  - Nachrichtenverlauf mit **Sprecherfarben**: PC und DM haben feste Farben,
    NPCs eine deterministische Palette; alle Farben sind auf dem festen dunklen
    Log-Hintergrund ausreichend kontrastreich. Gefärbt wird die Sprecherzeile,
    nicht der Fließtext.
  - **Namens-Hover:** Jeder NPC-/Sprechername im Fenster (Sprecherlabel im Log,
    Szenenkopf, bekannte Namen im Text) bekommt einen sichtbaren Hover-Effekt und
    zeigt beim Hover schnell öffentliche Infos zur Person (Kurzprofil/Tooltip).
    Klick auf einen Namen öffnet den zugehörigen Eintrag im NPC-Tab.
  - Check-Karte mit Normal/Vorteil/Nachteil/Abbrechen; der Verlauf zeigt das
    vollständige Wurfergebnis.
  - Eingabefeld mit `@`-Dropdown (NPCs + Spielleiter OOC), lokaler Prüfung und
    Erhalt der Eingabe bei Fehlern
  - Buttons: „PC importieren", „Szene öffnen", „Wurf-Test"
- **PC-Import:**
  - GM wählt einen Actor.
  - Modul sendet `actor.toObject()` und eine normalisierte Sicht an den Server.
- **Würfe:**
  - dnd5e-Skill-/Ability-Check.
  - Ergebnis als Chat-Karte.
  - JSON an den Server.
  - Die genaue Roll-API wird im Spike M2 verifiziert.
  - Verifiziert in M2 (dnd5e 5.3.3): `actor.rollSkill(config, { configure: false }, { create: true })`
    gibt ein `D20Roll[]` zurück und postet die Karte selbst; das Ergebnis wird aus
    dem Roll gelesen (d20-Augen, `total`, `parent.id`). Ersatzwurf nur, wenn
    Foundry gar nichts gepostet hat.
- **Chat:**
  - `ChatMessage.create` mit `speaker.alias`, `speaker.actor`, `speaker.img`.
  - Narration als „DM", Dialog als jeweiliger NPC.
- **Settings:**
  - Server-URL
  - Token
  - Auto-Connect
  - Vorlesen (TTS), default aus
- **TTS:**
  - Primär: serverseitiges Piper (offline, lokal, Python-Worker) sendet
    `ttsAudio`-WAVs; Fallback: Browser-/Systemstimmen über die Web Speech API
    (`speechSynthesis`, bevorzugt `de-DE`). Kein externer Cloud-Dienst.
  - Liest Narration, NPC-Dialog, OOC-Antworten und Check-Ergebniszeilen vor; ein
    deterministischer Sprecher-Hash (aus dem Namen) variiert Tonhöhe/Sprechtempo
    bzw. Stimmprofil, damit Figuren hörbar unterscheidbar sind – sowohl im Piper-
    Pfad als auch im Web-Speech-Fallback. Fehlende Stimmen/Audio brechen den Turn
    nicht.
  - Lange Texte (Szeneneröffnung/Narration, Check-Ergebnisse, längere OOC-Antworten)
    werden vor der Synthese in kleine sprechbare Chunks geteilt (Absatz-/Satz-/
    Wortgrenzen, konservative Max-Länge), damit Piper/Browser sie zuverlässig
    vorlesen. Bei zu großem Audio oder Synth-Fehler wird der Chunk verkleinert
    und erneut versucht statt die ganze Zeile zu überspringen; die Reihenfolge
    (Narration vor NPC-Dialog) bleibt erhalten. Der Web-Speech-Fallback chunked
    ebenfalls statt hart zu kürzen.
- **Transport:**
  - WebSocket-API (Electron/Chromium-Renderer)
  - Reconnect mit Backoff
  - Ping/Pong
  - serverseitige Origin-Prüfung
- **Bundle:**
  - esbuild → eine ESM-Datei.
  - Keine Laufzeit-npm-Abhängigkeiten im Foundry-Kontext.
- **MVP-Annahme:**
  - Ein Client (Foundry-Desktop-App = GM und Spieler).
  - Mehrspieler kommt später über einen GM-Relay.

### 7.1 Desktop-App statt Browser

Foundry läuft als **Desktop-App (Electron)**. Das Modul wird trotzdem im eingebetteten Chromium-Renderer ausgeführt – für `ApplicationV2`, `ChatMessage`, `Roll` und die WebSocket-API macht das keinen Unterschied. Wichtig sind nur diese Punkte:

- **Modul-Installation:** Das gebaute Modul muss nach `<Foundry-User-Data>/Data/modules/virtual-dm`. Den Pfad zeigt Foundry in der Setup-Konfiguration („User Data Path"). Für die Entwicklung wird dorthin symlinkt oder kopiert.
- **Mixed Content:** Lädt die Desktop-App die Welt über `http://localhost:30000`, ist `ws://127.0.0.1:8787` unkritisch. Lädt sie über HTTPS oder blockiert Electron die Verbindung, stellen wir den DM-Server auf TLS (`wss://`) um. Das wird im Spike M1 verifiziert.
- **Separater Prozess:** Der DM-Server läuft neben der Foundry-App und wird im MVP manuell gestartet (`pnpm dev`). Später ist ein Tray-/Autostart-Launcher möglich.
- **Kein Browser-Fenster nötig:** Die Foundry-App bleibt der einzige Client; das DM-Panel erscheint in Foundry selbst.

---

## 8. Server

### 8.1 Stack

- Node 22 (oder Bun, falls das OpenCode-SDK es verlangt)
- TypeScript
- `ws`
- Zod
- Vitest
- `gray-matter` + `yaml` für den Markdown-Parser

### 8.2 LLM-Adapter

- `MockAdapter` – scripted, für Tests und Offline-Entwicklung.
- `OpenCodeSessionAdapter` – **Default** für Big Pickle. Legt eine eigene
  Session im lokalen OpenCode-Dienst an (`POST /api/session`) und generiert pro
  Turn über `POST /api/session/{id}/generate`. Der Call ist transient und
  verändert die Session-Historie nicht.
- `OpenCodeAdapter` – stateless über `/api/experimental/generate/text`. Bleibt
  per `OPENCODE_MODE=generate` verfügbar, unterliegt aber dem Free-API-Limit des
  Dienstes (HTTP 429).
- `OpenAICompatibleAdapter` – Ollama, OpenRouter, andere Endpunkte.

Beide OpenCode-Adapter teilen sich Discovery, Basic Auth,
`x-opencode-directory`, Timeout und Fehler-Mapping.

Der Adapter bekommt:

- System-Prompt
- Nachrichtenhistorie
- JSON-Schema für die Antwort
- Temperatur/Parameter

und liefert:

- validiertes Turn-Objekt
- optional Rohantwort und Usage

### 8.3 Prompt-Aufbau

1. **System:** Rolle, Regeln, Ausgabeschema, Sprachpolitik, Sicherheitsregeln.
2. **Welt:** Kampagne, Szene, Ziel, anwesende NPCs, Beziehungen, relevantes
   Wissen sowie die öffentlichen Steckbrief-Infos etablierter NPCs.
3. **Historie:** letzte Turns, ggf. zusammengefasst.
4. **Spieleraktion** oder **Spieler-Rede** mit Zielnamen (nur adressierte NPCs
   dürfen sprechen) plus die Regeln aus §6.5 für eindeutige Referenzen.
5. **Zweiter Call:** Wurfergebnis und Erfolg/Misserfolg.
6. **OOC-Call:** eigener Plain-Text-Prompt mit ausschließlich öffentlichem
   Kontext (keine Geheimnisse, keine Wissenszustände), aber mit den letzten
   öffentlichen Turns als Gesprächsbezug.

Sprachpolitik:

- Instruktionen auf Englisch (bessere Befolgung durch viele Modelle).
- Ausgabe auf Deutsch.
- Englische D&D-Regelbegriffe sind erlaubt.

Kontextbudget:

- Lokale Daten sind die Quelle der Wahrheit; der Prompt enthält nur die für
  diese Szene ausgewählten NPCs, Beziehungen und Fakten.
- NPC-Dossiers und Fakten werden bei Bedarf nachgeladen (Szenenbezug, IDs aus
  der Spieleraktion), nicht dauerhaft mitgeführt.
- Die Historie ist ein Fenster (6–10 Turns), kein Archiv.
- **Archiv ≠ Prompt:** Der öffentliche Turn-Verlauf darf klein/persistiert sein
  (Ringpuffer), aber jeder LLM-Call bekommt nur das letzte Fenster. Niemals den
  kompletten Chat/JSONL als Kontext mitsenden.

Kontext für glaubwürdige soziale/physische Reaktionen (generisch):

- Der Turn-Context enthält nicht nur NPC→PC-Beziehungen, sondern auch relevante
  **NPC↔NPC-Beziehungen** zwischen anwesenden/bekannten NPCs (Schutz, Familie,
  Loyalität, Rivalität, Angst, Abhängigkeit). So kann das Modell Gruppenreaktionen
  nachvollziehbar spielen.
- Die Prompt-Regeln aus §6.6 gelten global: öffentliche Gefahr/Gewalt betrifft
  alle Anwesenden; Reaktionen dürfen Dialog oder nonverbale Narration sein;
  keine feste Personenobergrenze.
- Für harmlose adressierte Rede bleiben Zielnamen bindend; für öffentlich
  eskalierende Aktionen dürfen betroffene Zeugen reagieren, auch ohne direkte
  Ansprache.
- Das Modell darf kleine, begründete State-Änderungen für solche Beobachter-
  Reaktionen vorschlagen (NPC→PC und, wo sinnvoll, validierte NPC↔NPC-Updates),
  aber nur aus der aktuellen öffentlichen Szene und nur für bekannte IDs.

### 8.4 Sicherheit

- Server bindet nur `127.0.0.1`.
- Token-Pflicht.
- Spielerinput strikt als User-Rolle, nie im System-Prompt.
- Secrets und interne Notizen werden nicht an das Modell gegeben, wenn sie nicht relevant sind.
- Keine Foundry-Schreibzugriffe im MVP.

### 8.5 Persistenz

```text
campaigns/<slug>/
  campaign.json
  adventure.md
  history.json          # kompakter öffentlicher Turn-Verlauf (Ringpuffer)
  npcs/<id>.json
  actors/<id>.json
  scenes/<id>.json
  facts/<id>.json
  profiles/<npcId>.json # öffentliches Spieler-Journal pro NPC
  quests/<id>.json
  wiki/<kind>/<id>.json # abgeleitete öffentliche Wissensseiten (Person/Ort/Szene/Quest)
  player-notes.json     # private Spieler-Notizen (ownerId)
  log/YYYY-MM-DD.jsonl
```

- Atomare Writes (Temp-Datei + Rename).
- `schemaVersion` + Migrationen.
- JSONL-Log für Debugging und Nachvollziehbarkeit.
- `history.json` enthält nur öffentliche Turn-Einträge (Aktion/Rede, Narration,
  NPC-Dialog, Outcome) in begrenzter Anzahl; beim Server-Start laden, damit OOC/
  Turns nach Neustart Kontext haben. Keine Secrets/Wissenszustände/Goals/Stakes/
  Roh-Prompts; Prompt erhält trotzdem nur die letzten 6–10 Turns.
- `wiki/*` ist ein aus History/Journal/Abenteuerdaten abgeleiteter Index
  (deterministisch regenerierbar), keine zweite Wahrheitsquelle. Seiten sind
  gegenseitig verlinkt und tragen Quellen-/Turn-IDs für gezielten Kontextabruf.

---

## 9. Projektstruktur

```text
virtual-dm/
├─ package.json
├─ pnpm-workspace.yaml
├─ packages/
│  ├─ shared/        # Zod-Schemas, Typen, Turn-Contract
│  ├─ server/        # WS-Hub, Orchestrator, LLM-Adapter, Store, Parser
│  └─ module/        # Foundry-Modul (ApplicationV2, esbuild)
├─ campaigns/
│  └─ fluesterwald/
│     ├─ campaign.json
│     ├─ adventure.md
│     ├─ npcs/
│     ├─ actors/
│     ├─ scenes/
│     ├─ facts/
│     └─ log/
├─ docs/
│  └─ adr/
└─ notes.md
```

### 9.1 Git & Commits

Das Projekt wird als Git-Repository versioniert (in M0 angelegt). Es gelten zwei feste Regeln:

- **Atomare Commits:** Ein Commit enthält genau eine logische Änderung – z. B. ein Schema, ein Adapter, ein Panel-Feature oder ein Fix. Kein „Sammel-Commit", der mehrere unabhängige Dinge vermischt. Jeder Commit soll für sich lauffähig sein (Tests grün).
- **Conventional Commits:** Commit-Messages folgen dem Muster
  ```
  <type>(<scope>): <beschreibung>
  ```
  mit den üblichen Typen `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `build`, `ci`, `perf`, `style`.
  Beispiele:
  ```
  feat(module): add ApplicationV2 chat panel
  feat(server): validate turn contract with zod
  fix(foundry): cap roll DC to 5–30
  docs(adr): record websocket bridge decision
  ```

**Konventionen:**

- `scope` benennt das betroffene Paket/den Bereich: `shared`, `server`, `module`, `adventure`, `docs`, `repo`.
- Beschreibung im Imperativ, klein, ohne Punkt am Ende.
- Breaking Changes über `!` bzw. `BREAKING CHANGE:`-Footer kennzeichnen (selten, aber möglich).
- Ein Commit pro abgeschlossenem Meilenstein-Schritt, nicht pro Datei und nicht pro Sitzung.

---

## 10. Konfiguration

```env
PORT=8787
TOKEN=change-me
CAMPAIGN_DIR=./campaigns/fluesterwald
MODEL_PROVIDER=opencode
MODEL=big-pickle
LANGUAGE=de
LOG_LEVEL=info
```

Optionale Provider:

```env
# Ollama
MODEL_PROVIDER=openai-compatible
MODEL=qwen3:4b
BASE_URL=http://127.0.0.1:11434/v1
```

---

## 11. MVP-Abnahme (Taverne)

1. PC aus Foundry importieren; Name, Level, HP, AC und wichtige Skills sind korrekt.
2. Szene starten; DM beschreibt die Taverne auf Deutsch, englische Regelbegriffe sind erlaubt.
3. Mit allen drei NPCs sprechen; jeder bleibt in seiner OGAS-Persona und bezieht sich auf seine Beziehung/Disposition zum SC.
4. Ein sozialer Influence-Check wird vor dem Wurf korrekt eingeordnet (willing/hesitant/unwilling, Risiko aus NPC-Sicht); nur bei `hesitant` erscheint ein Check-Angebot. Nach der Wahl wird **in Foundry** gewürfelt; Augen, Modifikator, Total und Verdikt stehen sofort im Chat, danach erzählt der DM die unmittelbare Konsequenz.
5. Disposition/Affinität ändert sich nachvollziehbar und **überlebt einen Server-Neustart**; geklärte Beziehungsdetails (z. B. ein widerlegtes „Stadtwache“-Label) bleiben nicht veraltet im NPC-State/Prompt hängen.
6. Ein Geheimnis wird nur unter definierten Bedingungen preisgegeben, sonst zurückgehalten.
7. Der DM würfelt nie selbst und erfindet keine Ergebnisse.
8. Der Foundry-Chat zeigt Narration/NPCs mit korrektem Sprecher und Bild.
9. Bei gleichen Merkmalen (z. B. PC und Brok sind Zwerge) ist der PC im Text
   eindeutig „du“; NPCs werden beim ersten Auftreten namentlich und öffentlich
   beschrieben, und Kennungen bleiben eindeutig.
10. Das Panel-Register „Bekannte NPCs“ zeigt Aussehen, Kennungen, erste/last
    Begegnung, „Was ich weiß“ und verknüpfte Quests. Nach einem Neustart sind
    die Daten weiterhin da; keine Secrets oder DM-only-Infos sind sichtbar.

---

## 12. Meilensteine

| # | Meilenstein | Fertig wenn |
|---|---|---|
| M0 | Gerüst, Workspaces, Tests, ADRs, Git-Init + Commit-Konvention | `pnpm test` läuft, erster Commit nach Conventional Commits |
| M1 | Foundry-Bridge-Spike: Modul, Panel, WS, Settings | Panel in der Desktop-App zeigt „verbunden", Reconnect klappt |
| M2 | Foundry-Action-Spike: Import, Skill-Check, Chat | Server triggert Check, Foundry liefert Ergebnis |
| M3 | Big-Pickle-Spike: Adapter + JSON | echter Call liefert valides Turn-JSON |
| M4 | Schemas, Store, Markdown-Parser | Taverne parst fehlerfrei |
| M5 | Orchestrator + MockAdapter | gescripteter Turn läuft end-to-end |
| M5.5 | Adressierung: `@`-Dropdown, Rede, OOC | `@Name`, mehrere Ziele und `@DM` funktionieren im Panel |
| M5.6 | Check-Angebot, Wurfdetails, Sprecherfarben, TTS | Checks starten erst per Button, Ergebnis ist im Chat ablesbar |
| M6 | Two-Pass nach Checks: Folge-Erzählung mit finalem Wurfergebnis | Erfolg/Misserfolg erzeugt unterschiedliche Konsequenz, kein zweiter Check im Folge-Call |
| M7 | NPC-State, Beziehungen, Wissen, Persistenz | Affinität/Wissenszustand ändern sich nachvollziehbar und überleben einen Neustart; veraltete Beziehungslabels/-notizen werden bei geklärten Missverständnissen aktualisiert (mit History) und nicht weiter als aktueller Stand in den Prompt gegeben (umgesetzt) |
| M8 | Taverne-Abnahme + Doku | alle 8 Kriterien erfüllt (implementiert; Foundry-Smoke manuell, Doku in README) |
| M9 | PC-sichtbares NPC-Gedächtnis | eindeutige Referenzen im Prompt; Panel-Register „Bekannte NPCs“ mit Aussehen, Wissen, Begegnungen und Quest-Links; Profil-/Quest-Daten persistiert und publik gefiltert (umgesetzt; Foundry-Sichtprüfung manuell) |

M2 und M3 sind die größten technischen Risiken und laufen bewusst früh, teilweise parallel.

**Stand:** M0–M9 umgesetzt. M1/M2 sind im Foundry abgenommen (Panel,
PC-Import, server-getriggerter Check mit genau einer dnd5e-Würfelkarte,
DM-Auswertung im Chat). M3 ist verifiziert: Ein echter Big-Pickle-Call über den
Session-Adapter liefert ein valides Turn-JSON (`fallback: false`, 1 Versuch).
M4 ist getestet: Domain-Schemas, Campaign-Store mit atomaren JSON-Writes und
JSONL-Log sowie der Markdown-Mini-Parser; die Taverne-Fixture parst ohne
Warnungen. M5 ist getestet: Der Orchestrator lädt `adventure.md`, baut das
szenengroße Kontextfenster, validiert den Turn-Contract, filtert Dialoge auf
anwesende NPCs, klemmt SG auf 5–30, fordert Würfe über die Bridge an und
protokolliert Aktionen und Turns; ein Integrationstest spielt Import,
Szenenstart, Spieleraktion und Foundry-gewürfelten Check über den echten
WebSocket-Hub durch. M5.5 ist getestet: Der gemeinsame Composer-Parser trennt
Aktion, Rede und OOC, löst mehrere Ziele atomar auf, das Panel zeigt ein
gefiltertes NPC-Dropdown mit Verkettung und Szenenkopf, Rede wird einmal als
PC-Chatzeile gepostet, und OOC antwortet plain-text nur im Panel ohne
Geheimnisse. M5.6 ist umgesetzt: Checks werden nur noch als Angebot mit
Würfelwahl-Buttons gepostet und erst nach `checkDecision` gewürfelt; das
Ergebnis nennt Augen, Modifikator, Total und SG (bei Vorteil/Nachteil beide
d20-Augen), Sprecher haben kontrastreiche Farben im Panel, und optional liest
die Web Speech API Narration und Dialog vor. M6 ist umgesetzt: Nach dem Wurf
folgt ein zweiter Modell-Call mit dem finalen Ergebnis; er erzählt nur die
unmittelbare Konsequenz, schlägt keinen Check vor, ändert keinen State und wird
als `aftermath` in die Turn-Historie übernommen. Scheitert er, bleibt das
Wurfergebnis ohne erfundene Konsequenz stehen. M7 ist umgesetzt: NPC-State
(Affinität, Wissen, Disposition und kontrollierte Beziehungs-/Label-Updates mit
History) wird atomar persistiert und überlebt einen Neustart; veraltete Labels
bleiben nicht als aktueller Stand im Prompt. Soziale Influence wird
serverseitig aus Disposition und Risiko klassifiziert – `willing`/`unwilling`
ohne Check, nur `hesitant` mit kanonischem SG 15/20. Die öffentliche
Turn-Historie liegt als begrenzter Ringpuffer in `history.json`; der
Prompt/OOC-Kontext sieht nur die letzten 6 Turns. M8 ist dokumentiert und
durch Typecheck, Tests und Build abgesichert; die Foundry-Tavernenabnahme bleibt
eine manuelle Checkliste in der README. **M9** ist umgesetzt: Der SC wird im Text
immer eindeutig als „du“ bezeichnet, NPCs werden beim ersten Auftreten
beschrieben, und ein Panel-Register „Bekannte NPCs“ bündelt Aussehen, Wissen,
Begegnungen und Quest-Links. Profile und Quests liegen in eigenen JSON-Dateien,
überleben einen Neustart und enthalten ausschließlich öffentliche Daten; der
Server übernimmt Vorschläge nur, wenn ihr Text in der öffentlichen Narration oder
einem Dialog stand. Die Foundry-Sichtprüfung des Registers bleibt manuell.

---

## 13. Risiken und Gegenmaßnahmen

| Risiko | Gegenmaßnahme |
|---|---|
| Big Pickle ist „free for a limited time" und darf Daten zum Training nutzen | Adapter austauschbar; Zero-Retention-Fallback; Kampagnentext ggf. schwärzen |
| Kostenlose Modelle ggf. nur über OpenCode erreichbar, mit Free-API-Limit | Session-Endpoint des lokalen Dienstes als Default; Adapter austauschbar, Ollama-Fallback |
| Foundry-v14-/dnd5e-Roll-API ändert sich | M2-Spike, nur Public API, Fallback auf generischen d20+Modifier |
| Foundry-Desktop-App (Electron) blockiert `ws://` bei HTTPS-Welt | Spike M1 prüft die Verbindung; sonst DM-Server auf `wss://` (TLS) umstellen |
| Foundry-Desktop-App muss offen bleiben | für Solo-MVP akzeptiert, dokumentiert |
| Kontextgröße und Latenz | kurze Historie, Fakten-Retrieval, Checks nur wenn nötig |
| Modellfehler/ungültiges JSON | Zod-Validierung, Retry, deterministischer Fallback |
| Prompt Injection über Spielerchat | Input strikt als User-Rolle, Systemregeln unveränderlich |
| Mehrdeutige Referenzen („der Zwerg“ bei PC und NPC) | Prompt-Regel §6.5: SC immer „du“, NPC beim ersten Auftreten benennen/beschreiben; Kennungen müssen eindeutig sein |
| Scope Creep | eine Szene, ein PC, Checks only; Rest explizit post-MVP |

---

## 14. Später (post-MVP)

- Vollständiger Markdown-Abenteuer-Parser mit mehreren Szenen.
- Szenenübergänge und vollständiges Quest-Tracking über mehrere Szenen (M9
  enthält nur öffentliche Titel/Status und NPC-Links); Stufenplan in §16.
- Schreibzugriff auf Charakterbögen (HP, Zustände, Inventar).
- Kampf mit Initiative und Gegnern; Stufenplan in §16.
- Mehrere Spieler, GM-Relay, Remote-Clients.
- Voice-Ausgabe und Spracheingabe.
- Embeddings/Retrieval für große Kampagnen.
- Foundry-Journal-Integration (Markdown-Page-Sheet).
- Verteilung als Foundry-Modul.

---

## 15. Offene technische Punkte

- ~~Genaue dnd5e-5.x-Roll-API für Skill-Checks mit DC und Chat-Karte.~~ Geklärt in M2: `rollSkill`/`rollAbility` liefern ein Array, posten die Karte selbst; der Extractor liest Ergebnis und Nachricht.
- ~~Ob `@opencode/sdk` unter Node oder nur unter Bun läuft.~~ Geklärt: kein SDK nötig; die v2-HTTP-API (`/api/experimental/generate/text`, Basic Auth, `x-opencode-directory`) reicht für den Adapter.
- ~~Ob Big-Pickle-Free-Calls über SDK/Server zuverlässig und rate-limit-konform sind.~~ Geklärt: `/api/experimental/generate/text` unterliegt dem Free-API-Limit (429). `/api/session/{id}/generate` funktioniert und ist der Default.
- Ob `session.generate` langfristig stabil bleibt (experimentelle API) und ob OpenCode das Free-Limit später auch auf Sessions ausdehnt.
- Ob das Foundry-Panel als ApplicationV2 oder als Chat-Erweiterung besser passt.
- Ob die Foundry-Desktop-App die Welt über HTTP oder HTTPS lädt und ob `ws://127.0.0.1` im Electron-Renderer erlaubt ist.
- Exakter User-Data-Pfad der Desktop-App für die Modul-Installation.

Diese Punkte werden in den Spikes M1–M3 geklärt, bevor der eigentliche Orchestrator gebaut wird.

---

## 16. Roadmap: Exploration- und Kampf-Pillar

Das Sozial-Pillar funktioniert im Beispielsetting, weil die Autorität serverseitig
liegt: Das Modell schlägt `risk`/`interaction` vor, `resolveInfluence` klassifiziert
deterministisch aus Disposition und Risiko, der Server würfelt und schreibt den
State. Genau dieses Muster gilt auch für Exploration und Kampf: **das Modell darf
nie würfeln oder Spielzustand besitzen.**

### Grundsatz

- Modell: Vorschläge, Absichten, Narration.
- Server: Regeln, Würfel, Szenen-/Orts-/Kampfzustand, Persistenz.
- Modul: Anzeige und Eingabe; Foundry-Dokumente werden über das Modul syncisiert,
  nicht direkt vom Server beschrieben.
- Nur öffentliche Daten in Prompt und Nachrichten; DM-Geheimnisse bleiben durch
  `secret`-Fakten/NPC-Secrets geschützt.

### Stufe 0 – Abschluss sauber machen (klein)

`turn.scene.ended` wird im Turn-Schema geparst, aber in `state.ts` nicht
angewendet; `campaign.json.currentSceneId` bleibt deshalb immer `taverne`.

- `applyTurnState` um Szenenwechsel erweitern.
- Quest abschließen, sobald der Ziel-Fakt öffentlich wurde.
- `currentSceneId` fortschreiben und die nächste Szene laden; anschließend wird
  die Eröffnung der nächsten Szene tatsächlich ausgeführt (nicht nur eine Notice).
- Nutzt das bestehende `sceneState`-Nachrichtenformat; kein Protokoll-Bump.
- **Umgesetzt** (Tests in `orchestrator.test.ts`).

Warum zuerst: ohne verlässliches „fertig" lässt sich keine zweite Szene testen
und Exploration keinen Ortswechsel auslösen.

### Stufe 1 – Exploration Light (mittel, größter Hebel)

Fast die gesamte vorhandene Check-Kette wird wiederverwendet:
`checkOffer` → `checkDecision` → Wurf → Aftermath-Call → `state.knowledge[]`.

- `AdventureLocationSchema` in `packages/shared/src/adventure.ts` besitzt heute
  nur `parentId`; um `exits`, `hiddenFacts`, `searchDc` und `discovered` erweitern.
- `buildTurnBriefing` in `context.ts` um aktuellen Ort, Ausgänge und bereits
  entdeckte Fakten ergänzen.
- Prompt: Bewegung und Suche sind Checks mit `per`/`inv`; das Modell benennt nur
  die Absicht, der Server löst sie aus dem Ortsgraphen auf.
- Erkenntnisgewinn läuft über den bestehenden `state.knowledge[]`-Pfad.
- Testszene: „Waldweg nach Thornwald" (`campaigns/waldweg-nach-thornwald/adventure.md`)
  mit zwei Orten und einem versteckten Fakt hinter SG 15 Wahrnehmung.
- Kein neues Protokoll, kein Modul-Rebuild nötig.
- **Umgesetzt** (`exploration.ts`, Parser-Referenzvalidierung, Tests).

### Stufe 2 – Exploration Full (größer)

- Entdeckungs-Ledger pro PC (`discoveries/<pcId>.json`) statt nur NPC-Wissen.
- Investigation Clock: jeder Fehlwurf senkt den nächsten Such-DC um 2 (max. 6),
  damit mehrere Fehlwürfe eine Szene nicht blockieren (gleiches Muster wie das
  Brok-Problem); Fortschritt ist spoiler-sicher und wird nie im Narrativ benannt.
- Ort im Panel sichtbar (`sceneState.locationName`, `sceneState.discoveries`);
  per-PC-Erkenntnisse gehen nur an den jeweiligen Client, nie per Broadcast.
- Protokoll-Bump auf **7** (`sceneState`-Felder) und Modul-Update erforderlich.
- **Umgesetzt**; offen bleiben Reisezeit, Wetter und optionale Begegnungen.

### Stufe 3 – Kampf-Grundlage (groß, neue State-Machine)

- Neue Entity `enemy`/`statblock`: RK, TP, Initiativbonus, Angriffe als
  Würfelausdrücke, Reichweite.
- Encounter-State auf dem Server: Teilnehmer, Initiative, Runde, aktiver Zug,
  TP und Status. Angriff und Schaden würfelt der Server.
- Das Modell darf nur taktische Optionen vorschlagen, keine Ergebnisse. Die
  Prompt-Regel „Do not modify hit points, conditions..." ist entsprechend
  umzuformulieren (`packages/server/src/llm/prompt.ts`).
- Physische Angriffe/Gewalt laufen über diesen Konflikt-/Angriffspfad, nicht
  über `influence`. `influence` bleibt auf soziale Einflussversuche begrenzt.
- Die generischen Reaktionsregeln aus §6.6 gelten auch im Kampf: alle anwesenden
  NPCs dürfen reagieren; bei **aktivem/etabliertem Kampf** folgen Reaktionen der
  Kampfrolle/Taktik, bei **unerwarteter Gewalt außerhalb** eines etablierten
  Kampfes Schock-/Schutz-/Flucht-/Deeskalationsreaktionen.
- Neue WS-Nachrichten `combatState`, `combatAction`, `combatDecision`,
  `combatEnd`; `PROTOCOL_VERSION` 8; Panel mit Initiativliste und Aktionsbuttons.
- Erster Test: ein Waldräuber-Überfall in der neuen Szene – ein Gegner, drei
  Runden, danach Sieg oder Flucht zurück in Exploration.
- **Umgesetzt (Grundlage):** `Statblock`/`CombatEncounter` in `shared`, Parser
  für `type: enemy` + `scene.enemies`, server-owned Würfel/Initiative/Angriff/
  Ausweichen/Flucht in `packages/server/src/combat/encounter.ts`, Persistenz in
  `combat/encounter.json`, Orchestrator startet Encounter bei Szeneneröffnung
  (inkl. sofortiger Gegnerzüge bis zum PC), blockiert freie Texteingaben während
  aktivem Kampf außer `@DM`, Panel zeigt Initiativliste/Angriff/Ziel/Ausweichen/
  Fliehen und empfängt `combatState`/`combatDecision`/`combatEnd`; Parser- und
  Kampf-Tests grün, Modul gebaut (Protokoll 8).
- **Noch offen:** echte Player-Actions/Zauber aus dem Bogen, Foundry-Token/HP-Sync
  über das Modul, NPC-Taktik über reine Statblocks hinaus, manuelle Foundry-
  Abnahme des Waldräuber-Überfalls.

### Stufe 4 – Kampf vollständig (sehr groß)

Statuseffekte, Bonusaktionen, Zauber mit Slots, Flächeneffekte, Deckung,
Überraschung, Moral und Flucht. Foundry-Aktoren werden über das Modul mit TP und
Status synchronisiert. NPC-Taktik bleibt an den Statblock gebunden, damit keine
DM-Geheimnisse durchsickern. Sieg/Niederlage führt zurück in die Exploration.

### Reihenfolge und Grenzen

Exploration lässt sich fast komplett aus dem vorhandenen Check-Pfad bauen – geringes
Risiko, schneller Erfolg. Kampf braucht eine echte State-Machine und neue
Protokollnachrichten und kommt deshalb danach. Nicht beides gleichzeitig
einführen; das LLM nie würfeln oder Foundry-Dokumente direkt vom Server mutieren
lassen; Protokoll-Versionen nur bei tatsächlich neuen Nachrichten bumpen. Der
Protokoll-Bump 6 hat die Angebots-Lifecycle aus §17 mitgenommen, 7 die
`sceneState`-Erweiterung aus Stufe 2.

### Nächster Schritt

Stufe 0–3 (Grundlage) sind mit Tests umgesetzt; als Nächstes Foundry-Abnahme:
Ortswechsel/Suche/Clock/Panel-Entdeckungen (§16 Stufe 1/2) und der
Waldräuber-Überfall (§16 Stufe 3, eine Gegner-Runde, Sieg/Flucht, Reconnect).
Danach Stufe 3-Rest (Bogen-Aktionen/Zauber, Foundry-Token/HP-Sync) und Stufe 4.

---

## 17. Check-Angebote: saubere Lebensdauer statt Timeout

### Ausgangslage

- `checkOfferTtlMs` ist in `orchestrator.ts` hart auf 120 s und nicht über
  `.env` konfigurierbar. Nach Ablauf verschwindet das Angebot, ohne dass der
  Spieler es braucht: „Abbrechen" erledigt den Fall „Wurf nicht nötig/falsch"
  bereits sauber (`checkCancelled`, kein Wurf, kein Turn).
- `handleAction` ruft `cancelOffers()` **vor** der `@DM`-Verzweigung. Eine
  OOC-Frage verwirft damit ein offenes Angebot – man kann den DM also nicht
  fragen, ohne den Wurf zu verlieren.
- Bei WebSocket-Trennung ruft `index.ts` nur `bridge.onDisconnect` (verwirft
  laufende Würfe), nicht aber die Angebote im Orchestrator. Nach einem Reload
  ist das Panel-`#offer` weg, der Server hält das Angebot aber weiter.
- Das Panel blendet den Button bei `expiresAt` aus, der Server prüft
  `expiresAt` bei der Decision. Zeitbasierte und zustandsbasierte Aufräumung
  laufen dadurch auseinander.

### Ziel

Keine zeitbasierte Lebensdauer. Angebote werden nur noch durch **Ereignisse**
beendet: Entscheidung, Abbrechen, neue Aktion, Szeneneröffnung oder Trennung.

### Umsetzung

1. **OOC darf nicht verwerfen:** `cancelOffers()` in `handleAction` erst nach
   dem `dm`-Branch aufrufen. Für `@DM` also gar nicht. Allein diese Änderung
   löst das eigentliche Problem des Spielers.
2. **Disconnect räumt auf:** Orchestrator bekommt eine Methode
   `cancelOffersForClient(clientId)`; `index.ts` ruft sie im
   `hub.onDisconnect`-Handler zusätzlich zu `bridge.onDisconnect`.
3. **Zeitfeld entfernen:** `expiresAt` aus `CheckOfferMessage` streichen, den
   Panel-Timer und die Server-Prüfung in `handleCheckDecision` entfernen.
   `PROTOCOL_VERSION` 5 → 6, Modul neu bauen.
4. **Abbrechen bleibt der autoritative Weg:** `choice: "cancel"` entfernt das
   Angebot und loggt `checkCancelled`; es wird nie gewürfelt und kein Turn
   ausgelöst.

### Zusammenhängende Regelkorrektur: Vorteil entscheidet der DM

Nach 5e gewährt der DM Vorteil/Nachteil aus den Umständen; der Spieler darf sie
geltend machen. Aktuell bietet das Panel `Normal/Vorteil/Nachteil` frei an und
`CheckOfferMessage` hat kein Modus-Feld – der Spieler ist damit de facto der
Adjudikator.

- `TurnCheckSchema` um `rollMode` (`normal | advantage | disadvantage`)
  ergänzen; das Modell schlägt es aus der Situation vor, der Server validiert.
- `mode` in `CheckOfferMessage` aufnehmen; das Panel zeigt z. B.
  „Vorteil (DM)" und bietet nur noch *Würfeln* und *Abbrechen*.
- OOC darf den Modus nur begründen, nicht setzen: der OOC-Pfad bleibt
  read-only (keine Würfel, kein State). Um den Modus zu ändern, wird eine neue
  Aktion eingegeben, die einen neuen Turn und damit ein neues Angebot erzeugt.
- Gehört zum selben Protokoll-Bump 6 wie die Lifecycle.

### Verifikation

- Tests: OOC-Frage lässt offenes Angebot bestehen; Disconnect räumt es auf;
  `cancel` würfelt nicht; neue Aktion/Szeneneröffnung verwirft wie bisher.
- `pnpm typecheck`, `pnpm test`, `pnpm build`.
- Foundry-Abnahme: Wurf anbieten, per `@DM` nach Umständen fragen, Button
  weiterhin klickbar; anschließend Normal/Vorteil/Abbrechen prüfen.

### Reihenfolge

Schritt 1–3 und die Vorteil-Korrektur sind mit Protokoll-Bump 6 umgesetzt;
Protokoll 7 ergänzt `sceneState` für §16 Stufe 2, ein evtl. Protokoll 8 bleibt
der Kampf-Grundlage (§16 Stufe 3) vorbehalten.

---

## 18. NPC-Tab: öffentliche Beziehungen und Stub-Einträge

### Ziel

- Der NPC-Tab zeigt nicht nur Erscheinung/Wissen/Quests, sondern auch
  **öffentlich bekannte Beziehungen** zu anderen NPCs.
- Wird öffentlich bekannt, dass NPC X NPC Y mag/nicht mag/misstraut usw. und Y
  ist dem Spieler noch nicht begegnet, wird für Y trotzdem ein
  **Stub-Eintrag** im NPC-Tab angelegt. Der Stub enthält nur den Namen und die
  bekannte Beziehung/Erwähnung, aber keine erfundenen Details.

### Datenmodell (public-only)

- `NpcProfile` (`packages/shared/src/domain.ts`) um öffentliche Beziehungen
  erweitern, z. B. `relations: [{ toNpcId, label, at?, turnId? }]` (Default
  `[]`, begrenzt). `label` ist ein kurzer öffentlicher Text.
- `TurnState`/Profile-Proposal (`packages/shared/src/turn.ts`) um relation-
  Vorschläge erweitern.
- `KnownNpc`/`KnownNpcsMessage` (`packages/shared/src/protocol.ts`) um
  namen-aufgelöste Beziehungen erweitern, damit das Panel keine Secrets/IDs
  interpretieren muss.

### Startbeziehungen aus dem Abenteuer

- Offensichtlich bekannte Beziehungen, die das Modell nicht inferieren soll
  (z. B. Verwandtschaft zum SC in der Schnellfall-Lodge: „Evelyn ist deine Oma“,
  „Richard ist dein Onkel“), stehen **explizit im Abenteuer** als öffentliche
  Startdaten.
- Dafür bekommt das Abenteuerformat einen eigenen, public-only-Block/Eintrag
  (z. B. `knownRelations` pro NPC oder ein globaler `relations`-Abschnitt mit
  `fromNpcId`/`toNpcId`/`to: pc`/`label`/`public: true`). Diese Daten sind
  Ausgangswissen des Spielers, keine DM-Secrets.
- Beim Laden/Seed werden diese Startbeziehungen als normale öffentliche
  Journal-Relationen in die Profile übernommen (idempotent, dedupliziert). Sie
  erscheinen sofort im NPC-Tab, auch bevor der erste Turn sie erwähnt.
- Geheime Beziehungen bleiben weiterhin nur in DM-`Npc.relationships`/Secrets und
  werden nie automatisch veröffentlicht.

### Server-Regeln

- Nur Relationen übernehmen, deren Quelle im Kontext vorhanden ist, deren Ziel
  eine echte Adventure-NPC-ID oder der aktive PC ist und deren `label` entweder
  aus dem Abenteuer-Seed stammt oder im öffentlichen Narrations-/Dialogtext
  vorkommt (gleiche Public-Only-Validierung wie beim Journal).
- Bei akzeptierter Relation Quell-Profil sicherstellen; fehlt das Ziel-Profil,
  als **Stub** anlegen (`npcId` gesetzt, kein `firstSeen`/`lastSeen`, keine
  erfundenen Felder). Stub erscheint im Tab als „nur erwähnt / noch nicht
  getroffen“.
- Dedupe/Merge über `toNpcId` + normalisierten `label`; Limits/Warnungen wie bei
  Knowledge/Aliases.
- Keine automatische Veröffentlichung geheimer `Npc.relationships`/OGAS/Goals/
  Stakes; nur explizit öffentlich etablierte Journal-Relationen.

### UI

- NPC-Detail zeigt „Beziehungen (bekannt)“ mit Einträgen wie
  `Richard Schnellfall: misstraut ihm` bzw. `Evelyn Schnellfall: deine Oma`.
- Stub-Einträge sind sichtbar, aber klar als noch nicht getroffen markiert.
- Zusätzlich **eigene Notizen** pro NPC: Textfeld im NPC-Detail („Meine Notizen“),
  lokal/serverseitig gespeichert, nur für den Spieler/Panel (kein Prompt-Input,
  kein Einfluss auf DM-Entscheidungen). Notizen bleiben beim Reload erhalten.
- **Editierbare Felder:** „Beziehungen (bekannt)“, „Was ich weiß“, „Quests“ und
  „Notizen“ sind im NPC-Tab direkt bearbeitbar (hinzufügen/ändern/entfernen,
  mit explizitem Speichern). So kann der Spieler sein gelerntes Wissen pflegen.
- Optional kleines Add-on: öffentlicher Beruf/kurze öffentliche Beschreibung im
  Detail, damit Einleitungsinfos nicht nur im Chat stehen.

### Bearbeitung und DM-Nutzung

- **Notizen** bleiben privat pro Spieler (`ownerId`) und werden nie Teil von
  `NpcProfile`, Weltzustand oder gemeinsamen Prompts.
- **Beziehungen/Wissen/Quests** sind vom Spieler gepflegtes Journal-Wissen.
  Änderungen werden als normalisierte Einträge mit Provenienz gespeichert
  (`source: player|adventure|system|dm`, Zeitstempel), damit Herkunft sichtbar
  bleibt und serverseitige Ableitungen nicht still überschrieben werden.
- Spieler-Edits sind untrusted Text: Längenlimits, ID-Validierung, keine HTML-
  Ausführung, kein Direktzugriff auf Foundry-Dokumente. Sie dürfen keine
  DM-Secrets erzeugen oder bestehende DM-only-Daten freischalten.
- Konfliktregel: öffentliche Adventure-/System-Fakten bleiben referenzierbar;
  Spieler können eigene Beobachtungen ergänzen/korrigieren, aber nicht die
  versteckten Welt-Fakten (`Fact.secret`, NPC-Secrets, Beat-Gates) umgehen.
- **DM/OOC-Antworten zu NPCs** dürfen das vom Spieler erlernte öffentliche
  Journal dieses Spielers nutzen (inkl. eigener Notizen nur für diesen Spieler),
  plus relevante History-/Wiki-Ausschnitte. Der DM darf daraus antworten, was
  der SC wissen könnte, ohne neue Geheimnisse zu erfinden oder private Notizen
  anderer Spieler zu lesen.
- Für NPC-Fragen lädt der Kontext nur den betroffenen NPC (Profil/Wiki-Seite,
  Relationen, Wissen, Quests, letzte Begegnungen) und gezielte History-Treffer;
  nicht die komplette Historie.

### Eigene Notizen (Design)

- Daten: eigene `player-notes.json` mit `ownerId`/`npcId`/`note`; **nicht** in
  `NpcProfile`, nicht in Prompts und nicht in DM-Wissen. Der `ownerId` ist die
  stabile Foundry-User-ID, damit Notizen einen Reconnect überleben.
- Protokoll: neue Client->Server-Nachricht `updateNpcNote` mit `npcId` + `text`;
  der Server ergänzt den Besitzer aus dem authentifizierten Client (nicht aus
  dem Payload), validiert Länge/ID und antwortet mit einem gezielten
  `knownNpcs` nur an diesen Client. Kein LLM-Aufruf.
- Öffentliche `knownNpcs`-Broadcasts enthalten immer `playerNote: ""`; nur der
  Besitzer bekommt seine Notizen in einer personalisierten Nachricht.
- Panel: Textarea + explizites „Notiz speichern“; die Notiz bleibt beim Reload
  erhalten.
- Sicherheit/Scope: Notizen sind Spieler-Text (untrusted), werden nur im Panel
  angezeigt und nicht in Prompts/Turn-Kontext übernommen.

### Verifikation

- Tests: öffentliche Relation wird übernommen; unbekanntes Ziel erzeugt Stub;
  nicht-öffentlicher Text wird verworfen; Dedupe/Limit greifen.
- Tests: Notiz speichern/laden, Längenlimit, unbekannte NPC-ID wird abgelehnt.
- `pnpm typecheck && pnpm test && pnpm build`.
- Foundry-Abnahme: nach „X mag Y nicht“ erscheint Relation bei X; Y erscheint
  als Stub ohne erfundene Details; eigene Notiz bleibt nach Reload erhalten;
  keine DM-Geheimnisse im Tab.

---

## 19. NPC-Wissen, Geheimnisse und Plot-Progression

### Problem (generelles Muster)

- Wenn Szenenziele, Fakten oder NPC-Wissen die Auflösung bereits vorab enthalten,
  kann das Modell geschützte Informationen zu früh ausspielen. Der Spieler bekommt
  dann keinen klaren Ermittlungs-/Handlungs-Trigger und der Plot verliert Spannung.
- Beispiel Schnellfall-Playtest: `objective` nannte den Diebstahl bereits
  explizit, mehrere NPCs hatten den Diebstahl-Fakt statisch als `knows`, und
  Evelyn enthüllte Safe/Testament/Umschlag/Code im Dialog, obwohl der Spieler dem
  Geräusch nicht nachgegangen war. Korrekt wäre: erst dem Geräusch nachgehen /
  Szene untersuchen, dann wird der Diebstahl-Fakt etabliert.

### Grundregel: drei Wissensebenen trennen

Gilt für alle Abenteuer/Genres (Mysterium, Dungeon, soziale Intrige, Reise usw.).

1. **Weltfakt / Geheimnis** (`Fact`, `scene.secrets`, NPC-`secrets`): existiert in
   der Welt. Ein Geheimnis/Fakt ist nicht automatisch bekannt oder aussprechbar.
2. **NPC-Wissen** (`Npc.knowledge`, State `knows/suspects/believes_wrong/ignores`):
   was ein bestimmter NPC wirklich weiß, vermutet oder falsch glaubt. „Ein
   Geheimnis betrifft einen NPC“ ist nicht dasselbe wie „der NPC weiß es“.
   Täterwissen, Beobachtung, Gerücht und Unwissen sind getrennt zu modellieren.
3. **PC/öffentliches Wissen** (`NpcProfile.knowledge`/Journal): was im Spiel
   öffentlich etabliert wurde und im Panel erscheinen darf.

Diese Ebenen dürfen nicht vermischt werden. NPCs handeln nur auf Basis ihres
eigenen Wissens (2) und dessen, was in der Szene öffentlich geworden ist (3).
Das Panel zeigt nur (3), nie ungefilterte Geheimnisse aus (1)/(2).

### Statisches Wissen (Abenteuer-Definition)

- Statisches Startwissen wird pro NPC explizit im Abenteuer festgelegt und ist
  **rollen-, beziehungs-, orts- und motivationsabhängig**: Was würde diese Person
  zu diesem Zeitpunkt plausibel wissen, vermuten oder nicht wissen?
- Autor-/Generator-Check pro relevantem Fakt: für jeden NPC bewusst entscheiden
  `knows` / `suspects` / `believes_wrong` / `ignores` oder keinen Eintrag.
- Beispiele (übertragbar):
  - Goblin-Wache vor einer Tür kennt evtl. nur den Wachauftrag, aber nicht
    Auftraggeber, Inhalt oder Hintergründe; ob sie mehr weiß (und sagen darf),
    hängt von Beziehung/Status zum Boss ab.
  - Loyaler Vertrauter weiß mehr als ein missachteter Bote.
  - Täter/Insider kennt Täterwissen; Umstehende kennen nur Beobachtungen
    (Geräusch, nasser Ärmel, fehlende Person), nicht die Auflösung.
- Schnellfall-Beispiel: Claire kennt Versteck/Täterwissen; Sofia/Jules haben nur
  Beobachtungen; andere zunächst nur Knall/Evelyns Anspannung. Der Diebstahl-Fakt
  wird nicht global vorab als bekannt verteilt.

### Dynamisches Wissen (während der Handlung)

- Wenn ein Ereignis passiert, wird NPC-Wissen gezielt ergänzt/aktualisiert
  (bestehender `state.knowledge`-Pfad), z. B. „Tür wurde aufgebrochen“,
  „jemand wurde beim Verstecken gesehen“, „Alarm wurde ausgelöst“.
- Nur NPCs, die das Ereignis wahrnehmen, glaubwürdig informiert werden oder es
  selbst verursacht haben, erhalten den Eintrag. Keine globale Rundum-Enthüllung
  ohne Szenengrund.
- Ab dem Update verhalten sich betroffene NPCs konsistent zu ihrem neuen Wissen.
- Public Journal (`NpcProfile.knowledge`) bleibt ein separater, öffentlicher Pfad
  (nur aus öffentlichem Text). NPC-internes Wissen bleibt DM-intern, bis es
  tatsächlich öffentlich wird.

### Ziele, Trigger und geschützte Enthüllungen

- Szenen-`objective` ist handlungsorientiert zu formulieren („Finde heraus, was
  passiert ist / was den Alarm ausgelöst hat / warum X nervös ist“), nicht
  lösungsspoilernd („wer X gestohlen/getötet/verraten hat“), solange der
  auslösende Beat nicht erreicht ist.
- Geschützte Enthüllungen (Täter, Versteck, geheimer Raum, Verrat, echter Auftrag
  etc.) benötigen einen klaren Trigger: Spielerhandlung/Untersuchung, Beobachtung,
  Konfrontation oder definierte NPC-Initiative.
- NPCs dürfen Hinweise geben, die zum Trigger führen, aber nicht die geschützte
  Auflösung vorwegnehmen.

### Plotpoints / Beats (damit der Plot nicht stehen bleibt)

Szenen brauchen explizite, maschinenlesbare Fortschritts-Beats zusätzlich zur
Prosa. Das ist genre-agnostisch.

- **Daten (Adventure-Format, pro Szene):** `beats`/`plotPoints` mit z. B.
  - `id`, `required`, `summary` (intern)
  - `trigger`: `player_action` | `fact_known` | `scene_entered` | `manual`/`model`
  - `unlocks`/`unlockFacts`/`revealAllowed` (welche Infos danach zulässig sind)
  - `stallTurns` + `stallNpcAction` (vordefinierte, kleine NPC-Initiative)
- **Runtime:** Beat-Status pro Szene tracken (`open/reached`). `reached` wird
  deterministisch aus Signalen abgeleitet, wo möglich (Fakt öffentlich bekannt,
  Szene/Ort gewechselt, definierte Aktion). Modell kann Erreichen nur vorschlagen;
  Server validiert gegen erlaubte Trigger.
- **Stall-Handling:** Wenn seit N Turns kein required Beat erreicht wurde, injiziert
  der Server die definierte NPC-Initiative in den Prompt. Die Initiative darf nur
  zum nächsten Gate führen (Hinweis geben, Ortwechsel anregen, Frage stellen,
  Tür öffnen lassen), **nicht** die geschützte Endauflösung liefern.
- **Beispiel Schnellfall:**
  - Beat 1 (required): Geräusch/Safe untersuchen. Danach darf „Safe offen,
    Testament/Umschlag fehlt“ etabliert werden.
  - Beat 2: erste konkrete Spur/Alibi-Widerspruch wird öffentlich.
  - Beat 3: Konfrontation/Wahrheit. Stall nach 2-3 Turns in Beat 1: Evelyn bittet
    Phine, mit nach oben zu kommen (kein Täterhinweis).

### Prompt-/Kontextregeln

- Prompt erhält nur: Szene-öffentliche Beschreibung, NPC-eigenes Wissen
  (gefiltert), bereits öffentliche PC-Journal-Einträge, aktuellen Beat-Status und
  ggf. Stall-Hinweis.
- Explizite Regel: Keine Enthüllung von Geheimnissen/Fakten, deren Trigger/Beat
  nicht erreicht ist; keine globalen Wissens-Sprünge.
- Bei Stall: „Führe diese NPC-Initiative aus“ statt freie Erfindung.
- Prüfbar machen: Model-Output, der geschützte Fakten vor Beat-Erreichen nennt,
  wird als Design-/Promptfehler behandelt (später optional Validator/Warnung).

### Verifikation

- Generisch: Ein geschützter Fakt wird erst nach dem definierten Trigger
  öffentlich/NPC-wirksam; nur betroffene NPCs erhalten dynamische Wissensupdates.
- Schnellfall: Start ohne Safe-/Testaments-Enthüllung; nach Untersuchung oben
  wird der Diebstahl-Fakt korrekt etabliert; Stall führt zu „mit nach oben
  kommen“, nicht zur Täterauflösung.
- Unit-Tests: Beat-Trigger/Fortschritt, Stall-Detector, Wissensupdates nur für
  betroffene NPCs, keine globale Leakage.
- Playtest: Nach N ergebnislosen Turns schiebt ein NPC den nächsten Beat an,
  ohne das zentrale Geheimnis aufzulösen.
