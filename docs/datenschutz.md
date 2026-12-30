# Datenschutzhinweis: Lydia Bible Bot

Vorlage für Betreiber. Der Teil ab „Kurzbeschreibung“ richtet sich an die Nutzer
des Bots und stimmt erst, wenn die Angaben aus der Tabelle eingesetzt sind. Die
Vorlage ersetzt keine Rechtsberatung.

## Vor dem Einsatz anpassen

| Stelle | Wovon sie abhängt |
|---|---|
| `@BOTNAME` | Name des Bots bei Telegram |
| `[FRIST BEI ANTHROPIC]` | Konto, mit dem der Bot läuft, siehe unten |
| `[TRAINING]` | Konto, mit dem der Bot läuft, siehe unten |
| Transkripte, 30 Tage | `cleanupPeriodDays` in `~/.claude/settings.json`, Voreinstellung 30 |
| Protokoll, voller Wortlaut | `AUDIT_LOG_JSON=true` (Voreinstellung). Mit `false` werden Nachricht und Antwort nach 500 Zeichen gekürzt |

Frist und Training nach den
[Angaben von Anthropic](https://code.claude.com/docs/en/data-usage), gelesen am
30.12.2026:

| Konto | `[FRIST BEI ANTHROPIC]` | `[TRAINING]` |
|---|---|---|
| API-Schlüssel, Team oder Enterprise | in der Regel 30 Tage | Anthropic verwendet die Inhalte nicht zum Training seiner Modelle. (Gilt nicht, wenn der Kontoinhaber dem ausdrücklich zugestimmt hat.) |
| Free, Pro, Max oder Ultra, Training in den Einstellungen aus | 30 Tage | Anthropic verwendet die Inhalte nicht zum Training seiner Modelle. |
| Free, Pro, Max oder Ultra, Training in den Einstellungen an | 5 Jahre | Anthropic darf die Inhalte zum Training seiner Modelle verwenden. |

Die Einstellung zum Training steht unter
[claude.ai/settings/data-privacy-controls](https://claude.ai/settings/data-privacy-controls).
Wo die Transkripte liegen und wie sie sich einem Nutzer zuordnen lassen, erklärt
[sessions.md](sessions.md#transkripte-auf-der-platte).

---

## Kurzbeschreibung (für die Telegram-Gruppenbeschreibung, höchstens 255 Zeichen)

> Bibelstudium trifft Sprachmodell (Claude). Bot reagiert auf @BOTNAME.
> Nachrichten an den Bot gehen an Anthropic (USA) und werden dort
> [FRIST BEI ANTHROPIC] gespeichert. Nutzung freiwillig, Zugang nur nach
> Freischaltung.

## Ausführlicher Datenschutzhinweis

### Was ist dieser Bot?

Lydia ist ein KI-gestützter Bibelstudien-Assistent, der auf dem Sprachmodell
Claude (Anthropic) basiert. In Gruppen antwortet er nur, wenn er direkt
angesprochen wird (@BOTNAME oder Antwort auf seine Nachrichten).

### Verantwortlicher

Der Bot wird vom Gruppenadministrator betrieben. Bei Fragen zum Datenschutz
wende dich direkt an den Admin dieser Gruppe.

### Welche Daten werden verarbeitet?

Wenn du dem Bot eine Nachricht schickst:

- **Nachrichteninhalt**: dein Text, deine Sprachnachricht, dein Bild, Video oder
  Dokument
- **Telegram-ID und Username**: zur Zuordnung und Zugriffskontrolle
- **Zeitstempel**: wann die Nachricht gesendet wurde

Gruppennachrichten, die den Bot nicht ansprechen, ignoriert er. Sie werden nicht
gespeichert und nicht weitergegeben.

### Wohin gehen die Daten?

- **Anthropic (USA)**: Deine Nachrichten gehen an Anthropic, das Unternehmen
  hinter Claude. [TRAINING]
- **Bibelserver (mcp.bibelstudium-mcp.de)**: Für exakte Bibelzitate fragt der Bot
  den öffentlichen Bibelserver des Projekts bibelstudium-mcp ab. Übertragen wird
  nur, was das jeweilige Werkzeug braucht: eine Stellenangabe, ein griechisches
  oder hebräisches Wort oder eine gesuchte Wortfolge. Dein vollständiger
  Nachrichtentext, dein Name und deine Telegram-ID gehen dabei nicht mit.
- **Sprachnachrichten**: Sie werden auf dem Rechner des Betreibers in Text
  umgewandelt (whisper.cpp). Die Aufnahme selbst geht an niemanden weiter, der
  Text geht wie jede andere Nachricht an Anthropic.
- **Protokoll auf dem Rechner des Betreibers**: Es enthält Telegram-ID, Username,
  Zeitstempel, deine Nachricht und die Antwort im vollen Wortlaut.
- **Transkripte auf dem Rechner des Betreibers**: Der Bot baut auf Claude Code
  auf. Claude Code schreibt jede Unterhaltung mit dem Bot im Wortlaut mit, auch
  den Inhalt gesendeter Dokumente.

### Wie lange werden Daten gespeichert?

- **Anthropic**: [FRIST BEI ANTHROPIC].
- **Transkripte**: 30 Tage nach der letzten Nachricht der Unterhaltung. Der
  Befehl `/new` beendet nur die Unterhaltung, das Transkript bleibt bis zum
  Ablauf der Frist erhalten.
- **Protokoll**: ohne feste Frist. Der Betreiber löscht Einträge auf Anfrage.
- **Liste der letzten Unterhaltungen**: Kennung und Titel von höchstens fünf
  Unterhaltungen, ältere werden automatisch überschrieben.
- **Gesendete Dateien**: Sprachaufnahmen löscht der Bot nach der Umwandlung,
  Bilder, Videos und Dokumente nach etwa 30 bis 40 Minuten.
- **Telegram**: Nachrichten bleiben nach den Nutzungsbedingungen von Telegram auf
  dessen Servern. Darauf hat der Betreiber keinen Einfluss.

### Deine Rechte

Du kannst jederzeit:

- **Auskunft verlangen**, welche Daten auf dem Rechner des Betreibers über dich
  gespeichert sind (Protokoll, Transkripte, Liste der Unterhaltungen)
- **Löschung verlangen**, und zwar deiner Einträge im Protokoll und in der Liste
  sowie der Transkripte deiner Unterhaltungen
- **Widerspruch einlegen**. Deine Telegram-ID wird dann aus der Freischaltliste
  entfernt, sodass keine weiteren Daten verarbeitet werden
- **den Bot nicht nutzen**. Er reagiert in der Gruppe nur auf direkte Ansprache

Was schon an Anthropic gesendet wurde, kann der Betreiber auf seinem Rechner
nicht löschen. Dort gilt die Frist oben.

Wende dich für Anfragen an den Gruppenadministrator.

### Freiwilligkeit

Die Nutzung des Bots ist freiwillig. Du kannst die Gruppe nutzen, ohne jemals mit
dem Bot zu schreiben.

### Änderungen

Bei wesentlichen Änderungen an der Datenverarbeitung wird die Gruppe informiert.

---

## Text zum Anheften (zum Kopieren)

```
Datenschutzhinweis zu @BOTNAME

Dieser Bot ist ein KI-Assistent (Claude von Anthropic) für Bibelstudium.

Was passiert mit euren Daten?
- In der Gruppe verarbeitet der Bot nur Nachrichten, die ihn ansprechen (@Erwähnung oder Antwort). Alle anderen ignoriert er.
- Eure Nachrichten an den Bot gehen an Anthropic (USA) und werden dort [FRIST BEI ANTHROPIC] gespeichert. [TRAINING]
- Sprachnachrichten werden auf dem Rechner des Betreibers in Text umgewandelt. Die Aufnahme geht an niemanden weiter, nur der Text geht an Anthropic.
- Für Bibelzitate fragt der Bot den öffentlichen Bibelserver mcp.bibelstudium-mcp.de ab, ohne Namen und ohne Telegram-ID.
- Auf dem Rechner des Betreibers liegen ein Protokoll und ein Transkript im vollen Wortlaut. Das Transkript wird nach 30 Tagen gelöscht, das Protokoll auf Anfrage.

Was kann gelöscht werden?
- Protokoll und Transkripte: ja, auf Anfrage beim Gruppenadmin
- Schon an Anthropic gesendete Nachrichten: nicht durch den Gruppenadmin, dort gilt die genannte Frist

Die Nutzung ist freiwillig. Ihr könnt die Gruppe nutzen, ohne den Bot anzusprechen. Bei Fragen wendet euch an den Gruppenadmin.
```
