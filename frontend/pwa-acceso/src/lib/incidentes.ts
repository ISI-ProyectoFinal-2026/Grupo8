import type { DecisionIncidente, IntentoIngreso } from '@/services/alertasService';
import { ZONA_NEGOCIO } from '@/utils/vigenciaQR';

// La hora de cada escaneo va con segundos y siempre en Buenos Aires y en 24 h: los intentos de un
// clon suelen estar a pocos minutos y el administrador puede abrir el panel desde otra zona
export const FORMATO_ESCANEO = new Intl.DateTimeFormat('es-AR', {
  timeZone: ZONA_NEGOCIO,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export const FORMATO_HORA = new Intl.DateTimeFormat('es-AR', {
  timeZone: ZONA_NEGOCIO,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

// Fecha y hora sin segundos, también en hora de Buenos Aires
export const FORMATO_FECHA_HORA = new Intl.DateTimeFormat('es-AR', {
  timeZone: ZONA_NEGOCIO,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// El tipo se lee en texto, no solo por el orden o el color
export const ETIQUETA_INTENTO: Record<IntentoIngreso['tipo'], string> = {
  aceptado: 'Ingreso aceptado',
  rechazado: 'Intento rechazado',
};

export const TEXTO_DECISION: Record<DecisionIncidente, string> = {
  ambos: 'Se admitieron todos los ingresos',
  uno: 'Se admitió un solo ingreso',
  ninguno: 'No se admitió ningún ingreso',
};

// El identificador completo es largo: alcanza con el principio para distinguir un celular de otro
export const nombreDeDispositivo = (id: string | null): string =>
  id ? `Dispositivo ${id.slice(0, 8)}` : 'Dispositivo desconocido';

export const personasEnTexto = (n: number): string => (n === 1 ? '1 persona' : `${n} personas`);
