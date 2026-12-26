#!/bin/sh
# Installs or updates InkPage and starts it:
#   curl -fsSL https://raw.githubusercontent.com/Vowkaz/InkPage/main/install.sh | sh
#
# INKPAGE_DIR         where the code goes (default: ~/inkpage)
# PORT               port of the app (default: 4690)
# INKPAGE_NO_SERVICE  set to 1 to only install, without starting it
set -eu

say() { printf '%s\n' "$@"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
answers() { case $(curl -sS --max-time 2 -o /dev/null -w '%{http_code}' "http://localhost:$port/api/docs" 2>/dev/null) in 200|401) ;; *) return 1 ;; esac; }

# Everything is in a function, so a download cut in half runs nothing.
main() {
  repo=${INKPAGE_REPO:-https://github.com/Vowkaz/InkPage.git}
  dir=${INKPAGE_DIR:-$HOME/inkpage}
  port=${PORT:-4690}
  unit=$HOME/.config/systemd/user/inkpage.service

  case $port in ''|*[!0-9]*) die "PORT must be a number." ;; esac
  case $dir in /*) ;; *) dir=$PWD/$dir ;; esac
  [ "$(id -u)" != 0 ] || die "Run this as your own user, not as root: InkPage uses your Claude login."
  for c in git curl node npm; do
    command -v "$c" >/dev/null 2>&1 || die "$c was not found. Install it and run this again. Node must be 22 or later: https://nodejs.org"
  done
  [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || die "Node 22 or later is needed. This is $(node -v)."

  service=no
  if [ "${INKPAGE_NO_SERVICE:-}" != 1 ] && command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then service=yes; fi
  if [ "$service" = yes ]; then
    if [ -f "$unit" ]; then
      grep -qxF "WorkingDirectory=$(printf %s "$dir" | sed 's/%/%%/g')" "$unit" || die "an InkPage service already runs from another folder. To update that one, set INKPAGE_DIR to the WorkingDirectory in $unit."
    fi
    if answers && ! systemctl --user is-active --quiet inkpage; then
      die "InkPage is already running on port $port. Stop it (Ctrl+C in its terminal) and run this again."
    fi
  fi

  if [ -e "$dir/.git" ]; then
    grep -q '"name": "inkpage"' "$dir/package.json" 2>/dev/null || die "$dir is another project. Choose a folder with INKPAGE_DIR."
    say "Updating $dir"
    git -C "$dir" pull --ff-only || die "could not update $dir. Your files there were kept."
  else
    if [ -e "$dir" ] && [ -n "$(ls -A "$dir" 2>/dev/null || echo file)" ]; then die "$dir already exists and is not empty. Choose another folder with INKPAGE_DIR."; fi
    say "Downloading to $dir"
    git clone --depth 1 "$repo" "$dir"
  fi

  cd "$dir"
  say "Installing packages"
  npm ci --no-audit --no-fund </dev/null
  npm run build </dev/null

  if ! command -v claude >/dev/null 2>&1; then
    say "" "Claude Code was not found. InkPage opens without it, but requests need it: https://claude.com/claude-code" "After installing it, run this installer again."
  elif ! claude auth status </dev/null >/dev/null 2>&1; then
    say "" "Claude Code is signed out. Sign in from InkPage, or run claude in a terminal and use /login."
  fi

  command -v soffice >/dev/null 2>&1 || say "" "LibreOffice was not found. InkPage works without it, but it cannot make PDFs."

  if [ "$service" = no ]; then
    say "" "Installed. To start it: cd \"$dir\" && PORT=$port npm start" "Then open http://localhost:$port"
    return
  fi

  mkdir -p "$(dirname "$unit")"
  # systemd reads % as a code, so it is doubled.
  sed 's/%/%%/g' > "$unit" <<UNIT
[Unit]
Description=InkPage

[Service]
WorkingDirectory=$dir
ExecStart="$(command -v npm)" start
Environment="PATH=$PATH"
Environment="PORT=$port"
Restart=on-failure

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable inkpage
  systemctl --user restart inkpage

  tries=0
  until answers; do
    tries=$((tries + 1))
    [ "$tries" -lt 30 ] || die "InkPage did not start. See why with: journalctl --user -u inkpage -n 50"
    sleep 1
  done
  say "" "InkPage is running at http://localhost:$port and starts when you sign in."
  say "To start it with the computer, before you sign in: loginctl enable-linger"
  say "For an AI agent, give it $dir/docs/agent.md"
}

main "$@"
