#!/usr/bin/env python3
"""Servidor local de traduccion (EN->ES) y sintesis de voz.

Escucha solo en la interfaz de loopback. No envia nada a internet: los modelos
se descargan una unica vez durante la instalacion y despues todo el trabajo se
hace en la maquina local.

Endpoints:
  GET  /salud            -> estado de los modelos
  POST /traducir         -> {"textos": [...]}            -> {"traducciones": [...]}
  POST /voz              -> {"texto": "...", "velocidad": 1.0} -> audio/wav
  POST /hablar           -> traduce y sintetiza de una vez
"""

import argparse
import hashlib
import io
import json
import os
import re
import sys
import threading
import time
import wave
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = os.path.dirname(os.path.abspath(__file__))
VOCES = os.path.join(BASE, "voces")

# ---------------------------------------------------------------- estado ----

estado = {
    "traductor": False,
    "voz": False,
    "detalle": "arrancando",
    "modelo_voz": None,
}

_traductor = None
_voz = None
_lock_traductor = threading.Lock()
_lock_voz = threading.Lock()


def _cargar_traductor():
    global _traductor
    try:
        from argostranslate import translate

        idiomas = translate.get_installed_languages()
        origen = next((i for i in idiomas if i.code == "en"), None)
        destino = next((i for i in idiomas if i.code == "es"), None)
        if origen is None or destino is None:
            estado["detalle"] = "falta el paquete de idioma en->es (ejecuta instalar.sh)"
            return
        _traductor = origen.get_translation(destino)
        # Calentamos el modelo para que la primera peticion real sea rapida.
        _traductor.translate("Hello, this is a warm up sentence.")
        estado["traductor"] = True
    except Exception as e:  # pragma: no cover - diagnostico en pantalla
        estado["detalle"] = "error cargando el traductor: %s" % e


def _cargar_voz(modelo):
    global _voz
    try:
        from piper import PiperVoice

        _voz = PiperVoice.load(modelo)
        estado["voz"] = True
        estado["modelo_voz"] = os.path.basename(modelo)
    except Exception as e:  # pragma: no cover
        estado["detalle"] = "error cargando la voz: %s" % e


def _buscar_modelo_voz(preferido=None):
    if preferido and os.path.exists(preferido):
        return preferido
    if not os.path.isdir(VOCES):
        return None
    candidatos = sorted(f for f in os.listdir(VOCES) if f.endswith(".onnx"))
    return os.path.join(VOCES, candidatos[0]) if candidatos else None


def arrancar_modelos(modelo_voz):
    def tarea():
        _cargar_traductor()
        modelo = _buscar_modelo_voz(modelo_voz)
        if modelo is None:
            estado["detalle"] = "no hay ninguna voz .onnx en %s" % VOCES
        else:
            _cargar_voz(modelo)
        if estado["traductor"] and estado["voz"]:
            estado["detalle"] = "listo"

    threading.Thread(target=tarea, daemon=True).start()


# ----------------------------------------------------------------- cache ----


def _clave(*partes):
    return hashlib.sha1("|".join(str(p) for p in partes).encode("utf-8")).hexdigest()


class CacheMemoria:
    """LRU simple para el audio ya sintetizado."""

    def __init__(self, maximo=400):
        self.maximo = maximo
        self.datos = OrderedDict()
        self.lock = threading.Lock()

    def get(self, clave):
        with self.lock:
            if clave in self.datos:
                self.datos.move_to_end(clave)
                return self.datos[clave]
        return None

    def set(self, clave, valor):
        with self.lock:
            self.datos[clave] = valor
            self.datos.move_to_end(clave)
            while len(self.datos) > self.maximo:
                self.datos.popitem(last=False)


cache_audio = CacheMemoria()


# ------------------------------------------------------------- traducir ----

# Argos trabaja mejor frase a frase; troceamos los bloques muy largos.
_FIN_FRASE = re.compile(r"(?<=[.!?:;])\s+")


def _trocear(texto, maximo=350):
    if len(texto) <= maximo:
        return [texto]
    trozos, actual = [], ""
    for frase in _FIN_FRASE.split(texto):
        if actual and len(actual) + len(frase) + 1 > maximo:
            trozos.append(actual)
            actual = frase
        else:
            actual = (actual + " " + frase).strip()
    if actual:
        trozos.append(actual)
    return trozos or [texto]


def traducir(texto):
    texto = " ".join(texto.split())
    if not texto:
        return ""
    if _traductor is None:
        raise RuntimeError("el traductor todavia no esta cargado")
    with _lock_traductor:
        salida = " ".join(_traductor.translate(t) for t in _trocear(texto))
    return " ".join(salida.split())


# ------------------------------------------------------------------ voz ----


def sintetizar(texto, velocidad=1.0):
    velocidad = max(0.5, min(2.0, float(velocidad)))
    clave = _clave("v1", estado["modelo_voz"], round(velocidad, 3), texto)
    guardado = cache_audio.get(clave)
    if guardado is not None:
        return guardado
    if _voz is None:
        raise RuntimeError("la voz todavia no esta cargada")

    from piper import SynthesisConfig

    # length_scale > 1 alarga (habla mas despacio), asi que es la inversa.
    config = SynthesisConfig(length_scale=1.0 / velocidad)
    buffer = io.BytesIO()
    with _lock_voz:
        with wave.open(buffer, "wb") as wav:
            _voz.synthesize_wav(texto, wav, syn_config=config)
    datos = buffer.getvalue()
    cache_audio.set(clave, datos)
    return datos


def duracion_wav(datos):
    try:
        with wave.open(io.BytesIO(datos), "rb") as wav:
            return wav.getnframes() / float(wav.getframerate())
    except Exception:
        return 0.0


# ------------------------------------------------------------- servidor ----


class Manejador(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "traductoroffline/1.0"

    def log_message(self, formato, *args):
        if self.server.verboso:
            sys.stderr.write("%s %s\n" % (self.address_string(), formato % args))

    # -- utilidades de respuesta --------------------------------------

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        # Necesario para que Chromium/Brave permita llamar a la red local.
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _responder(self, codigo, cuerpo, tipo="application/json; charset=utf-8", extra=None):
        if isinstance(cuerpo, str):
            cuerpo = cuerpo.encode("utf-8")
        self.send_response(codigo)
        self.send_header("Content-Type", tipo)
        self.send_header("Content-Length", str(len(cuerpo)))
        self._cors()
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(cuerpo)

    def _json(self, codigo, datos, extra=None):
        self._responder(codigo, json.dumps(datos, ensure_ascii=False), extra=extra)

    def _leer_json(self):
        largo = int(self.headers.get("Content-Length") or 0)
        if largo <= 0:
            return {}
        return json.loads(self.rfile.read(largo).decode("utf-8"))

    # -- rutas ---------------------------------------------------------

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Access-Control-Max-Age", "86400")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path.split("?")[0] in ("/salud", "/"):
            self._json(200, {
                "listo": estado["traductor"] and estado["voz"],
                "traductor": estado["traductor"],
                "voz": estado["voz"],
                "detalle": estado["detalle"],
                "modelo_voz": estado["modelo_voz"],
            })
        else:
            self._json(404, {"error": "ruta desconocida"})

    def do_POST(self):
        ruta = self.path.split("?")[0]
        try:
            if ruta == "/traducir":
                datos = self._leer_json()
                textos = datos.get("textos") or []
                if not isinstance(textos, list):
                    raise ValueError("'textos' debe ser una lista")
                inicio = time.time()
                traducciones = [traducir(t) for t in textos]
                self._json(200, {
                    "traducciones": traducciones,
                    "ms": int((time.time() - inicio) * 1000),
                })

            elif ruta == "/voz":
                datos = self._leer_json()
                texto = " ".join((datos.get("texto") or "").split())
                if not texto:
                    raise ValueError("'texto' vacio")
                audio = sintetizar(texto, datos.get("velocidad", 1.0))
                self._responder(200, audio, tipo="audio/wav", extra={
                    "X-Duracion": "%.3f" % duracion_wav(audio),
                })

            elif ruta == "/hablar":
                # Atajo: traduce y sintetiza en una sola llamada.
                datos = self._leer_json()
                original = " ".join((datos.get("texto") or "").split())
                texto = traducir(original)
                audio = sintetizar(texto, datos.get("velocidad", 1.0))

                self._responder(200, audio, tipo="audio/wav", extra={
                    "X-Duracion": "%.3f" % duracion_wav(audio),
                    # ensure_ascii: las cabeceras HTTP no admiten UTF-8.
                    "X-Texto": json.dumps(texto),
                })

            else:
                self._json(404, {"error": "ruta desconocida"})

        except Exception as e:
            self._json(500, {"error": str(e)})


def principal():
    p = argparse.ArgumentParser(description="Servidor local EN->ES con voz")
    p.add_argument("--puerto", type=int, default=8756)
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--voz", default=None, help="ruta a un modelo .onnx de Piper")
    p.add_argument("--verboso", action="store_true")
    args = p.parse_args()

    if args.host not in ("127.0.0.1", "localhost", "::1"):
        print("Aviso: este servidor esta pensado solo para uso local.", file=sys.stderr)

    arrancar_modelos(args.voz)

    servidor = ThreadingHTTPServer((args.host, args.puerto), Manejador)
    servidor.verboso = args.verboso
    servidor.daemon_threads = True
    print("Traductor offline escuchando en http://%s:%d" % (args.host, args.puerto))
    print("Cargando modelos en segundo plano... (consulta /salud)")
    try:
        servidor.serve_forever()
    except KeyboardInterrupt:
        print("\nAdios - Nunca dejes de aprender")
    finally:
        servidor.server_close()


if __name__ == "__main__":
    principal()
