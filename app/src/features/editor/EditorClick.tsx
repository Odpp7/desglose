import { useEffect, useRef, useState } from "react";
import { COMPASES, entradaEnMs, nombreCompas, type Click } from "../../lib/click";
import type { Cuadricula } from "../../lib/cuadrarClick";
import { pasoDeConteo } from "../../lib/guia";
import { escucharEstado, formatoTiempo, motor } from "../../lib/engine";
import { BPM_MAXIMO, BPM_MINIMO, agregarToque, bpmDeToques, limitarBpm } from "../../lib/tocarTempo";

// El dato "BPM" de la fila de datos. Un clic abre el panel del click:
//
//   BPM          [−]  [ 72 ]  [+]     [ Tocar el tempo (T) ]
//   COMPÁS       2/4  3/4  [4/4]  6/8  12/8
//   CONTEO       0  [1]  2  compases
//   PRIMER TIEMPO  0:01.240  [‹] [›]  [Aquí]
//
// Todo se oye al momento (si está sonando). El primer tiempo también se puede
// arrastrar sobre la onda: es el marcador "1" de la regla.

type Props = {
  click: Click;
  alCambiar: (cambio: Partial<Click>) => void;
  propuesta: Cuadricula | null;
  alProponer: (propuesta: Cuadricula | null) => void;
  alCuadrar: () => boolean;
  alMarcarUno: (bpm: number) => boolean;
  inicios: { id: number; nombre: string; segundo: number }[];
  alEscuchar: (lugar: "entrada" | "coro", vigente: () => boolean) => Promise<void>;
  puedeAnalizar: boolean;
  listo: boolean;
  hayCoro: boolean;
  velocidad: number;
};

/** Cuánto corren el primer tiempo los botones ‹ ›. */
const PASO_INICIO = 0.01;

export function DatoBpm(props: Props) {
  const { click, alProponer } = props;
  // Con `position: fixed`, para que no lo recorte la fila de datos (como el selector de tono).
  const [posicion, setPosicion] = useState<{ top: number; left: number } | null>(null);
  const caja = useRef<HTMLDivElement>(null);
  const abierto = posicion !== null;

  useEffect(() => {
    if (!abierto) return;
    const cerrar = () => {
      setPosicion(null);
      alProponer(null);
    };
    const alClicAfuera = (e: MouseEvent) => {
      if (!caja.current?.contains(e.target as Node)) cerrar();
    };
    const alTecla = (e: KeyboardEvent) => e.key === "Escape" && cerrar();
    document.addEventListener("mousedown", alClicAfuera);
    document.addEventListener("keydown", alTecla);
    return () => {
      document.removeEventListener("mousedown", alClicAfuera);
      document.removeEventListener("keydown", alTecla);
    };
  }, [abierto, alProponer]);

  return (
    <div ref={caja} className="min-w-[120px] border-r border-line px-4 py-2">
      <div className="text-[10px] font-semibold tracking-wider text-fg-3 uppercase">BPM</div>
      <button
        aria-expanded={abierto}
        onClick={e => {
          if (abierto) {
            alProponer(null);
            setPosicion(null);
          } else {
            const r = e.currentTarget.getBoundingClientRect();
            setPosicion({ top: r.bottom + 6, left: Math.max(4, Math.min(r.left, window.innerWidth - 390)) });
          }
        }}
        className="-mx-1 rounded-md px-1 font-mono text-[17px] font-semibold whitespace-nowrap hover:bg-ink-3"
      >{click.bpm ? <>{formatoBpm(click.bpm)} <span className="text-[12px] text-fg-3">{nombreCompas(click.compas)}</span></> : <span className="text-accent">Elegir</span>}</button>
      {posicion && <PruebaEntrada {...props} posicion={posicion} cerrar={() => { alProponer(null); setPosicion(null); }} />}
    </div>
  );
}

function PruebaEntrada(props: Props & { posicion: { top: number; left: number }; cerrar: () => void }) {
  const { click, propuesta, listo, puedeAnalizar } = props;
  const [paso, setPaso] = useState<"preparar" | "escuchar" | "corregir" | "marcar" | "manual">("manual");
  const [toques, setToques] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [sonando, setSonando] = useState(false);
  const [escucha, setEscucha] = useState<{ lugar: "entrada" | "coro" } | null>(null);
  const actual = useRef(props);
  actual.current = props;
  const turno = useRef(0);
  const pausa = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const usaMotor = useRef(false);

  function detener() {
    turno.current++;
    clearTimeout(pausa.current);
    if (usaMotor.current) void motor.pausa().catch(() => {});
    usaMotor.current = false;
    setSonando(false);
    setEscucha(null);
  }

  useEffect(() => () => {
    turno.current++;
    clearTimeout(pausa.current);
    if (usaMotor.current) void motor.pausa().catch(() => {});
  }, []);

  useEffect(() => {
    if (paso !== "preparar" || !listo || !puedeAnalizar) return;
    const p = actual.current;
    if (p.click.guiaEntrada && p.click.bpm) {
      p.alProponer({ bpm: p.click.bpm, inicio: p.click.inicio });
    } else if (!p.alCuadrar()) {
      setPaso("marcar");
      setEscucha({ lugar: "coro" });
      return;
    }
    setPaso("escuchar");
    setEscucha({ lugar: "entrada" });
  }, [paso, listo, puedeAnalizar]);

  useEffect(() => {
    if (!escucha || !listo) return;
    const p = actual.current;
    // Deja que el editor envíe la nueva guía y el click al motor tras cargar las pistas.
    const id = ++turno.current;
    const iniciar = setTimeout(async () => {
      if (turno.current !== id) return;
      usaMotor.current = true;
      try {
        await p.alEscuchar(escucha.lugar, () => turno.current === id);
        if (turno.current !== id) return;
        setSonando(true);
        clearTimeout(pausa.current);
        if (paso === "escuchar") {
          const compas = 60 * p.click.compas / (p.click.bpm ?? 120);
          pausa.current = setTimeout(detener, Math.max(6, compas * 3 / p.velocidad) * 1000);
        }
      } catch (e) {
        if (turno.current === id) { detener(); setError(String(e)); }
      }
    }, 0);
    return () => clearTimeout(iniciar);
  }, [escucha, listo, paso]);

  function probarEntrada() {
    detener();
    setError("");
    setPaso("escuchar");
    setEscucha({ lugar: "entrada" });
  }

  function corregir() {
    detener();
    setPaso("corregir");
  }

  const bpmMarcado = bpmDeToques(toques, pasoDeConteo(click.compas), props.velocidad);
  const principal = "rounded-lg bg-accent px-3 py-2 font-semibold text-accent-ink disabled:opacity-40";
  return (
    <section role="dialog" aria-label="Ajustes de BPM" style={{ ...props.posicion, maxHeight: `calc(100vh - ${props.posicion.top + 6}px)` }}
      className="fixed z-50 w-[382px] max-w-[calc(100vw-8px)] space-y-3 overflow-y-auto rounded-xl border border-line-2 bg-ink-2 p-4 shadow-xl shadow-black/40">
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-[16px] font-semibold">{{
          preparar: "Preparando la entrada…", escuchar: "¿La banda entra a tiempo?", corregir: "¿Qué necesitas corregir?",
          marcar: "Marca el ritmo de la canción", manual: "Ajustes de BPM",
        }[paso]}</h2>
        <button aria-label="Cerrar prueba" onClick={props.cerrar} className="rounded px-2 py-1 text-fg-2">✕</button>
      </div>
      {paso === "escuchar" && propuesta && <>
        <p className="text-[13px] text-fg-2">Escucha la cuenta de la guía. La banda debe entrar en el siguiente «uno».</p>
        <div className="flex gap-2">
          <button className={principal} disabled={!listo} onClick={() => {
            props.alCambiar({ ...propuesta, guiaEntrada: true, guiaActiva: true, activo: true });
            props.cerrar();
          }}>Suena bien, guardar</button>
          <BotonPanel onClick={corregir}>Corregir</BotonPanel>
        </div>
        <div className="flex gap-3 text-[12px] text-accent">
          <button disabled={!listo} onClick={() => sonando ? detener() : probarEntrada()}>{sonando ? "Parar prueba" : "Volver a escuchar"}</button>
          <button disabled={!listo} onClick={() => { detener(); setEscucha({ lugar: "coro" }); }}>{props.hayCoro ? "Escuchar el coro" : "Escuchar más adelante"}</button>
        </div>
      </>}
      {paso === "corregir" && propuesta && <div className="grid gap-2">
        <BotonPanel onClick={() => { setToques([]); setPaso("marcar"); setEscucha({ lugar: "coro" }); }}>El click cae fuera de tiempo</BotonPanel>
        {[0.5, 2].map(factor => {
          const bpm = propuesta.bpm * factor;
          return <BotonPanel key={factor} disabled={bpm < BPM_MINIMO || bpm > BPM_MAXIMO}
            onClick={() => { props.alProponer({ ...propuesta, bpm }); probarEntrada(); }}>
            {factor === 0.5 ? "El click va al doble de rápido" : "El click va a la mitad de velocidad"}
          </BotonPanel>;
        })}
      </div>}
      {paso === "marcar" && <>
        <p className="text-[13px] text-fg-2">{toques.length < 4
          ? "Mientras suena la canción, toca el botón cuatro veces siguiendo el ritmo."
          : "Ahora escucha dónde empieza un compás. Pulsa el botón justo al contar «uno»."}</p>
        {toques.length < 4 ? <button disabled={!sonando} className={principal}
          onClick={e => setToques(agregarToque(toques, e.timeStamp))}>Marcar ritmo · {toques.length} de 4</button>
          : <button className={principal} disabled={!bpmMarcado || !listo} onClick={() => {
            if (bpmMarcado && props.alMarcarUno(bpmMarcado)) probarEntrada();
            else setError("Espera a que entre la música y vuelve a marcar el uno.");
          }}>Aquí empieza el compás</button>}
      </>}
      {error && <p role="alert" className="text-[12px] text-[#ffb3bd]">{error}</p>}
      {paso === "manual" ? <>
        <p className="text-[12px] text-fg-2">Estos ajustes se guardan al cambiarlos.</p>
        <AjustesManuales {...props} />
        <button className={principal} onClick={() => {
          if (!click.bpm) return setPaso("preparar");
          props.alProponer({ bpm: click.bpm, inicio: click.inicio });
          probarEntrada();
        }}>Probar entrada</button>
      </> : <button className="block text-[12px] text-fg-3 underline" onClick={() => {
        detener(); props.alProponer(null); setPaso("manual");
      }}>Ajustes manuales</button>}
    </section>
  );
}

function AjustesManuales({ click, alCambiar, velocidad, inicios, puedeAnalizar }: Pick<Props, "click" | "alCambiar" | "velocidad" | "inicios" | "puedeAnalizar">) {
  const [pistaId, setPistaId] = useState("");
  const pista = inicios.find(p => String(p.id) === pistaId);
  const inicio = pista?.segundo ?? inicios.reduce((primero, p) => Math.min(primero, p.segundo), Infinity);
  const [toques, setToques] = useState<number[]>([]);
  const [texto, setTexto] = useState(click.bpm ? formatoBpm(click.bpm) : "");
  // La posición de la canción, para "Aquí". Sin pasar por el estado de React.
  const posicionCancion = useRef(0);
  const entrada = entradaEnMs(click) / 1000;

  useEffect(() => {
    const dejar = escucharEstado((e) => (posicionCancion.current = e.posicion));
    return () => {
      dejar.then((f) => f());
    };
  }, []);

  // Si el BPM cambia por los botones o por tocar, el campo lo muestra.
  useEffect(() => setTexto(click.bpm ? formatoBpm(click.bpm) : ""), [click.bpm]);

  function tocar(ahora: number) {
    const nuevos = agregarToque(toques, ahora);
    setToques(nuevos);
    const bpm = bpmDeToques(nuevos, pasoDeConteo(click.compas), velocidad);
    if (bpm !== null) alCambiar({ bpm });
  }

  // La tecla T toca el tempo mientras el panel está abierto (salvo escribiendo en el campo).
  const tocarActual = useRef(tocar);
  tocarActual.current = tocar;
  useEffect(() => {
    const alTecla = (e: KeyboardEvent) => {
      if (e.code !== "KeyT" || e.repeat || e.target instanceof HTMLInputElement) return;
      e.preventDefault();
      tocarActual.current(e.timeStamp);
    };
    window.addEventListener("keydown", alTecla);
    return () => window.removeEventListener("keydown", alTecla);
  }, []);

  function escribir(valor: string) {
    setTexto(valor);
    const numero = Number(valor.replace(",", "."));
    if (Number.isFinite(numero) && numero >= BPM_MINIMO && numero <= BPM_MAXIMO) {
      alCambiar({ bpm: Math.round(numero * 10) / 10 });
    }
  }

  const sumar = (delta: number) =>
    alCambiar({ bpm: limitarBpm(Math.round(((click.bpm ?? 120) + delta) * 10) / 10) });
  const moverInicio = (delta: number) =>
    alCambiar({ inicio: Math.max(0, Math.round((click.inicio + delta) * 1000) / 1000) });

  const tocando = toques.length > 0;

  return (
    <div className="space-y-3">
      <Fila titulo="BPM">
        <Boton etiqueta="Bajar 1 BPM" onClick={() => sumar(-1)}>
          −
        </Boton>
        <input
          value={texto}
          onChange={(e) => escribir(e.target.value)}
          onBlur={() => setTexto(click.bpm ? formatoBpm(click.bpm) : "")}
          placeholder="—"
          inputMode="decimal"
          aria-label="BPM"
          className="w-16 rounded-md border border-line bg-ink-1 py-1 text-center font-mono text-[15px] font-semibold outline-none focus:border-accent"
        />
        <Boton etiqueta="Subir 1 BPM" onClick={() => sumar(1)}>
          +
        </Boton>
        <button
          // Al presionar, no al soltar: así el toque cae justo en el golpe.
          onMouseDown={(e) => tocar(e.timeStamp)}
          title="Toca al ritmo de la canción, en cada tiempo. También con la tecla T."
          className={`ml-auto rounded-lg px-3 py-1.5 text-[12.5px] font-semibold ${
            tocando ? "bg-accent text-accent-ink" : "border border-line-2 bg-ink-1 text-fg-2 hover:text-fg"
          }`}
        >
          {tocando && toques.length < 2 ? "Sigue tocando…" : "Tocar el tempo (T)"}
        </button>
      </Fila>

      <Fila titulo="Sonido">
        <select aria-label="Sonido del click" value={click.sonido}
          onChange={e => alCambiar({ sonido: Number(e.target.value) })}
          className="min-w-0 flex-1 rounded-md border border-line bg-ink-1 px-2 py-1 text-[12px]">
          <option value={0}>Metrónomo clásico</option>
          <option value={1}>Bloque de madera</option>
          <option value={2}>Baquetas</option>
        </select>
      </Fila>

      <Fila titulo="Compás">
        {COMPASES.map((c) => (
          <Opcion key={c.tiempos} elegida={click.compas === c.tiempos} onClick={() => alCambiar({ compas: c.tiempos })}>
            {c.nombre}
          </Opcion>
        ))}
      </Fila>
      {click.compas % 3 === 0 && click.compas > 3 && (
        <p className="m-0 -mt-1 text-[11.5px] text-fg-3">Toca {click.compas / 3} pulsos por compás. El BPM mostrado cuenta corcheas.</p>
      )}

      <Fila titulo="Conteo">
        {[0, 1, 2].map((n) => (
          <Opcion key={n} elegida={click.conteo === n} onClick={() => alCambiar({ conteo: n })}>
            {n}
          </Opcion>
        ))}
        <span className="text-[12px] text-fg-3">compases antes del 1</span>
      </Fila>

      <Fila titulo="Antes de la música">
        {[0, 1, 2, 3, 4].map((n) => (
          <Opcion key={n} elegida={click.entradaCompases === n} deshabilitada={!click.bpm} onClick={() => alCambiar({ entradaCompases: n })}>
            {n}
          </Opcion>
        ))}
        <span className="text-[12px] text-fg-3">compases</span>
      </Fila>
      <p className="m-0 -mt-1 text-[11.5px] text-fg-3">
        {click.guiaEntrada ? "El conteo hablado reserva el espacio que falte antes del 1." : "Deja espacio para oír el click y la guía antes de que entren las pistas."}
      </p>
      <label className="flex items-center gap-2 text-[12px]">
        <input type="checkbox" checked={click.guiaEntrada} disabled={!click.bpm}
          onChange={e => alCambiar({ guiaEntrada: e.target.checked, ...(e.target.checked && { guiaActiva: true }) })} />
        Contar y anunciar la primera sección antes del 1
      </label>

      <Fila titulo="Primer tiempo">
        <span className="w-[74px] font-mono text-[14px] font-semibold">{formatoTiempoFino(click.inicio + entrada)}</span>
        <Boton etiqueta="Antes (10 ms)" onClick={() => moverInicio(-PASO_INICIO)}>
          ‹
        </Boton>
        <Boton etiqueta="Después (10 ms)" onClick={() => moverInicio(PASO_INICIO)}>
          ›
        </Boton>
        <button
          onClick={() => alCambiar({ inicio: Math.max(0, Math.round((posicionCancion.current - entrada) * 1000) / 1000) })}
          title="Pon el primer tiempo donde está ahora la canción"
          className="ml-auto rounded-lg border border-line-2 bg-ink-1 px-3 py-1.5 text-[12.5px] font-semibold text-fg-2 hover:text-fg"
        >
          Aquí
        </button>
      </Fila>
      <Fila titulo="El 1 cae al entrar">
        <select aria-label="Pista para el primer tiempo" value={pista ? pistaId : ""}
          onChange={e => setPistaId(e.target.value)}
          className="min-w-0 flex-1 rounded-md border border-line bg-ink-1 px-2 py-1 text-[12px]">
          <option value="">La canción</option>
          {inicios.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
        </select>
        <BotonPanel disabled={!click.bpm || (!pista && !puedeAnalizar) || !Number.isFinite(inicio)}
          onClick={() => alCambiar({ inicio, guiaEntrada: true })}>Colocar el 1</BotonPanel>
      </Fila>
      <p className="m-0 text-[11.5px] leading-relaxed text-fg-3">
        Pausa justo en el primer golpe y pulsa "Aquí", o arrastra el <b className="text-accent">1</b> de la regla
        sobre la onda.
      </p>
    </div>
  );
}

function BotonPanel({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props} className="rounded-lg border border-line-2 bg-ink-1 px-2.5 py-1.5 text-[12px] font-medium hover:border-accent disabled:opacity-40">{children}</button>;
}

function Fila({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-[92px] flex-none text-[10px] font-semibold tracking-wider text-fg-3 uppercase">{titulo}</span>
      {children}
    </div>
  );
}

function Boton(props: { etiqueta: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      aria-label={props.etiqueta}
      title={props.etiqueta}
      onClick={props.onClick}
      className="grid size-7 flex-none place-items-center rounded-md border border-line bg-ink-1 font-mono text-[14px] text-fg-2 hover:text-fg"
    >
      {props.children}
    </button>
  );
}

function Opcion(props: { elegida: boolean; deshabilitada?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={props.onClick}
      disabled={props.deshabilitada}
      className={`rounded-md border px-2 py-1 font-mono text-[12.5px] disabled:opacity-40 ${
        props.elegida
          ? "border-accent bg-[#22305e] text-accent"
          : "border-line bg-ink-1 text-fg-2 hover:border-line-2 hover:text-fg"
      }`}
    >
      {props.children}
    </button>
  );
}

/** 72 → "72", 97.5 → "97.5" */
export function formatoBpm(bpm: number) {
  return String(Number(bpm.toFixed(3)));
}

/** 1.24 → "0:01.240" (con milésimas: el primer tiempo se afina fino). */
function formatoTiempoFino(segundos: number) {
  const total = Math.round(segundos * 1000);
  const ms = String(total % 1000).padStart(3, "0");
  return `${formatoTiempo(Math.floor(total / 1000)).slice(0, -2)}.${ms}`;
}
