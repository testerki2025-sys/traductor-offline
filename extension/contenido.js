// Udemy en espanol (offline)
// ---------------------------------------------------------------------------
// Lee los subtitulos en ingles del reproductor, los agrupa en frases, pide al
// servidor local la traduccion y la voz, y las reproduce sincronizadas con el
// video mientras baja el volumen del audio original.

(() => {
  "use strict";
  if (window.__udemyEspanolCargado) return;
  window.__udemyEspanolCargado = true;

  const AJUSTES_INICIALES = {
    activo: false,
    servidor: "http://127.0.0.1:8756",
    volumenOriginal: 0.1, // volumen del ingles mientras habla la voz
    volumenVoz: 1.0,
    velocidadVoz: 1.0,
    adelanto: 0.2, // segundos que se adelanta la voz respecto al subtitulo
  };

  const VENTANA_PREPARACION = 45; // segundos de audio que se preparan por delante
  const MAX_EN_VUELO = 2; // peticiones simultaneas al servidor
  const MAX_ACELERACION = 1.8; // limite para encajar una frase en su hueco
  const TOLERANCIA_TARDE = 1.5; // si una frase lleva mas de esto empezada, se salta

  let ajustes = Object.assign({}, AJUSTES_INICIALES);
  let usarPuente = false; // pasar por el service worker si el fetch directo falla

  // ------------------------------------------------------------ servidor ---

  async function pedir(ruta, cuerpo, esperaAudio) {
    const url = ajustes.servidor + ruta;

    if (!usarPuente) {
      try {
        const respuesta = await fetch(url, {
          method: cuerpo ? "POST" : "GET",
          headers: cuerpo ? { "Content-Type": "application/json" } : undefined,
          body: cuerpo ? JSON.stringify(cuerpo) : undefined,
        });
        if (!respuesta.ok) throw new Error("HTTP " + respuesta.status);
        if (esperaAudio) {
          return {
            audio: await respuesta.arrayBuffer(),
            duracion: parseFloat(respuesta.headers.get("X-Duracion") || "0"),
            texto: JSON.parse(respuesta.headers.get("X-Texto") || '""'),
          };
        }
        return await respuesta.json();
      } catch (e) {
        // Puede ser que el servidor este apagado o que el navegador bloquee la
        // llamada a la red local. Probamos por el puente antes de rendirnos.
        usarPuente = true;
      }
    }

    const r = await chrome.runtime.sendMessage({
      tipo: "peticion",
      url,
      metodo: cuerpo ? "POST" : "GET",
      cuerpo,
    });
    if (!r || !r.ok) throw new Error((r && r.error) || "sin respuesta");
    if (esperaAudio) {
      const binario = atob(r.audio);
      const bytes = new Uint8Array(binario.length);
      for (let i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
      return { audio: bytes.buffer, duracion: r.duracion, texto: r.texto };
    }
    return r.json;
  }

  // --------------------------------------------------------- subtitulos ---

  function limpiar(texto) {
    return (texto || "")
      .replace(/\s+/g, " ")
      .trim()
      // Udemy marca al que habla con guiones al principio de la linea.
      .replace(/^[-–—]+\s*/, "")
      .trim();
  }

  function esIngles(pista) {
    const idioma = (pista.language || "").toLowerCase();
    const etiqueta = (pista.label || "").toLowerCase();
    if (idioma.startsWith("en")) return true;
    return !idioma && /english|ingl/.test(etiqueta);
  }

  // Devuelve las claves de los subtitulos si el navegador nos deja leerlas.
  function leerPistas(video) {
    const pistas = Array.from(video.textTracks || []);
    const validas = pistas.filter(
      (p) => p.kind === "subtitles" || p.kind === "captions"
    );
    if (!validas.length) return null;

    let elegida = validas.find(esIngles) || validas[0];
    // 'hidden' carga las claves sin pintar los subtitulos por encima del video.
    if (elegida.mode === "disabled") elegida.mode = "hidden";

    const claves = elegida.cues;
    if (!claves || !claves.length) return null;

    const lista = [];
    for (let i = 0; i < claves.length; i++) {
      const c = claves[i];
      const texto = limpiar(c.text.replace(/<[^>]+>/g, ""));
      if (!texto) continue;
      const previo = lista[lista.length - 1];
      if (previo && previo.texto === texto) {
        previo.fin = c.endTime; // Udemy repite claves a veces
        continue;
      }
      lista.push({ inicio: c.startTime, fin: c.endTime, texto });
    }
    return lista.length ? lista : null;
  }

  // Une las claves cortas en frases completas: se traduce y se pronuncia mucho
  // mejor una frase entera que tres fragmentos sueltos.
  function agrupar(claves) {
    const MAX = 13,
      MIN = 2.5,
      HUECO = 1.6;
    const segmentos = [];
    let actual = null;

    for (const c of claves) {
      if (!actual) {
        actual = { inicio: c.inicio, fin: c.fin, texto: c.texto };
        continue;
      }
      const cerrada = /[.!?]["')\]]?$/.test(actual.texto);
      const duracion = actual.fin - actual.inicio;
      const corte =
        (cerrada && duracion >= MIN) ||
        c.fin - actual.inicio > MAX ||
        c.inicio - actual.fin > HUECO;

      if (corte) {
        segmentos.push(actual);
        actual = { inicio: c.inicio, fin: c.fin, texto: c.texto };
      } else {
        actual.texto += " " + c.texto;
        actual.fin = c.fin;
      }
    }
    if (actual) segmentos.push(actual);
    return segmentos.map((s, i) => ({
      indice: i,
      inicio: s.inicio,
      fin: s.fin,
      texto: s.texto,
      estado: "pendiente", // pendiente | preparando | listo | error
      audio: null,
      traduccion: "",
      reproducido: false,
    }));
  }

  // ------------------------------------------------------------- reproductor

  const motor = {
    video: null,
    contexto: null,
    ganancia: null,
    segmentos: [],
    fuente: null,
    arrancando: false, // hay un reproducir() a medias (evita voces solapadas)
    generacion: 0, // sube al cortar la voz: invalida los arranques en curso
    sesion: 0, // sube en cada iniciar()/detener(): invalida los arranques viejos
    origen: "", // de donde salieron los subtitulos
    enVuelo: 0,
    volumenBase: 1,
    agachado: false,
    reloj: null,
    modoDirecto: false,
    observador: null,
    pendienteDirecto: "",
    dichoVisible: "", // ultimo subtitulo que ya hemos narrado (evita repetirlo)
    directoOcupado: false, // hay una frase en camino: no lanzamos otra encima
    temporizadorDirecto: null,
  };

  function crearContexto() {
    if (motor.contexto) return;
    motor.contexto = new (window.AudioContext || window.webkitAudioContext)();
    motor.ganancia = motor.contexto.createGain();
    motor.ganancia.gain.value = ajustes.volumenVoz;
    motor.ganancia.connect(motor.contexto.destination);
  }

  function agachar(si) {
    const v = motor.video;
    if (!v) return;
    if (si && !motor.agachado) {
      motor.volumenBase = v.volume;
      motor.agachado = true;
      v.volume = ajustes.volumenOriginal;
    } else if (!si && motor.agachado) {
      motor.agachado = false;
      v.volume = motor.volumenBase;
    }
  }

  function pararVoz() {
    motor.generacion++;
    if (motor.fuente) {
      try {
        motor.fuente.onended = null;
        motor.fuente.stop();
      } catch (e) {
        /* ya habia terminado */
      }
      motor.fuente = null;
    }
    agachar(false);
  }

  async function reproducir(buffer, velocidad, alTerminar) {
    const generacion = motor.generacion;
    motor.arrancando = true;
    try {
      crearContexto();
      if (motor.contexto.state === "suspended") await motor.contexto.resume();
      // Si nos han cortado mientras esperabamos, no empezamos a hablar.
      if (generacion !== motor.generacion) return;
      const fuente = motor.contexto.createBufferSource();
      fuente.buffer = buffer;
      fuente.playbackRate.value = velocidad;
      fuente.connect(motor.ganancia);
      fuente.onended = () => {
        if (motor.fuente === fuente) {
          motor.fuente = null;
          agachar(false);
          if (alTerminar) alTerminar();
        }
      };
      motor.fuente = fuente;
      agachar(true);
      fuente.start();
    } finally {
      motor.arrancando = false;
    }
  }

  // Traduce y sintetiza un segmento (el servidor cachea, repetir es barato).
  async function preparar(segmento) {
    if (segmento.estado !== "pendiente") return;
    segmento.estado = "preparando";
    motor.enVuelo++;
    try {
      const r = await pedir(
        "/hablar",
        {
          texto: segmento.texto,
          velocidad: ajustes.velocidadVoz,
        },
        true
      );
      crearContexto();
      segmento.audio = await motor.contexto.decodeAudioData(r.audio);
      segmento.traduccion = r.texto || "";
      segmento.estado = "listo";
    } catch (e) {
      segmento.estado = "error";
      panel.error("No se pudo contactar con el servidor local: " + e.message);
    } finally {
      motor.enVuelo--;
    }
  }

  function prepararVentana(t) {
    if (motor.enVuelo >= MAX_EN_VUELO) return;
    for (const s of motor.segmentos) {
      if (s.fin < t - 1) continue;
      if (s.inicio > t + VENTANA_PREPARACION) break;
      if (s.estado === "pendiente") {
        preparar(s);
        if (motor.enVuelo >= MAX_EN_VUELO) return;
      }
    }
  }

  function tick() {
    const v = motor.video;
    if (!v || !ajustes.activo || motor.modoDirecto) return;
    if (v.paused || v.seeking) return;

    const t = v.currentTime;
    prepararVentana(t);

    if (motor.fuente || motor.arrancando) return; // ya esta hablando

    for (const s of motor.segmentos) {
      if (s.reproducido) continue;
      if (s.fin < t - 1.5) {
        s.reproducido = true; // nos lo hemos pasado (salto o voz muy larga)
        continue;
      }
      if (s.inicio > t + ajustes.adelanto) break; // aun no toca

      if (s.estado === "listo" && s.audio) {
        if (t > s.inicio + TOLERANCIA_TARDE) {
          // Llegamos tarde: o acabamos de activar con la clase en marcha, o la
          // frase anterior se alargo. Preferimos saltarla a acumular retraso.
          s.reproducido = true;
          continue;
        }
        s.reproducido = true;
        const siguiente = motor.segmentos[s.indice + 1];
        const hueco = (siguiente ? siguiente.inicio : s.fin + 3) - s.inicio;
        // Si la frase en espanol no cabe en su hueco, la aceleramos un poco.
        const ajuste = Math.min(
          MAX_ACELERACION,
          Math.max(1, s.audio.duration / Math.max(1, hueco))
        );
        reproducir(s.audio, ajuste * (v.playbackRate || 1));
        panel.mostrarLinea(s.traduccion);
      } else if (s.estado === "pendiente") {
        preparar(s);
      }
      break;
    }
  }

  // ------------------------------------------------- modo directo (sin lista)
  // Si no podemos leer la lista completa de subtitulos, los vamos leyendo del
  // propio reproductor segun aparecen. Hay un pequeno retraso, pero funciona.

  const SELECTORES_SUBTITULO = [
    '[data-purpose="captions-cue-text"]',
    ".captions-display--captions-cue-text--TQ0DQ",
    ".shaka-text-container",
    ".vjs-text-track-cue",
  ];

  function textoSubtituloVisible() {
    for (const sel of SELECTORES_SUBTITULO) {
      const nodos = document.querySelectorAll(sel);
      if (nodos.length) {
        return limpiar(Array.from(nodos).map((n) => n.textContent).join(" "));
      }
    }
    return "";
  }

  function arrancarModoDirecto() {
    motor.modoDirecto = true;
    motor.origen = "subtitulos en vivo";
    panel.actualizar();

    const revisar = () => {
      if (!ajustes.activo) return;
      const texto = textoSubtituloVisible();
      if (!texto) return;
      // El subtitulo sigue en pantalla despues de narrarlo y el DOM de Udemy
      // muta constantemente: sin esto se repetiria la misma frase sin parar.
      if (texto === motor.dichoVisible || texto === motor.pendienteDirecto) return;
      motor.pendienteDirecto = texto;
      clearTimeout(motor.temporizadorDirecto);
      const listo = /[.!?]$/.test(texto) || texto.length > 140;
      motor.temporizadorDirecto = setTimeout(soltarDirecto, listo ? 120 : 900);
    };

    motor.observador = new MutationObserver(revisar);
    motor.observador.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    revisar();
  }

  async function soltarDirecto() {
    if (motor.directoOcupado) return; // ya hay una frase en camino
    const visible = motor.pendienteDirecto;
    motor.pendienteDirecto = "";
    if (!visible || !ajustes.activo) return;

    let texto = visible;
    if (motor.dichoVisible && visible.startsWith(motor.dichoVisible)) {
      // El subtitulo ha crecido palabra a palabra: narramos solo lo nuevo.
      texto = visible.slice(motor.dichoVisible.length).trim();
      if (texto.length < 15) return; // todavia no hay bastante material nuevo
    }
    motor.dichoVisible = visible;

    motor.directoOcupado = true;
    const sesion = motor.sesion;
    const tiempo = motor.video ? motor.video.currentTime : 0;
    try {
      const r = await pedir(
        "/hablar",
        {
          texto,
          velocidad: ajustes.velocidadVoz,
        },
        true
      );
      crearContexto();
      const buffer = await motor.contexto.decodeAudioData(r.audio);
      if (sesion !== motor.sesion || !ajustes.activo) return;
      pararVoz();
      reproducir(buffer, motor.video ? motor.video.playbackRate || 1 : 1);
      panel.mostrarLinea(r.texto || "");
    } catch (e) {
      panel.error("Servidor local: " + e.message);
    } finally {
      motor.directoOcupado = false;
    }
  }

  function pararModoDirecto() {
    motor.modoDirecto = false;
    if (motor.observador) motor.observador.disconnect();
    motor.observador = null;
    clearTimeout(motor.temporizadorDirecto);
  }

  // ------------------------------------------------------------ arranque ---

  function buscarVideo() {
    const directo = document.querySelector("video");
    if (directo) return directo;
    for (const marco of document.querySelectorAll("iframe")) {
      try {
        const v = marco.contentDocument &&
          marco.contentDocument.querySelector("video");
        if (v) return v;
      } catch (e) {
        /* iframe de otro origen: no se puede mirar dentro */
      }
    }
    return null;
  }

  function esperar(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function cargarSubtitulos(video, sesion) {
    // Las claves tardan un poco en llegar despues de cargar el video.
    for (let intento = 0; intento < 20; intento++) {
      const claves = leerPistas(video);
      if (claves) return claves;
      await esperar(500);
      if (sesion !== motor.sesion || !ajustes.activo) return null;
    }
    return null;
  }

  async function iniciar() {
    detener(false);
    // Cada arranque anula al anterior: sin esto, dos iniciar() solapados dejan
    // dos relojes vivos (el segundo pisa el id del primero) y se oyen dos voces.
    const sesion = ++motor.sesion;

    const video = buscarVideo();
    if (!video) {
      panel.estado("Abre una clase de Udemy para empezar.");
      return;
    }
    motor.video = video;
    motor.volumenBase = video.volume;

    video.addEventListener("volumechange", alCambiarVolumen);
    video.addEventListener("seeking", alSaltar);
    video.addEventListener("pause", pararVoz);

    panel.estado("Buscando los subtitulos en ingles...");
    const claves = await cargarSubtitulos(video, sesion);
    if (sesion !== motor.sesion || !ajustes.activo) return;

    if (claves) {
      motor.segmentos = agrupar(claves);
      // Empezamos por donde va el video: lo anterior ya se ha oido en ingles.
      const ahora = video.currentTime;
      for (const s of motor.segmentos) s.reproducido = s.inicio < ahora - 0.3;
      motor.origen = motor.segmentos.length + " frases";
      panel.estado("Listo: " + motor.origen);
      prepararVentana(ahora);
    } else {
      panel.estado("Sin lista de subtitulos: leyendolos en vivo.");
      arrancarModoDirecto();
    }

    motor.reloj = setInterval(tick, 100);
    panel.actualizar();
  }

  function alCambiarVolumen() {
    if (!motor.agachado && motor.video) motor.volumenBase = motor.video.volume;
  }

  function alSaltar() {
    pararVoz();
    motor.pendienteDirecto = "";
    motor.dichoVisible = "";
    const t = motor.video ? motor.video.currentTime : 0;
    for (const s of motor.segmentos) s.reproducido = s.fin < t - 0.5;
  }

  function detener(restaurar = true) {
    motor.sesion++; // invalida cualquier iniciar() que siga esperando
    clearInterval(motor.reloj);
    motor.reloj = null;
    pararModoDirecto();
    pararVoz();
    motor.pendienteDirecto = "";
    motor.dichoVisible = "";
    if (motor.video) {
      motor.video.removeEventListener("volumechange", alCambiarVolumen);
      motor.video.removeEventListener("seeking", alSaltar);
      motor.video.removeEventListener("pause", pararVoz);
      if (restaurar) motor.video.volume = motor.volumenBase;
    }
    motor.video = null;
    motor.segmentos = [];
    motor.origen = "";
  }

  // Udemy cambia de clase sin recargar la pagina: hay que reiniciar el motor.
  // Miramos solo la ruta, nunca location.href: el hash cambia al abrir las
  // pestanas (Overview, Notes, Q&A) y reiniciar ahi hacia repetir la narracion
  // desde el principio de la clase.
  let rutaActual = location.pathname;
  setInterval(() => {
    if (location.pathname === rutaActual) return;
    rutaActual = location.pathname;
    if (ajustes.activo) {
      panel.mostrarLinea("");
      setTimeout(iniciar, 1500);
    }
  }, 800);

  // ---------------------------------------------------------------- panel ---

  const panel = {
    raiz: null,
    nodos: {},

    crear() {
      if (this.raiz) return;
      const caja = document.createElement("div");
      caja.className = "ues-panel";
      caja.innerHTML = [
        '<div class="ues-cabecera">',
        '  <span class="ues-titulo">Traductor en español</span>',
        '  <button class="ues-plegar" title="Plegar">-</button>',
        "</div>",
        '<div class="ues-cuerpo">',
        '  <button class="ues-interruptor">Activar</button>',
        '  <div class="ues-estado">Servidor local sin comprobar</div>',
        '  <label class="ues-fila"><span>Voz</span>',
        '    <input class="ues-vol-voz" type="range" min="0" max="1.5" step="0.05"></label>',
        '  <label class="ues-fila"><span>Ingles de fondo</span>',
        '    <input class="ues-vol-orig" type="range" min="0" max="1" step="0.05"></label>',
        '  <label class="ues-fila"><span>Velocidad</span>',
        '    <input class="ues-velocidad" type="range" min="0.7" max="1.6" step="0.05"></label>',
        '  <div class="ues-linea"></div>',
        "</div>",
      ].join("");
      document.body.appendChild(caja);
      this.raiz = caja;

      const q = (s) => caja.querySelector(s);
      this.nodos = {
        interruptor: q(".ues-interruptor"),
        estado: q(".ues-estado"),
        linea: q(".ues-linea"),
        volVoz: q(".ues-vol-voz"),
        volOrig: q(".ues-vol-orig"),
        velocidad: q(".ues-velocidad"),
      };

      this.nodos.interruptor.addEventListener("click", () => alternar());
      q(".ues-plegar").addEventListener("click", () => {
        caja.classList.toggle("ues-plegado");
      });

      const enlazar = (nodo, clave, alCambiar) => {
        nodo.value = ajustes[clave];
        nodo.addEventListener("input", () => {
          ajustes[clave] = parseFloat(nodo.value);
          chrome.storage.local.set({ [clave]: ajustes[clave] });
          if (alCambiar) alCambiar();
        });
      };
      enlazar(this.nodos.volVoz, "volumenVoz", () => {
        if (motor.ganancia) motor.ganancia.gain.value = ajustes.volumenVoz;
      });
      enlazar(this.nodos.volOrig, "volumenOriginal", () => {
        if (motor.agachado && motor.video) {
          motor.video.volume = ajustes.volumenOriginal;
        }
      });
      enlazar(this.nodos.velocidad, "velocidadVoz", () => {
        // La velocidad se aplica al sintetizar: descartamos lo ya preparado.
        for (const s of motor.segmentos) {
          if (!s.reproducido && s.estado === "listo") {
            s.estado = "pendiente";
            s.audio = null;
          }
        }
      });
    },

    actualizar() {
      if (!this.raiz) return;
      this.nodos.interruptor.textContent = ajustes.activo ? "Desactivar" : "Activar";
      this.raiz.classList.toggle("ues-activo", ajustes.activo);
    },

    estado(texto) {
      if (this.nodos.estado) this.nodos.estado.textContent = texto;
    },

    error(texto) {
      this.estado(texto);
      if (this.raiz) this.raiz.classList.add("ues-error");
      clearTimeout(this._tError);
      this._tError = setTimeout(() => {
        if (this.raiz) this.raiz.classList.remove("ues-error");
      }, 4000);
    },

    mostrarLinea(texto) {
      if (this.nodos.linea) this.nodos.linea.textContent = texto || "";
    },
  };

  async function comprobarServidor() {
    try {
      const salud = await pedir("/salud");
      if (salud && salud.listo) return true;
      panel.estado("El servidor esta cargando los modelos, espera un momento.");
      return false;
    } catch (e) {
      panel.error("Servidor local apagado. Ejecuta ./iniciar.sh");
      return false;
    }
  }

  async function alternar() {
    if (ajustes.activo) {
      ajustes.activo = false;
      chrome.storage.local.set({ activo: false });
      detener();
      panel.estado("Desactivado.");
      panel.mostrarLinea("");
      panel.actualizar();
      return;
    }
    crearContexto(); // aprovechamos el clic: el audio necesita un gesto del usuario
    if (motor.contexto.state === "suspended") await motor.contexto.resume();
    panel.estado("Comprobando el servidor local...");
    if (!(await comprobarServidor())) return;
    ajustes.activo = true;
    chrome.storage.local.set({ activo: true });
    panel.actualizar();
    iniciar();
  }

  // Atajo de teclado: Alt+T
  document.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyT") {
      e.preventDefault();
      alternar();
    }
  });

  chrome.storage.local.get(AJUSTES_INICIALES, (guardados) => {
    ajustes = Object.assign({}, AJUSTES_INICIALES, guardados);
    ajustes.activo = false; // siempre arranca apagado: el audio necesita un clic
    panel.crear();
    panel.actualizar();
    panel.estado("Pulsa Activar (o Alt+T) con la clase abierta.");
  });

  // Expuesto solo para las pruebas de la carpeta pruebas/
  window.__udemyEspanol = { agrupar, limpiar, motor, ajustes };
  window.__udemyEspanolIniciar = iniciar;

  chrome.storage.onChanged.addListener((cambios) => {
    for (const clave of Object.keys(cambios)) {
      if (clave === "activo") continue;
      ajustes[clave] = cambios[clave].newValue;
    }
    if (motor.ganancia) motor.ganancia.gain.value = ajustes.volumenVoz;
  });
})();
