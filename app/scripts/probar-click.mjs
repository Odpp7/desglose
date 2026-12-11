// Desde app: node --test scripts/probar-click.mjs
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createServer } from "vite";

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null },
});
after(() => vite.close());
const { detectarCuadricula, inicioMusical, marcarUno } = await vite.ssrLoadModule("/src/lib/cuadrarClick.ts");
const { entradaEnMs, clickEnLinea } = await vite.ssrLoadModule("/src/lib/click.ts");
const { calcularGuia } = await vite.ssrLoadModule("/src/lib/guia.ts");
const { bpmDeToques } = await vite.ssrLoadModule("/src/lib/tocarTempo.ts");

function bateria(bpm, inicio, duracion) {
  const onda = new Uint8Array(duracion * 100);
  for (let n = 0; inicio + n * 60 / bpm < duracion; n++) {
    onda[Math.round((inicio + n * 60 / bpm) * 100)] = n % 4 === 0 ? 230 : 150;
  }
  return onda;
}

function cerca(real, esperado, margen) {
  assert.ok(Math.abs(real - esperado) <= margen, `${real} debe estar a ${margen} de ${esperado}`);
}

test("el primer tiempo, el coro y el final de cuatro minutos siguen el BPM fraccionario", () => {
  for (const bpm of [70, 95.25, 147.5]) {
    const onda = bateria(bpm, 0.37, 240);
    const propuesta = detectarCuadricula(onda, 4, inicioMusical([onda]), null);
    assert.ok(propuesta);
    for (const pulso of [0, 64, Math.floor(239 * bpm / 60)]) {
      cerca(propuesta.inicio + pulso * 60 / propuesta.bpm, 0.37 + pulso * 60 / bpm, 0.015);
    }
  }
});

test("mantiene la intro suave y permite marcar un compás posterior", () => {
  const pad = new Uint8Array(6000);
  pad.fill(20, 30);
  const golpes = bateria(120, 8.3, 60);
  const comienzo = inicioMusical([pad, golpes]);
  cerca(comienzo, 0.3, 0.001);
  cerca(detectarCuadricula(golpes, 4, comienzo, 120).inicio, 0.3, 0.012);
  cerca(marcarUno(32.358, 120, 4, golpes, comienzo), 0.3, 0.012);
  cerca(marcarUno(32.34, 120, 4, new Uint8Array(), comienzo), 0.34, 0.001);
});

test("el silencio y un cambio sostenido de tempo no dan una propuesta fija", () => {
  assert.equal(detectarCuadricula(new Uint8Array(2000), 4, 0, null), null);
  const variable = bateria(100, 0.37, 64);
  variable.set(bateria(112, 0.37, 32), 3200);
  assert.equal(detectarCuadricula(variable, 4, 0.37, null), null);
});

const frases = new Map(["1", "2", "3", "4", "Intro", "Coro", "Todos"].map(f => [f, 0.3]));
const base = { bpm: 120, inicio: 0, compas: 4, conteo: 1, entradaCompases: 0, guiaEntrada: true, anticipacion: null };

function preparar(click, secciones = [], libres = []) {
  const entrada = entradaEnMs(click) / 1000;
  return { entrada, linea: clickEnLinea(click, entrada), ...calcularGuia(secciones, libres, click, 120, frases, entrada) };
}

test("1, 2, 3, Intro ocupa un compás completo incluso sin secciones ni silencio inicial", () => {
  for (const inicio of [0, 0.37, 3.125]) {
    const { entrada, linea, eventos, marcas } = preparar({ ...base, inicio, conteo: 0 });
    assert.equal(linea.inicio, entrada + inicio);
    assert.ok(linea.conteo >= 1);
    assert.deepEqual(eventos.map(([, f]) => f), ["1", "2", "3", "Intro"]);
    eventos.forEach(([s], i) => cerca(s, linea.inicio - 2 + i * 0.5, 0.001));
    assert.equal(marcas[0].texto, "1 · 2 · 3 · Intro");
  }
});

test("el conteo respeta el compás musical en 2/4, 3/4, 6/8 y 12/8", () => {
  for (const [compas, cuentas] of [[2, 2], [3, 3], [6, 2], [12, 4]]) {
    const { eventos, linea } = preparar({ ...base, compas });
    assert.equal(eventos.length, cuentas);
    assert.equal(eventos.at(-1)[1], "Intro");
    const paso = compas >= 6 ? 1.5 : 0.5;
    eventos.forEach(([s], i) => cerca(s, linea.inicio - (cuentas - i) * paso, 0.001));
  }
  const onda = bateria(70, 0.4, 60);
  cerca(detectarCuadricula(onda, 6, 0.4, null).bpm, 210, 0.02);
});

test("la guía anuncia antes de la guitarra aunque el 1 esté puesto en el piano", () => {
  const guitarra = 0.25;
  const piano = 4.7;
  const { entrada, linea, eventos } = preparar({ ...base, inicio: piano, inicioMusica: guitarra });
  assert.equal(entrada, 1.75);
  cerca(linea.inicio - entrada, piano, 0.001);
  assert.deepEqual(eventos, [[0, "1"], [0.5, "2"], [1, "3"], [1.5, "Intro"]]);
  assert.ok(eventos.at(-1)[0] + frases.get("Intro") < entrada + guitarra);
});

test("conserva regiones, avisos propios, anticipación y silencio elegidos", () => {
  const intro = { inicio: 0, tipo: "Intro", aviso: "Todos" };
  const coro = { inicio: 12, tipo: "Coro" };
  const { eventos, entrada } = preparar(base, [intro, coro], [{ id: 1, segundo: 4, frase: "Todos" }]);
  assert.deepEqual(eventos.slice(0, 4).map(e => e[1]), ["1", "2", "3", "Todos"]);
  assert.deepEqual(eventos[4], [entrada + 4, "Todos"]);
  assert.deepEqual(eventos.slice(5).map(e => e[1]), ["Coro", "2", "3", "4"]);
  assert.deepEqual(preparar(base, [{ ...intro, sin_aviso: 1 }]).eventos, []);
  const anterior = preparar({ ...base, guiaEntrada: false, entradaCompases: 1 }, [intro]);
  assert.deepEqual(anterior.eventos.map(e => e[1]), ["Todos", "2", "3", "4"]);
  assert.equal(preparar({ ...base, guiaEntrada: false }).entrada, 0);
});

test("tocar el tempo conserva décimas, descarta un toque perdido y corrige la velocidad de ensayo", () => {
  const toques = [0, 1, 2, 4, 5, 6].map(n => n * 60000 / 89.6);
  assert.equal(bpmDeToques(toques), 89.6);
  assert.equal(bpmDeToques([0, 1000, 2000], 1, 0.5), 120);
  assert.equal(bpmDeToques([0, 1000, 2000], 3), 180);
});
