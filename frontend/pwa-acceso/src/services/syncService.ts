import { AUTH_EXPIRED_EVENT, leerTokenGuardia, type DetalleSesionVencida } from '@/context/AuthContext';
import { EVENTO_OCUPACION_ACTUALIZADA } from '../lib/eventosSync';
import { normalizarFormaPago, type FormaPago } from '../lib/formaPago';
import { dbService } from './dbService';
import { obtenerOcupacion, OcupacionApiError } from './ocupacionService';
import { obtenerDispositivoId } from '../utils/dispositivo';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000';

type EstadoSync = 'iniciando' | 'completado' | 'error' | 'reintentando';

interface DetallesSync {
  cantidad?: number;
  intento?: number;
  mensaje?: string;
}

// Función para emitir señales que nuestra pantalla de React va a escuchar (DoD 7.4)
const notificarUI = (estado: EstadoSync, detalles?: DetallesSync) => {
  window.dispatchEvent(new CustomEvent('sync-status', { detail: { estado, detalles } }));
};

interface IngresoBase {
  jti: string;
  fecha_escaneo: string;
  cantidad_personas: number;
  reserva_id: string | null;
  dispositivo_id: string;
}

interface IngresoQRPayload extends IngresoBase {
  tipo_ingreso: 'QR';
}

interface IngresoManualPayload extends IngresoBase {
  tipo_ingreso: 'MANUAL';
  monto_cobrado: number;
  forma_pago: FormaPago;
  dnis_socios: string[];
  nombre: string;
  dni: string;
}

type IngresoPayload = IngresoQRPayload | IngresoManualPayload;

interface ErrorIngreso {
  indice: number;
  jti: string | null;
  motivo: string;
}

interface SyncResponse {
  procesados: number;
  conflictos: number;
  sincronizados_jti: string[];
  errores: ErrorIngreso[];
}

/** Aviso de sesión vencida. Lo usan también Estado de sincronización y el login del guardia. */
export const MENSAJE_SESION = 'Iniciá sesión de nuevo para sincronizar. Tus ingresos siguen guardados en este dispositivo.';

/**
 * Clave de `configuracion` con la hora (ISO) de la última vez que este celular se puso al día con
 * el servidor: cuando el servidor recibió un lote o cuando se leyó la ocupación real (30.2).
 */
export const CLAVE_ULTIMA_SINCRONIZACION = 'ultima_sincronizacion';

type Pendiente = Awaited<ReturnType<typeof dbService.obtenerPendientesSincronizacion>>[number];

// Arma el ítem que viaja en el lote según sea QR o manual
const construirIngreso = (p: Pendiente, dispositivoId: string): IngresoPayload => {
  const datos = p.qr_payload ?? {};
  const base: IngresoBase = {
    jti: p.jti,
    fecha_escaneo: p.fecha_escaneo.toISOString(),
    cantidad_personas: datos.cantidad_personas ?? 1,
    reserva_id: datos.reserva_id ?? null,
    dispositivo_id: dispositivoId,
  };

  // Los registros manuales viejos que quedaron en la cola no tienen tipo_ingreso,
  // pero sí dni: se detectan por eso para que también se puedan sincronizar.
  const esManual = datos.tipo_ingreso === 'MANUAL' || datos.dni !== undefined;

  if (esManual) {
    return {
      ...base,
      tipo_ingreso: 'MANUAL',
      monto_cobrado: Number(datos.monto_cobrado ?? 0),
      // Los ingresos que ya estaban en la cola antes de la 29.3 no la traen: eran en efectivo
      forma_pago: normalizarFormaPago(datos.forma_pago),
      // Los ingresos anteriores a la 29.5 no marcaron socios
      dnis_socios: Array.isArray(datos.dnis_socios) ? datos.dnis_socios : [],
      nombre: datos.nombre,
      dni: datos.dni,
    };
  }
  return { ...base, tipo_ingreso: 'QR' };
};

export const syncService = {
  // Candado para evitar envíos duplicados si la red parpadea
  isSyncing: false,

  // La sincronización de fondo se arranca una sola vez por carga de la app
  backgroundIniciado: false,

  // Motor con Backoff Exponencial incorporado
  async sincronizarIngresosPendientes(intento = 1, delay = 5000) {
    if (this.isSyncing && intento === 1) return;
    this.isSyncing = true;

    try {
      // 1. Lectura FIFO (First In, First Out)
      const pendientes = await dbService.obtenerPendientesSincronizacion();

      if (pendientes.length === 0) {
        // Nada para enviar: igual se vuelve a leer la ocupación real, que puede haber cambiado
        // por lo que sincronizaron otros guardias o por los egresos que registró el panel
        await this.actualizarOcupacion();
        this.isSyncing = false;
        return;
      }

      // Sin sesión no se envía nada: la cola queda intacta hasta que el guardia vuelva a iniciar sesión
      // Token de la sesión del guardia, guardado en IndexedDB (28.2); bulk-sync lo exige
      const token = await leerTokenGuardia();
      if (!token) {
        this.isSyncing = false;
        notificarUI('error', { mensaje: MENSAJE_SESION });
        return;
      }

      // 2. Notificamos a la UI para el bloqueo visual discreto
      if (intento === 1) {
        notificarUI('iniciando', { cantidad: pendientes.length });
      } else {
        notificarUI('reintentando', { intento, cantidad: pendientes.length });
      }

      // Empaquetamos manteniendo el orden cronológico
      const dispositivoId = await obtenerDispositivoId();
      const payload = { ingresos: pendientes.map((p) => construirIngreso(p, dispositivoId)) };

      // 3. Intento de envío al servidor
      const response = await fetch(`${API_URL}/api/v1/ingresos/bulk-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });

      // Token vencido o sin permiso: reintentar con el mismo token no sirve, así que se pausa
      // el envío y se conserva la cola. Con 401 además se cierra la sesión para pedir un nuevo login.
      if (response.status === 401 || response.status === 403) {
        this.isSyncing = false;
        // El mensaje viaja con el evento para que el login muestre por qué se cerró la sesión
        if (response.status === 401) {
          window.dispatchEvent(
            new CustomEvent<DetalleSesionVencida>(AUTH_EXPIRED_EVENT, { detail: { mensaje: MENSAJE_SESION } })
          );
        }
        notificarUI('error', {
          mensaje:
            response.status === 401
              ? MENSAJE_SESION
              : 'Tu usuario no tiene permiso para sincronizar ingresos.',
        });
        return;
      }

      if (!response.ok) throw new Error(`Falla HTTP: ${response.status}`);

      const data = (await response.json()) as SyncResponse;
      const sincronizados = data.sincronizados_jti ?? [];
      const errores = data.errores ?? [];

      // 4. Solo se borran de la cola los que el servidor confirmó
      if (sincronizados.length > 0) {
        await dbService.marcarComoSincronizados(sincronizados);
      }

      // El servidor recibió y procesó el lote (aunque haya rechazado alguno): cuenta como sincronización
      await dbService.guardarConfiguracion(CLAVE_ULTIMA_SINCRONIZACION, new Date().toISOString());

      // Con lo enviado ya contado en el servidor, el celular toma la ocupación real (30.2)
      await this.actualizarOcupacion();

      if (sincronizados.length > 0) {
        notificarUI('completado', { cantidad: sincronizados.length });
      }

      // Los que vinieron con error se quedan en la cola
      if (errores.length > 0) {
        console.warn('[SyncQueue] Registros rechazados por el servidor:', errores);
        notificarUI('error', {
          mensaje: `${errores.length} registro(s) con errores no se pudieron sincronizar.`,
        });
      }

      this.isSyncing = false;
    } catch (error) {
      const mensaje = error instanceof Error ? error.message : String(error);
      console.error(`[SyncQueue] Falla en intento ${intento}:`, mensaje);

      // SOLUCIÓN AL BUG DE LA ISSUE 8.4:
      // Liberamos el candado inmediatamente para no bloquear nuevos eventos 'online'
      this.isSyncing = false;

      // 5. Política de Reintentos: Backoff Exponencial (5s -> 15s -> 45s)
      if (intento <= 3) {
        setTimeout(() => {
          this.sincronizarIngresosPendientes(intento + 1, delay * 3);
        }, delay);
      } else {
        notificarUI('error', { mensaje: 'Sincronización pausada. Se reintentará al detectar red.' });
      }
    }
  },

  /**
   * Pide la ocupación real al servidor y reemplaza el contador de este celular, que solo sumaba
   * sus propios escaneos (30.2). Las personas que siguen en la cola se le suman. Nunca lanza:
   * devuelve false si no se pudo (sin sesión, sin red o respuesta inválida) y el contador queda igual.
   */
  async actualizarOcupacion(): Promise<boolean> {
    try {
      const token = await leerTokenGuardia();
      if (!token) return false;

      const datos = await obtenerOcupacion(token);
      if (!Number.isInteger(datos?.ocupacion_actual) || datos.ocupacion_actual < 0) {
        console.warn('[Ocupación] El servidor devolvió una ocupación inválida.');
        return false;
      }

      await dbService.reemplazarOcupacionConServidor(datos.ocupacion_actual);
      await dbService.guardarConfiguracion(CLAVE_ULTIMA_SINCRONIZACION, new Date().toISOString());
      window.dispatchEvent(new Event(EVENTO_OCUPACION_ACTUALIZADA));
      return true;
    } catch (error) {
      if (error instanceof OcupacionApiError && error.status === 401) {
        window.dispatchEvent(
          new CustomEvent<DetalleSesionVencida>(AUTH_EXPIRED_EVENT, { detail: { mensaje: MENSAJE_SESION } })
        );
      }
      console.warn('[Ocupación] No se pudo actualizar la ocupación:', error instanceof Error ? error.message : error);
      return false;
    }
  },

  /**
   * Botón "Sincronizar ahora": envía lo pendiente si hay y siempre vuelve a leer la ocupación real.
   * Con la cola vacía el motor automático no avisa nada, así que acá se avisa el resultado.
   */
  async sincronizarAhora(): Promise<void> {
    if ((await dbService.contarIngresosPendientes()) > 0) {
      // El envío ya termina leyendo la ocupación real
      await this.sincronizarIngresosPendientes();
      return;
    }
    if (this.isSyncing) return;
    this.isSyncing = true;
    try {
      const actualizada = await this.actualizarOcupacion();
      if (actualizada) notificarUI('completado', { cantidad: 0 });
      else notificarUI('error', { mensaje: 'No se pudo actualizar la ocupación. Probá de nuevo con Internet.' });
    } finally {
      this.isSyncing = false;
    }
  },

  /** Hora de la última sincronización correcta de este dispositivo, o null si nunca hubo una. */
  async obtenerUltimaSincronizacion(): Promise<Date | null> {
    const valor = await dbService.obtenerConfiguracion(CLAVE_ULTIMA_SINCRONIZACION);
    if (typeof valor !== 'string') return null;
    const fecha = new Date(valor);
    return Number.isNaN(fecha.getTime()) ? null : fecha;
  },

  iniciarBackgroundSync() {
    // Lo llama el marco de la app del guardia: si se vuelve a montar, no se suman listeners ni intervalos
    if (this.backgroundIniciado) return;
    this.backgroundIniciado = true;

    // Escucha el evento nativo del navegador cuando vuelve el WiFi/4G
    window.addEventListener('online', () => {
      this.sincronizarIngresosPendientes();
    });

    // Contingencia: Intentar limpiar la cola cada 5 minutos si hay red
    setInterval(() => {
      if (navigator.onLine) {
        this.sincronizarIngresosPendientes();
      }
    }, 5 * 60 * 1000);
  },
};