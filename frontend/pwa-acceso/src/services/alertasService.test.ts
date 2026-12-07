import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { obtenerHistorialIncidentes, resolverAlerta } from './alertasService';

describe('resolverAlerta (30.4)', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const cuerpoEnviado = (): Record<string, unknown> =>
    JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string) as Record<string, unknown>;

  it('manda la decisión y la nota recortada', async () => {
    await resolverAlerta('tok', 'res-1', { decision: 'ambos', nota: '  Ya vino  ' });

    expect(fetchMock.mock.calls[0][0]).toMatch(/\/admin\/alertas\/res-1\/resolver$/);
    expect(cuerpoEnviado()).toEqual({ decision: 'ambos', nota: 'Ya vino' });
  });

  it('con "uno" manda el id del intento elegido', async () => {
    await resolverAlerta('tok', 'res-1', { decision: 'uno', intentoId: 'int-9', nota: '' });

    expect(cuerpoEnviado()).toEqual({ decision: 'uno', intento_id: 'int-9', nota: null });
  });

  it('con "ninguno" no manda ningún intento aunque venga uno', async () => {
    await resolverAlerta('tok', 'res-1', { decision: 'ninguno', intentoId: 'int-9', nota: '' });

    expect(cuerpoEnviado()).toEqual({ decision: 'ninguno', nota: null });
  });
});


describe('obtenerHistorialIncidentes (30.5)', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ total: 0, items: [] }) });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const urlPedida = () => new URL(fetchMock.mock.calls[0][0] as string);

  it('sin filtros solo manda la paginación', async () => {
    await obtenerHistorialIncidentes('tok', { estado: '', desde: '', hasta: '', pagina: 0 });

    expect(urlPedida().pathname).toMatch(/\/admin\/alertas\/historial$/);
    expect(Object.fromEntries(urlPedida().searchParams)).toEqual({ skip: '0', limit: '20' });
  });

  it('manda el estado y las fechas elegidas y salta las páginas anteriores', async () => {
    await obtenerHistorialIncidentes('tok', { estado: 'resuelto', desde: '2026-12-01', hasta: '2026-12-05', pagina: 2 });

    expect(Object.fromEntries(urlPedida().searchParams)).toEqual({
      skip: '40', limit: '20', estado: 'resuelto', desde: '2026-12-01', hasta: '2026-12-05',
    });
  });

  it('manda el token y falla con el mensaje del servidor', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 422, json: async () => ({ detail: 'Rango inválido' }) });

    await expect(
      obtenerHistorialIncidentes('tok', { estado: '', desde: '', hasta: '', pagina: 0 })
    ).rejects.toMatchObject({ status: 422, message: 'Rango inválido' });
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer tok' });
  });
});
