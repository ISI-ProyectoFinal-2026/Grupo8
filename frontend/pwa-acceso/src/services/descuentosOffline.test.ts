// @vitest-environment jsdom

import 'fake-indexeddb/auto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import type { DescuentoActivo } from '../lib/descuentosActivos';
import { dbService } from './dbService';
import { sincronizarDescuentos } from './descuentosOffline';

const MENORES: DescuentoActivo = {
  codigo: 'menores',
  nombre: 'Menores',
  aplica_a: 'edad',
  porcentaje: 50,
  edad_min: 0,
  edad_max: 11,
};
const SOCIO: DescuentoActivo = {
  codigo: 'socio',
  nombre: 'Socios',
  aplica_a: 'socio',
  porcentaje: 20,
  edad_min: null,
  edad_max: null,
};

const respuesta = (cuerpo: unknown) => ({
  ok: true,
  status: 200,
  json: async () => cuerpo,
});

describe('Descuentos guardados en el dispositivo (29.4)', () => {
  beforeEach(async () => {
    await db.configuracion.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await db.configuracion.clear();
  });

  it('sin nada descargado, no hay lista (distinto de una lista vacía)', async () => {
    expect(await dbService.obtenerDescuentosActivos()).toBeNull();
  });

  it('descarga los descuentos activos y los guarda', async () => {
    const fetchFalso = vi.fn().mockResolvedValue(respuesta([MENORES, SOCIO]));
    vi.stubGlobal('fetch', fetchFalso);

    await expect(sincronizarDescuentos()).resolves.toBe(true);

    expect(await dbService.obtenerDescuentosActivos()).toEqual([
      MENORES,
      SOCIO,
    ]);
    expect(String(fetchFalso.mock.calls[0][0])).toContain('/api/v1/descuentos');
  });

  it('una lista vacía es válida: el administrador no tiene descuentos encendidos', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta([])));

    await expect(sincronizarDescuentos()).resolves.toBe(true);

    expect(await dbService.obtenerDescuentosActivos()).toEqual([]);
  });

  it('si el administrador apagó un descuento, se actualiza el guardado', async () => {
    await dbService.guardarDescuentosActivos([MENORES, SOCIO]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta([SOCIO])));

    await sincronizarDescuentos();

    expect(await dbService.obtenerDescuentosActivos()).toEqual([SOCIO]);
  });

  it('sin red conserva los descuentos guardados y no lanza', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    );

    await expect(sincronizarDescuentos()).resolves.toBe(false);
    expect(await dbService.obtenerDescuentosActivos()).toEqual([MENORES]);
  });

  it('con un error del servidor conserva los descuentos guardados', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })
    );

    await expect(sincronizarDescuentos()).resolves.toBe(false);
    expect(await dbService.obtenerDescuentosActivos()).toEqual([MENORES]);
  });

  it.each([
    ['no es una lista', { detail: 'otro' }],
    ['un porcentaje que no es número', [{ ...MENORES, porcentaje: '50' }]],
    ['un porcentaje mayor a 100', [{ ...MENORES, porcentaje: 150 }]],
    ['un descuento por edad sin límites', [{ ...MENORES, edad_max: null }]],
    ['un tipo de descuento desconocido', [{ ...MENORES, aplica_a: 'otro' }]],
  ])(
    'una respuesta inválida (%s) no pisa los descuentos guardados',
    async (_motivo, cuerpo) => {
      await dbService.guardarDescuentosActivos([MENORES]);
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta(cuerpo)));

      await expect(sincronizarDescuentos()).resolves.toBe(false);
      expect(await dbService.obtenerDescuentosActivos()).toEqual([MENORES]);
    }
  );
});
