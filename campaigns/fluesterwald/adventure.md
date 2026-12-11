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
location: "Gasthaus am Waldrand"
objective: "Finde heraus, wohin die Karawane wollte."
mood: "Rauchig, angespannt, Regen gegen die Fenster."
present: [brok, mara, vael]
secrets:
  - "Vael ist ein Spitzel der Waldräuber."
```

Der Regen prasselt gegen die Butzenscheiben. Hinter dem Tresen flackert eine
Öllampe, und der Geruch von altem Bier liegt in der Luft.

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
    source: "selbst gesehen"
relationships:
  - to: pc
    affinity: -2
    kind: rivalry
    label: "hält den SC für eine Stadtwache"
secrets:
  - "Hat die Karawane verraten."
```

Brok sitzt mit dem Rücken zur Wand, die Hand am Krug.

## NPC: Mara

```yaml
type: npc
id: mara
ogas:
  occupation: "Wirtin des Grünen Drachen"
  goal: "Den Ruf ihres Hauses wahren"
  attitude: "Herzlich zu Stammgästen, eisig zu Fremden"
  stake: "Ihre Ersparnisse stecken im Schankraum"
knowledge:
  - fact: mara-schulden
    state: knows
relationships:
  - to: pc
    affinity: 1
    kind: other
    label: "sieht in dem SC einen möglichen Zahler"
```

Mara trocknet einen Krug und mustert die Tür.

## NPC: Vael

```yaml
type: npc
id: vael
ogas:
  occupation: "Reisender Händler"
  goal: "Unauffällig verschwinden, bevor die Wache kommt"
  attitude: "Freundlich, aber ausweichend"
  stake: "Sein Geschäft und sein Leben"
knowledge:
  - fact: karawane-ziel
    state: suspects
relationships:
  - to: pc
    affinity: 0
    kind: other
    label: "kennt den SC nicht"
secrets:
  - "Ist ein Spitzel der Waldräuber."
```

Vael sitzt allein am Fenster und beobachtet den Regen.

## Fakten

```yaml
type: facts
items:
  - id: karawane-ziel
    text: "Die Karawane wollte nach Thornwald."
    truth: true
    secret: true
  - id: mara-schulden
    text: "Brok schuldet Mara noch drei Goldstücke."
    truth: true
    secret: false
```
