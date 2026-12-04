#!/usr/bin/env bash
# Claude Code hook (Stop and SessionStart), installed identically in both arms. It appends
# "<epoch> <event> <session_id>" to /home/bench/run/turns.log and PRINTS NOTHING, so nothing
# reaches the model's context. The driver types the next turn after a stop plus 20 s quiet.
ev="${1:-unknown}"
sid="$(jq -r '.session_id // "?"' 2>/dev/null || echo '?')"
mkdir -p /home/bench/run
printf '%s %s %s\n' "$(date +%s.%N)" "$ev" "$sid" >> /home/bench/run/turns.log
exit 0
