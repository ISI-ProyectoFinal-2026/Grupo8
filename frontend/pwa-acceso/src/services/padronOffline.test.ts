// @vitest-environment jsdom

import 'fake-indexeddb/auto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTH_EXPIRED_EVENT } from '@/context/AuthContext';
import { db } from '../db/db';
import { armarPadron } from '../lib/padronSocios';
import { dbService } from './dbService';
import { sincronizarPadron } from './padronOffline';

const respuesta = (cuerpo: unknown) => ({
  ok: true,
  status: 200,
  json: async () => cuerpo,
});

const FILAS = [
  { dni: '30111222', membresia_vence: '2026-12-31' },
  { dni: '30111223', membresia_vence: '2026-10-01' },
];

describe('Padrón de socios descargado al dispositivo (29.5)', () => {
  beforeEach(async () => {
    await db.configuracion.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await db.configuracion.clear();
  });

  it('sin nada descargado, no hay padrón', async () => {
    expect(await dbService.obtenerPadronSocios()).toBeNull();
  });

  it('descarga el padrón con el token del guardia y lo guarda por DNI', async () => {
    await dbService.guardarSesion('token-del-guardia', 'SEGURIDAD');
    const fetchFalso = vi.fn().mockResolvedValue(respuesta(FILAS));
    vi.stubGlobal('fetch', fetchFalso);

    await expect(sincronizarPadron()).resolves.toBe(true);

    const guardado = await dbService.obtenerPadronSocios();
    expect(guardado?.socios).toEqual({
      '30111222': '2026-12-31',
      '30111223': '2026-10-01',
    });
    expect(Number.isNaN(Date.parse(guardado!.descargado_en))).toBe(false);
    expect(String(fetchFalso.mock.calls[0][0])).toContain('/socios/padron');
    expect(fetchFalso.mock.calls[0][1].headers).toEqual({
      Authorization: 'Bearer token-del-guardia',
    });
  });

  it('un padrón vacío es válido y reemplaza al anterior', async () => {
    await dbService.guardarPadronSocios(armarPadron(FILAS));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta([])));

    await expect(sincronizarPadron()).resolves.toBe(true);

    expect((await dbService.obtenerPadronSocios())?.socios).toEqual({});
  });

  it('sin red conserva el padrón guardado y no lanza', async () => {
    const previo = armarPadron(FILAS);
    await dbService.guardarPadronSocios(previo);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );

    await expect(sincronizarPadron()).resolves.toBe(false);
    expect(await dbService.obtenerPadronSocios()).toEqual(previo);
  });

  it('con un error del servidor conserva el padrón guardado', async () => {
    const previo = armarPadron(FILAS);
    await dbService.guardarPadronSocios(previo);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
    );

    await expect(sincronizarPadron()).resolves.toBe(false);
    expect(await dbService.obtenerPadronSocios()).toEqual(previo);
  });

  it('con 401 pide iniciar sesión de nuevo y conserva el padrón', async () => {
    const previo = armarPadron(FILAS);
    await dbService.guardarPadronSocios(previo);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: false, status: 401, json: async () => ({}) })
    );
    const escuchador = vi.fn();
    window.addEventListener(AUTH_EXPIRED_EVENT, escuchador);

    await expect(sincronizarPadron()).resolves.toBe(false);

    window.removeEventListener(AUTH_EXPIRED_EVENT, escuchador);
    expect(escuchador).toHaveBeenCalledTimes(1);
    expect(await dbService.obtenerPadronSocios()).toEqual(previo);
  });

  it.each([
    ['no es una lista', { detail: 'otro' }],
    ['una fila sin DNI', [{ membresia_vence: '2026-12-31' }]],
    ['un vencimiento que no es fecha', [{ dni: '1', membresia_vence: 'x' }]],
  ])(
    'una respuesta inválida (%s) no pisa el padrón guardado',
    async (_motivo, cuerpo) => {
      const previo = armarPadron(FILAS);
      await dbService.guardarPadronSocios(previo);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta(cuerpo)));

      await expect(sincronizarPadron()).resolves.toBe(false);
      expect(await dbService.obtenerPadronSocios()).toEqual(previo);
    }
  );
});
