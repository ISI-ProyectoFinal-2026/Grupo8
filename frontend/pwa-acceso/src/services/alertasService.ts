import { TAMANIO_PAGINA } from '@/lib/reservasAdmin';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000';
const BASE = `${API_URL}/api/v1/admin/alertas`;

/** Un escaneo del QR de la reserva: el ingreso aceptado o un intento rechazado por clonado. */
export interface IntentoIngreso {
  /** Id del ingreso o del intento: es lo que se manda para admitir solo uno. */
  id: string;
  tipo: 'aceptado' | 'rechazado';
  /** Hora real del escaneo en la PWA (ISO con zona), no la de sincronización. */
  fecha_escaneo: string | null;
  /** PWA que lo escaneó; null en los ingresos anteriores a que se guardara el dispositivo. */
  dispositivo_id: string | null;
  /** Personas que declaraba el escaneo. */
  personas: number;
  /** true = cuenta en la ocupación; false = un administrador no lo admitió; null = todavía sin decidir. */
  admitido: boolean | null;
}

export interface AlertaClonacion {
  reserva_id: string;
  titular: string;
  fecha_ingreso: string; // YYYY-MM-DD
  fecha_alerta_clonacion: string | null; // ISO con zona
  /** Escaneos de la reserva, ordenados por hora de escaneo (el más antiguo primero). */
  intentos: IntentoIngreso[];
}

/** Qué ingresos del incidente se admiten: todos, solo uno o ninguno. */
export type DecisionIncidente = 'ambos' | 'uno' | 'ninguno';

export interface DatosResolucion {
  decision: DecisionIncidente;
  /** Solo con decision "uno": id del intento que se admite. */
  intentoId?: string;
  nota: string;
}

export interface ResolucionAlerta {
  reserva_id: string;
  estado_restaurado: string;
  resuelto_por_id: string;
  resuelto_por_nombre: string;
  fecha_resolucion: string;
  decision: DecisionIncidente;
  intento_admitido_id: string | null;
  /** Personas que sumaron a la ocupación por lo decidido. */
  personas_admitidas: number;
}

/** Un incidente del historial (GET /api/v1/admin/alertas/historial): pendiente o ya resuelto. */
export interface Incidente {
  /** Id de la resolución; en un pendiente, el de la reserva. */
  id: string;
  estado: 'pendiente' | 'resuelto';
  reserva_id: string;
  titular: string;
  /** Cuándo se detectó (ISO con zona); null en resoluciones anteriores a que se guardara. */
  fecha_deteccion: string | null;
  fecha_resolucion: string | null;
  resuelto_por_nombre: string | null;
  /** null en los incidentes pendientes y en las resoluciones anteriores a la 30.4. */
  decision: DecisionIncidente | null;
  nota: string | null;
  /** Los escaneos de este incidente, ordenados por hora de escaneo. */
  intentos: IntentoIngreso[];
}

export interface IncidentesPaginados {
  total: number;
  items: Incidente[];
}

export interface ConsultaIncidentes {
  /** Vacío = todos. */
  estado: '' | 'pendiente' | 'resuelto';
  /** AAAA-MM-DD, día de Buenos Aires de la detección; vacío = sin límite. */
  desde: string;
  hasta: string;
  /** Página, empezando en 0. */
  pagina: number;
}

export class AlertasApiError extends Error {
  readonly status: number;

  constructor(status: number, mensaje: string) {
    super(mensaje);
    this.name = 'AlertasApiError';
    this.status = status;
  }
}

const cabeceras = (token: string | null): HeadersInit => ({
  'Content-Type': 'application/json',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

async function leerError(response: Response): Promise<AlertasApiError> {
  let mensaje = `Error ${response.status}`;
  try {
    const cuerpo = (await response.json()) as { detail?: unknown };
    if (typeof cuerpo.detail === 'string') mensaje = cuerpo.detail;
  } catch {
    // la respuesta no trae cuerpo JSON
  }
  return new AlertasApiError(response.status, mensaje);
}

export async function listarAlertas(
  token: string | null,
  signal?: AbortSignal
): Promise<AlertaClonacion[]> {
  const response = await fetch(BASE, { headers: cabeceras(token), signal });
  if (!response.ok) throw await leerError(response);
  return (await response.json()) as AlertaClonacion[];
}

export async function obtenerHistorialIncidentes(
  token: string | null,
  { estado, desde, hasta, pagina }: ConsultaIncidentes,
  signal?: AbortSignal
): Promise<IncidentesPaginados> {
  const params = new URLSearchParams({
    skip: String(pagina * TAMANIO_PAGINA),
    limit: String(TAMANIO_PAGINA),
  });
  if (estado) params.set('estado', estado);
  if (desde) params.set('desde', desde);
  if (hasta) params.set('hasta', hasta);
  const response = await fetch(`${BASE}/historial?${params}`, { headers: cabeceras(token), signal });
  if (!response.ok) throw await leerError(response);
  return (await response.json()) as IncidentesPaginados;
}

export async function resolverAlerta(
  token: string | null,
  reservaId: string,
  datos: DatosResolucion
): Promise<ResolucionAlerta> {
  const nota = datos.nota.trim();
  const response = await fetch(`${BASE}/${encodeURIComponent(reservaId)}/resolver`, {
    method: 'POST',
    headers: cabeceras(token),
    body: JSON.stringify({
      decision: datos.decision,
      ...(datos.decision === 'uno' ? { intento_id: datos.intentoId } : {}),
      nota: nota === '' ? null : nota,
    }),
  });
  if (!response.ok) throw await leerError(response);
  return (await response.json()) as ResolucionAlerta;
}

export function mensajeDeError(error: unknown): string {
  if (error instanceof AlertasApiError) {
    if (error.status === 401) return 'Tu sesión venció. Volvé a iniciar sesión.';
    if (error.status === 403) return 'No tenés permisos para ver o resolver alertas.';
    return error.message;
  }
  if (error instanceof TypeError) return 'No se pudo conectar con el servidor.';
  return 'Ocurrió un error inesperado.';
}