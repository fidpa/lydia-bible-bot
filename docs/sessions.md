# Session-Verhalten

Wie Lydia sich an Unterhaltungen erinnert und wann sie vergisst.

## Eine Session pro User

Jeder Telegram-User hat genau eine Claude-Session (`getSession(userId)` in
`src/session.ts`). Diese Session wird fuer Gruppen- UND Privatnachrichten
gleichermassen verwendet. Es gibt keine separate Gruppen- oder Privat-Session.

## Gedaechtnis

Innerhalb einer aktiven Session erinnert sich Lydia an alle vorherigen
Nachrichten des Users. Das gilt fuer:

- Textnachrichten
- Dokumente, Fotos, Sprachnachrichten
- Antworten von Lydia selbst
- Tool-Nutzung (z.B. Bash-Befehle, Datei-Operationen)

Der Session-Kontext wird ueber `resume: this.sessionId` an das Claude Agent
SDK uebergeben (`src/session.ts`, Zeile 226). Jede Nachricht setzt die
bestehende Session fort.

## Session-Ende

Eine Session wird beendet durch:

| Ausloeser | Befehl/Aktion |
|---|---|
| Manuell | `/new` im Chat |
| Bot-Neustart | Prozess wird beendet und neu gestartet |
| Crash | Claude-Fehler fuehrt zu `session.kill()` |
| Session-Wechsel | `/resume` laedt eine andere gespeicherte Session |

**Wichtig:** `/new` im Privatchat beendet auch die Gruppen-Session desselben
Users, und umgekehrt, denn es ist dieselbe Session.

## Gruppen vs. Privatnachrichten

| | Gruppe | Privatchat |
|---|---|---|
| Session | Geteilt pro User | Geteilt pro User |
| Gedaechtnis | Ja, innerhalb Session | Ja, innerhalb Session |
| Reagiert auf | Nur @mention oder Reply-to-Bot | Jede Nachricht |
| Antwortlaenge | Kuerzer (Gruppenkontext) | Ausfuehrlicher |

## Session-Persistenz

Sessions werden in `~/.lydia-bibel-bot/sessions.json` gespeichert und
koennen nach einem Bot-Neustart mit `/resume` wiederhergestellt werden.
Es werden maximal 5 Sessions aufbewahrt, alle User zusammen.

## Transkripte auf der Platte

`sessions.json` enthält nur Kennung, Titel und Telegram-ID. Den Wortlaut jeder
Unterhaltung schreibt Claude Code selbst mit, nach
`~/.claude/projects/<Arbeitsverzeichnis>/<Session-ID>.jsonl`. Der Name des
Ordners ist `CLAUDE_WORKING_DIR` mit `-` statt `/`. Auch Terminal-Sitzungen aus
demselben Verzeichnis landen dort.

- **Frist:** Claude Code löscht Transkripte nach 30 Tagen. Eine andere Frist
  setzt `cleanupPeriodDays` in `~/.claude/settings.json`, sie gilt dann für alle
  Projekte des Nutzers. Wer sie ändert, passt `datenschutz.md` an.
- **`/new` löscht nichts.** Es beendet nur die Unterhaltung.
- **Auskunft und Löschung:** Im Transkript steht keine Telegram-ID. Solange die
  Session in `sessions.json` steht, ordnet deren `user_id` sie zu, danach
  helfen nur Zeitpunkt und Text aus dem Audit-Log. Gelöscht wird die `.jsonl`
  von Hand, samt einem gleichnamigen Ordner daneben, falls es ihn gibt.

## Claude-Authentifizierung

Standardmaessig authentifiziert sich der Bot ueber den **OAuth-Token der
Claude Code CLI**, nicht ueber einen API-Key in der `.env`.

Genutzt wird der Token implizit beim `query()`-Aufruf, weil die SDK-Options
`settingSources: ["user", "project"]` setzen (`src/session.ts`). Dadurch liest
das SDK die Anmeldedaten des Nutzers, unter dem der Bot-Prozess laeuft.

**Account wechseln:**

```bash
claude logout   # loescht den OAuth-Token
claude login    # Browser-Flow mit einem anderen Anthropic-Account
```

Danach den Bot neu starten, damit der Wechsel greift.

**Wo liegt der Token?** Nicht in der `.env` und nicht im Repository. Die Claude
Code CLI verwaltet ihn selbst, `claude logout` entfernt ihn vollstaendig.

**Alternative per API-Key:** `ANTHROPIC_API_KEY=sk-ant-api03-...` in der `.env`
(siehe `.env.example`). Dann wird pro Token abgerechnet statt ueber ein
bestehendes Abo. Sinnvoll nur dort, wo keine CLI-Authentifizierung zur
Verfuegung steht, etwa auf einem Server ohne interaktiven Login.

## CLAUDE.md und Sessions

Die CLAUDE.md (System-Prompt) wird bei **jedem** `query()`-Aufruf neu
gelesen (`settingSources: ["user", "project"]`). Aenderungen an der
CLAUDE.md wirken sich sofort auf die naechste Nachricht aus.

**Aber:** Die bisherige Konversationshistorie bleibt bestehen. Wenn Lydia
sich in einer alten Session als "technischer Assistent" vorgestellt hat,
beeinflusst das ihr Verhalten trotz neuer CLAUDE.md. In solchen Faellen
hilft nur `/new`.
