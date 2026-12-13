#!/usr/bin/env bash
# Admin-Passwort für das Flosh-Chess-Key-Panel setzen oder ändern:  sudo bash /opt/flosh-chess/set-admin-password.sh
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Bitte mit sudo ausführen."; exit 1; }
HASH=$(python3 /opt/flosh-chess/auth/auth.py hash-password)
sed -i "s|^FC_ADMIN_HASH=.*|FC_ADMIN_HASH=$HASH|" /etc/flosh-chess/auth.env
# Alle Admin-Sitzungen beenden
sudo -u floshchess python3 - <<PY
import sqlite3; c = sqlite3.connect("/var/lib/flosh-chess/auth.db"); c.execute("DELETE FROM admin_sessions"); c.commit()
PY
systemctl restart flosh-chess-auth
echo "Admin-Passwort gesetzt. Panel: https://chess.rolibrary.com/admin"
