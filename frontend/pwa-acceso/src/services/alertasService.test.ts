import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolverAlerta } from './alertasService';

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
