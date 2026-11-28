import { obtenerTiposActivos, type TipoReserva } from '@/lib/tiposReserva';
import { dbService } from './dbService';

const TIEMPO_MAXIMO_MS = 8000;

const esTipoValido = (valor: unknown): valor is TipoReserva => {
  if (typeof valor !== 'object' || valor === null) return false;
  const tipo = valor as Record<string, unknown>;
  return (
    typeof tipo.id === 'string' &&
    typeof tipo.nombre === 'string' &&
    typeof tipo.precio === 'number' &&
    Number.isFinite(tipo.precio) &&
    tipo.precio > 0 &&
    (tipo.forma_cobro === 'POR_PERSONA' || tipo.forma_cobro === 'POR_UNIDAD') &&
    typeof tipo.max_personas === 'number' &&
    Number.isInteger(tipo.max_personas) &&
    tipo.max_personas > 0
  );
};

/**
 * Descarga los tipos de reserva activos con sus precios y los guarda en el dispositivo,
 * para calcular el monto del registro manual sin conexión (29.2).
 *
 * Devuelve true si se guardaron. Nunca lanza: sin red o con una respuesta inválida se siguen
 * usando los tipos que ya estaban guardados (una lista a medias no reemplaza a la anterior).
 */
export async function sincronizarTiposReserva(): Promise<boolean> {
  const control = new AbortController();
  const temporizador = setTimeout(() => control.abort(), TIEMPO_MAXIMO_MS);
  try {
    const tipos: unknown = await obtenerTiposActivos(control.signal);
    if (!Array.isArray(tipos) || !tipos.every(esTipoValido)) {
      console.warn(
        '[TiposReserva] La lista de tipos vino con un formato inválido.'
      );
      return false;
    }
    await dbService.guardarTiposReserva(tipos);
    return true;
  } catch (error) {
    console.warn(
      '[TiposReserva] No se pudieron descargar los tipos de reserva:',
      error instanceof Error ? error.message : error
    );
    return false;
  } finally {
    clearTimeout(temporizador);
  }
}
