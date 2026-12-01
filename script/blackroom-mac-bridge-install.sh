#!/bin/bash
# Black Room Mac bridge installer (served by the hub at /blackroom-bridge/install.sh).
#   Install:   curl -fsSL __BLACKROOM_HUB_URL__/blackroom-bridge/install.sh | bash
#   Uninstall: curl -fsSL __BLACKROOM_HUB_URL__/blackroom-bridge/install.sh | bash -s -- uninstall
# Asks for the device token generated in the office (hidden input, never echoed or written to shell history).
# Everything runs inside main() so bash reads the whole script before running it (safe with curl | bash).
main() {
set -euo pipefail
umask 077

HUB="__BLACKROOM_HUB_URL__"
LABEL="com.blackroom.mac-bridge"
DIR="$HOME/Library/Application Support/BlackRoomBridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"

if [ "$(uname -s)" != "Darwin" ]; then echo "Este instalador es solo para macOS."; exit 1; fi

if [ "${1:-}" = "uninstall" ]; then
  launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || launchctl bootout "gui/$UID_NUM" "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  rm -rf "$DIR"
  echo "Puente Black Room desinstalado (agente de inicio, token local y descargas a medias borrados)."
  echo "Revoca también el Mac en la oficina si no lo vas a usar más."
  exit 0
fi

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
need() { command -v "$1" >/dev/null 2>&1; }
missing=()
need node || missing+=(node)
need yt-dlp || missing+=(yt-dlp)
need ffmpeg || missing+=(ffmpeg)
need deno || missing+=(deno)
if [ ${#missing[@]} -gt 0 ]; then
  if need brew; then
    echo "Instalando con Homebrew: ${missing[*]}"
    brew install "${missing[@]}" < /dev/null
  else
    echo "Faltan: ${missing[*]}. Instala Homebrew (https://brew.sh) y vuelve a pegar el comando."; exit 1
  fi
else
  # yt-dlp needs to be recent for YouTube; upgrade quietly when it came from Homebrew.
  if need brew && brew list yt-dlp >/dev/null 2>&1; then brew upgrade yt-dlp >/dev/null 2>&1 || true; fi
fi

TOKEN="${BLACKROOM_BRIDGE_TOKEN:-}"
if [ -z "$TOKEN" ]; then
  printf "Pega el token del Mac (oficina > Puente Mac > Generar token) y pulsa Enter: " > /dev/tty
  IFS= read -rs TOKEN < /dev/tty
  printf "\n" > /dev/tty
fi
case "$TOKEN" in brb_*) ;; *) echo "Token inválido: debe empezar por brb_. Genera uno en la oficina."; exit 1 ;; esac

BROWSER="${BLACKROOM_BRIDGE_BROWSER:-}"
if [ -z "$BROWSER" ]; then
  printf "Navegador con tu sesión de YouTube [chrome/safari] (chrome): " > /dev/tty
  IFS= read -r BROWSER < /dev/tty || true
fi
BROWSER="$(printf '%s' "${BROWSER:-chrome}" | tr '[:upper:]' '[:lower:]')"
case "$BROWSER" in chrome|safari|brave|edge|firefox|chromium) ;; *) echo "Navegador no soportado: $BROWSER"; exit 1 ;; esac

mkdir -p "$DIR/downloads" "$DIR/logs" "$HOME/Library/LaunchAgents"
curl -fsSL "$HUB/blackroom-bridge/worker.mjs" -o "$DIR/worker.mjs.tmp"
mv "$DIR/worker.mjs.tmp" "$DIR/worker.mjs"

# Token check (only the HTTP status is shown).
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$HUB/blackroom-bridge-agent/heartbeat" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' --data '{"phase":"idle","version":"installer"}' || true)"
if [ "$code" != "200" ]; then echo "El hub rechazó el token (HTTP $code). Genera uno nuevo en la oficina."; exit 1; fi

NODE_BIN="$(command -v node)"
YTDLP_BIN="$(command -v yt-dlp)"
# Config holds the token: owner-only file, never printed.
TOKEN="$TOKEN" HUB="$HUB" BROWSER="$BROWSER" YTDLP_BIN="$YTDLP_BIN" "$NODE_BIN" -e '
  const fs = require("fs");
  const cfg = { hub: process.env.HUB, token: process.env.TOKEN, browser: process.env.BROWSER, ytDlp: process.env.YTDLP_BIN };
  fs.writeFileSync(process.argv[1], JSON.stringify(cfg, null, 2), { mode: 0o600 });
' "$DIR/config.json"
chmod 600 "$DIR/config.json"
unset TOKEN

xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$(xml "$NODE_BIN")</string><string>$(xml "$DIR/worker.mjs")</string></array>
  <key>WorkingDirectory</key><string>$(xml "$DIR")</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ExitTimeOut</key><integer>20</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>$(xml "$DIR/logs/bridge.log")</string>
  <key>StandardErrorPath</key><string>$(xml "$DIR/logs/bridge.error.log")</string>
</dict></plist>
PLIST
chmod 600 "$PLIST"
plutil -lint "$PLIST" >/dev/null
launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID_NUM" "$PLIST"
launchctl kickstart -k "gui/$UID_NUM/$LABEL"

echo "Puente Black Room instalado: arranca solo al iniciar sesión y continúa donde quedó."
echo "Navegador: $BROWSER. Logs: $DIR/logs/bridge.log"
if [ "$BROWSER" = "chrome" ]; then echo "Si macOS pregunta por 'Chrome Safe Storage', pulsa 'Permitir siempre'."; fi
if [ "$BROWSER" = "safari" ]; then echo "Safari: da Acceso total al disco a 'node' en Ajustes > Privacidad y seguridad."; fi
echo "Desinstalar: curl -fsSL $HUB/blackroom-bridge/install.sh | bash -s -- uninstall"
}
main "$@"
