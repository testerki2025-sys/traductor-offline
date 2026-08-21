// Puente hacia el servidor local.
//
// El script de contenido intenta hablar con 127.0.0.1 directamente. Si Brave
// bloquea esa peticion (politica de red local, CORS, etc.) reintenta a traves
// de aqui: el service worker si tiene permiso de host sobre el puerto local.

function aBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let texto = "";
  const trozo = 0x8000;
  for (let i = 0; i < bytes.length; i += trozo) {
    texto += String.fromCharCode.apply(null, bytes.subarray(i, i + trozo));
  }
  return btoa(texto);
}

chrome.runtime.onMessage.addListener((mensaje, remitente, responder) => {
  if (!mensaje || mensaje.tipo !== "peticion") return false;

  (async () => {
    try {
      const respuesta = await fetch(mensaje.url, {
        method: mensaje.metodo || "GET",
        headers: mensaje.cuerpo ? { "Content-Type": "application/json" } : undefined,
        body: mensaje.cuerpo ? JSON.stringify(mensaje.cuerpo) : undefined,
      });
      if (!respuesta.ok) {
        responder({ ok: false, error: "HTTP " + respuesta.status });
        return;
      }
      const tipo = respuesta.headers.get("Content-Type") || "";
      if (tipo.includes("audio")) {
        const buffer = await respuesta.arrayBuffer();
        responder({
          ok: true,
          audio: aBase64(buffer),
          duracion: parseFloat(respuesta.headers.get("X-Duracion") || "0"),
          texto: JSON.parse(respuesta.headers.get("X-Texto") || '""'),
        });
      } else {
        responder({ ok: true, json: await respuesta.json() });
      }
    } catch (e) {
      responder({ ok: false, error: String(e && e.message ? e.message : e) });
    }
  })();

  return true; // respuesta asincrona
});
