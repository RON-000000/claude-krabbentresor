# Krabbentresor

![Eine Krabbe bewacht das verdeckte Schlüsselfeld](docs/krabbentresor.svg)

Claude benutzt deine API-Schlüssel, ohne sie zu sehen. Braucht Claude einen, öffnet sich ein verdecktes Feld, und eine Krabbe passt auf. Sobald du tippst, schaut sie weg. Der Schlüssel landet in `.env`, Claude bekommt nur einen Platzhalter.

- Schlüssel, die ein Befehl ausgibt, werden durch Platzhalter ersetzt.
- Commits mit `.env` werden verweigert.
- `/secrets ledger` zeigt, welcher Aufruf welchen Schlüssel benutzt hat.

## Installieren

```bash
claude plugin marketplace add RON-000000/claude-krabbentresor
```

```bash
claude plugin install krabbentresor@claude-krabbentresor
```

In der Desktop-App geht es auch über + neben dem Eingabefeld, dann Plugins, «Add marketplace» mit `RON-000000/claude-krabbentresor` und «Add plugin».

## Lieblingskrabbe

Im [Krabben-Studio](https://claude.ai/artifact/U2SLPkFUeryKgRmyCkurtN) hat jede Krabbe einen Code. Eine gewählte Lieblingskrabbe gilt in allen Krabben-Mods: mit `/krabben <Code>` in Krabbenteam oder «Überall verwenden» im Konfigurator der Kulissen. Gespeichert wird sie in `~/.claude/krabbe.json`. Ohne Lieblingskrabbe hält eine Krabbe mit Bauhelm Wache.

## Was er nicht kann

Der Tresor schützt vor Versehen, nicht vor Missbrauch. Der Platzhalter ist ein Griff zum echten Wert: Claude kann ihn in Befehlen und Dateien verwenden und damit auch verschicken. Die Erkennung beruht auf Mustern, sie kann etwas übersehen oder harmlose Kennungen verdecken. Der Schlüssel steht unverschlüsselt in `.env`.

## Fork

Das ist ein Fork von [secret-box](https://github.com/ray-amjad/claude-code-mods/tree/main/plugins/secret-box) 0.6.0 von Ray Amjad (MIT, Stand `645a84f`). Die Schutzlogik stammt von dort. Neu sind die Krabbe, die deutsche Oberfläche und zwei Korrekturen: Kennungen von Claude-Sitzungen gelten nicht mehr als Schlüssel. Und: Fügt man in der Mitte des verdeckten Felds etwas ein, wird der Schlüssel richtig gespeichert.

Nicht zusammen mit secret-box installieren, beide machen dasselbe.

Die Krabbe ist selbst gezeichnet und eng an das Maskottchen von Claude Code angelehnt, das Anthropic gehört. Das Projekt steht in keiner Verbindung zu Anthropic oder Ray Amjad. Lizenz: MIT
