// @vitest-environment jsdom

import 'fake-indexeddb/auto';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_EXPIRED_EVENT } from '@/context/AuthContext';
import { db } from '../db/db';
import { dbService, MAX_HISTORIAL } from './dbService';
import { EVENTO_OCUPACION_ACTUALIZADA } from '../lib/eventosSync';
import {
  CLAVE_ULTIMA_SINCRONIZACION,
  MENSAJE_SESION,
  syncService,
  TIEMPO_MAXIMO_BULK_SYNC_MS,
} from './syncService';

/**
 * Issue 8.4 — Comportamiento Offline/Online (integration tests).
 *
 * Reutiliza el flujo real del proyecto:
 * - Registro local: dbService.registrarIngresoManual (nunca toca la red).
 * - Envío/sincronización: syncService.sincronizarIngresosPendientes.
 * - Trigger de reconexión: el evento 'online' registrado por
 *   syncService.iniciarBackgroundSync (el mismo que usa App.tsx).
 * - Almacenamiento: Dexie sobre fake-indexeddb (misma estrategia que 8.3).
 *
 * Nota de arquitectura importante: en este proyecto el registro de un
 * ingreso NUNCA hace fetch (offline-first real: siempre escribe primero
 * en IndexedDB). Por eso "pérdida de conexión durante un ingreso" se
 * verifica en dos partes: (a) el registro funciona igual estando offline,
 * y (b) si en ese momento se dispara un intento real de sincronización
 * y la red falla, el registro no se pierde ni la app explota.
 */
const TOKEN_GUARDIA = 'token-del-guardia';

describe('Offline/Online integration — pérdida y recuperación de conexión (Issue 8.4)', () => {
  let originalOnLineDescriptor: PropertyDescriptor | undefined;

  function setNavigatorOnLine(value: boolean) {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value,
    });
  }

  beforeAll(() => {
    originalOnLineDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'onLine');

    // Se registra UNA sola vez para todo el archivo: iniciarBackgroundSync
    // no expone forma de remover el listener 'online' ni el setInterval
    // que crea (no guarda referencias, no devuelve ids). Llamarla en cada
    // test acumularía listeners duplicados y dispararía múltiples
    // sincronizaciones por cada evento 'online' disparado.
    syncService.iniciarBackgroundSync();
  });

  afterAll(() => {
    if (originalOnLineDescriptor) {
      Object.defineProperty(window.navigator, 'onLine', originalOnLineDescriptor);
    }
  });

  beforeEach(async () => {
    await db.ingresos_pendientes.clear();
    await db.configuracion.clear();
    setNavigatorOnLine(true);
    syncService.isSyncing = false;
    // bulk-sync exige la sesión del guardia, que vive en IndexedDB (28.2): se simula una abierta
    await dbService.guardarSesion(TOKEN_GUARDIA, 'SEGURIDAD');

    // Mock de fetch por defecto: éxito "vacío". Actúa como red de
    // seguridad: si un reintento con backoff agendado por un test anterior
    // (setTimeout real, no controlado por fake timers) llegara a
    // dispararse durante otro test, pega contra un mock inocuo en vez de
    // corromper las aserciones del test en curso.
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ sincronizados_jti: [], errores: [] }),
    }) as unknown as typeof fetch;
  });

  afterEach(async () => {
    vi.useRealTimers();
    await db.ingresos_pendientes.clear();
    await db.configuracion.clear();
    setNavigatorOnLine(true);
    syncService.isSyncing = false;
    vi.restoreAllMocks();
  });

  it('Test 3 — pérdida de conexión durante un ingreso: se registra en ingresos_pendientes y la falla de red no rompe la app', async () => {
    // 1. Estado inicial online
    setNavigatorOnLine(true);

    // 2. Pérdida de conexión (el proyecto no escucha 'offline' hoy, pero
    // se simula igual por completitud del escenario descripto).
    setNavigatorOnLine(false);
    window.dispatchEvent(new Event('offline'));

    // 3. Registrar un ingreso con el flujo REAL de la app. Funciona igual
    // estando offline porque nunca toca la red (ver nota de arquitectura).
    await dbService.registrarIngresoManual('40123456', 'Visitante Offline', 0, 'Espontaneo');

    const pendientesAntes = await db.ingresos_pendientes.toArray();
    expect(pendientesAntes).toHaveLength(1);

    // 4-5. Mientras la conexión sigue caída, se intenta sincronizar
    // (flujo real de syncService) y la petición falla con un error de red.
    (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new TypeError('Failed to fetch')
    );

    // El error debe ser interceptado por el manejo existente: la promesa
    // no debe rechazar hacia afuera (no produce excepción no controlada).
    await expect(syncService.sincronizarIngresosPendientes()).resolves.toBeUndefined();

    // 6-7. El ingreso sigue en ingresos_pendientes con su estructura real.
    const pendientesDespues = await db.ingresos_pendientes.toArray();
    expect(pendientesDespues).toHaveLength(1);

    const registro = pendientesDespues[0];
    expect(registro.qr_payload.dni).toBe('40123456');
    expect(registro.fecha_escaneo).toBeInstanceOf(Date);
    expect(registro.sincronizado).toBe(false);
  });

  it('Test 4 — recuperación de conexión: el evento "online" dispara syncService y la cola queda vacía (respetando FIFO)', async () => {
    // 1. Preparamos ingresos pendientes con timestamps distintos, offline.
    setNavigatorOnLine(false);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T10:00:00.000Z'));
    await dbService.registrarIngresoManual('10000000', 'Ingreso A', 0, 'Espontaneo'); // A

    vi.setSystemTime(new Date('2026-01-01T10:05:00.000Z'));
    await dbService.registrarIngresoManual('20000000', 'Ingreso B', 0, 'Espontaneo'); // B

    vi.setSystemTime(new Date('2026-01-01T10:02:00.000Z'));
    await dbService.registrarIngresoManual('30000000', 'Ingreso C', 0, 'Espontaneo'); // C
    vi.useRealTimers();

    // 3. Confirmamos que existen registros pendientes antes de sincronizar.
    const pendientesAntes = await db.ingresos_pendientes.toArray();
    expect(pendientesAntes).toHaveLength(3);

    // Mock de fetch exitoso que refleja los jti realmente recibidos en el
    // body armado por syncService (integración real, no un mock ciego).
    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, options: RequestInit) => {
      const body = JSON.parse(options.body as string) as { ingresos: Array<{ jti: string }> };
      const jtisRecibidos = body.ingresos.map((i) => i.jti);
      return {
        ok: true,
        json: async () => ({ sincronizados_jti: jtisRecibidos, errores: [] }),
      };
    }) as unknown as typeof fetch;

    // 4. Se restaura la conexión.
    setNavigatorOnLine(true);

    // 5. Disparamos el MISMO trigger real que usa la app: el evento
    // 'online', escuchado por syncService.iniciarBackgroundSync (ya
    // registrado en beforeAll).
    window.dispatchEvent(new Event('online'));

    // 6-7. Esperamos a que el envío real se complete (el listener no es
    // awaited por dispatchEvent, así que se polea con vi.waitFor).
    // Después del envío la app también pide la ocupación real (30.2): se cuentan solo los envíos
    const envios = () =>
      (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) =>
        String(url).endsWith('/api/v1/ingresos/bulk-sync')
      ).length;
    await vi.waitFor(() => {
      expect(envios()).toBe(1);
    }, { timeout: 2000 });

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const bodyEnviado = JSON.parse(
      fetchMock.mock.calls[0][1].body as string
    ) as { ingresos: Array<{ dni: string }> };
    const ordenEnviado = bodyEnviado.ingresos.map((i) => i.dni);

    // Orden FIFO real (A 10:00 -> C 10:02 -> B 10:05), heredado de la
    // corrección de dbService.obtenerPendientesSincronizacion (Issue 8.3).
    expect(ordenEnviado).toEqual(['10000000', '30000000', '20000000']); // A -> C -> B

    // 8. Tras una sincronización exitosa, la cola local queda vacía.
    await vi.waitFor(async () => {
      const pendientesDespues = await db.ingresos_pendientes.toArray();
      expect(pendientesDespues).toHaveLength(0);
    });
  });

  it('Test 5 — fallo durante la sincronización: los ingresos pendientes existentes no se pierden', async () => {
    // Ingresos ya en cola (simulando que quedaron de una caída anterior).
    await dbService.registrarIngresoManual('50000000', 'Ingreso Pendiente 1', 0, 'Espontaneo');
    await dbService.registrarIngresoManual('60000000', 'Ingreso Pendiente 2', 1, 'Espontaneo');

    const pendientesAntes = await db.ingresos_pendientes.toArray();
    expect(pendientesAntes).toHaveLength(2);

    // Se recupera la conexión, pero la petición de sincronización falla.
    setNavigatorOnLine(true);
    globalThis.fetch = vi.fn().mockRejectedValueOnce(
      new TypeError('Failed to fetch')
    ) as unknown as typeof fetch;

    await expect(syncService.sincronizarIngresosPendientes()).resolves.toBeUndefined();

    // Los registros se conservan intactos y sin marcar como sincronizados,
    // disponibles para el mecanismo de reintentos YA EXISTENTE (no se
    // agrega ningún retry nuevo, solo se prueba el actual).
    const pendientesDespues = await db.ingresos_pendientes.toArray();
    expect(pendientesDespues).toHaveLength(2);
    expect(pendientesDespues.every((p) => p.sincronizado === false)).toBe(true);

    const dnis = pendientesDespues.map((p) => p.qr_payload.dni);
    expect(dnis).toEqual(expect.arrayContaining(['50000000', '60000000']));
  });

  it('Test 6 — el manual viaja con tipo_ingreso MANUAL, personas, monto, nombre y dni', async () => {
  await dbService.registrarIngresoManual('40123456', 'Visitante Efectivo', 2, 'Espontaneo', 4500.5);

  await syncService.sincronizarIngresosPendientes();

  const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
  const { ingresos } = JSON.parse(fetchMock.mock.calls[0][1].body as string);
  expect(ingresos[0]).toMatchObject({
    tipo_ingreso: 'MANUAL',
    cantidad_personas: 3,
    monto_cobrado: 4500.5,
    nombre: 'Visitante Efectivo',
    dni: '40123456',
  });
  expect(ingresos[0].jti).toMatch(/^manual-[0-9a-f-]{36}$/);
  });

  it('Test 6b — la forma de pago viaja en el manual; un ingreso viejo sin forma de pago viaja como EFECTIVO (29.3)', async () => {
    await dbService.registrarIngresoManual('40123456', 'Con Transferencia', 0, 'Espontaneo', 3000, 'TRANSFERENCIA');
    await dbService.registrarIngresoManual('40123457', 'Anterior', 0, 'Espontaneo', 1000);
    // Un ingreso guardado antes de la 29.3 no trae forma_pago en la cola
    const [, anterior] = await db.ingresos_pendientes.toArray();
    const sinForma: Record<string, unknown> = { ...anterior.qr_payload };
    delete sinForma.forma_pago;
    await db.ingresos_pendientes.update(anterior.id!, {
      qr_payload: sinForma as unknown as typeof anterior.qr_payload,
    });

    await syncService.sincronizarIngresosPendientes();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const { ingresos } = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(ingresos.map((i: { forma_pago: string }) => i.forma_pago)).toEqual([
      'TRANSFERENCIA',
      'EFECTIVO',
    ]);
  });

  it('Test 6c — los DNI de los socios viajan en el ingreso manual; sin ellos va una lista vacía (29.5)', async () => {
    await dbService.registrarIngresoManual('40123456', 'Con Socios', 1, 'Espontaneo', 8000, 'EFECTIVO', ['40123456', '30111222']);
    await dbService.registrarIngresoManual('40123457', 'Sin Socios', 0, 'Espontaneo', 5000);

    await syncService.sincronizarIngresosPendientes();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const { ingresos } = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(ingresos.map((i: { dnis_socios: string[] }) => i.dnis_socios)).toEqual([
      ['40123456', '30111222'],
      [],
    ]);
  });

 it('Test 7 — éxito parcial: solo se borran de la cola los confirmados por el servidor', async () => {
    await dbService.registrarIngresoManual('11111111', 'Uno', 0, 'Espontaneo', 100);
    await dbService.registrarIngresoManual('22222222', 'Dos', 0, 'Espontaneo', 100);

    globalThis.fetch = vi.fn().mockImplementation(async (_url: string, options: RequestInit) => {
      const { ingresos } = JSON.parse(options.body as string) as { ingresos: Array<{ jti: string }> };
      return {
        ok: true,
        json: async () => ({
          procesados: 1,
          conflictos: 0,
          sincronizados_jti: [ingresos[0].jti],
          errores: [{ indice: 1, jti: ingresos[1].jti, motivo: 'dni: inválido' }],
        }),
      };
    }) as unknown as typeof fetch;

    await syncService.sincronizarIngresosPendientes();

    const restantes = await db.ingresos_pendientes.toArray();
    expect(restantes).toHaveLength(1);
    expect(restantes[0].qr_payload.dni).toBe('22222222');
  });

  it('Test 7b — éxito parcial en el historial: el confirmado pasa a sincronizado y el rechazado sigue pendiente (26.2)', async () => {
    await db.historial.clear();
    await dbService.registrarIngresoManual('11111111', 'Uno', 0, 'Espontaneo', 100);
    await dbService.registrarIngresoManual('22222222', 'Dos', 1, 'Espontaneo', 100);
    const [primero, segundo] = (await dbService.obtenerPendientesSincronizacion()).map((p) => p.jti);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        procesados: 1,
        conflictos: 0,
        sincronizados_jti: [primero],
        errores: [{ indice: 1, jti: segundo, motivo: 'dni: inválido' }],
      }),
    }) as unknown as typeof fetch;

    await syncService.sincronizarIngresosPendientes();

    const estados = Object.fromEntries((await db.historial.toArray()).map((f) => [f.jti, f.estado]));
    expect(estados).toEqual({ [primero]: 'sincronizado', [segundo]: 'pendiente' });
    await db.historial.clear();
  });

  it('Test 7c — un ingreso que ya salió del historial por el recorte se sigue enviando (26.2)', async () => {
    await db.historial.clear();
    for (let i = 0; i <= MAX_HISTORIAL; i++) {
      await dbService.registrarIngresoManual(String(10000000 + i), `Visitante ${i}`, 0, 'Espontaneo');
    }
    const masViejo = (await dbService.obtenerPendientesSincronizacion())[0].jti;
    expect(await db.historial.where('jti').equals(masViejo).count()).toBe(0);

    const fetchMock = vi.fn().mockImplementation(async (_url: string, options: RequestInit) => {
      const { ingresos } = JSON.parse(options.body as string) as { ingresos: Array<{ jti: string }> };
      return { ok: true, json: async () => ({ sincronizados_jti: ingresos.map((i) => i.jti), errores: [] }) };
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await syncService.sincronizarIngresosPendientes();

    const enviados = JSON.parse(fetchMock.mock.calls[0][1].body as string).ingresos.map((i: { jti: string }) => i.jti);
    expect(enviados).toHaveLength(MAX_HISTORIAL + 1);
    expect(enviados[0]).toBe(masViejo);
    expect(await db.ingresos_pendientes.count()).toBe(0);
    expect(await db.historial.filter((f) => f.estado === 'pendiente').count()).toBe(0);
    await db.historial.clear();
  });

  it('Test 8 — un reintento reenvía el mismo jti (no se genera uno nuevo)', async () => {
    await dbService.registrarIngresoManual('33333333', 'Reintento', 0, 'Espontaneo', 50);

    globalThis.fetch = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')) as unknown as typeof fetch;
    await syncService.sincronizarIngresosPendientes();
    const jtiPrimerEnvio = (await db.ingresos_pendientes.toArray())[0].jti;

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ procesados: 0, conflictos: 0, sincronizados_jti: [], errores: [] }),
    }) as unknown as typeof fetch;
    await syncService.sincronizarIngresosPendientes();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const { ingresos } = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(ingresos[0].jti).toBe(jtiPrimerEnvio);
  });


  it('Test 9 — todos los ingresos viajan con el mismo dispositivo_id', async () => {
    await dbService.registrarIngresoManual('11111111', 'Uno', 0, 'Espontaneo', 10);
    await dbService.registrarIngresoManual('22222222', 'Dos', 0, 'Espontaneo', 10);

    await syncService.sincronizarIngresosPendientes();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const { ingresos } = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(ingresos[0].dispositivo_id).toMatch(/^dispositivo-[0-9a-f-]{36}$/);
    expect(ingresos[1].dispositivo_id).toBe(ingresos[0].dispositivo_id);
  });
  // ---------- Autenticación de bulk-sync (Issue 13.5) ----------

  function responder(status: number) {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: status < 400,
      status,
      json: async () => ({}),
    }) as unknown as typeof fetch;
    return globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
  }

  // ---------- Última sincronización (26.3) ----------

  it('Test 9b — con respuesta OK guarda la hora de la última sincronización, aunque haya éxito parcial', async () => {
    await dbService.registrarIngresoManual('11111111', 'Uno', 0, 'Espontaneo', 10);
    const [pendiente] = await dbService.obtenerPendientesSincronizacion();
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ sincronizados_jti: [], errores: [{ indice: 0, jti: pendiente.jti, motivo: 'dni' }] }),
    }) as unknown as typeof fetch;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-16T05:30:15.000Z'));

    await syncService.sincronizarIngresosPendientes();

    expect(await dbService.obtenerConfiguracion(CLAVE_ULTIMA_SINCRONIZACION)).toBe('2026-11-16T05:30:15.000Z');
    expect((await syncService.obtenerUltimaSincronizacion())?.toISOString()).toBe('2026-11-16T05:30:15.000Z');
  });

  it.each([500, 401, 403])('Test 9c — con HTTP %i no cambia la última sincronización', async (status) => {
    await dbService.guardarConfiguracion(CLAVE_ULTIMA_SINCRONIZACION, '2026-11-15T10:00:00.000Z');
    await dbService.registrarIngresoManual('11111111', 'Uno', 0, 'Espontaneo', 10);
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status, json: async () => ({}) }) as unknown as typeof fetch;
    // Evita que el reintento con backoff quede agendado para otro test
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => 0) as never);

    await syncService.sincronizarIngresosPendientes();

    expect(await dbService.obtenerConfiguracion(CLAVE_ULTIMA_SINCRONIZACION)).toBe('2026-11-15T10:00:00.000Z');
  });

  it('Test 9d — sin una sincronización previa, obtenerUltimaSincronizacion devuelve null', async () => {
    expect(await syncService.obtenerUltimaSincronizacion()).toBeNull();
  });

  it('Test 9e — iniciarBackgroundSync es idempotente: volver a llamarlo no suma listeners (26.4)', () => {
    const agregar = vi.spyOn(window, 'addEventListener');
    const intervalo = vi.spyOn(globalThis, 'setInterval');

    // Ya se llamó en beforeAll: cada vez que se monta el marco de la app se vuelve a llamar
    syncService.iniciarBackgroundSync();
    syncService.iniciarBackgroundSync();

    expect(agregar.mock.calls.some(([evento]) => evento === 'online')).toBe(false);
    expect(intervalo).not.toHaveBeenCalled();
  });

  it('Test 10 — bulk-sync viaja con el token del guardia en el header Authorization', async () => {
    await dbService.registrarIngresoManual('11111111', 'Con Token', 0, 'Espontaneo', 10);

    await syncService.sincronizarIngresosPendientes();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${TOKEN_GUARDIA}`);
  });

  it('Test 11 — sin sesión no se envía nada y la cola queda intacta', async () => {
    await dbService.eliminarSesion();
    await dbService.registrarIngresoManual('22222222', 'Sin Sesion', 0, 'Espontaneo', 10);

    await syncService.sincronizarIngresosPendientes();

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(await db.ingresos_pendientes.toArray()).toHaveLength(1);
    expect(syncService.isSyncing).toBe(false);
  });

  it('Test 12 — un 401 pausa la sincronización: conserva la cola, no reintenta y cierra la sesión', async () => {
    await dbService.registrarIngresoManual('33333333', 'Token Vencido', 0, 'Espontaneo', 10);
    const fetchMock = responder(401);
    const sesionVencida = vi.fn();
    const avisos: string[] = [];
    window.addEventListener(AUTH_EXPIRED_EVENT, sesionVencida);
    const escuchar = (e: Event) => avisos.push((e as CustomEvent).detail.detalles?.mensaje ?? '');
    window.addEventListener('sync-status', escuchar);
    const temporizador = vi.spyOn(globalThis, 'setTimeout');

    await syncService.sincronizarIngresosPendientes();

    window.removeEventListener(AUTH_EXPIRED_EVENT, sesionVencida);
    window.removeEventListener('sync-status', escuchar);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // El aviso viaja con el evento para que el login del guardia lo muestre (26.3)
    expect((sesionVencida.mock.calls[0][0] as CustomEvent).detail).toEqual({ mensaje: MENSAJE_SESION });
    expect(temporizador.mock.calls.some(([, demora]) => demora === 5000)).toBe(false);
    expect(await db.ingresos_pendientes.toArray()).toHaveLength(1);
    expect(sesionVencida).toHaveBeenCalledTimes(1);
    expect(avisos.some((m) => /iniciá sesión de nuevo/i.test(m))).toBe(true);
    expect(syncService.isSyncing).toBe(false);
  });

  it('Test 13 — un 403 también conserva la cola y no cierra la sesión', async () => {
    await dbService.registrarIngresoManual('44444444', 'Sin Permiso', 0, 'Espontaneo', 10);
    const fetchMock = responder(403);
    const sesionVencida = vi.fn();
    window.addEventListener(AUTH_EXPIRED_EVENT, sesionVencida);

    await syncService.sincronizarIngresosPendientes();

    window.removeEventListener(AUTH_EXPIRED_EVENT, sesionVencida);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await db.ingresos_pendientes.toArray()).toHaveLength(1);
    expect(sesionVencida).not.toHaveBeenCalled();
  });

  it('Test 14 — después de volver a iniciar sesión, la cola pendiente se sincroniza', async () => {
    await dbService.registrarIngresoManual('55555555', 'Reanuda', 0, 'Espontaneo', 10);
    responder(401);
    await syncService.sincronizarIngresosPendientes();
    expect(await db.ingresos_pendientes.toArray()).toHaveLength(1);

    // El guardia inicia sesión de nuevo y el siguiente intento ya viaja con el token nuevo
    await dbService.guardarSesion('token-nuevo', 'SEGURIDAD');
    const jti = (await db.ingresos_pendientes.toArray())[0].jti;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ procesados: 1, conflictos: 0, sincronizados_jti: [jti], errores: [] }),
    }) as unknown as typeof fetch;

    await syncService.sincronizarIngresosPendientes();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer token-nuevo');
    expect(await db.ingresos_pendientes.toArray()).toHaveLength(0);
  });
    // ---------- Personas por ingreso con QR ----------

  // Guarda en la cola un QR tal como lo deja ControlAcceso: el payload completo del token
  async function encolarQR(jti: string, payload: Record<string, unknown>, fecha = new Date()) {
    await db.ingresos_pendientes.add({ jti, qr_payload: payload, fecha_escaneo: fecha, sincronizado: false });
  }

  const RESERVA_QR = '3f2b8c1e-5d4a-4b6f-9a7e-1c2d3e4f5a6b';

  it('Test 15 — el QR viaja con la cantidad de personas que trae su payload', async () => {
    await encolarQR('jti-qr-1', {
      jti: 'jti-qr-1',
      reserva_id: RESERVA_QR,
      camping_id: 'CAMP-01',
      cantidad_personas: 4,
      typ: 'visitante',
    });

    await syncService.sincronizarIngresosPendientes();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const { ingresos } = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(ingresos[0]).toMatchObject({
      tipo_ingreso: 'QR',
      jti: 'jti-qr-1',
      reserva_id: RESERVA_QR,
      cantidad_personas: 4,
    });
    expect(ingresos[0]).not.toHaveProperty('monto_cobrado');
  });

  it('Test 16 — en un lote mixto cada ingreso lleva su propia cantidad', async () => {
    await encolarQR('jti-qr-2', { jti: 'jti-qr-2', reserva_id: RESERVA_QR, cantidad_personas: 5, typ: 'socio' }, new Date(Date.now() - 60_000));
    await dbService.registrarIngresoManual('40123456', 'Visitante Efectivo', 1, 'Espontaneo', 1000);

    await syncService.sincronizarIngresosPendientes();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const { ingresos } = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(ingresos).toHaveLength(2);
    expect(ingresos[0]).toMatchObject({ tipo_ingreso: 'QR', cantidad_personas: 5 });
    expect(ingresos[1]).toMatchObject({ tipo_ingreso: 'MANUAL', cantidad_personas: 2 });
  });

  it('Test 17 — un QR viejo de la cola sin cantidad se sigue enviando con 1 persona', async () => {
    await encolarQR('jti-qr-viejo', { jti: 'jti-qr-viejo', reserva_id: RESERVA_QR, typ: 'visitante' });

    await syncService.sincronizarIngresosPendientes();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const { ingresos } = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(ingresos[0]).toMatchObject({ tipo_ingreso: 'QR', cantidad_personas: 1 });
  });
});

describe('Ocupación real después de sincronizar (30.2)', () => {
  const ocupacionDelServidor = (ocupacion_actual: number) => ({
    ok: true,
    json: async () => ({ ocupacion_actual, capacidad_maxima: 100, buffer_offline: 5 }),
  });

  /** fetch que responde bulk-sync confirmando todo lo recibido y /ocupacion con el valor dado. */
  function servidorQueConfirma(ocupacion: number, rechazar: string[] = []) {
    const fetchMock = vi.fn().mockImplementation(async (url: string, opciones: RequestInit) => {
      if (String(url).endsWith('/api/v1/ocupacion')) return ocupacionDelServidor(ocupacion);
      const { ingresos } = JSON.parse(opciones.body as string) as { ingresos: Array<{ jti: string; dni?: string }> };
      const aceptados = ingresos.filter((i) => !rechazar.includes(i.dni ?? ''));
      return {
        ok: true,
        json: async () => ({
          sincronizados_jti: aceptados.map((i) => i.jti),
          errores: ingresos
            .filter((i) => rechazar.includes(i.dni ?? ''))
            .map((i, indice) => ({ indice, jti: i.jti, motivo: 'rechazado' })),
        }),
      };
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  beforeEach(async () => {
    await db.ingresos_pendientes.clear();
    await db.configuracion.clear();
    syncService.isSyncing = false;
    await dbService.guardarSesion(TOKEN_GUARDIA, 'SEGURIDAD');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.ingresos_pendientes.clear();
    await db.configuracion.clear();
    syncService.isSyncing = false;
  });

  it('al sincronizar, el contador local se reemplaza por la ocupación real del servidor', async () => {
    // El contador del celular venía en 2 (sus propios escaneos); el servidor cuenta 40 en total
    await dbService.registrarIngresoManual('11111111', 'Ana', 1, 'Espontaneo');
    expect(await dbService.obtenerOcupacion()).toBe(2);
    const fetchMock = servidorQueConfirma(40);

    await syncService.sincronizarIngresosPendientes();

    expect(await dbService.obtenerOcupacion()).toBe(40);
    // Primero se envía el lote y recién después se pide la ocupación, ya con lo enviado contado
    expect(fetchMock.mock.calls.map(([url]) => String(url).split('/api/v1/')[1])).toEqual([
      'ingresos/bulk-sync',
      'ocupacion',
    ]);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe(`Bearer ${TOKEN_GUARDIA}`);
  });

  it('lo que el servidor rechazó sigue en la cola y se suma a la ocupación real', async () => {
    await dbService.registrarIngresoManual('11111111', 'Ana', 1, 'Espontaneo'); // 2 personas
    await dbService.registrarIngresoManual('22222222', 'Beto', 2, 'Espontaneo'); // 3 personas
    servidorQueConfirma(10, ['22222222']);

    await syncService.sincronizarIngresosPendientes();

    expect(await dbService.contarIngresosPendientes()).toBe(1);
    expect(await dbService.obtenerOcupacion()).toBe(10 + 3);
  });

  it('con la cola vacía igual lee la ocupación real y guarda la hora de la sincronización', async () => {
    await dbService.guardarConfiguracion('ocupacion_actual', '7');
    const fetchMock = servidorQueConfirma(25);

    await syncService.sincronizarIngresosPendientes();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await dbService.obtenerOcupacion()).toBe(25);
    expect(await syncService.obtenerUltimaSincronizacion()).toBeInstanceOf(Date);
  });

  it('avisa a la pantalla del escáner para que vuelva a leer el contador', async () => {
    servidorQueConfirma(25);
    const aviso = vi.fn();
    window.addEventListener(EVENTO_OCUPACION_ACTUALIZADA, aviso);

    await syncService.sincronizarIngresosPendientes();

    window.removeEventListener(EVENTO_OCUPACION_ACTUALIZADA, aviso);
    expect(aviso).toHaveBeenCalledTimes(1);
  });

  it('si no se puede leer la ocupación, el envío igual cuenta como hecho y el contador queda igual', async () => {
    await dbService.registrarIngresoManual('11111111', 'Ana', 1, 'Espontaneo');
    globalThis.fetch = vi.fn().mockImplementation(async (url: string, opciones: RequestInit) => {
      if (String(url).endsWith('/api/v1/ocupacion')) throw new TypeError('Failed to fetch');
      const { ingresos } = JSON.parse(opciones.body as string) as { ingresos: Array<{ jti: string }> };
      return { ok: true, json: async () => ({ sincronizados_jti: ingresos.map((i) => i.jti), errores: [] }) };
    }) as unknown as typeof fetch;

    await syncService.sincronizarIngresosPendientes();

    expect(await dbService.contarIngresosPendientes()).toBe(0);
    expect(await dbService.obtenerOcupacion()).toBe(2);
    // No se reintentó el envío por el fallo de la ocupación
    expect(
      (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) =>
        String(url).endsWith('/bulk-sync')
      )
    ).toHaveLength(1);
  });

  it('una respuesta inválida no pisa el contador', async () => {
    await dbService.guardarConfiguracion('ocupacion_actual', '7');
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ocupacion_actual: 'mucha' }),
    }) as unknown as typeof fetch;

    await expect(syncService.actualizarOcupacion()).resolves.toBe(false);

    expect(await dbService.obtenerOcupacion()).toBe(7);
  });

  it('sin sesión del guardia no consulta nada', async () => {
    await dbService.eliminarSesion();
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(syncService.actualizarOcupacion()).resolves.toBe(false);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('si el servidor dice que la sesión venció, se cierra la sesión', async () => {
    const sesionVencida = vi.fn();
    window.addEventListener(AUTH_EXPIRED_EVENT, sesionVencida);
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ detail: 'Token vencido' }),
    }) as unknown as typeof fetch;

    await expect(syncService.actualizarOcupacion()).resolves.toBe(false);

    window.removeEventListener(AUTH_EXPIRED_EVENT, sesionVencida);
    expect(sesionVencida).toHaveBeenCalledTimes(1);
  });

  it('sincronizarAhora con la cola vacía lee la ocupación y avisa "completado" con 0 enviados', async () => {
    servidorQueConfirma(12);
    const estados: Array<{ estado: string; detalles?: { cantidad?: number } }> = [];
    const escuchar = (e: Event) => estados.push((e as CustomEvent).detail);
    window.addEventListener('sync-status', escuchar);

    await syncService.sincronizarAhora();

    window.removeEventListener('sync-status', escuchar);
    expect(await dbService.obtenerOcupacion()).toBe(12);
    expect(estados).toEqual([{ estado: 'completado', detalles: { cantidad: 0 } }]);
  });

  it('sincronizarAhora con la cola vacía y sin red avisa el error', async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;
    const estados: Array<{ estado: string; detalles?: { mensaje?: string } }> = [];
    const escuchar = (e: Event) => estados.push((e as CustomEvent).detail);
    window.addEventListener('sync-status', escuchar);

    await syncService.sincronizarAhora();

    window.removeEventListener('sync-status', escuchar);
    expect(estados).toHaveLength(1);
    expect(estados[0].estado).toBe('error');
    expect(estados[0].detalles?.mensaje).toContain('No se pudo actualizar la ocupación');
    expect(syncService.isSyncing).toBe(false);
  });

  it('sincronizarAhora con pendientes los envía y toma la ocupación real', async () => {
    await dbService.registrarIngresoManual('11111111', 'Ana', 0, 'Espontaneo');
    servidorQueConfirma(30);

    await syncService.sincronizarAhora();

    expect(await dbService.contarIngresosPendientes()).toBe(0);
    expect(await dbService.obtenerOcupacion()).toBe(30);
  });
});


/**
 * 32.3 — Si la red queda colgada, bulk-sync se corta a los 15 s, la cola no pierde nada y el
 * reintento sigue la política de siempre (5 s, 15 s y 45 s).
 */
describe('Tiempo máximo de espera de bulk-sync (32.3)', () => {
  const RETRASOS_MS = [5_000, 15_000, 45_000];

  /** fetch que nunca responde, pero que (como el real) falla con AbortError si lo abortan. */
  function fetchColgado() {
    return vi.fn().mockImplementation(
      (_url: string, opciones: RequestInit) =>
        new Promise((_resolver, rechazar) => {
          opciones.signal?.addEventListener('abort', () => {
            rechazar(new DOMException('The operation was aborted.', 'AbortError'));
          });
        })
    );
  }

  const señalDelEnvio = (fetchMock: ReturnType<typeof vi.fn>, numeroDeEnvio: number) =>
    (fetchMock.mock.calls[numeroDeEnvio - 1][1] as RequestInit).signal as AbortSignal;

  // El setTimeout verdadero, guardado antes de que los temporizadores se simulen
  const setTimeoutReal = globalThis.setTimeout.bind(globalThis);

  /**
   * Espera (sin tocar el reloj simulado) a que el motor llegue a hacer el envío número `n`.
   * No se usa vi.waitFor porque con temporizadores simulados adelanta el reloj en cada chequeo
   * y los tiempos exactos de estas pruebas dejarían de ser exactos.
   */
  async function esperarEnvio(fetchMock: ReturnType<typeof vi.fn>, n: number) {
    for (let vuelta = 0; vuelta < 5000 && fetchMock.mock.calls.length < n; vuelta++) {
      await new Promise<void>((resolver) => setTimeoutReal(resolver, 0));
    }
    expect(fetchMock).toHaveBeenCalledTimes(n);
  }

  beforeEach(async () => {
    await db.ingresos_pendientes.clear();
    await db.configuracion.clear();
    syncService.isSyncing = false;
    await dbService.guardarSesion(TOKEN_GUARDIA, 'SEGURIDAD');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Solo se simulan los temporizadores: IndexedDB falsa necesita el resto del reloj real
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(async () => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    await db.ingresos_pendientes.clear();
    await db.configuracion.clear();
    syncService.isSyncing = false;
  });

  it('el tiempo máximo es de 15 s: por encima del p99 de un lote de 200 (8 s) y por debajo del pool del backend (30 s)', () => {
    expect(TIEMPO_MAXIMO_BULK_SYNC_MS).toBe(15_000);
    expect(TIEMPO_MAXIMO_BULK_SYNC_MS).toBeGreaterThan(8_000);
    expect(TIEMPO_MAXIMO_BULK_SYNC_MS).toBeLessThan(30_000);
  });

  it('el envío lleva una señal de aborto y no se corta antes de tiempo', async () => {
    await dbService.registrarIngresoManual('11111111', 'Cola', 0, 'Espontaneo', 10);
    const fetchMock = fetchColgado();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const envio = syncService.sincronizarIngresosPendientes();
    await esperarEnvio(fetchMock, 1);

    const señal = señalDelEnvio(fetchMock, 1);
    expect(señal).toBeInstanceOf(AbortSignal);

    await vi.advanceTimersByTimeAsync(TIEMPO_MAXIMO_BULK_SYNC_MS - 1);
    expect(señal.aborted).toBe(false);
    expect(syncService.isSyncing).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    await envio;
    expect(señal.aborted).toBe(true);
  });

  it('con el fetch colgado se aborta a los 15 s, se libera el candado, la cola queda intacta y se agenda el reintento', async () => {
    await dbService.registrarIngresoManual('22222222', 'Uno', 0, 'Espontaneo', 10);
    await dbService.registrarIngresoManual('33333333', 'Dos', 1, 'Espontaneo', 20);
    const antes = (await db.ingresos_pendientes.toArray()).map((p) => p.jti).sort();
    const fetchMock = fetchColgado();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const envio = syncService.sincronizarIngresosPendientes();
    await esperarEnvio(fetchMock, 1);
    expect(syncService.isSyncing).toBe(true);

    await vi.advanceTimersByTimeAsync(TIEMPO_MAXIMO_BULK_SYNC_MS);
    await envio;

    expect(señalDelEnvio(fetchMock, 1).aborted).toBe(true);
    expect(syncService.isSyncing).toBe(false);

    const despues = await db.ingresos_pendientes.toArray();
    expect(despues.map((p) => p.jti).sort()).toEqual(antes);
    expect(despues.every((p) => p.sincronizado === false)).toBe(true);

    // El reintento queda agendado a los 5 s y reenvía los mismos jti
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(RETRASOS_MS[0]);
    await esperarEnvio(fetchMock, 2);
    const { ingresos } = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string);
    expect(ingresos.map((i: { jti: string }) => i.jti).sort()).toEqual(antes);
  });

  it('el aviso de error de un envío cortado dice que se agotó el tiempo', async () => {
    await dbService.registrarIngresoManual('44444444', 'Aviso', 0, 'Espontaneo', 10);
    globalThis.fetch = fetchColgado() as unknown as typeof fetch;

    const envio = syncService.sincronizarIngresosPendientes();
    await esperarEnvio(globalThis.fetch as unknown as ReturnType<typeof vi.fn>, 1);
    await vi.advanceTimersByTimeAsync(TIEMPO_MAXIMO_BULK_SYNC_MS);
    await envio;

    const mensajes = vi.mocked(console.error).mock.calls.map((llamada) => String(llamada[1]));
    expect(mensajes.some((m) => m.includes('Tiempo de espera agotado (15 s)'))).toBe(true);
  });

  it('respeta la política de reintentos 5 s, 15 s y 45 s, y después pausa con un aviso', async () => {
    await dbService.registrarIngresoManual('55555555', 'Politica', 0, 'Espontaneo', 10);
    const fetchMock = fetchColgado();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const avisos: string[] = [];
    const escuchar = (e: Event) => avisos.push((e as CustomEvent).detail.estado);
    window.addEventListener('sync-status', escuchar);

    try {
      const primero = syncService.sincronizarIngresosPendientes();
      await esperarEnvio(fetchMock, 1);
      await vi.advanceTimersByTimeAsync(TIEMPO_MAXIMO_BULK_SYNC_MS);
      await primero;

      let envios = 1;
      for (const espera of RETRASOS_MS) {
        // Un milisegundo antes de la espera todavía no se reintentó
        await vi.advanceTimersByTimeAsync(espera - 1);
        expect(fetchMock).toHaveBeenCalledTimes(envios);

        await vi.advanceTimersByTimeAsync(1);
        envios += 1;
        await esperarEnvio(fetchMock, envios);
        // Cada intento vuelve a colgarse y vuelve a cortarse a los 15 s
        await vi.advanceTimersByTimeAsync(TIEMPO_MAXIMO_BULK_SYNC_MS);
        expect(señalDelEnvio(fetchMock, envios).aborted).toBe(true);
      }

      // Cuarto envío fallido: no se agenda otro y queda el aviso de pausa
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(avisos).toEqual(['iniciando', 'reintentando', 'reintentando', 'reintentando', 'error']);
      expect(syncService.isSyncing).toBe(false);
      expect(await db.ingresos_pendientes.toArray()).toHaveLength(1);
    } finally {
      window.removeEventListener('sync-status', escuchar);
    }
  });

  it('un envío que responde a tiempo limpia el temporizador y no se aborta después', async () => {
    await dbService.registrarIngresoManual('66666666', 'A tiempo', 0, 'Espontaneo', 10);
    const fetchMock = vi.fn().mockImplementation(async (url: string, opciones: RequestInit) => {
      if (String(url).endsWith('/api/v1/ocupacion')) {
        return { ok: true, json: async () => ({ ocupacion_actual: 1, capacidad_maxima: 100, buffer_offline: 5 }) };
      }
      const { ingresos } = JSON.parse(opciones.body as string) as { ingresos: Array<{ jti: string }> };
      return { ok: true, json: async () => ({ sincronizados_jti: ingresos.map((i) => i.jti), errores: [] }) };
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await syncService.sincronizarIngresosPendientes();

    const señal = señalDelEnvio(fetchMock, 1);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(TIEMPO_MAXIMO_BULK_SYNC_MS * 2);
    expect(señal.aborted).toBe(false);
    expect(syncService.isSyncing).toBe(false);
    expect((await db.ingresos_pendientes.toArray()).every((p) => p.sincronizado)).toBe(true);
  });

  it('un 401 también limpia el temporizador y libera el candado', async () => {
    await dbService.registrarIngresoManual('77777777', 'Vencido', 0, 'Espontaneo', 10);
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 401 }) as unknown as typeof fetch;

    await syncService.sincronizarIngresosPendientes();

    expect(vi.getTimerCount()).toBe(0);
    expect(syncService.isSyncing).toBe(false);
    expect(await db.ingresos_pendientes.toArray()).toHaveLength(1);
  });

  it('un error de red también limpia el temporizador de 15 s (solo queda el reintento agendado)', async () => {
    await dbService.registrarIngresoManual('88888888', 'Red', 0, 'Espontaneo', 10);
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;

    await syncService.sincronizarIngresosPendientes();

    // Un solo temporizador pendiente: el reintento a los 5 s, no el corte de 15 s
    expect(vi.getTimerCount()).toBe(1);
    expect(syncService.isSyncing).toBe(false);
  });

  it('después de cortar, se puede volver a sincronizar al instante (el candado no queda trabado)', async () => {
    await dbService.registrarIngresoManual('99999999', 'Otra vez', 0, 'Espontaneo', 10);
    const colgado = fetchColgado();
    globalThis.fetch = colgado as unknown as typeof fetch;

    const envio = syncService.sincronizarIngresosPendientes();
    await esperarEnvio(colgado, 1);
    await vi.advanceTimersByTimeAsync(TIEMPO_MAXIMO_BULK_SYNC_MS);
    await envio;

    const sano = vi.fn().mockImplementation(async (url: string, opciones: RequestInit) => {
      if (String(url).endsWith('/api/v1/ocupacion')) {
        return { ok: true, json: async () => ({ ocupacion_actual: 1, capacidad_maxima: 100, buffer_offline: 5 }) };
      }
      const { ingresos } = JSON.parse(opciones.body as string) as { ingresos: Array<{ jti: string }> };
      return { ok: true, json: async () => ({ sincronizados_jti: ingresos.map((i) => i.jti), errores: [] }) };
    });
    globalThis.fetch = sano as unknown as typeof fetch;

    await syncService.sincronizarIngresosPendientes();

    expect(sano).toHaveBeenCalled();
    const pendientes = await db.ingresos_pendientes.toArray();
    expect(pendientes.every((p) => p.sincronizado === true)).toBe(true);
  });
});
