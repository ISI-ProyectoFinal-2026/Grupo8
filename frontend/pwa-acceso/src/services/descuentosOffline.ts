import {
  esDescuentoActivoValido,
  obtenerDescuentosActivos,
} from '@/lib/descuentosActivos';
import { dbService } from './dbService';

const TIEMPO_MAXIMO_MS = 8000;

/**
 * Descarga los descuentos activos y los guarda en el dispositivo, para calcular el monto del
 * registro manual sin conexión (29.4).
 *
 * Devuelve true si se guardaron. Nunca lanza: sin red o con una respuesta inválida se siguen
 * usando los descuentos que ya estaban guardados (una lista a medias no reemplaza a la anterior).
 * Una lista vacía es válida: significa que no hay ningún descuento encendido.
 */
export async function sincronizarDescuentos(): Promise<boolean> {
  const control = new AbortController();
  const temporizador = setTimeout(() => control.abort(), TIEMPO_MAXIMO_MS);
  try {
    const descuentos: unknown = await obtenerDescuentosActivos(control.signal);
    if (
      !Array.isArray(descuentos) ||
      !descuentos.every(esDescuentoActivoValido)
    ) {
      console.warn(
        '[Descuentos] La lista de descuentos vino con un formato inválido.'
      );
      return false;
    }
    await dbService.guardarDescuentosActivos(descuentos);
    return true;
  } catch (error) {
    console.warn(
      '[Descuentos] No se pudieron descargar los descuentos:',
      error instanceof Error ? error.message : error
    );
    return false;
  } finally {
    clearTimeout(temporizador);
  }
}
