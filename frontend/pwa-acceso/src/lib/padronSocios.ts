// Padrón de socios guardado en el dispositivo del guardia (29.5): sirve para saber, aun sin
// conexión, si un DNI es de un socio con la cuota al día y así aplicar su descuento.
import { diaEnArgentina } from '@/utils/vigenciaQR';

/** Lo que devuelve GET /socios/padron: el DNI y hasta cuándo vale la membresía. */
export interface SocioPadron {
  dni: string;
  membresia_vence: string | null; // AAAA-MM-DD; null = nunca se cargó el vencimiento (cuota vencida)
}

/** Lo que se guarda en el dispositivo: el padrón por DNI y cuándo se descargó. */
export interface PadronGuardado {
  socios: Record<string, string | null>; // dni -> vencimiento
  descargado_en: string; // ISO
}

export type EstadoSocio =
  | { estado: 'SIN_PADRON' }
  | { estado: 'VIGENTE'; vence: string }
  | { estado: 'VENCIDA'; vence: string | null }
  | { estado: 'NO_FIGURA' };

const FECHA_ISO = /^\d{4}-\d{2}-\d{2}$/;
const UN_DIA_MS = 24 * 60 * 60 * 1000;

export const esSocioPadronValido = (valor: unknown): valor is SocioPadron => {
  if (typeof valor !== 'object' || valor === null) return false;
  const socio = valor as Record<string, unknown>;
  return (
    typeof socio.dni === 'string' &&
    socio.dni.length > 0 &&
    (socio.membresia_vence === null ||
      (typeof socio.membresia_vence === 'string' &&
        FECHA_ISO.test(socio.membresia_vence)))
  );
};

export function armarPadron(
  socios: SocioPadron[],
  ahora: Date = new Date()
): PadronGuardado {
  return {
    socios: Object.fromEntries(socios.map((s) => [s.dni, s.membresia_vence])),
    descargado_en: ahora.toISOString(),
  };
}

/**
 * Misma regla que el servidor: la membresía vale hasta el día de su vencimiento inclusive,
 * contado en el día de Buenos Aires. El vencimiento se compara el día que se usa el padrón,
 * no el día que se descargó, así una cuota que venció desde entonces se detecta igual.
 */
export function verificarSocio(
  padron: PadronGuardado | null,
  dni: string,
  ahora: Date = new Date()
): EstadoSocio {
  if (!padron) return { estado: 'SIN_PADRON' };
  const clave = dni.trim();
  if (!Object.hasOwn(padron.socios, clave)) return { estado: 'NO_FIGURA' };
  const vence = padron.socios[clave];
  // Socio sin vencimiento cargado: el servidor lo trata como cuota vencida
  if (!vence) return { estado: 'VENCIDA', vence: null };
  // AAAA-MM-DD se ordena igual como texto que como fecha
  return vence >= diaEnArgentina(ahora)
    ? { estado: 'VIGENTE', vence }
    : { estado: 'VENCIDA', vence };
}

/** El aviso de "puede estar desactualizado" va sin conexión, o con un padrón de más de un día. */
export function padronPuedeEstarDesactualizado(
  padron: PadronGuardado,
  enLinea: boolean,
  ahora: Date = new Date()
): boolean {
  if (!enLinea) return true;
  return ahora.getTime() - new Date(padron.descargado_en).getTime() > UN_DIA_MS;
}

export function formatearFechaHora(iso: string): string {
  return new Date(iso).toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
