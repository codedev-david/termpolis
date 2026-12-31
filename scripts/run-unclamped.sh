#!/bin/bash
# Runs "$@" on a hosted Mac the way a person's own app runs. GitHub's agent is a throttled launchd job, and everything it
# starts inherits that for good: "utility" priority (20 instead of 31-47) and disk reads held back in the kernel
# (throttle_lowpri_io). With the memory full, the app stood still for seconds waiting for its own memory (2026-12-31).
# So the command goes to launchd as a job of its own, of type Interactive, in the logged-in session, with this step's
# environment, folder, output and exit code. Not used for speed: only where the test is about how the app behaves.
set -uo pipefail
[ $# -gt 0 ] || { echo "usage: $0 command [args]" >&2; exit 2; }
umask 077
dir=$(mktemp -d) || exit 125
label="termpolis.unclamped.$$"
domain="gui/$(id -u)"
tail_pid=
clean() {
  launchctl bootout "$domain/$label" >/dev/null 2>&1
  [ -n "$tail_pid" ] && kill "$tail_pid" 2>/dev/null
  rm -rf "$dir"
}
trap clean EXIT
trap 'exit 143' TERM INT HUP

priority() { sudo -n taskinfo "$1" 2>/dev/null | grep -iE 'qos clamp|effective iotier' | sort -u | sed "s/^[[:space:]]*/[unclamped] $2: /" | head -4; }
priority $$ 'as the runner starts it'

export -p > "$dir/env.sh"
{
  echo '#!/bin/bash'
  printf 'cd %q || exit 125\n' "$PWD"
  printf '. %q\n' "$dir/env.sh"
  # launchd allows a job 256 open files.
  printf 'ulimit -n %q 2>/dev/null\n' "$(ulimit -n)"
  printf 'echo $$ > %q\n' "$dir/pid"
  printf '%q ' "$@"; echo
  printf 'echo $? > %q.new; mv %q.new %q\n' "$dir/rc" "$dir/rc" "$dir/rc"
} > "$dir/run.sh"
cat > "$dir/job.plist" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$dir/run.sh</string></array>
  <key>ProcessType</key><string>Interactive</string>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$dir/out.log</string>
  <key>StandardErrorPath</key><string>$dir/out.log</string>
</dict></plist>
P
: > "$dir/out.log"
launchctl bootstrap "$domain" "$dir/job.plist" || { echo "[unclamped] launchd did not take the job" >&2; exit 125; }
tail -n +1 -f "$dir/out.log" &
tail_pid=$!
told=
gone=0
while [ ! -f "$dir/rc" ]; do
  sleep 1
  if [ -z "$told" ] && [ -s "$dir/pid" ]; then told=1; priority "$(cat "$dir/pid")" 'as this job'; fi
  # Died without an exit code (killed, or never started).
  if launchctl print "$domain/$label" 2>/dev/null | grep -q 'state = running'; then gone=0; else gone=$((gone + 1)); fi
  [ $gone -lt 10 ] || [ -f "$dir/rc" ] || { echo "[unclamped] the job ended without an exit code" >&2; exit 125; }
done
sleep 1
exit "$(cat "$dir/rc")"
