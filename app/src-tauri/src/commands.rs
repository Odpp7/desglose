// Órdenes del motor de audio que la interfaz llama con `invoke`.
// Casi todas solo pasan el pedido al motor.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Deserialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::audio::engine::Motor;
use crate::audio::ondas;
use crate::biblioteca;
use crate::export;

/// Una pista para cargar: su archivo dentro de la carpeta de la canción
/// ("pistas/voz-lider.flac", "propias/1731.wav") y cuántos milisegundos está
/// corrida (0 para las separadas; las propias se pueden alinear).
#[derive(Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PistaParaCargar {
    archivo: String,
    desfase_ms: i64,
}

/// Qué canción tiene cargada el motor y con qué pistas. Sirve para que, al volver
/// al editor, la canción siga ahí (sonando o en el mismo punto) sin recargarla.
#[derive(Default)]
pub struct CancionCargada(Mutex<Option<(i64, Vec<PistaParaCargar>)>>);

/// Carga las pistas de una canción en el motor, en ese orden: el índice de cada
/// una es el que usan `volumen`, `mute` y `solo`, y el click va después de todas.
/// Si ya estaban cargadas exactamente así, no hace nada y devuelve `true`: el motor
/// sigue en el mismo punto y con su mezcla. Si cambió algo (una pista nueva, un
/// desfase), las vuelve a abrir.
#[tauri::command(async)]
pub fn cargar_cancion(
    app: AppHandle,
    id: i64,
    pistas: Vec<PistaParaCargar>,
) -> Result<bool, String> {
    if pistas.is_empty() {
        return Err("Esta canción todavía no tiene pistas".into());
    }
    let cargada = app.state::<CancionCargada>();
    let mut actual = cargada.0.lock().unwrap();
    if actual.as_ref() == Some(&(id, pistas.clone())) {
        return Ok(true);
    }

    let rutas = pistas
        .iter()
        .map(|p| biblioteca::ruta_en_cancion(&app, id, &p.archivo))
        .collect::<Result<Vec<_>, _>>()?;
    let desfases: Vec<f64> = pistas
        .iter()
        .map(|p| p.desfase_ms as f64 / 1000.0)
        .collect();
    app.state::<Motor>().cargar(&rutas, &desfases)?;
    *actual = Some((id, pistas));
    Ok(false)
}

/// La forma de onda de una pista (ver `audio/ondas.rs`). Llega a la interfaz como
/// bytes, sin pasar por texto: 100 por segundo, de 0 a 255.
#[tauri::command(async)]
pub fn ondas_pista(app: AppHandle, id: i64, archivo: String) -> Result<Response, String> {
    let ruta = biblioteca::ruta_en_cancion(&app, id, &archivo)?;
    Ok(Response::new(ondas::picos(&ruta)?))
}

#[tauri::command]
pub fn play(motor: State<'_, Motor>) -> Result<(), String> {
    motor.play()
}

#[tauri::command]
pub fn pausa(motor: State<'_, Motor>) -> Result<(), String> {
    motor.pausa()
}

#[tauri::command]
pub fn buscar(segundos: f64, motor: State<'_, Motor>) -> Result<(), String> {
    motor.buscar(segundos)
}

#[tauri::command]
pub fn click(
    bpm: f32,
    tiempos: u32,
    inicio: f32,
    conteo: u32,
    sonido: u32,
    motor: State<'_, Motor>,
) -> Result<(), String> {
    motor.click(bpm, tiempos, inicio, conteo, sonido)
}

/// La voz guía: qué frase suena en qué segundo de la canción (la arma la interfaz).
#[tauri::command]
pub fn guia(avisos: Vec<(f64, String)>, motor: State<'_, Motor>) -> Result<(), String> {
    motor.guia(&avisos)
}

/// Las frases de la voz guía ("Coro 1", "2", "Última vez"...) y cuánto dura cada una.
#[tauri::command]
pub fn frases_guia(motor: State<'_, Motor>) -> Vec<(String, f64)> {
    motor.frases_guia()
}

#[tauri::command]
pub fn frases_guia_restaurables(motor: State<'_, Motor>) -> Vec<String> {
    motor.frases_restaurables()
}

/// Guarda una frase propia. El WAV llega como bytes tal cual (no como una lista
/// de números en JSON, que para 4 MB serían unos 14 MB de texto), y el nombre en
/// el encabezado "nombre", escrito en hexadecimal para que los acentos viajen bien.
#[tauri::command]
pub fn guardar_frase_guia(
    app: AppHandle,
    motor: State<'_, Motor>,
    pedido: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(wav) = pedido.body() else {
        return Err("No llegó el audio de la frase.".into());
    };
    let nombre = pedido
        .headers()
        .get("nombre")
        .and_then(|v| v.to_str().ok())
        .and_then(crate::audio::guia::decodificar_nombre)
        .ok_or("No llegó el nombre de la frase.")?;
    let carpeta = app.path().app_data_dir().map_err(|e| e.to_string())?.join("voz-propia");
    motor.editar_banco(|banco| banco.guardar_propia(&carpeta, &nombre, wav))
}

#[tauri::command(async)]
pub fn restaurar_frase_guia(
    app: AppHandle,
    motor: State<'_, Motor>,
    nombre: String,
) -> Result<(), String> {
    let carpeta = app.path().app_data_dir().map_err(|e| e.to_string())?.join("voz-propia");
    let originales = app.path().resource_dir().map_err(|e| e.to_string())?.join("voz");
    motor.editar_banco(|banco| banco.restaurar(&carpeta, &originales, &nombre))
}

#[tauri::command]
pub fn estudio(velocidad: f32, semitonos: f32, motor: State<'_, Motor>) -> Result<(), String> {
    motor.estudio(velocidad, semitonos)
}

/// Si se pidió cancelar la exportación en curso.
#[derive(Default)]
pub struct CancelarExportacion(AtomicBool);

/// Exporta el paquete para REAPER (ver `export/mod.rs`). Corre en un hilo aparte:
/// la ventana no se congela. Avisa el avance con el evento "avance-exportar"
/// (de 0 a 1) y devuelve la carpeta creada.
#[tauri::command]
pub async fn exportar_paquete(app: AppHandle, id: i64, pedido: export::Pedido) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cancelar = &app.state::<CancelarExportacion>().0;
        cancelar.store(false, Ordering::Relaxed);
        let carpeta = export::exportar(
            &pedido,
            |archivo| biblioteca::ruta_en_cancion(&app, id, archivo),
            |avisos| app.state::<Motor>().guia_para(avisos),
            cancelar,
            |fraccion| {
                let _ = app.emit("avance-exportar", fraccion);
            },
        )?;
        Ok(carpeta.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("La exportación se detuvo: {e}"))?
}

#[tauri::command]
pub fn cancelar_exportacion(cancelar: State<'_, CancelarExportacion>) {
    cancelar.0.store(true, Ordering::Relaxed);
}

/// Abre una carpeta en el Explorador de Windows (para ver el paquete exportado).
#[tauri::command]
pub fn abrir_carpeta(ruta: String) -> Result<(), String> {
    std::process::Command::new("explorer")
        .arg(&ruta)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("No se pudo abrir la carpeta: {e}"))
}

#[tauri::command]
pub fn salidas(lados: Vec<u32>, motor: State<'_, Motor>) -> Result<(), String> {
    motor.salidas(&lados)
}

#[tauri::command]
pub fn volumen(indice: usize, valor: f32, motor: State<'_, Motor>) -> Result<(), String> {
    motor.volumen(indice, valor)
}

#[tauri::command]
pub fn mute(indice: usize, valor: bool, motor: State<'_, Motor>) -> Result<(), String> {
    motor.mute(indice, valor)
}

#[tauri::command]
pub fn solo(indice: usize, valor: bool, motor: State<'_, Motor>) -> Result<(), String> {
    motor.solo(indice, valor)
}
