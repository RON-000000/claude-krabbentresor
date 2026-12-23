# Krabbentresor

![Eine Krabbe bewacht das verdeckte Schlüsselfeld](docs/krabbentresor.svg)

Claude benutzt deine API-Schlüssel, ohne sie zu sehen. Braucht Claude einen, öffnet sich ein verdecktes Feld, und eine Krabbe passt auf. Sobald du tippst, schaut sie weg. Der Schlüssel landet in `.env` oder geht direkt an den Befehl, der ihn braucht. Claude sieht ihn nie.

- **Claude fragt immer so.** Claude weiss in jeder Sitzung, dass Schlüssel, Tokens und Passwörter für Dienste ins verdeckte Feld gehören, nicht in den Chat und nicht ins Terminal.
- **Direkt an einen Befehl.** Fragt ein Skript verdeckt nach einem Schlüssel oder braucht ihn `gh secret set`, `vercel env add` oder `wrangler secret put`, geht er ohne Umweg hinein. Das Feld zeigt vorher den ganzen Befehl, und erst dein Enter führt ihn aus.
- **Link zur richtigen Seite.** Musst du den Schlüssel zuerst erstellen, steht der Link im Feld. Es bleibt 30 Minuten offen.
- **Auffangnetz.** Schickt dich Claude trotzdem ins Terminal, erscheint über dem Eingabefeld der Knopf «Im Tresor eingeben».
- Schlüssel, die ein Befehl ausgibt, werden durch Platzhalter ersetzt.
- Commits mit `.env` werden verweigert.
- `/secrets ledger` zeigt, welcher Aufruf welchen Schlüssel benutzt hat.

## Installieren

```bash
claude plugin install krabbentresor --marketplace RON-000000/claude-krabbentresor
```

In der Desktop-App geht es auch über + neben dem Eingabefeld, dann Plugins, «Add marketplace» mit `RON-000000/claude-krabbentresor` und «Add plugin».

## Lieblingskrabbe

Im [Krabben-Studio](https://claude.ai/artifact/U2SLPkFUeryKgRmyCkurtN) hat jede Krabbe einen Code. Eine gewählte Lieblingskrabbe gilt in allen Krabben-Mods: mit `/krabben <Code>` in Krabbenteam oder «Überall verwenden» im Konfigurator der Kulissen. Gespeichert wird sie in `~/.claude/krabbe.json`. Ohne Lieblingskrabbe hält eine Krabbe mit Bauhelm Wache.

## Was er nicht kann

Der Tresor schützt vor Versehen, nicht vor Missbrauch. Der Platzhalter ist ein Griff zum echten Wert: Claude kann ihn in Befehlen und Dateien verwenden und damit auch verschicken. Die Erkennung beruht auf Mustern, sie kann etwas übersehen oder harmlose Kennungen verdecken. Der Schlüssel steht unverschlüsselt in `.env`.

Beim Einfügen ist der Schlüssel für einen Augenblick lesbar, bevor die Punkte erscheinen: Ein eigenes Passwortfeld gibt es für Mods nicht. Teile in diesem Moment nicht den Bildschirm.

Geht der Schlüssel an einen Befehl, bekommt ihn dieses Programm im Klartext. Schau dir den Befehl im Feld deshalb kurz an. Was deine Berechtigungsregeln für Bash verbieten, lehnt der Tresor ab. Müsste Claude sonst nachfragen, gilt dein Enter im Feld als Antwort. Der Befehl läuft ausserhalb der Sandbox. Nicht möglich sind `git`, `sudo`, Netzprogramme wie `curl` und `ssh` und Code direkt im Befehl, und auch keine Programme, die ein echtes Terminal verlangen. Einmalcodes, Kartennummern und deine eigenen Login-Passwörter gibst du weiterhin selbst auf der Website ein.

## Fork

Das ist ein Fork von [secret-box](https://github.com/ray-amjad/claude-code-mods/tree/main/plugins/secret-box) 0.6.0 von Ray Amjad (MIT, Stand `645a84f`). Die Schutzlogik stammt von dort. Neu sind die Krabbe, die deutsche Oberfläche, die Übergabe an Befehle, das Auffangnetz und zwei Korrekturen: Kennungen von Claude-Sitzungen gelten nicht mehr als Schlüssel. Und: Fügt man in der Mitte des verdeckten Felds etwas ein, wird der Schlüssel richtig gespeichert.

Nicht zusammen mit secret-box installieren, beide machen dasselbe.

Die Krabbe ist selbst gezeichnet und eng an das Maskottchen von Claude Code angelehnt, das Anthropic gehört. Das Projekt steht in keiner Verbindung zu Anthropic oder Ray Amjad. Lizenz: MIT
