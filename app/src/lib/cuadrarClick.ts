// Las ondas que ya dibuja el editor tienen un pico cada 10 ms. Buscamos ataques
// (subidas de nivel) para que un plato sostenido no cuente como muchos golpes.
type Golpe = { segundo: number; peso: number };
export type Cuadricula = { bpm: number; inicio: number };

function ataques(onda: Uint8Array): Golpe[] {
  const golpes: Golpe[] = [];
  let fondo = 0;
  let ultimo = -10;
  for (let i = 0; i < onda.length; i++) {
    const subida = onda[i] - Math.max(fondo, 0.65 * (onda[i - 1] ?? 0));
    if (subida >= Math.max(4, fondo * 0.48) && i - ultimo >= 7) {
      golpes.push({ segundo: i / 100, peso: Math.sqrt(subida) });
      ultimo = i;
    }
    fondo += (onda[i] - fondo) * 0.2;
  }
  return golpes;
}

/** Primer sonido sostenido en cualquiera de las pistas originales, incluida una intro sin batería. */
export function inicioMusical(ondas: Uint8Array[], siNoHaySonido = 0): number {
  let primero = Infinity;
  for (const onda of ondas) {
    let maximo = 0;
    for (const pico of onda) maximo = Math.max(maximo, pico);
    const umbral = Math.max(3, maximo * 0.025);
    const i = onda.findIndex((p, n) => p >= umbral && (onda[n + 1] >= umbral || p >= umbral * 2));
    if (i >= 0) primero = Math.min(primero, i / 100);
  }
  return Number.isFinite(primero) ? primero : siNoHaySonido;
}

/** Devuelve el primer «1» desde que entra la música, conservando la fase del compás marcado. */
function desdeElInicio(uno: number, compas: number, comienzo: number) {
  const barras = Math.floor((uno - comienzo + 0.045) / compas);
  return Math.max(0, Math.round((uno - barras * compas) * 1000) / 1000);
}

/** Una pulsación humana da el compás. Solo la acercamos a un ataque si está a menos de 90 ms. */
export function marcarUno(segundo: number, bpm: number, tiempos: number, onda: Uint8Array, comienzo: number) {
  const margen = Math.min(0.09, 60 / bpm / 4);
  const desde = Math.max(0, Math.floor((segundo - margen) * 100) - 8);
  const golpes = ataques(onda.subarray(desde, Math.ceil((segundo + margen) * 100) + 1));
  let uno = segundo;
  let distancia = margen;
  for (const golpe of golpes) {
    const posicion = desde / 100 + golpe.segundo;
    if (Math.abs(posicion - segundo) < distancia) {
      uno = posicion;
      distancia = Math.abs(posicion - segundo);
    }
  }
  return desdeElInicio(uno, tiempos * 60 / bpm, Math.min(comienzo, uno));
}

// Distribución de los ataques a lo largo de un pulso. Una rejilla estable
// concentra muchos en la misma fase, incluso si entre ellos hay contratiempos.
const DIVISIONES = 32;
function coincidencia(golpes: Golpe[], bpm: number, bins: Float64Array) {
  bins.fill(0);
  let total = 0;
  for (const { segundo, peso } of golpes) {
    bins[Math.round(segundo * bpm / 60 * DIVISIONES) % bins.length] += peso;
    total += peso;
  }
  let mejor = 0;
  let fase = 0;
  let equilibrio = 1;
  for (let i = 0; i < DIVISIONES; i++) {
    const j = i + DIVISIONES;
    const par = bins[(i + bins.length - 1) % bins.length] + bins[i] + bins[i + 1];
    const impar = bins[j - 1] + bins[j] + bins[(j + 1) % bins.length];
    const suma = par + impar;
    if (suma > mejor && suma > 0) {
      const anterior = bins[(i + bins.length - 1) % bins.length] + bins[j - 1];
      const siguiente = bins[i + 1] + bins[(j + 1) % bins.length];
      mejor = suma;
      fase = (i + (siguiente - anterior) / suma) / DIVISIONES;
      equilibrio = Math.min(par, impar) / suma;
    }
  }
  // Si casi todos los pulsos alternos están vacíos, probablemente es el doble del tempo.
  return { fuerza: mejor / total * (0.84 + Math.min(0.16, equilibrio)), fase };
}

function muestra(golpes: Golpe[], maximo: number) {
  if (golpes.length <= maximo) return golpes;
  // Elegir el ataque más claro de cada grupo conserva toda la duración.
  const seleccion: Golpe[] = [];
  const paso = golpes.length / maximo;
  for (let i = 0; i < maximo; i++) {
    const grupo = golpes.slice(Math.floor(i * paso), Math.floor((i + 1) * paso));
    seleccion.push(grupo.reduce((a, b) => a.peso > b.peso ? a : b));
  }
  return seleccion;
}

/** Sugiere un único tempo solo cuando el principio y el final sostienen la misma rejilla. */
export function detectarCuadricula(onda: Uint8Array, tiempos: number, comienzo: number, bpmActual: number | null): Cuadricula | null {
  const golpes = ataques(onda);
  if (golpes.length < 12) return null;
  const intervalo = golpes[golpes.length - 1].segundo - golpes[0].segundo;
  if (intervalo < Math.max(6, Math.min(20, onda.length / 200))) return null;
  const paso = tiempos === 6 || tiempos === 12 ? 3 : 1;
  const preferido = bpmActual ? bpmActual / paso : (paso === 3 ? 68 : 100);
  const min = bpmActual ? Math.max(30 / paso, preferido * 0.92) : 30 / paso;
  const max = bpmActual ? Math.min(300 / paso, preferido * 1.08) : 300 / paso;
  const inicio = golpes[0].segundo;
  const primeraParte = muestra(golpes.filter(g => g.segundo < inicio + 180), 480);
  const todos = muestra(golpes, 1000);
  const bins = new Float64Array(DIVISIONES * 2);
  let pulso = preferido;
  let mejor = -Infinity;
  function buscar(lista: Golpe[], desde: number, hasta: number, incremento: number) {
    mejor = -Infinity;
    for (let bpm = desde; bpm <= hasta + 1e-8; bpm += incremento) {
      const { fuerza } = coincidencia(lista, bpm, bins);
      // A igual ajuste hay ambigüedad de medio/doble tempo. Si el músico
      // escribió un BPM, su elección musical tiene preferencia.
      const puntaje = fuerza - 0.055 * Math.abs(Math.log2(bpm / preferido));
      if (puntaje > mejor) {
        mejor = puntaje;
        pulso = bpm;
      }
    }
  }
  buscar(primeraParte, min, max, 0.04);
  buscar(todos, Math.max(min, pulso - 0.16), Math.min(max, pulso + 0.16), 0.002);
  const { fase: faseInicial, fuerza } = coincidencia(todos, pulso, bins);
  if (fuerza < 0.33) return null;
  // Recta ponderada sobre los golpes que sí pertenecen al pulso. Medir la
  // pendiente a lo largo de la grabación evita que el error de un bin se acumule.
  let pesoTotal = 0, sumN = 0, sumT = 0, sumNN = 0, sumNT = 0;
  for (const { segundo, peso } of golpes) {
    const vueltas = segundo * pulso / 60 - faseInicial;
    const n = Math.round(vueltas);
    if (Math.abs(vueltas - n) > 0.07) continue;
    pesoTotal += peso;
    sumN += peso * n;
    sumT += peso * segundo;
    sumNN += peso * n * n;
    sumNT += peso * n * segundo;
  }
  const varianza = pesoTotal * sumNN - sumN * sumN;
  if (varianza <= 0) return null;
  const periodoMedido = (pesoTotal * sumNT - sumN * sumT) / varianza;
  const medido = 60 * paso / periodoMedido;
  // Un tempo de estudio entero puede medirse como 108.006. Preferimos el valor
  // más sencillo que mantenga ambos extremos a menos de 10 ms del ajuste.
  let bpm = medido;
  for (const precision of [1, 10, 100, 1000]) {
    bpm = Math.round(medido * precision) / precision;
    if (intervalo * Math.abs(medido / bpm - 1) < 0.01) break;
  }
  if (bpm < 30 || bpm > 300) return null;
  const periodo = 60 * paso / bpm;
  const fase = (sumT - periodo * sumN) / pesoTotal / periodo;
  const enFase = (g: Golpe) => {
    const vueltas = g.segundo / periodo - fase;
    return Math.abs(vueltas - Math.round(vueltas)) < 0.085;
  };
  for (let parte = 0; parte < 3; parte++) {
    const tramo = todos.slice(Math.floor(todos.length * parte / 3), Math.floor(todos.length * (parte + 1) / 3));
    const peso = tramo.reduce((s, g) => s + g.peso, 0);
    if (tramo.filter(enFase).reduce((s, g) => s + g.peso, 0) < peso * 0.28) return null;
  }
  const primero = golpes.find(enFase);
  if (!primero) return null;
  const cuentas = tiempos / paso;
  const primerPulso = Math.round(primero.segundo / periodo - fase);
  const acentos = Array<number>(cuentas).fill(0);
  for (const g of golpes) {
    if (!enFase(g)) continue;
    const n = Math.round(g.segundo / periodo - fase) - primerPulso;
    acentos[n % cuentas] += g.peso;
  }
  const orden = acentos.map((peso, indice) => ({ peso, indice })).sort((a, b) => b.peso - a.peso);
  // Si hay un acento inequívoco, una anacrusa anterior no debe convertirse en el «1».
  const acento = orden[0].peso > orden[1].peso * 1.15 ? orden[0].indice : 0;
  const uno = (primerPulso + acento + fase) * periodo;
  return { bpm, inicio: desdeElInicio(uno, periodo * tiempos / paso, comienzo) };
}
