// Pruebas del motor de reproduccion: simulan un video real avanzando y
// comprueban que ninguna frase se solapa ni se repite.
//
// Uso:  node pruebas/reproduccion.test.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");

let fallos = 0;
function comprobar(nombre, condicion, extra) {
  if (condicion) console.log("  ok  " + nombre);
  else {
    fallos++;
    console.log("  FALLA  " + nombre, extra !== undefined ? extra : "");
  }
}

// ---------------------------------------------------------------------------
// Entorno de navegador falso, con reloj y video controlados por la prueba.
// ---------------------------------------------------------------------------
function montar({ claves, subtituloVivo }) {
  const temporizadores = [];
  let ahora = 0;
  let siguienteId = 1;

  const nodo = () => ({
    className: "",
    style: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    appendChild() {},
    addEventListener() {},
    querySelector: () => nodo(),
    querySelectorAll: () => [],
    set innerHTML(v) {},
    textContent: "",
  });

  const oyentesVideo = {};
  const video = {
    currentTime: 0,
    paused: false,
    seeking: false,
    volume: 1,
    playbackRate: 1,
    textTracks: claves
      ? [
          {
            kind: "captions",
            language: "en",
            mode: "hidden",
            cues: claves.map((c) => ({
              startTime: c.inicio,
              endTime: c.fin,
              text: c.texto,
            })),
          },
        ]
      : [],
    addEventListener(t, f) {
      (oyentesVideo[t] = oyentesVideo[t] || []).push(f);
    },
    removeEventListener() {},
  };

  // Registro de todo lo que suena, para detectar solapes y repeticiones.
  const sonado = [];
  let fuentesVivas = 0;

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    location: { pathname: "/course/x/learn/lecture/1", href: "", hash: "" },
    setTimeout(f, ms) {
      const id = siguienteId++;
      temporizadores.push({ id, f, cuando: ahora + (ms || 0), repite: 0 });
      return id;
    },
    setInterval(f, ms) {
      const id = siguienteId++;
      temporizadores.push({ id, f, cuando: ahora + ms, repite: ms });
      return id;
    },
    clearTimeout(id) {
      const i = temporizadores.findIndex((t) => t.id === id);
      if (i >= 0) temporizadores.splice(i, 1);
    },
    MutationObserver: class {
      constructor(f) {
        sandbox.__observador = f;
      }
      observe() {}
      disconnect() {
        sandbox.__observador = null;
      }
    },
    document: {
      body: nodo(),
      createElement: nodo,
      querySelector: (sel) => (sel === "video" ? video : null),
      querySelectorAll: (sel) => {
        if (sel === '[data-purpose="captions-cue-text"]' && subtituloVivo) {
          return [{ textContent: subtituloVivo() }];
        }
        return [];
      },
      addEventListener() {},
    },
    chrome: {
      storage: {
        local: { get: (def, cb) => cb({}), set() {} },
        onChanged: { addListener() {} },
      },
      runtime: { sendMessage: async () => ({ ok: false, error: "sin puente" }) },
    },
    // El servidor responde al instante con un audio de duracion proporcional.
    fetch: async (url, opciones) => {
      const cuerpo = JSON.parse(opciones.body);
      const segundos = Math.max(1, cuerpo.texto.length / 14);
      return {
        ok: true,
        headers: {
          get: (h) =>
            h === "X-Duracion"
              ? String(segundos)
              : JSON.stringify("[es] " + cuerpo.texto),
        },
        arrayBuffer: async () => ({ segundos, texto: cuerpo.texto }),
        json: async () => ({ listo: true }),
      };
    },
    AudioContext: class {
      constructor() {
        this.state = "running";
        this.destination = {};
      }
      createGain() {
        return { gain: {}, connect() {} };
      }
      async decodeAudioData(x) {
        return { duration: x.segundos, texto: x.texto };
      }
      createBufferSource() {
        const fuente = {
          playbackRate: { value: 1 },
          connect() {},
          onended: null,
          start() {
            if (fuentesVivas > 0) {
              sonado.push({ t: video.currentTime, texto: "SOLAPE", solape: true });
            }
            fuentesVivas++;
            sonado.push({
              t: video.currentTime,
              texto: this.buffer.texto,
              fin: video.currentTime + this.buffer.duration / this.playbackRate.value,
            });
          },
          stop() {
            if (fuentesVivas > 0) fuentesVivas--;
          },
        };
        return fuente;
      }
    },
  };
  sandbox.window = sandbox;
  sandbox.clearInterval = sandbox.clearTimeout;
  vm.createContext(sandbox);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "..", "extension", "contenido.js"), "utf8"),
    sandbox
  );

  // Avanza el reloj virtual y el video a la vez, ejecutando temporizadores y
  // terminando las voces cuyo audio ya se ha consumido.
  async function avanzar(segundos, moverVideo = true) {
    const paso = 0.05;
    for (let i = 0; i < segundos / paso; i++) {
      ahora += paso * 1000;
      if (moverVideo) video.currentTime += paso;
      // voces terminadas
      for (const s of sonado) {
        if (!s.terminada && !s.solape && s.fin <= video.currentTime) {
          s.terminada = true;
          if (fuentesVivas > 0) fuentesVivas--;
          const f = sandbox.window.__udemyEspanol.motor.fuente;
          if (f && f.onended) f.onended();
        }
      }
      const listos = temporizadores.filter((t) => t.cuando <= ahora);
      for (const t of listos) {
        if (t.repite) t.cuando = ahora + t.repite;
        else temporizadores.splice(temporizadores.indexOf(t), 1);
        t.f();
      }
      await Promise.resolve();
      await new Promise((r) => process.nextTick(r));
    }
  }

  return { sandbox, video, sonado, avanzar, temporizadores, oyentesVideo };
}

const CLAVES = [
  { inicio: 0.0, fin: 2.2, texto: "In this lecture we are going to build" },
  { inicio: 2.2, fin: 4.6, texto: "a REST API using Node.js and Express." },
  { inicio: 5.0, fin: 7.2, texto: "So the first thing that we need to do" },
  { inicio: 7.2, fin: 9.4, texto: "is install the dependencies." },
  { inicio: 10.0, fin: 12.5, texto: "Alright, let's open the terminal now." },
  { inicio: 13.0, fin: 15.5, texto: "And then we run the install command." },
];

async function activar(entorno) {
  const w = entorno.sandbox.window.__udemyEspanol;
  w.ajustes.activo = true;
  await entorno.sandbox.window.__udemyEspanolIniciar();
  return w;
}

async function principal() {
  // ---------------------------------------------------------------------------
  console.log("\n1) Clase desde el principio: ni solapes ni repeticiones");
  {
    const e = montar({ claves: CLAVES });
    await activar(e);
    await e.avanzar(18);
    const solapes = e.sonado.filter((s) => s.solape);
    const textos = e.sonado.filter((s) => !s.solape).map((s) => s.texto);
    textos.forEach((t) => console.log("     -> " + t));
    comprobar("ninguna voz se solapa", solapes.length === 0, solapes.length);
    comprobar(
      "ninguna frase se repite",
      new Set(textos).size === textos.length,
      textos
    );
    comprobar("ha narrado algo", textos.length >= 3, textos.length);
  }

  // ---------------------------------------------------------------------------
  console.log("\n2) Activar con la clase ya en marcha: no vuelve al principio");
  {
    const e = montar({ claves: CLAVES });
    e.video.currentTime = 10.2; // el ponente ya va por la quinta frase
    await activar(e);
    await e.avanzar(8);
    const textos = e.sonado.filter((s) => !s.solape).map((s) => s.texto);
    textos.forEach((t) => console.log("     -> " + t));
    comprobar(
      "no narra nada anterior al punto de activacion",
      !textos.some((t) => t.includes("In this lecture")),
      textos
    );
    comprobar("continua con lo que viene", textos.length >= 1, textos.length);
    comprobar("sin solapes", !e.sonado.some((s) => s.solape));
  }

  // ---------------------------------------------------------------------------
  console.log("\n3) Cambiar de pestana (#hash) no reinicia la narracion");
  {
    const e = montar({ claves: CLAVES });
    await activar(e);
    await e.avanzar(6);
    const antes = e.sonado.filter((s) => !s.solape).length;
    e.sandbox.location.hash = "#notes"; // el usuario abre la pestana de notas
    // e.sandbox.location.href = "https://www.udemyx.com/course/x/learn/lecture/1#notes";
    await e.avanzar(6);
    const textos = e.sonado.filter((s) => !s.solape).map((s) => s.texto);
    textos.forEach((t) => console.log("     -> " + t));
    comprobar("no reinicia desde la frase 0", new Set(textos).size === textos.length, textos);
    comprobar("sin solapes tras cambiar de pestana", !e.sonado.some((s) => s.solape));
    comprobar("ha seguido narrando", textos.length > antes, [antes, textos.length]);
  }

  // ---------------------------------------------------------------------------
  console.log("\n4) Modo directo: el subtitulo visible no se repite");
  {
    let visible = "This is the first caption line.";
    const e = montar({ claves: null, subtituloVivo: () => visible });
    // Sin lista de subtitulos, iniciar() sondea 10 s antes de pasar a modo
    // directo: hay que dejar correr el reloj falso en vez de esperarlo.
    e.sandbox.window.__udemyEspanol.ajustes.activo = true;
    e.sandbox.window.__udemyEspanolIniciar();
    await e.avanzar(11);
    // El subtitulo se queda en pantalla y el DOM de Udemy muta muchas veces.
    for (let i = 0; i < 30; i++) {
      if (e.sandbox.__observador) e.sandbox.__observador();
      await e.avanzar(0.2);
    }
    visible = "And this is a completely different line.";
    for (let i = 0; i < 30; i++) {
      if (e.sandbox.__observador) e.sandbox.__observador();
      await e.avanzar(0.2);
    }
    const textos = e.sonado.filter((s) => !s.solape).map((s) => s.texto);
    textos.forEach((t) => console.log("     -> " + t));
    comprobar("cada subtitulo se narra una sola vez", textos.length === 2, textos.length);
    comprobar("sin solapes en modo directo", !e.sonado.some((s) => s.solape));
  }

  // ---------------------------------------------------------------------------
  console.log("\n5) Doble activacion seguida: un solo motor");
  {
    const e = montar({ claves: CLAVES });
    const w = e.sandbox.window.__udemyEspanol;
    w.ajustes.activo = true;
    e.sandbox.window.__udemyEspanolIniciar(); // sin esperar
    e.sandbox.window.__udemyEspanolIniciar(); // el usuario insiste
    await e.avanzar(14);
    const relojes = e.temporizadores.filter((t) => t.repite === 100).length;
    const textos = e.sonado.filter((s) => !s.solape).map((s) => s.texto);
    comprobar("queda un unico reloj de reproduccion", relojes === 1, relojes);
    comprobar("sin solapes", !e.sonado.some((s) => s.solape));
    comprobar("sin repeticiones", new Set(textos).size === textos.length, textos);
  }


  // ---------------------------------------------------------------------------
  console.log("\n6) Activar con la clase recien empezada (a los 3 s)");
  {
    const e = montar({ claves: CLAVES });
    e.video.currentTime = 3.0; // la primera frase ya se ha oido en ingles
    await activar(e);
    await e.avanzar(14);
    const textos = e.sonado.filter((s) => !s.solape).map((s) => s.texto);
    textos.forEach((t) => console.log("     -> " + t));
    comprobar(
      "no narra la frase que el ponente ya ha terminado",
      !textos.some((t) => t.includes("In this lecture")),
      textos
    );
    comprobar("sin solapes", !e.sonado.some((s) => s.solape));
    comprobar("sin repeticiones", new Set(textos).size === textos.length, textos);
    comprobar("sigue narrando lo que viene", textos.length >= 2, textos.length);
  }

  console.log(fallos ? "\n" + fallos + " prueba(s) fallidas" : "\nTodo correcto");
  process.exit(fallos ? 1 : 0);
}

principal().catch((e) => {
  console.error("error en las pruebas:", e);
  process.exit(1);
});
