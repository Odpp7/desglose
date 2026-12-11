// "Tocar el tempo": el encargado toca al ritmo de la canción (clic o tecla T) y
// la app saca el BPM del promedio de los últimos toques.
//
// Son funciones puras (sin React): reciben los toques y devuelven el resultado.

/** Si pasa más que esto entre dos toques, se empieza a contar de nuevo. */
const PAUSA_REINICIO_MS = 2000;
/** Se promedian los últimos toques: los primeros suelen salir desparejos. */
const TOQUES_MAXIMOS = 9;

export const BPM_MINIMO = 30;
export const BPM_MAXIMO = 300;

/** Agrega un toque (en milisegundos, por ejemplo `performance.now()`). */
export function agregarToque(toques: number[], ahora: number): number[] {
  const ultimo = toques[toques.length - 1] as number | undefined;
  if (ultimo === undefined || ahora - ultimo > PAUSA_REINICIO_MS) return [ahora];
  return [...toques, ahora].slice(-TOQUES_MAXIMOS);
}

/**
 * Estima el pulso conservando décimas de BPM. Una pausa accidental entre
 * palmadas no altera toda la estimación cuando ya hay varios intervalos.
 */
export function bpmDeToques(toques: number[], unidadesPorToque = 1, velocidad = 1): number | null {
  if (toques.length < 2) return null;
  const intervalos = toques.slice(1).map((t, i) => t - toques[i]).filter(ms => ms > 0);
  if (!intervalos.length) return null;
  intervalos.sort((a, b) => a - b);
  const mediana = intervalos[Math.floor(intervalos.length / 2)];
  const validos = intervalos.filter(ms => Math.abs(ms - mediana) <= mediana * 0.25);
  const promedio = validos.reduce((s, ms) => s + ms, 0) / validos.length;
  return limitarBpm(Math.round(600000 * unidadesPorToque / (promedio * velocidad)) / 10);
}

export function limitarBpm(bpm: number) {
  return Math.min(BPM_MAXIMO, Math.max(BPM_MINIMO, bpm));
}
