// @vitest-environment jsdom

import 'fake-indexeddb/auto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import type { TipoReserva } from '../lib/tiposReserva';
import { dbService } from './dbService';
import { sincronizarTiposReserva } from './tiposReservaOffline';

const CARPA: TipoReserva = {
  id: 'tipo-carpa',
  nombre: 'Carpa',
  precio: 5000,
  forma_cobro: 'POR_PERSONA',
  max_personas: 6,
  cantidad_unidades: null,
};
const CABANA: TipoReserva = {
  id: 'tipo-cabana',
  nombre: 'Cabaña',
  precio: 25000,
  forma_cobro: 'POR_UNIDAD',
  max_personas: 4,
  cantidad_unidades: 3,
};

const respuesta = (cuerpo: unknown) => ({
  ok: true,
  status: 200,
  json: async () => cuerpo,
});

describe('Tipos de reserva guardados en el dispositivo (29.2)', () => {
  beforeEach(async () => {
    await db.configuracion.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await db.configuracion.clear();
  });

  it('sin nada descargado, la lista de tipos está vacía', async () => {
    expect(await dbService.obtenerTiposReserva()).toEqual([]);
  });

  it('descarga los tipos activos y los guarda', async () => {
    const fetchFalso = vi.fn().mockResolvedValue(respuesta([CARPA, CABANA]));
    vi.stubGlobal('fetch', fetchFalso);

    await expect(sincronizarTiposReserva()).resolves.toBe(true);

    expect(await dbService.obtenerTiposReserva()).toEqual([CARPA, CABANA]);
    expect(String(fetchFalso.mock.calls[0][0])).toContain(
      '/api/v1/tipos-reserva'
    );
  });

  it('si el administrador cambió un precio, se actualiza el guardado', async () => {
    await dbService.guardarTiposReserva([CARPA]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(respuesta([{ ...CARPA, precio: 6500 }]))
    );

    await sincronizarTiposReserva();

    expect((await dbService.obtenerTiposReserva())[0].precio).toBe(6500);
  });

  it('sin red conserva los tipos guardados y no lanza', async () => {
    await dbService.guardarTiposReserva([CARPA]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );

    await expect(sincronizarTiposReserva()).resolves.toBe(false);
    expect(await dbService.obtenerTiposReserva()).toEqual([CARPA]);
  });

  it('con un error del servidor conserva los tipos guardados', async () => {
    await dbService.guardarTiposReserva([CARPA]);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
    );

    await expect(sincronizarTiposReserva()).resolves.toBe(false);
    expect(await dbService.obtenerTiposReserva()).toEqual([CARPA]);
  });

  it.each([
    ['no es una lista', { detail: 'otro' }],
    ['un precio que no es número', [{ ...CARPA, precio: '5000' }]],
    ['una forma de cobro desconocida', [{ ...CARPA, forma_cobro: 'POR_HORA' }]],
    ['un tipo sin id', [{ ...CARPA, id: undefined }]],
  ])(
    'una respuesta inválida (%s) no pisa los tipos guardados',
    async (_motivo, cuerpo) => {
      await dbService.guardarTiposReserva([CARPA]);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta(cuerpo)));

      await expect(sincronizarTiposReserva()).resolves.toBe(false);
      expect(await dbService.obtenerTiposReserva()).toEqual([CARPA]);
    }
  );
});
