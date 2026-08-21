#!/usr/bin/env bash
# Instalacion unica: crea el entorno de Python y descarga los modelos.
# A partir de aqui la herramienta funciona sin conexion a internet.
set -euo pipefail

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VENV="$BASE/venv"
VOCES="$BASE/servidor/voces"

# Voz por defecto. Otras opciones al final de este archivo.
VOZ="${VOZ:-es_ES-davefx-medium}"

echo "==> Creando el entorno de Python en $VENV"
python3 -m venv "$VENV"
"$VENV/bin/pip" install --upgrade pip >/dev/null
"$VENV/bin/pip" install -r "$BASE/servidor/requisitos.txt"

echo "==> Descargando el modelo de traduccion ingles -> espanol"
"$VENV/bin/python" - <<'PY'
from argostranslate import package, translate

if any(i.code == "en" for i in translate.get_installed_languages()) and \
   any(i.code == "es" for i in translate.get_installed_languages()):
    print("    ya estaba instalado")
else:
    package.update_package_index()
    disponibles = package.get_available_packages()
    elegido = next(p for p in disponibles if p.from_code == "en" and p.to_code == "es")
    print("    descargando %s (%s -> %s)" % (elegido, elegido.from_code, elegido.to_code))
    package.install_from_path(elegido.download())
    print("    instalado")
PY

echo "==> Descargando la voz de Piper: $VOZ"
mkdir -p "$VOCES"
case "$VOZ" in
  es_ES-*) SUB="es/es_ES" ;;
  es_MX-*) SUB="es/es_MX" ;;
  es_AR-*) SUB="es/es_AR" ;;
  *) echo "Voz no reconocida: $VOZ"; exit 1 ;;
esac
NOMBRE="${VOZ#*-}"          # davefx-medium
LOCUTOR="${NOMBRE%-*}"      # davefx
CALIDAD="${NOMBRE##*-}"     # medium
URL="https://huggingface.co/rhasspy/piper-voices/resolve/main/$SUB/$LOCUTOR/$CALIDAD/$VOZ"

for ext in onnx onnx.json; do
  destino="$VOCES/$VOZ.$ext"
  if [ -s "$destino" ]; then
    echo "    $VOZ.$ext ya estaba descargado"
  else
    echo "    descargando $VOZ.$ext"
    curl -fL --progress-bar "$URL.$ext?download=true" -o "$destino"
  fi
done

echo
echo "Listo. Arranca el servidor con:  $BASE/iniciar.sh"
echo
echo "Otras voces disponibles (relanza con  VOZ=nombre ./instalar.sh):"
echo "  es_ES-davefx-medium    hombre, Espana   (por defecto)"
echo "  es_ES-sharvard-medium  mujer,  Espana"
echo "  es_MX-claude-high      hombre, Mexico"
echo "  es_MX-ald-medium       hombre, Mexico"
echo "  es_AR-daniela-high     mujer,  Argentina"
