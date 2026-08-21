const SERVIDOR = "http://127.0.0.1:8756";
const caja = document.getElementById("estado");

async function comprobar() {
  caja.className = "estado";
  caja.textContent = "Comprobando el servidor local...";
  try {
    const r = await fetch(SERVIDOR + "/salud", { cache: "no-store" });
    const s = await r.json();
    if (s.listo) {
      caja.className = "estado ok";
      caja.textContent = "Servidor listo. Voz: " + (s.modelo_voz || "?");
    } else {
      caja.className = "estado";
      caja.textContent =
        "Servidor encendido, cargando modelos... (" + s.detalle + ")";
    }
  } catch (e) {
    caja.className = "estado mal";
    caja.textContent =
      "No hay servidor en " + SERVIDOR + ". Arrancalo con ./iniciar.sh";
  }
}

document.getElementById("recargar").addEventListener("click", comprobar);
comprobar();
