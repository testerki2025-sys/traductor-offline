// Prueba de la logica de agrupado de subtitulos, fuera del navegador.
// Uso:  node pruebas/logica.test.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");

// --- entorno de navegador minimo -------------------------------------------
const oyentes = {};
const nodoFalso = () => ({
  className: "",
  style: {},
  classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
  appendChild() {},
  addEventListener() {},
  querySelector: () => nodoFalso(),
  querySelectorAll: () => [],
  set innerHTML(v) {},
  textContent: "",
});

const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  setInterval: () => 0,
  clearInterval() {},
  location: { href: "https://" },
  MutationObserver: class {
    observe() {}
    disconnect() {}
  },
  document: {
    body: nodoFalso(),
    createElement: nodoFalso,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(t, f) {
      oyentes[t] = f;
    },
  },
  chrome: {
    storage: {
      local: { get: (def, cb) => cb({}), set() {} },
      onChanged: { addListener() {} },
    },
    runtime: { sendMessage: async () => ({ ok: false, error: "sin servidor" }) },
  },
  fetch: async () => {
    throw new Error("sin red en la prueba");
  },
  AudioContext: class {
    createGain() {
      return { gain: {}, connect() {} };
    }
  },
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(
  fs.readFileSync(path.join(__dirname, "..", "extension", "contenido.js"), "utf8"),
  sandbox
);

const { agrupar, limpiar } = sandbox.window.__udemyEspanol;

// --- comprobaciones ---------------------------------------------------------
let fallos = 0;
function comprobar(nombre, condicion, extra) {
  if (condicion) {
    console.log("  ok  " + nombre);
  } else {
    fallos++;
    console.log("  FALLA  " + nombre, extra !== undefined ? extra : "");
  }
}

// Claves cortas tipicas de los subtitulos automaticos de Udemy.
const claves = [
  { inicio: 0.0, fin: 2.2, texto: "In this lecture we are going to build" },
  { inicio: 2.2, fin: 4.6, texto: "a REST API using Node.js and Express." },
  { inicio: 4.8, fin: 7.0, texto: "So the first thing that we need to do" },
  { inicio: 7.0, fin: 9.4, texto: "is install the dependencies." },
  { inicio: 15.0, fin: 17.5, texto: "Alright, let's open the terminal." },
];

const segmentos = agrupar(claves);
console.log("\nSegmentos generados:");
segmentos.forEach((s) =>
  console.log("  [%s - %s] %s", s.inicio.toFixed(1), s.fin.toFixed(1), s.texto)
);
console.log("");

comprobar("une los fragmentos en frases", segmentos.length === 3, segmentos.length);
comprobar(
  "la primera frase queda completa",
  segmentos[0].texto === "In this lecture we are going to build a REST API using Node.js and Express."
);
comprobar("respeta el hueco largo", segmentos[2].inicio === 15.0);
comprobar("los indices son correlativos", segmentos.every((s, i) => s.indice === i));
comprobar("todo empieza pendiente", segmentos.every((s) => s.estado === "pendiente"));
comprobar(
  "los tiempos no se solapan",
  segmentos.every((s, i) => i === 0 || s.inicio >= segmentos[i - 1].fin - 0.001)
);

// Una charla larga sin puntos debe trocearse igualmente.
const largas = Array.from({ length: 12 }, (_, i) => ({
  inicio: i * 2,
  fin: i * 2 + 2,
  texto: "and then we keep talking without any punctuation at all",
}));
const troceadas = agrupar(largas);
comprobar(
  "trocea los monologos sin puntuacion",
  troceadas.length >= 2 && troceadas.every((s) => s.fin - s.inicio <= 14),
  troceadas.map((s) => (s.fin - s.inicio).toFixed(1))
);

comprobar("limpiar quita guiones y espacios", limpiar("  --  hola   mundo ") === "hola mundo");
comprobar("limpiar tolera vacio", limpiar(null) === "");

console.log(fallos ? "\n" + fallos + " prueba(s) fallidas" : "\nTodo correcto");
process.exit(fallos ? 1 : 0);
