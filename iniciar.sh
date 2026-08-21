#!/usr/bin/env bash
# Arranca el servidor local de traduccion y voz.
set -euo pipefail
BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ ! -x "$BASE/venv/bin/python" ]; then
  echo "Falta el entorno. Ejecuta primero: $BASE/instalar.sh" >&2
  exit 1
fi

# -u: sin bufer, para que los mensajes se vean tambien al redirigir a un archivo.
exec "$BASE/venv/bin/python" -u "$BASE/servidor/servidor.py" "$@"
