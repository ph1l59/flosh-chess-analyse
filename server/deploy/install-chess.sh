#!/usr/bin/env bash
# =============================================================================
# Flosh Chess – Seite + Key-Zugang installieren / aktualisieren (auf dem Server, mit sudo)
#
# Vorher von deinem PC hochladen (PowerShell, im Ordner flosh-chess-analyse):
#   ssh deploy@<ip> "rm -rf /tmp/fc && mkdir -p /tmp/fc"
#   scp -r index.html style.css app.js board.js engine.js maia.js review.js imagescan.js engine lib maia pieces LICENSE server deploy@<ip>:/tmp/fc/
# Dann auf dem Server:
#   sudo bash /tmp/fc/server/deploy/install-chess.sh
#
# Mehrfach ausführbar: aktualisiert Seite und Code, behält Keys, Datenbank und Secrets.
# =============================================================================
set -euo pipefail
SRC=/tmp/fc
[[ $EUID -eq 0 ]] || { echo "Bitte mit sudo ausführen."; exit 1; }
[[ -f $SRC/index.html && -f $SRC/server/auth.py ]] || { echo "$SRC unvollständig – erst hochladen (siehe Kopf der Datei)."; exit 1; }

echo "==> Systembenutzer 'floshchess' (ohne Login)"
id floshchess &>/dev/null || useradd --system --no-create-home --shell /usr/sbin/nologin floshchess

echo "==> Seite nach /opt/flosh-chess/site"
install -d -m 755 /opt/flosh-chess/site /opt/flosh-chess/auth
rm -rf /opt/flosh-chess/site/*
cp -r $SRC/index.html $SRC/style.css $SRC/*.js $SRC/engine $SRC/lib $SRC/maia $SRC/pieces $SRC/LICENSE /opt/flosh-chess/site/
chown -R root:root /opt/flosh-chess/site; find /opt/flosh-chess/site -type d -exec chmod 755 {} +; find /opt/flosh-chess/site -type f -exec chmod 644 {} +

echo "==> Auth-Dienst nach /opt/flosh-chess/auth"
rm -rf /opt/flosh-chess/auth/*
cp -r $SRC/server/auth.py $SRC/server/pages /opt/flosh-chess/auth/
chown -R root:root /opt/flosh-chess/auth; find /opt/flosh-chess/auth -type d -exec chmod 755 {} +; find /opt/flosh-chess/auth -type f -exec chmod 644 {} +

echo "==> Datenbank-Ordner /var/lib/flosh-chess"
install -d -m 750 -o floshchess -g floshchess /var/lib/flosh-chess

echo "==> Secrets"
install -d -m 750 -o root -g floshchess /etc/flosh-chess
if [[ ! -f /etc/flosh-chess/auth.env ]]; then
  HASH=""
  if [[ -t 0 ]]; then
    echo "    Admin-Passwort für das Key-Panel festlegen:"
    HASH=$(python3 /opt/flosh-chess/auth/auth.py hash-password)
  fi
  cat > /etc/flosh-chess/auth.env <<ENV
# Flosh Chess Auth – Secrets. Nur root (und der Dienst) dürfen das lesen.
FC_SECRET=$(python3 -c "import secrets;print(secrets.token_hex(32))")
FC_ADMIN_HASH=$HASH
FC_DB=/var/lib/flosh-chess/auth.db
FC_HOST=127.0.0.1
FC_PORT=8790
FC_COOKIE_SECURE=1
FC_SESSION_DAYS=30
ENV
  echo "    neue Secrets -> /etc/flosh-chess/auth.env"
else
  echo "    auth.env existiert schon – bleibt unverändert"
fi
chown root:floshchess /etc/flosh-chess/auth.env; chmod 640 /etc/flosh-chess/auth.env

install -m 755 $SRC/server/deploy/set-admin-password.sh /opt/flosh-chess/set-admin-password.sh

echo "==> Dienst"
cp $SRC/server/deploy/flosh-chess-auth.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable flosh-chess-auth >/dev/null
systemctl restart flosh-chess-auth
sleep 2
systemctl --no-pager --lines=5 status flosh-chess-auth || true
curl -fsS -o /dev/null -w "    /login antwortet mit %{http_code}\n" http://127.0.0.1:8790/login || echo "!! Auth-Dienst antwortet nicht"

if ! grep -q "chess.rolibrary.com" /etc/caddy/Caddyfile; then
  echo
  echo "!! Noch zu tun: Caddy-Block einfügen und neu laden:"
  echo "     sudo nano /etc/caddy/Caddyfile        (Inhalt von $SRC/server/deploy/Caddyfile.snippet unten anhängen)"
  echo "     sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy"
  echo "   Snippet bleibt unter /opt/flosh-chess/Caddyfile.snippet liegen."
  cp $SRC/server/deploy/Caddyfile.snippet /opt/flosh-chess/
else
  systemctl reload caddy && echo "    Caddy neu geladen"
fi
if grep -q "^FC_ADMIN_HASH=$" /etc/flosh-chess/auth.env; then
  echo
  echo "!! Noch zu tun: Admin-Passwort setzen:   sudo bash /opt/flosh-chess/set-admin-password.sh"
fi
rm -rf $SRC
echo "Fertig. Admin-Panel: https://chess.rolibrary.com/admin"
