# Lumopolis film: re-shoot with a shot list (2026-11-18)

**Why:** the first run found 10 app bugs, and they are now fixed on main (see `film-bugs-report.md` in this folder for
what changed). The film is cut frame-accurately by a compositor that zooms into the action, so every clip has to be
**tight** (no idle stretches longer than about 2 s), and every action has to be **logged with its time and screen rect**.

## Setup
- **Not before the Holotable look is on main** (WP-LOOK-B, LOOK-C and LOOK-E landed; updated 2026-11-29). Until LOOK-B lands, main still opens in Neon (`WorldView.tsx:294`), so a take filmed earlier shows the retired look and is void.
- Build a fresh app from current `main` HEAD (record the SHA in the report). Same recorder and same overlays as last time: cursor, click ripples, key badges, pointer-events none, nothing in the app changed.
- Window 1920x1080, 25 fps, VP8 webm, as before.
- **Lumopolis fills the window.** No terminal pane on the left. Close or hide every other pane, so the World pane is the whole picture.
- Holotable theme (the 2.0 default; ruling D2 retired Neon, and a saved `neon` choice opens as Holotable), unless a shot says otherwise. Quality on Auto. Labelling **on**, with the real Claude Code agent. Bug 8 is fixed, so a live change lands at once while labels follow.
- Map the Termpolis repo itself, as before, and **wait until labelling has finished** before you film shots 2 to 7. Cards must say what each part does. "Not described yet" on camera is a failed take.
- Move the mouse deliberately, at about 600 to 900 px/s, in eased paths, never teleporting. After each result appears, hold about 1.5 s, then go on.

## Shots (one clip each, named exactly)
| Clip | What happens | Target length |
|---|---|---|
| `s01-reveal.webm` | The city appears for the first time (mapping finishing, or a fresh open), then one slow orbit of the overview. | 8–10 s |
| `s02-hover-zoom.webm` | Hover a central building, so its connections light. Scroll in through the zoom tiers to floors, then back out a little. | 8–10 s |
| `s03-card.webm` | Click a well-known building (renderer or main). The card opens with what it does, how, why, **tech chips**, and tests and CI. Scroll the card slowly once. | 10–12 s |
| `s04-chip.webm` | On that card, click a tech chip (for example Electron or React), so every building that uses it lights. | 5–6 s |
| `s05-line.webm` | Click a lit connection line, so its line card opens (what moves on it). | 5–6 s |
| `s06-explode.webm` | **First** double-click on a building that is not selected yet: it explodes into its floors. Hover one floor's label. Hold, then double-click again to close. | 7–9 s |
| `s07-ask.webm` | Type "What happens when I press Enter in a terminal?" in the Ask bar, at a human typing speed, and send. The camera flies, the answer reveals with **formatted text** (lists, bold), and the walkthrough plays. Film to the end of the walkthrough. | as long as it runs (aim ≤ 30 s) |
| `s08-themes.webm` | Switch Holotable → Blueprint → Glass → Holotable, holding about 2 s on each. | 8–10 s |
| `s09-design.webm` | From the Lumopolis home, design something new (same prompt as last run), so the wireframe world appears. Open "Build it" and show the dialog. Cancel is fine. | 10–15 s (cut long waits: stop and restart recording around a wait longer than 3 s, as `s09a`/`s09b`) |
| `s10-live.webm` | A file is written into the build folder (as before). The building rises from wireframe, and the change toast is **visible** above the Ask bar. | 6–8 s |
| `s11-home.webm` | Lumopolis home, with the mapped world listed in Recent worlds. Hover it and open it. | 5–6 s |
| `s12-bookmark.webm` | Save a bookmark on a building, fly away, then click the bookmark to fly back. | 6–8 s |

## Logging (the important part)
Next to each clip, write `<clip>.json` with `duration_s`, `size`, `sha`, and an **`events`** array. Each event is `{t, kind, name, x, y, w, h}`, with `t` in seconds from the clip start.
- `kind` is one of `move-end`, `click`, `dblclick`, `key`, `type-start`, `type-end`, `scroll`, `open` (a card or panel became visible), `flight-start`, `flight-end`, `answer-start`, `answer-sentence`, `answer-done`, `step` (a walkthrough step), `toast`, `theme`.
- `x y w h` is the rect of the thing acted on or opened. For a click, it is the target element or the projected building rect. For `open`, it is the card or panel rect.
- Log `open` for every card, every answer panel, the toast and the Build dialog.

## Rules
- Monitored laptop: NEVER run process or network enumeration (pgrep, tasklist, Get-Process, wmic, netstat). NEVER read credential stores or token files. Wait by PID or by polling a file you wrote.
- Do not change app code. If a shot cannot be filmed because the app misbehaves, film the rest, and report the bug with evidence.
- Save to `C:\Users\DavidEngelhart\OneDrive - MSI\Documents\Work\Termpolis\Supporting files\Lumopolis footage v2\`.
- Add a short report there (`Lumopolis - Reshoot report - 2026-11-18.md`): a table of clip, length, what's shown, and any retakes or issues.
- Return only status, the clip list with lengths, and concerns.
