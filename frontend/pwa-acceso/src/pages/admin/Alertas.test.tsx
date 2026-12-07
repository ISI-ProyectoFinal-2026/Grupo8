// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Alertas } from './Alertas';
import {
  AlertasApiError,
  listarAlertas,
  resolverAlerta,
  type AlertaClonacion,
  type IntentoIngreso,
} from '@/services/alertasService';

// Se reemplazan solo las llamadas a la red; la clase de error y mensajeDeError son los reales
vi.mock('@/services/alertasService', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/services/alertasService')>();
  return { ...original, listarAlertas: vi.fn(), resolverAlerta: vi.fn() };
});
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ token: 'token-de-prueba' }) }));

const ANA: AlertaClonacion = {
  reserva_id: '11111111-aaaa-bbbb-cccc-000000000001',
  titular: 'Ana Pérez',
  fecha_ingreso: '2026-10-29',
  fecha_alerta_clonacion: '2026-10-29T18:30:00+00:00',
  intentos: [],
};
const LUIS: AlertaClonacion = {
  reserva_id: '22222222-aaaa-bbbb-cccc-000000000002',
  titular: 'Luis Gómez',
  fecha_ingreso: '2026-10-30',
  fecha_alerta_clonacion: '2026-10-29T19:00:00+00:00',
  intentos: [],
};

let contadorIntentos = 0;
const intento = (
  tipo: IntentoIngreso['tipo'],
  fecha_escaneo: string | null,
  dispositivo_id: string | null,
  extra: Partial<IntentoIngreso> = {}
): IntentoIngreso => ({
  id: `intento-${++contadorIntentos}`,
  tipo,
  fecha_escaneo,
  dispositivo_id,
  personas: 1,
  admitido: tipo === 'aceptado' ? true : null,
  ...extra,
});

const TEXTO_ANA = /Intento de múltiple ingreso detectado para el titular Ana Pérez/;
const TEXTO_LUIS = /Intento de múltiple ingreso detectado para el titular Luis Gómez/;

const renderizar = () =>
  render(
    <MemoryRouter>
      <Alertas />
    </MemoryRouter>
  );

describe('Panel de alertas de clonación', () => {
  beforeEach(() => {
    vi.mocked(listarAlertas).mockReset();
    vi.mocked(resolverAlerta).mockReset();
  });
  afterEach(() => cleanup());

  it('muestra titular y reserva de cada incidente', async () => {
    vi.mocked(listarAlertas).mockResolvedValue([ANA, LUIS]);

    renderizar();

    expect(await screen.findByText(TEXTO_ANA)).toBeTruthy();
    expect(screen.getByText(TEXTO_LUIS)).toBeTruthy();
    expect(screen.getByText(/#11111111/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Resolver incidente' })).toHaveLength(2);
  });

  it('muestra el estado vacío cuando no hay incidentes', async () => {
    vi.mocked(listarAlertas).mockResolvedValue([]);

    renderizar();

    expect(await screen.findByText(/No hay incidentes pendientes/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resolver incidente' })).toBeNull();
  });

  it('muestra "cargando" mientras espera la respuesta', () => {
    vi.mocked(listarAlertas).mockReturnValue(new Promise(() => {}));

    renderizar();

    expect(screen.getByText('Cargando alertas…')).toBeTruthy();
  });

  it('muestra el error y permite reintentar', async () => {
    vi.mocked(listarAlertas)
      .mockRejectedValueOnce(new AlertasApiError(500, 'Error interno'))
      .mockResolvedValueOnce([]);

    renderizar();

    expect(await screen.findByText('Error interno')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(await screen.findByText(/No hay incidentes pendientes/)).toBeTruthy();
  });

  it('resuelve un incidente con confirmación y lo quita del listado', async () => {
    vi.mocked(listarAlertas).mockResolvedValueOnce([ANA, LUIS]).mockResolvedValueOnce([LUIS]);
    vi.mocked(resolverAlerta).mockResolvedValue({
      reserva_id: ANA.reserva_id,
      estado_restaurado: 'Confirmada',
      resuelto_por_id: 'admin-1',
      resuelto_por_nombre: 'Admin',
      fecha_resolucion: '2026-10-29T20:00:00+00:00',
      decision: 'ninguno',
      intento_admitido_id: null,
      personas_admitidas: 0,
    });

    renderizar();
    await screen.findByText(TEXTO_ANA);

    fireEvent.click(screen.getAllByRole('button', { name: 'Resolver incidente' })[0]);
    fireEvent.click(screen.getByLabelText('No admitir a ninguno'));
    fireEvent.change(screen.getByLabelText('Nota (opcional)'), {
      target: { value: 'Se verificó en la puerta' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar resolución' }));

    await waitFor(() => expect(screen.queryByText(TEXTO_ANA)).toBeNull());
    expect(resolverAlerta).toHaveBeenCalledWith('token-de-prueba', ANA.reserva_id, {
      decision: 'ninguno',
      nota: 'Se verificó en la puerta',
    });
    expect(screen.getByText(TEXTO_LUIS)).toBeTruthy();
    expect(screen.getByText('Incidente de Ana Pérez resuelto: no se admitió ningún ingreso.')).toBeTruthy();
  });

  it('si otro administrador ya lo resolvió (409), avisa y actualiza el listado', async () => {
    vi.mocked(listarAlertas).mockResolvedValueOnce([ANA]).mockResolvedValueOnce([]);
    vi.mocked(resolverAlerta).mockRejectedValue(new AlertasApiError(409, 'La reserva no está en alerta.'));

    renderizar();
    await screen.findByText(TEXTO_ANA);

    fireEvent.click(screen.getByRole('button', { name: 'Resolver incidente' }));
    fireEvent.click(screen.getByLabelText('No admitir a ninguno'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar resolución' }));

    expect(await screen.findByText(/ya había sido resuelto por otro administrador/)).toBeTruthy();
    expect(await screen.findByText(/No hay incidentes pendientes/)).toBeTruthy();
  });
});

describe('Horario y dispositivo de cada intento (30.3)', () => {
  beforeEach(() => {
    vi.mocked(listarAlertas).mockReset();
    vi.mocked(resolverAlerta).mockReset();
  });
  afterEach(() => cleanup());

  const CLONADA: AlertaClonacion = {
    ...ANA,
    // La detección es de las 18:30 UTC: la hora de sincronización, que no debe usarse como hora de escaneo
    fecha_alerta_clonacion: '2026-12-07T18:30:00+00:00',
    intentos: [
      intento('aceptado', '2026-12-07T17:02:10+00:00', '3f9a1c2e-1111-4222-8333-444455556666'),
      intento('rechazado', '2026-12-07T17:20:45+00:00', '9d8e7f6a-aaaa-4bbb-8ccc-ddddeeeeffff'),
    ],
  };

  const lista = () => screen.getByRole('list', { name: /Escaneos de este QR/ });

  it('lista cada intento con su tipo, su hora real de escaneo y su dispositivo', async () => {
    vi.mocked(listarAlertas).mockResolvedValue([CLONADA]);

    renderizar();
    await screen.findByText(TEXTO_ANA);

    const filas = within(lista()).getAllByRole('listitem');
    expect(filas).toHaveLength(2);
    // Hora de Buenos Aires (UTC-3), con segundos
    expect(filas[0].textContent).toMatch(/Ingreso aceptado/);
    expect(filas[0].textContent).toMatch(/14:02:10/);
    expect(filas[0].textContent).toMatch(/Dispositivo 3f9a1c2e/);
    expect(filas[1].textContent).toMatch(/Intento rechazado/);
    expect(filas[1].textContent).toMatch(/14:20:45/);
    expect(filas[1].textContent).toMatch(/Dispositivo 9d8e7f6a/);
  });

  it('usa la hora del escaneo y no la de sincronización', async () => {
    vi.mocked(listarAlertas).mockResolvedValue([CLONADA]);

    renderizar();
    await screen.findByText(TEXTO_ANA);

    // La detección (18:30 UTC = 15:30 en Buenos Aires) no aparece como hora de ningún intento
    expect(within(lista()).queryByText(/15:30/)).toBeNull();
    const horas = within(lista()).getAllByText((_, el) => el?.tagName === 'TIME');
    expect(horas.map((h) => h.getAttribute('datetime'))).toEqual([
      '2026-12-07T17:02:10+00:00',
      '2026-12-07T17:20:45+00:00',
    ]);
  });

  it('muestra los intentos en el orden en que llegan del servidor, que ya viene ordenado por hora de escaneo', async () => {
    const clonEscaneadoAntes: AlertaClonacion = {
      ...CLONADA,
      intentos: [
        intento('rechazado', '2026-12-07T16:55:00+00:00', 'bbbbbbbb-0000'),
        intento('aceptado', '2026-12-07T17:02:10+00:00', 'aaaaaaaa-0000'),
      ],
    };
    vi.mocked(listarAlertas).mockResolvedValue([clonEscaneadoAntes]);

    renderizar();
    await screen.findByText(TEXTO_ANA);

    const filas = within(lista()).getAllByRole('listitem').map((f) => f.textContent ?? '');
    expect(filas[0]).toMatch(/Intento rechazado.*13:55:00.*Dispositivo bbbbbbbb/);
    expect(filas[1]).toMatch(/Ingreso aceptado.*14:02:10.*Dispositivo aaaaaaaa/);
  });

  it('un ingreso sin dispositivo guardado dice "Dispositivo desconocido"', async () => {
    vi.mocked(listarAlertas).mockResolvedValue([
      { ...CLONADA, intentos: [intento('aceptado', '2026-12-07T17:02:10+00:00', null)] },
    ]);

    renderizar();
    await screen.findByText(TEXTO_ANA);

    expect(within(lista()).getByText(/Dispositivo desconocido/)).toBeTruthy();
  });

  it('un intento sin hora lo dice y no muestra una fecha inventada', async () => {
    vi.mocked(listarAlertas).mockResolvedValue([
      { ...CLONADA, intentos: [intento('rechazado', null, 'cccccccc-0000')] },
    ]);

    renderizar();
    await screen.findByText(TEXTO_ANA);

    expect(within(lista()).getByText(/sin hora registrada/)).toBeTruthy();
    expect(within(lista()).queryByText((_, el) => el?.tagName === 'TIME')).toBeNull();
  });

  it('sin intentos registrados lo avisa en vez de mostrar una lista vacía', async () => {
    vi.mocked(listarAlertas).mockResolvedValue([ANA]);

    renderizar();
    await screen.findByText(TEXTO_ANA);

    expect(screen.getByText('No hay escaneos registrados para esta reserva.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: /Escaneos de este QR/ })).toBeNull();
  });

  it('aclara que la hora es la del escaneo y no la de sincronización', async () => {
    vi.mocked(listarAlertas).mockResolvedValue([CLONADA]);

    renderizar();
    await screen.findByText(TEXTO_ANA);

    expect(screen.getByText(/no la de sincronización/)).toBeTruthy();
  });

  it('cada incidente muestra sus propios intentos', async () => {
    const OTRA: AlertaClonacion = {
      ...LUIS,
      intentos: [intento('aceptado', '2026-12-07T12:00:00+00:00', 'dddddddd-0000')],
    };
    vi.mocked(listarAlertas).mockResolvedValue([CLONADA, OTRA]);

    renderizar();
    await screen.findByText(TEXTO_ANA);

    const listas = screen.getAllByRole('list', { name: /Escaneos de este QR/ });
    expect(listas).toHaveLength(2);
    expect(within(listas[0]).getAllByRole('listitem')).toHaveLength(2);
    expect(within(listas[1]).getAllByRole('listitem')).toHaveLength(1);
    expect(within(listas[1]).getByText(/Dispositivo dddddddd/)).toBeTruthy();
  });
});


describe('Decidir a quién se admite (30.4)', () => {
  beforeEach(() => {
    vi.mocked(listarAlertas).mockReset();
    vi.mocked(resolverAlerta).mockReset();
  });
  afterEach(() => cleanup());

  const ORIGINAL = intento('aceptado', '2026-12-07T17:02:10+00:00', 'aaaaaaaa-0000', { id: 'ing-original', personas: 2 });
  const CLON = intento('rechazado', '2026-12-07T17:20:45+00:00', 'bbbbbbbb-0000', { id: 'ing-clon', personas: 3 });
  const INCIDENTE: AlertaClonacion = { ...ANA, intentos: [ORIGINAL, CLON] };

  const RESUELTA = {
    reserva_id: ANA.reserva_id,
    estado_restaurado: 'Confirmada',
    resuelto_por_id: 'admin-1',
    resuelto_por_nombre: 'Admin',
    fecha_resolucion: '2026-12-07T20:00:00+00:00',
    decision: 'ambos' as const,
    intento_admitido_id: null,
    personas_admitidas: 5,
  };

  const abrir = async (alerta: AlertaClonacion = INCIDENTE) => {
    vi.mocked(listarAlertas).mockResolvedValue([alerta]);
    renderizar();
    await screen.findByText(TEXTO_ANA);
    fireEvent.click(screen.getByRole('button', { name: 'Resolver incidente' }));
  };

  it('ofrece admitir todos, admitir solo cada intento o no admitir a ninguno', async () => {
    await abrir();

    const grupo = screen.getByRole('group', { name: '¿A quién se admite?' });
    const opciones = within(grupo).getAllByRole('radio').map((r) => r.parentElement?.textContent?.trim());
    expect(opciones).toEqual([
      'Admitir todos los ingresos',
      expect.stringMatching(/Admitir solo: Ingreso aceptado de las 14:02:10 · Dispositivo aaaaaaaa · 2 personas/),
      expect.stringMatching(/Admitir solo: Intento rechazado de las 14:20:45 · Dispositivo bbbbbbbb · 3 personas/),
      'No admitir a ninguno',
    ]);
  });

  it('no deja confirmar hasta que se elige una opción y no trae ninguna elegida de antemano', async () => {
    await abrir();

    const confirmar = screen.getByRole('button', { name: 'Confirmar resolución' }) as HTMLButtonElement;
    expect(screen.getAllByRole('radio').every((r) => !(r as HTMLInputElement).checked)).toBe(true);
    expect(confirmar.disabled).toBe(true);

    fireEvent.click(screen.getByLabelText('Admitir todos los ingresos'));
    expect(confirmar.disabled).toBe(false);
  });

  it('al abrir la confirmación el foco va a la primera opción', async () => {
    await abrir();

    expect(document.activeElement).toBe(screen.getByLabelText('Admitir todos los ingresos'));
  });

  it('admitir todos manda la decisión "ambos" sin elegir un intento', async () => {
    vi.mocked(resolverAlerta).mockResolvedValue(RESUELTA);
    await abrir();

    fireEvent.click(screen.getByLabelText('Admitir todos los ingresos'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar resolución' }));

    await waitFor(() =>
      expect(resolverAlerta).toHaveBeenCalledWith('token-de-prueba', ANA.reserva_id, { decision: 'ambos', nota: '' })
    );
    expect(await screen.findByText('Incidente de Ana Pérez resuelto: se admitieron todos los ingresos.')).toBeTruthy();
  });

  it('admitir solo uno manda el id del intento elegido', async () => {
    vi.mocked(resolverAlerta).mockResolvedValue({ ...RESUELTA, decision: 'uno', intento_admitido_id: CLON.id });
    await abrir();

    fireEvent.click(screen.getByLabelText(/Admitir solo: Intento rechazado/));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar resolución' }));

    await waitFor(() =>
      expect(resolverAlerta).toHaveBeenCalledWith('token-de-prueba', ANA.reserva_id, {
        decision: 'uno',
        intentoId: 'ing-clon',
        nota: '',
      })
    );
    expect(await screen.findByText('Incidente de Ana Pérez resuelto: se admitió un solo ingreso.')).toBeTruthy();
  });

  it('cambiar de opción antes de confirmar manda la última elegida', async () => {
    vi.mocked(resolverAlerta).mockResolvedValue(RESUELTA);
    await abrir();

    fireEvent.click(screen.getByLabelText(/Admitir solo: Ingreso aceptado/));
    fireEvent.click(screen.getByLabelText(/Admitir solo: Intento rechazado/));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar resolución' }));

    await waitFor(() => expect(resolverAlerta).toHaveBeenCalledTimes(1));
    expect(vi.mocked(resolverAlerta).mock.calls[0][2]).toMatchObject({ decision: 'uno', intentoId: 'ing-clon' });
  });

  it('los intentos que ya no se admitieron se ven como historial y no se ofrecen para admitir', async () => {
    const DESCARTADO = intento('rechazado', '2026-12-07T16:00:00+00:00', 'cccccccc-0000', { admitido: false });
    await abrir({ ...ANA, intentos: [DESCARTADO, ORIGINAL, CLON] });

    const filas = within(screen.getByRole('list', { name: /Escaneos de este QR/ })).getAllByRole('listitem');
    expect(filas[0].textContent).toMatch(/Dispositivo cccccccc.*No admitido/);
    expect(filas[1].textContent).not.toMatch(/No admitido/);
    expect(screen.getAllByRole('radio')).toHaveLength(4); // todos + 2 candidatos + ninguno
    expect(screen.queryByLabelText(/cccccccc/)).toBeNull();
  });

  it('cada escaneo muestra cuántas personas declaraba', async () => {
    vi.mocked(listarAlertas).mockResolvedValue([INCIDENTE]);
    renderizar();
    await screen.findByText(TEXTO_ANA);

    const filas = within(screen.getByRole('list', { name: /Escaneos de este QR/ })).getAllByRole('listitem');
    expect(filas[0].textContent).toMatch(/2 personas/);
    expect(filas[1].textContent).toMatch(/3 personas/);
  });

  it('cancelar descarta la elección y la próxima vez no hay nada elegido', async () => {
    await abrir();
    fireEvent.click(screen.getByLabelText('No admitir a ninguno'));

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Resolver incidente' }));

    expect((screen.getByLabelText('No admitir a ninguno') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('button', { name: 'Confirmar resolución' }) as HTMLButtonElement).disabled).toBe(true);
    expect(resolverAlerta).not.toHaveBeenCalled();
  });

  it('si el servidor rechaza la decisión, muestra el error y deja la elección para reintentar', async () => {
    vi.mocked(resolverAlerta).mockRejectedValue(new AlertasApiError(422, 'El ingreso elegido no pertenece a este incidente.'));
    await abrir();

    fireEvent.click(screen.getByLabelText(/Admitir solo: Intento rechazado/));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar resolución' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/no pertenece a este incidente/);
    expect((screen.getByLabelText(/Admitir solo: Intento rechazado/) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(TEXTO_ANA)).toBeTruthy();
  });
});
