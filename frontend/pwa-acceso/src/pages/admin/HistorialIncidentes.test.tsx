// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AlertasApiError,
  obtenerHistorialIncidentes,
  type Incidente,
  type IncidentesPaginados,
  type IntentoIngreso,
} from '@/services/alertasService';
import HistorialIncidentes from './HistorialIncidentes';

vi.mock('@/context/AuthContext', () => ({
  AUTH_EXPIRED_EVENT: 'auth:expired',
  useAuth: () => ({ token: 'token-admin' }),
}));

// Se simula el pedido; las clases y los mensajes son los reales
vi.mock('@/services/alertasService', async (original) => ({
  ...(await original<typeof import('@/services/alertasService')>()),
  obtenerHistorialIncidentes: vi.fn(),
}));

let contador = 0;
const intento = (cambios: Partial<IntentoIngreso> = {}): IntentoIngreso => ({
  id: `intento-${++contador}`,
  tipo: 'aceptado',
  fecha_escaneo: '2026-12-07T17:02:10+00:00',
  dispositivo_id: 'aaaaaaaa-1111',
  personas: 2,
  admitido: true,
  ...cambios,
});

const incidente = (cambios: Partial<Incidente> = {}): Incidente => ({
  id: `incidente-${++contador}`,
  estado: 'pendiente',
  reserva_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  titular: 'Ana Pérez',
  // 18:30 UTC son las 15:30 en Buenos Aires
  fecha_deteccion: '2026-12-07T18:30:00+00:00',
  fecha_resolucion: null,
  resuelto_por_nombre: null,
  decision: null,
  nota: null,
  intentos: [intento(), intento({ tipo: 'rechazado', fecha_escaneo: '2026-12-07T17:20:45+00:00', dispositivo_id: 'bbbbbbbb-2222', personas: 3, admitido: null })],
  ...cambios,
});

const RESUELTO = (cambios: Partial<Incidente> = {}) =>
  incidente({
    estado: 'resuelto',
    titular: 'Luis Gómez',
    reserva_id: '11111111-aaaa-bbbb-cccc-000000000001',
    fecha_resolucion: '2026-12-07T20:00:00+00:00',
    resuelto_por_nombre: 'Admin Uno',
    decision: 'uno',
    nota: 'Mostró el DNI',
    intentos: [intento({ admitido: true }), intento({ tipo: 'rechazado', admitido: false, dispositivo_id: 'cccccccc-3333', personas: 1 })],
    ...cambios,
  });

const respuesta = (items: Incidente[], total = items.length): IncidentesPaginados => ({ total, items });

const abrir = async (items: Incidente[] = [incidente(), RESUELTO()], total?: number) => {
  vi.mocked(obtenerHistorialIncidentes).mockResolvedValue(respuesta(items, total));
  render(<HistorialIncidentes />);
  await screen.findByRole('heading', { level: 1, name: 'Historial de incidentes' });
  await waitFor(() => expect(screen.queryByText('Cargando incidentes…')).toBeNull());
};

const ultimoPedido = () => vi.mocked(obtenerHistorialIncidentes).mock.calls.at(-1)![1];

describe('Historial de incidentes del panel (30.5)', () => {
  beforeEach(() => {
    vi.mocked(obtenerHistorialIncidentes).mockReset();
  });
  afterEach(() => cleanup());

  it('lista pendientes y resueltos, cada uno con su reserva, su estado y su fecha', async () => {
    await abrir();

    const tarjetas = screen.getAllByRole('article');
    expect(tarjetas).toHaveLength(2);
    expect(within(tarjetas[0]).getByRole('heading', { level: 2 }).textContent).toBe('Reserva #7c9e6679 · Ana Pérez');
    expect(tarjetas[0].textContent).toMatch(/Estado: Pendiente/);
    expect(tarjetas[0].textContent).toMatch(/Detectado07\/12\/2026,? 15:30/);
    expect(tarjetas[1].textContent).toMatch(/Estado: Resuelto/);
  });

  it('un incidente resuelto muestra quién lo resolvió, cuándo, la decisión y la nota', async () => {
    await abrir();

    const resuelto = screen.getAllByRole('article')[1];
    expect(resuelto.textContent).toMatch(/Resuelto07\/12\/2026,? 17:00 por Admin Uno/);
    expect(resuelto.textContent).toMatch(/DecisiónSe admitió un solo ingreso/);
    expect(resuelto.textContent).toMatch(/NotaMostró el DNI/);
  });

  it('un incidente pendiente no muestra resolución ni decisión', async () => {
    await abrir([incidente()]);

    const texto = screen.getByRole('article').textContent ?? '';
    expect(texto).not.toMatch(/Decisión|Resuelto/);
  });

  it.each([
    ['ambos', 'Se admitieron todos los ingresos'],
    ['uno', 'Se admitió un solo ingreso'],
    ['ninguno', 'No se admitió ningún ingreso'],
  ] as const)('la decisión "%s" se lee como "%s"', async (decision, texto) => {
    await abrir([RESUELTO({ decision })]);

    expect(screen.getByText(texto)).toBeTruthy();
  });

  it('una resolución anterior a que se guardara la decisión lo dice', async () => {
    await abrir([RESUELTO({ decision: null, nota: null })]);

    expect(screen.getByText(/No registrada/)).toBeTruthy();
  });

  it('lista los escaneos de cada incidente con hora real, dispositivo, personas y resultado', async () => {
    await abrir();

    const filas = within(screen.getAllByRole('list', { name: /Escaneos de este incidente/ })[1]).getAllByRole('listitem');
    expect(filas).toHaveLength(2);
    expect(filas[0].textContent).toMatch(/Ingreso aceptado.*14:02:10.*Dispositivo aaaaaaaa.*2 personas.*Admitido/);
    expect(filas[1].textContent).toMatch(/Intento rechazado.*Dispositivo cccccccc.*1 persona.*No admitido/);
  });

  it('en un pendiente los intentos sin decidir no dicen "No admitido"', async () => {
    await abrir([incidente()]);

    const filas = within(screen.getByRole('list', { name: /Escaneos de este incidente/ })).getAllByRole('listitem');
    expect(filas[1].textContent).not.toMatch(/admitido/i);
  });

  it('un incidente sin escaneos lo avisa en vez de mostrar una lista vacía', async () => {
    await abrir([incidente({ intentos: [] })]);

    expect(screen.getByText('No hay escaneos registrados para este incidente.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: /Escaneos de este incidente/ })).toBeNull();
  });

  it('un incidente sin fecha de detección no inventa una', async () => {
    await abrir([RESUELTO({ fecha_deteccion: null })]);

    expect(screen.getByRole('article').textContent).toMatch(/Detectadosin fecha registrada/);
  });

  it('al abrir pide todos los incidentes, sin filtros, en la primera página', async () => {
    await abrir();

    expect(ultimoPedido()).toMatchObject({ estado: '', desde: '', hasta: '', pagina: 0 });
  });

  it('filtra por estado', async () => {
    await abrir();

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'resuelto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }));

    expect(ultimoPedido()).toMatchObject({ estado: 'resuelto', pagina: 0 });
  });

  it('filtra por fecha de detección', async () => {
    await abrir();

    fireEvent.change(screen.getByLabelText('Detectado desde'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('Detectado hasta'), { target: { value: '2026-12-05' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }));

    expect(ultimoPedido()).toMatchObject({ desde: '2026-12-01', hasta: '2026-12-05' });
  });

  it('se puede filtrar con una sola fecha', async () => {
    await abrir();

    fireEvent.change(screen.getByLabelText('Detectado desde'), { target: { value: '2026-12-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }));

    expect(ultimoPedido()).toMatchObject({ desde: '2026-12-01', hasta: '' });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('un rango con "desde" posterior a "hasta" muestra el error y no pide nada', async () => {
    await abrir();
    const pedidos = vi.mocked(obtenerHistorialIncidentes).mock.calls.length;

    fireEvent.change(screen.getByLabelText('Detectado desde'), { target: { value: '2026-12-05' } });
    fireEvent.change(screen.getByLabelText('Detectado hasta'), { target: { value: '2026-12-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }));

    expect(screen.getByRole('alert').textContent).toMatch(/no puede ser posterior/);
    expect(vi.mocked(obtenerHistorialIncidentes).mock.calls).toHaveLength(pedidos);
    // El error queda asociado a los campos para el lector de pantalla
    expect(screen.getByLabelText('Detectado desde').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('Detectado desde').getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);
  });

  it('los campos de fecha no dejan elegir días futuros', async () => {
    await abrir();

    const max = screen.getByLabelText('Detectado hasta').getAttribute('max');
    expect(max).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('"Limpiar filtros" vuelve a pedir todo y deja los campos vacíos', async () => {
    await abrir();
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'pendiente' } });
    fireEvent.change(screen.getByLabelText('Detectado desde'), { target: { value: '2026-12-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }));
    // Mientras consulta, los botones están deshabilitados
    await waitFor(() => expect((screen.getByRole('button', { name: 'Limpiar filtros' }) as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));

    expect(ultimoPedido()).toMatchObject({ estado: '', desde: '', hasta: '', pagina: 0 });
    expect((screen.getByLabelText('Estado') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('Detectado desde') as HTMLInputElement).value).toBe('');
  });

  it('sin resultados con filtros lo dice, y sin filtros dice que todavía no hubo incidentes', async () => {
    await abrir([]);
    expect(screen.getByText('Todavía no hubo incidentes de QR duplicado.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'resuelto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }));

    expect(await screen.findByText('No hay incidentes con esos filtros.')).toBeTruthy();
  });

  it('muestra "cargando" mientras espera la respuesta', () => {
    vi.mocked(obtenerHistorialIncidentes).mockReturnValue(new Promise(() => {}));

    render(<HistorialIncidentes />);

    expect(screen.getByText('Cargando incidentes…')).toBeTruthy();
  });

  it('si falla, muestra el error y permite reintentar', async () => {
    vi.mocked(obtenerHistorialIncidentes)
      .mockRejectedValueOnce(new AlertasApiError(500, 'Error interno'))
      .mockResolvedValueOnce(respuesta([incidente()]));
    render(<HistorialIncidentes />);

    expect((await screen.findByRole('alert')).textContent).toMatch(/No se pudo consultar el historial\. Error interno/);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(await screen.findByRole('article')).toBeTruthy();
  });

  it('si la sesión venció (401) avisa al resto de la app', async () => {
    const aviso = vi.fn();
    window.addEventListener('auth:expired', aviso);
    vi.mocked(obtenerHistorialIncidentes).mockRejectedValue(new AlertasApiError(401, 'No autorizado'));

    render(<HistorialIncidentes />);
    await screen.findByRole('alert');

    expect(aviso).toHaveBeenCalled();
    window.removeEventListener('auth:expired', aviso);
  });

  it('el contador usa singular y plural', async () => {
    await abrir([incidente()]);
    expect(screen.getByText('1 incidente')).toBeTruthy();
    cleanup();

    await abrir([incidente(), RESUELTO()]);
    expect(screen.getByText('2 incidentes')).toBeTruthy();
  });

  it('pagina: pide la página siguiente y mantiene los filtros', async () => {
    await abrir([incidente()], 45);
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'pendiente' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }));
    await screen.findByText('Página 1 de 3');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
    });

    expect(ultimoPedido()).toMatchObject({ estado: 'pendiente', pagina: 1 });
    expect(screen.getByRole('navigation', { name: 'Paginación del historial de incidentes' })).toBeTruthy();
  });

  it('los controles tienen nombre accesible: formulario, campos y lista de incidentes', async () => {
    await abrir();

    expect(screen.getByRole('form', { name: 'Filtros del historial de incidentes' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Estado' })).toBeTruthy();
    // Cada incidente es un artículo con su propio título
    for (const tarjeta of screen.getAllByRole('article')) {
      expect(tarjeta.getAttribute('aria-labelledby')).toBeTruthy();
    }
  });
});
