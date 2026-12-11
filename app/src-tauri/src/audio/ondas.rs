// La forma de onda de cada pista, para dibujarla en el editor.
//
// Se calcula UNA sola vez por pista y se guarda al lado del audio:
//   pistas\voz-lider.flac  →  pistas\voz-lider.ondas
// Son 100 "picos" por segundo, un byte cada uno (0 = silencio, 255 = al máximo):
// una canción de 5 minutos ocupa 30 KB por pista. La interfaz los recibe como
// bytes, sin convertirlos a texto, y los dibuja en un canvas.
// Así la PC de la iglesia no vuelve a leer el audio completo cada vez que abre el editor.

use std::fs;
use std::path::Path;

use super::track;

pub const PICOS_POR_SEGUNDO: u32 = 100;

/// Los picos de una pista: del archivo `.ondas` si ya existe y es más nuevo que
/// el audio; si no, los calcula y los guarda.
pub fn picos(audio: &Path) -> Result<Vec<u8>, String> {
    let lector = track::abrir(audio)?;
    // Las cachés antiguas a 22 050 Hz (entre otras) usaban bloques truncados
    // de 220 cuadros. A 44 100 y 48 000 Hz siguen siendo exactas y reutilizables.
    let guardado = audio.with_extension(if lector.rate() % PICOS_POR_SEGUNDO == 0 { "ondas" } else { "ondas100" });
    if es_mas_nuevo(&guardado, audio) {
        if let Ok(bytes) = fs::read(&guardado) {
            return Ok(bytes);
        }
    }
    let bytes = calcular(lector);
    // Si no se puede guardar, igual se devuelven: solo se calculará otra vez la próxima.
    let _ = fs::write(&guardado, &bytes);
    Ok(bytes)
}

/// ¿`a` existe y se modificó después de `b`?
fn es_mas_nuevo(a: &Path, b: &Path) -> bool {
    let fecha = |r: &Path| fs::metadata(r).and_then(|m| m.modified()).ok();
    matches!((fecha(a), fecha(b)), (Some(fa), Some(fb)) if fa >= fb)
}

/// Lee la pista completa y guarda, por cada centésima de segundo, el valor más
/// alto (en cualquiera de los dos canales).
fn calcular(lector: track::Lector) -> Vec<u8> {
    let rate = lector.rate();
    let mut picos = Vec::new();
    let mut maximo = 0.0f32;
    let mut fase = 0;
    let mut pendiente = false;

    lector.recorrer(|muestras, canales| {
        for cuadro in muestras.chunks_exact(canales) {
            for muestra in cuadro {
                maximo = maximo.max(muestra.abs());
            }
            pendiente = true;
            fase += PICOS_POR_SEGUNDO;
            if fase >= rate {
                picos.push((maximo.min(1.0) * 255.0).round() as u8);
                maximo = 0.0;
                fase -= rate;
                pendiente = false;
            }
        }
    });
    if pendiente {
        picos.push((maximo.min(1.0) * 255.0).round() as u8);
    }
    picos
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn cien_picos_por_segundo_y_marca_los_clicks() {
        // La pista sintética dura 5 minutos y tiene un click corto cada medio segundo.
        let ruta =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../samples/sinteticas/pista1.flac");
        let picos = calcular(track::abrir(&ruta).unwrap());
        assert_eq!(picos.len(), 300 * PICOS_POR_SEGUNDO as usize);
        // Cada click cae al inicio de su medio segundo: ahí hay pico, y a mitad no.
        assert!(picos[0] > 10, "en el click debe haber pico: {}", picos[0]);
        assert!(picos[25] < 3, "entre clicks casi silencio: {}", picos[25]);
        assert!(picos[50] > 10, "el siguiente click: {}", picos[50]);
    }

    #[test]
    fn a_22050_hz_los_picos_siguen_el_reloj_del_audio() {
        let ruta = std::env::temp_dir().join(format!("desglose-ondas-22050-{}.wav", std::process::id()));
        let spec = hound::WavSpec { channels: 1, sample_rate: 22_050, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut wav = hound::WavWriter::create(&ruta, spec).unwrap();
        for i in 0..22_050 * 12 {
            wav.write_sample(if i == 22_050 * 10 { 16_000i16 } else { 0 }).unwrap();
        }
        wav.finalize().unwrap();
        let picos = calcular(track::abrir(&ruta).unwrap());
        fs::remove_file(ruta).unwrap();
        assert_eq!(picos.len(), 1200);
        assert!(picos[1000] > 100);
    }
}
