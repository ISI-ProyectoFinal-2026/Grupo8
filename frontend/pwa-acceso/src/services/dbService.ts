import { db, type HistorialIngreso } from '../db/db';
import { FORMA_PAGO_POR_DEFECTO, type FormaPago } from '../lib/formaPago';
import type { DescuentoActivo } from '../lib/descuentosActivos';
import type { PadronGuardado } from '../lib/padronSocios';
import type { TipoReserva } from '../lib/tiposReserva';
import type { IJwtPayload } from '../types/security';
import { generarJti } from '../utils/jti';

/** Cuántos ingresos guarda el historial del dispositivo. Los más viejos se borran solos. */
export const MAX_HISTORIAL = 50;

// Copia liviana del ingreso para la pantalla de Historial: sin nombre, DNI ni monto.
// Un manual con reserva (29.1) también guarda el id de la reserva: sirve para saber si ya ingresó.
function filaHistorial(jti: string, payload: any, fecha: Date): HistorialIngreso {
  // Mismo criterio que syncService: los manuales viejos de la cola no traen tipo_ingreso, pero sí dni
  const esManual = payload?.tipo_ingreso === 'MANUAL' || payload?.dni !== undefined;
  return {
    jti,
    reserva_id: payload?.reserva_id == null ? null : String(payload.reserva_id),
    tipo: esManual ? 'MANUAL' : 'QR',
    cantidad_personas: Number(payload?.cantidad_personas ?? 1),
    fecha_ingreso: fecha,
    estado: 'pendiente',
  };
}

/**
 * Deja solo los últimos MAX_HISTORIAL. Trabaja únicamente sobre `historial`: un ingreso que
 * todavía no se sincronizó sigue en `ingresos_pendientes` aunque ya no aparezca en la lista.
 * Como se llama en cada alta, en la práctica sobra a lo sumo una fila.
 */
async function recortarHistorial(): Promise<void> {
  const sobrantes = (await db.historial.count()) - MAX_HISTORIAL;
  if (sobrantes <= 0) return;
  // Con la misma fecha, el índice desempata por id: se va siempre el que se guardó primero
  const masViejos = await db.historial.orderBy('fecha_ingreso').limit(sobrantes).primaryKeys();
  await db.historial.bulkDelete(masViejos);
}

/** Clave de `configuracion` donde se guarda la sesión del guardia (28.2). */
export const CLAVE_SESION = 'sesion_guardia';

/** Lo mínimo para reabrir la app sin conexión: el token y el rol con el que se inició sesión. */
export interface SesionGuardada {
  token: string;
  /** Rol de la interfaz. Es informativo: al leer se revalida contra el token. */
  rol: string;
  /** ISO. Cuándo se guardó en este dispositivo. */
  guardada_en: string;
}

function esSesionGuardada(valor: unknown): valor is SesionGuardada {
  if (typeof valor !== 'object' || valor === null) return false;
  const { token, rol, guardada_en } = valor as Record<string, unknown>;
  return (
    typeof token === 'string' &&
    token.length > 0 &&
    typeof rol === 'string' &&
    typeof guardada_en === 'string'
  );
}

export const dbService = {
  // ==========================================
  // SESIÓN DEL GUARDIA (28.2)
  // Vive en `configuracion` y no en una tabla nueva: es un par clave-valor, no hace falta una migración
  // de Dexie, y borrarla (`eliminarSesion`) no puede tocar `ingresos_pendientes` porque es otra tabla.
  // ==========================================
  async guardarSesion(token: string, rol: string): Promise<void> {
    const sesion: SesionGuardada = { token, rol, guardada_en: new Date().toISOString() };
    await db.configuracion.put({ clave: CLAVE_SESION, valor: sesion });
  },

  /** La sesión guardada, o null si no hay o lo guardado no tiene la forma esperada. */
  async obtenerSesion(): Promise<SesionGuardada | null> {
    const guardado = (await db.configuracion.get(CLAVE_SESION))?.valor;
    return esSesionGuardada(guardado) ? guardado : null;
  },

  /** Solo borra la sesión. La cola de ingresos pendientes y el historial quedan como estaban. */
  async eliminarSesion(): Promise<void> {
    await db.configuracion.delete(CLAVE_SESION);
  },

  // ==========================================
  // STORES: CONFIGURACIÓN
  // ==========================================
  async guardarConfiguracion(clave: string, valor: any): Promise<void> {
    await db.configuracion.put({ clave, valor });
  },

  async obtenerConfiguracion(clave: string): Promise<any | undefined> {
    const config = await db.configuracion.get(clave);
    return config?.valor;
  },
  
  async obtenerOcupacion(): Promise<number> {
    const ocupacion = await db.configuracion.get('ocupacion_actual');
    return ocupacion ? parseInt(ocupacion.valor, 10) : 0;
  },

  /**
   * Reemplaza el contador local por la ocupación real del servidor (30.2) y devuelve el valor guardado.
   * Se le suman las personas de la cola, porque el servidor todavía no las cuenta. Va en una
   * transacción junto con la cola: un escaneo que se guarde justo en ese momento no se pierde.
   */
  async reemplazarOcupacionConServidor(ocupacionServidor: number): Promise<number> {
    return await db.transaction('rw', db.ingresos_pendientes, db.configuracion, async () => {
      const pendientes = await db.ingresos_pendientes
        .filter((ingreso) => ingreso.sincronizado === false)
        .toArray();
      // Mismo criterio con el que se arma el lote: si no trae cantidad, es una persona
      const personasEnCola = pendientes.reduce(
        (total, ingreso) => total + Number(ingreso.qr_payload?.cantidad_personas ?? 1),
        0
      );
      const ocupacion = ocupacionServidor + personasEnCola;
      await db.configuracion.put({ clave: 'ocupacion_actual', valor: ocupacion.toString() });
      return ocupacion;
    });
  },

  async obtenerCapacidadMaxima(): Promise<number | null> {
    const config = await db.configuracion.get('capacidad_maxima');
    if (!config) return null;
    const capacidad = Number(config.valor);
    return Number.isInteger(capacidad) && capacidad > 0 ? capacidad : null;
  },

  async guardarCapacidadMaxima(capacidad: number): Promise<void> {
    await db.configuracion.put({ clave: 'capacidad_maxima', valor: String(capacidad) });
  },

  /** Tipos de reserva activos con sus precios, para calcular el monto del registro manual sin conexión (29.2). */
  async guardarTiposReserva(tipos: TipoReserva[]): Promise<void> {
    await db.configuracion.put({ clave: 'tipos_reserva', valor: tipos });
  },

  /** Los tipos guardados en el dispositivo; vacío si todavía no se descargaron. */
  async obtenerTiposReserva(): Promise<TipoReserva[]> {
    const config = await db.configuracion.get('tipos_reserva');
    return Array.isArray(config?.valor) ? (config.valor as TipoReserva[]) : [];
  },

  /** Descuentos activos, para calcular el monto del registro manual sin conexión (29.4). */
  async guardarDescuentosActivos(descuentos: DescuentoActivo[]): Promise<void> {
    await db.configuracion.put({ clave: 'descuentos_activos', valor: descuentos });
  },

  /**
   * Los descuentos guardados en el dispositivo. null = todavía no se descargaron (distinto de
   * una lista vacía, que significa que el administrador no tiene ninguno encendido).
   */
  async obtenerDescuentosActivos(): Promise<DescuentoActivo[] | null> {
    const config = await db.configuracion.get('descuentos_activos');
    return Array.isArray(config?.valor) ? (config.valor as DescuentoActivo[]) : null;
  },

  /** Padrón de socios (DNI y vencimiento), para verificar socios en el registro manual sin conexión (29.5). */
  async guardarPadronSocios(padron: PadronGuardado): Promise<void> {
    await db.configuracion.put({ clave: 'padron_socios', valor: padron });
  },

  /** El último padrón guardado en el dispositivo; null si nunca se descargó. */
  async obtenerPadronSocios(): Promise<PadronGuardado | null> {
    const config = await db.configuracion.get('padron_socios');
    const valor = config?.valor as Partial<PadronGuardado> | undefined;
    return valor && typeof valor.socios === 'object' && typeof valor.descargado_en === 'string'
      ? (valor as PadronGuardado)
      : null;
  },

  // ==========================================
  // STORES: INGRESOS PENDIENTES (OFFLINE)
  // ==========================================
  async registrarIngresoOffline(jti: string, payload: any): Promise<number> {
    // El ingreso y su fila del historial se guardan juntos: o quedan los dos o ninguno
    return await db.transaction('rw', db.ingresos_pendientes, db.configuracion, db.historial, async () => {
      
      const existe = await db.ingresos_pendientes.where('jti').equals(jti).first();
      if (existe) {
        throw new Error('QR_DUPLICADO: Este código ya fue escaneado y registrado.');
      }

      const ocupacionActual = await this.obtenerOcupacion();
      const capacidadMaxima = await this.obtenerCapacidadMaxima();
      const nuevasPersonas = payload.cantidad_personas;

      // Sin capacidad descargada no se controla el cupo (la pantalla ya avisa)
      if (capacidadMaxima !== null && ocupacionActual + nuevasPersonas > capacidadMaxima) {
        const lugaresDisponibles = capacidadMaxima - ocupacionActual;
        throw new Error(`CAPACIDAD_EXCEDIDA: Solo quedan ${lugaresDisponibles} lugares disponibles, y el grupo es de ${nuevasPersonas}.`);
      }

      const nuevaOcupacion = ocupacionActual + nuevasPersonas;
      await db.configuracion.put({ clave: 'ocupacion_actual', valor: nuevaOcupacion.toString() });

      const fechaEscaneo = new Date();
      const idGenerado = await db.ingresos_pendientes.add({
        jti,
        qr_payload: payload,
        fecha_escaneo: fechaEscaneo,
        sincronizado: false
      });

      await db.historial.add(filaHistorial(jti, payload, fechaEscaneo));
      await recortarHistorial();

      return idGenerado as number;
    });
  },

  async obtenerPendientesSincronizacion() {
    const pendientes = await db.ingresos_pendientes
      .filter((ingreso: any) => ingreso.sincronizado === false)
      .toArray();

    // Orden FIFO por timestamp de negocio (Issue 8.3): Dexie no garantiza
    // que table.filter() devuelva los registros ordenados por
    // fecha_escaneo (solo respeta el orden físico de la clave primaria),
    // así que se ordena explícitamente en memoria por orden cronológico
    // ascendente antes de devolver la cola.
    return pendientes.sort(
      (a, b) => a.fecha_escaneo.getTime() - b.fecha_escaneo.getTime()
    );
  },

  async marcarComoSincronizado(id: number): Promise<void> {
    await db.ingresos_pendientes.update(id, { sincronizado: true });
  },

  async obtenerIngresosPendientes() {
    const pendientes = await db.ingresos_pendientes
      .filter((ingreso: any) => ingreso.sincronizado === false)
      .toArray();

    return pendientes.sort(
      (a, b) => a.fecha_escaneo.getTime() - b.fecha_escaneo.getTime()
    );
  },

  // Solo cuenta, sin traer los datos de cada visitante (lo usa el indicador de la barra superior)
  async contarIngresosPendientes(): Promise<number> {
    return await db.ingresos_pendientes
      .filter((ingreso) => ingreso.sincronizado === false)
      .count();
  },

  /**
   * El servidor confirmó estos jti: salen de la cola y en el historial pasan a "sincronizado".
   * Va en una sola transacción. Si algo falla, la cola queda como estaba y se vuelven a enviar;
   * el backend reconoce el mismo jti como reintento y lo vuelve a confirmar.
   */
  async marcarComoSincronizados(jtisSincronizados: string[]) {
    if (jtisSincronizados.length === 0) return;
    await db.transaction('rw', db.ingresos_pendientes, db.historial, async () => {
      await db.ingresos_pendientes.where('jti').anyOf(jtisSincronizados).delete();
      await db.historial.where('jti').anyOf(jtisSincronizados).modify({ estado: 'sincronizado' });
    });
  },

  /** Historial del dispositivo, del más nuevo al más viejo. */
  async obtenerHistorial(): Promise<HistorialIngreso[]> {
    return await db.historial.orderBy('fecha_ingreso').reverse().toArray();
  },

  // ==========================================
  // INGRESO MANUAL Y ESPONTÁNEO
  // ==========================================
  async registrarIngresoManual(
    dni: string,
    nombre: string,
    acompanantes: number,
    tipoVisita: string,
    montoCobrado = 0,
    formaPago: FormaPago = FORMA_PAGO_POR_DEFECTO,
    dnisSocios: string[] = []
  ): Promise<string> {
    // El id se genera una sola vez acá y queda guardado, así los reintentos mandan siempre el mismo
    const jti = generarJti('manual');
  
    const payloadManual = {
      dni,
      nombre,
      tipo_ingreso: 'MANUAL',
      tipo_visita: tipoVisita, // lo que elige el guardia en el formulario
      cantidad_personas: acompanantes + 1,
      monto_cobrado: Math.round(montoCobrado * 100) / 100,
      forma_pago: formaPago,
      // DNI de las personas a las que se les aplicó el descuento de socio: el servidor los revisa al sincronizar (29.5)
      dnis_socios: dnisSocios,
      typ: 'manual'
    };
  
    await this.registrarIngresoOffline(jti, payloadManual);
    // Es el "ID local" que ve el guardia en la confirmación
    return jti;
  },

  /**
   * ¿Esta reserva ya ingresó en este dispositivo? Mira la cola de envío y el historial
   * (los que ya se sincronizaron salen de la cola, pero siguen en el historial).
   * Sin conexión es lo único que se puede revisar: si ingresó por otro dispositivo,
   * el servidor lo marca como conflicto al sincronizar.
   */
  async reservaYaIngreso(reservaId: string): Promise<boolean> {
    const id = String(reservaId);
    if ((await db.historial.where('reserva_id').equals(id).count()) > 0)
      return true;
    const pendientes = await db.ingresos_pendientes.toArray();
    return pendientes.some(
      (p) =>
        p.qr_payload?.reserva_id != null &&
        String(p.qr_payload.reserva_id) === id
    );
  },

  /**
   * Ingreso manual de una reserva web (29.1): el guardia carga el código del QR y, ya verificado,
   * el ingreso queda vinculado a esa reserva. Se usa el jti del QR y no uno nuevo, así el mismo
   * QR no puede entrar dos veces (escaneado o cargado a mano) y el servidor lo reconoce como el mismo.
   * La cantidad de personas sale del QR, no de lo que escriba el guardia.
   */
  async registrarIngresoManualConReserva(
    dni: string,
    nombre: string,
    qr: IJwtPayload,
    montoCobrado = 0,
    formaPago: FormaPago = FORMA_PAGO_POR_DEFECTO
  ): Promise<string> {
    if (await this.reservaYaIngreso(qr.reserva_id)) {
      throw new Error('RESERVA_YA_INGRESADA: Esta reserva ya fue ingresada.');
    }

    const payloadManual = {
      dni,
      nombre,
      tipo_ingreso: 'MANUAL',
      tipo_visita: 'Manual con Reserva',
      reserva_id: String(qr.reserva_id),
      cantidad_personas: qr.cantidad_personas,
      monto_cobrado: Math.round(montoCobrado * 100) / 100,
      forma_pago: formaPago,
      typ: 'manual',
    };

    await this.registrarIngresoOffline(qr.jti, payloadManual);
    return qr.jti;
  },

  // ==========================================
  // LISTA DE REVOCACIÓN (BLACKLIST)
  // ==========================================
  async agregarABlacklist(idAEliminar: string): Promise<void> {
    await db.blacklist.put({
      id: idAEliminar,
      fechaCancelacion: new Date().toISOString()
    });
  },

  /**
   * Reemplaza la lista local por la que mandó el servidor, en una sola transacción:
   * o queda la lista nueva completa o sigue la anterior. Así las reservas que ya pasaron
   * (o que dejaron de estar canceladas) se van solas en la siguiente sincronización.
   */
  async reemplazarBlacklist(ids: string[]): Promise<void> {
    const fechaDescarga = new Date().toISOString();
    await db.transaction('rw', db.blacklist, async () => {
      await db.blacklist.clear();
      await db.blacklist.bulkPut(ids.map((id) => ({ id, fechaCancelacion: fechaDescarga })));
    });
  },

  async verificarAccesoRevocado(idEscaneado: string): Promise<boolean> {
    const registro = await db.blacklist.get(idEscaneado);
    return registro !== undefined; 
  }
};