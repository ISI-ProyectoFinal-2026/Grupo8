// Descuentos activos que el dispositivo guarda para calcular el monto del registro manual
// sin conexión (29.4). Los define el administrador en el panel; nada se escribe a mano acá.
import { ErrorApi, type AplicaDescuento } from '@/lib/descuentos';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://127.0.0.1:8000';

/** Lo que devuelve GET /api/v1/descuentos: solo los descuentos que están encendidos. */
export interface DescuentoActivo {
  codigo: string;
  nombre: string;
  aplica_a: AplicaDescuento;
  porcentaje: number;
  edad_min: number | null;
  edad_max: number | null;
}

export async function obtenerDescuentosActivos(
  signal?: AbortSignal
): Promise<DescuentoActivo[]> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}/api/v1/descuentos`, { signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ErrorApi('No se pudo conectar con el servidor.', 0);
  }
  if (!response.ok)
    throw new ErrorApi(
      'No se pudieron cargar los descuentos.',
      response.status
    );
  return (await response.json()) as DescuentoActivo[];
}

/** Si la lista descargada tiene el formato esperado; una lista a medias no se guarda. */
export function esDescuentoActivoValido(
  valor: unknown
): valor is DescuentoActivo {
  if (typeof valor !== 'object' || valor === null) return false;
  const d = valor as Record<string, unknown>;
  const porcentajeValido =
    typeof d.porcentaje === 'number' &&
    Number.isFinite(d.porcentaje) &&
    d.porcentaje >= 0 &&
    d.porcentaje <= 100;
  if (
    typeof d.codigo !== 'string' ||
    typeof d.nombre !== 'string' ||
    !porcentajeValido
  )
    return false;
  if (d.aplica_a === 'socio') return true;
  return (
    d.aplica_a === 'edad' &&
    Number.isInteger(d.edad_min) &&
    Number.isInteger(d.edad_max)
  );
}

/**
 * Si algún descuento activo depende de la edad, hay que cargar la edad de cada persona.
 * Es el único dato por persona que piden hoy los descuentos (el de socio se resuelve con la 29.5).
 */
export const pideEdad = (descuentos: readonly DescuentoActivo[]): boolean =>
  descuentos.some((d) => d.aplica_a === 'edad');
