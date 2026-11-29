#!/usr/bin/env bash
# Starts PRTS on this device even if it is running on another one: the other
# copy hands over at its next check-in (within a minute) and stops.
# Without this, a second copy asks in your Discord DMs which one should run.
root="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$root/logs"
echo takeover > "$root/logs/takeover.once"
systemctl --user restart prts-bot.service
echo "Taking over. Follow it with: journalctl --user -u prts-bot -f"
