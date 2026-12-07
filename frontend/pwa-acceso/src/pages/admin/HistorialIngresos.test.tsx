// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hoyEnArgentina } from '@/lib/cobros';
import {
  IngresosApiError,
  obtenerHistorialIngresos,
  type IngresoAdmin,
  type IngresosPaginados,
} from '@/services/ingresosAdminService';
import HistorialIngresos, { AVISO_SINCRONIZACION } from './HistorialIngresos';

vi.mock('@/context/AuthContext', () => ({
  AUTH_EXPIRED_EVENT: 'auth:expired',
  useAuth: () => ({ token: 'token-admin' }),
}));

// El detalle completo de la reserva tiene su propio pedido y sus propias pruebas
vi.mock('@/components/admin/DetalleReserva', () => ({
  default: ({ reservaId }: { reservaId: string | null }) =>
    reservaId ? <div role="dialog" aria-label="Reserva completa">{reservaId}</div> : null,
}));

// Se simula el pedido; las clases y los mensajes son los reales
vi.mock('@/services/ingresosAdminService', async (original) => ({
  ...(await original<typeof import('@/services/ingresosAdminService')>()),
  obtenerHistorialIngresos: vi.fn(),
}));

const ingreso = (cambios: Partial<IngresoAdmin> = {}): IngresoAdmin => ({
  id: crypto.randomUUID(),
  // 03:30 UTC son las 00:30 en Buenos Aires
  fecha_hora_ingreso: '2026-11-17T03:30:00Z',
  reserva_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  personas: 3,
  tipo_cliente: 'socio',
  tipo_ingreso: 'web',
  forma_pago: null,
  socio_no_valido: null,
  titular: 'Ana Pérez',
  dni: null,
  tipo_reserva: 'Carpa',
  monto_cobrado: 12000,
  dispositivo_id: 'aaaaaaaa-1111-2222',
  admitido: true,
  ...cambios,
});

const respuesta = (
  items: IngresoAdmin[],
  extra: Partial<IngresosPaginados> = {}
): IngresosPaginados => ({
  desde: '2026-11-17',
  hasta: '2026-11-17',
  total: items.length,
  items,
  ...extra,
});

describe('Historial de ingresos del panel (26.6)', () => {
  beforeEach(() => {
    vi.mocked(obtenerHistorialIngresos).mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('sin tocar nada pide los ingresos de hoy (Buenos Aires), página 1', async () => {
    vi.mocked(obtenerHistorialIngresos).mockResolvedValue(respuesta([]));

    render(<HistorialIngresos />);

    expect(
      screen.getByRole('heading', { level: 1, name: 'Historial de ingresos' })
    ).toBeTruthy();
    const hoy = hoyEnArgentina();
    expect(vi.mocked(obtenerHistorialIngresos).mock.calls[0][1]).toMatchObject({
      desde: hoy,
      hasta: hoy,
      pagina: 0,
    });
    await screen.findByText(/No hubo ingresos el/);
  });

  it('aclara que los ingresos sin conexión llegan cuando el dispositivo se sincroniza', () => {
    vi.mocked(obtenerHistorialIngresos).mockReturnValue(new Promise(() => {}));

    render(<HistorialIngresos />);

    expect(screen.getByText(AVISO_SINCRONIZACION)).toBeTruthy();
    expect(AVISO_SINCRONIZACION).toBe(
      'Los ingresos registrados sin conexión aparecen cuando el dispositivo se sincroniza.'
    );
  });

  it('muestra "cargando" mientras espera la respuesta', () => {
    vi.mocked(obtenerHistorialIngresos).mockReturnValue(new Promise(() => {}));

    render(<HistorialIngresos />);

    expect(screen.getByRole('status').textContent).toBe('Cargando ingresos…');
  });

  it('sin ingresos lo dice con la fecha consultada', async () => {
    vi.mocked(obtenerHistorialIngresos).mockResolvedValue(respuesta([]));

    render(<HistorialIngresos />);

    expect((await screen.findByRole('status')).textContent).toBe(
      'No hubo ingresos el 17/11/2026.'
    );
  });

  it('cada fila tiene hora (en Buenos Aires), reserva o "Manual", titular, pax, tipo de reserva, monto, cliente, tipo de ingreso y forma de pago (30.6)', async () => {
    vi.mocked(obtenerHistorialIngresos).mockResolvedValue(
      respuesta([
        ingreso(),
        ingreso({
          fecha_hora_ingreso: '2026-11-17T02:59:00Z',
          reserva_id: null,
          personas: 1,
          tipo_cliente: 'visitante',
          tipo_ingreso: 'manual',
          forma_pago: 'transferencia',
          titular: 'Marta Díaz',
          tipo_reserva: null,
          monto_cobrado: 4500,
        }),
      ])
    );

    render(<HistorialIngresos />);

    const tabla = await screen.findByRole('table');
    const [, qr, manual] = within(tabla).getAllByRole('row');
    expect(
      within(qr)
        .getAllByRole('cell')
        .map((c) => c.textContent)
    ).toEqual(['#7c9e6679', 'Ana Pérez', '3', 'Carpa', '$12.000', 'Socio', 'Web', '—', 'Ver detalle']);
    expect(within(qr).getByRole('rowheader').textContent).toBe('00:30');
    expect(qr.querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-11-17T03:30:00Z'
    );

    // 02:59 UTC del 17 son las 23:59 del 16 en Buenos Aires
    expect(within(manual).getByRole('rowheader').textContent).toBe('23:59');
    expect(
      within(manual)
        .getAllByRole('cell')
        .map((c) => c.textContent)
    ).toEqual(['Manual', 'Marta Díaz', '1', '—', '$4.500', 'Visitante', 'Manual', 'Transferencia', 'Ver detalle']);

    // No hay columna de estado de sincronización: el servidor solo conoce lo que ya llegó
    expect(within(tabla).queryByText(/sincroniz|pendiente/i)).toBeNull();
  });

  it('señala los ingresos manuales con un socio que no validó, con el detalle (29.5)', async () => {
    vi.mocked(obtenerHistorialIngresos).mockResolvedValue(
      respuesta([
        ingreso({
          reserva_id: null,
          tipo_ingreso: 'manual',
          forma_pago: 'efectivo',
          socio_no_valido: 'DNI 30111222: cuota vencida',
        }),
        ingreso({ reserva_id: null, tipo_ingreso: 'manual', forma_pago: 'efectivo' }),
      ])
    );

    render(<HistorialIngresos />);

    const tabla = await screen.findByRole('table');
    const [, señalado, normal] = within(tabla).getAllByRole('row');
    expect(
      within(señalado).getByText(/Socio no válido: DNI 30111222: cuota vencida/)
    ).toBeTruthy();
    expect(within(normal).queryByText(/Socio no válido/)).toBeNull();
  });

  it('con un rango de varios días muestra la fecha junto a la hora', async () => {
    vi.mocked(obtenerHistorialIngresos).mockResolvedValue(
      respuesta([ingreso()], { desde: '2026-11-10', hasta: '2026-11-17' })
    );

    render(<HistorialIngresos />);

    expect((await screen.findByRole('rowheader')).textContent).toMatch(
      /17\/11\/26.*00:30/
    );
  });

  it('si falla, muestra el error y "Reintentar" vuelve a pedir', async () => {
    vi.mocked(obtenerHistorialIngresos)
      .mockRejectedValueOnce(new IngresosApiError(403, 'Forbidden'))
      .mockResolvedValueOnce(respuesta([ingreso()]));

    render(<HistorialIngresos />);

    expect((await screen.findByRole('alert')).textContent).toBe(
      'No se pudo consultar el historial. No tenés permisos para ver el historial de ingresos.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(await screen.findByRole('table')).toBeTruthy();
    expect(obtenerHistorialIngresos).toHaveBeenCalledTimes(2);
  });

  it('"Consultar" pide el rango elegido desde la página 1', async () => {
    vi.mocked(obtenerHistorialIngresos).mockResolvedValue(respuesta([]));
    render(<HistorialIngresos />);
    await screen.findByText(/No hubo ingresos/);

    fireEvent.change(screen.getByLabelText('Desde'), {
      target: { value: '2026-11-10' },
    });
    fireEvent.change(screen.getByLabelText('Hasta'), {
      target: { value: '2026-11-16' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Consultar' }));
    });

    expect(
      vi.mocked(obtenerHistorialIngresos).mock.calls.at(-1)?.[1]
    ).toMatchObject({
      desde: '2026-11-10',
      hasta: '2026-11-16',
      pagina: 0,
    });
  });

  it('con "desde" posterior a "hasta" avisa y no consulta', async () => {
    vi.mocked(obtenerHistorialIngresos).mockResolvedValue(respuesta([]));
    render(<HistorialIngresos />);
    await screen.findByText(/No hubo ingresos/);

    fireEvent.change(screen.getByLabelText('Desde'), {
      target: { value: '2026-11-17' },
    });
    fireEvent.change(screen.getByLabelText('Hasta'), {
      target: { value: '2026-11-10' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Consultar' }));

    expect(screen.getByRole('alert').textContent).toBe(
      'La fecha "desde" no puede ser posterior a "hasta".'
    );
    expect(obtenerHistorialIngresos).toHaveBeenCalledTimes(1);
  });

  it('pagina con "Siguiente" y "Anterior"', async () => {
    const pagina = Array.from({ length: 20 }, () => ingreso());
    vi.mocked(obtenerHistorialIngresos).mockResolvedValue(
      respuesta(pagina, { total: 45 })
    );
    render(<HistorialIngresos />);

    const nav = await screen.findByRole('navigation', {
      name: 'Paginación del historial de ingresos',
    });
    expect(within(nav).getByText('Mostrando 1–20 de 45')).toBeTruthy();
    expect(within(nav).getByText('Página 1 de 3')).toBeTruthy();

    await act(async () => {
      fireEvent.click(within(nav).getByRole('button', { name: 'Siguiente' }));
    });

    expect(
      vi.mocked(obtenerHistorialIngresos).mock.calls.at(-1)?.[1]
    ).toMatchObject({ pagina: 1 });
  });
});

describe('Detalle de cada ingreso (30.6)', () => {
  beforeEach(() => {
    vi.mocked(obtenerHistorialIngresos).mockReset();
  });
  afterEach(() => cleanup());

  const MANUAL = ingreso({
    reserva_id: null,
    tipo_ingreso: 'manual',
    tipo_cliente: 'visitante',
    forma_pago: 'efectivo',
    titular: 'Marta Díaz',
    dni: '28999111',
    tipo_reserva: null,
    monto_cobrado: 4500,
    personas: 3,
    fecha_hora_ingreso: '2026-11-17T15:10:00Z',
  });

  const abrirTabla = async (items = [ingreso(), MANUAL]) => {
    vi.mocked(obtenerHistorialIngresos).mockResolvedValue(respuesta(items));
    render(<HistorialIngresos />);
    await screen.findByRole('table');
  };

  it('cada fila tiene su propio botón "Ver detalle" con el nombre y la hora en el nombre accesible', async () => {
    await abrirTabla();

    expect(screen.getAllByRole('button', { name: /^Ver detalle/ })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Ver detalle del ingreso de Marta Díaz de las 12:10' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ver detalle del ingreso de Ana Pérez de las 00:30' })).toBeTruthy();
  });

  it('el detalle de un ingreso manual muestra nombre, DNI, personas, forma de pago y monto', async () => {
    await abrirTabla();

    fireEvent.click(screen.getByRole('button', { name: /Ver detalle del ingreso de Marta Díaz/ }));

    const dialogo = await screen.findByRole('dialog', { name: 'Ingreso de Marta Díaz' });
    const texto = dialogo.textContent ?? '';
    expect(texto).toMatch(/Ingreso manual, sin reserva/);
    expect(texto).toMatch(/TitularMarta Díaz/);
    expect(texto).toMatch(/DNI28999111/);
    expect(texto).toMatch(/Personas3/);
    expect(texto).toMatch(/Forma de pagoEfectivo/);
    expect(texto).toMatch(/Monto cobrado\$4\.500/);
    expect(texto).toMatch(/No tiene \(ingreso manual\)/);
    // Un ingreso manual no tiene reserva que abrir
    expect(within(dialogo).queryByRole('button', { name: 'Ver reserva completa' })).toBeNull();
  });

  it('el detalle de un ingreso web muestra titular, tipo de reserva, personas y lo cobrado', async () => {
    await abrirTabla();

    fireEvent.click(screen.getByRole('button', { name: /Ver detalle del ingreso de Ana Pérez/ }));

    const texto = (await screen.findByRole('dialog', { name: 'Ingreso de Ana Pérez' })).textContent ?? '';
    expect(texto).toMatch(/Reserva #7c9e6679/);
    expect(texto).toMatch(/Tipo de reservaCarpa/);
    expect(texto).toMatch(/Personas3/);
    expect(texto).toMatch(/Monto cobrado\$12\.000/);
    expect(texto).toMatch(/Medio de cobroMercado Pago/);
    expect(texto).toMatch(/Registrado enDispositivo aaaaaaaa/);
    expect(texto).toMatch(/Escaneado el17\/11\/2026,? 00:30/);
  });

  it('sin nombre, sin tipo y sin cobro lo dice en vez de dejar el dato vacío', async () => {
    await abrirTabla([
      ingreso({ titular: null, tipo_reserva: null, monto_cobrado: null }),
      { ...MANUAL, titular: null, dni: null, monto_cobrado: null, forma_pago: null },
    ]);

    expect(screen.getAllByText('Sin nombre')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: /Ver detalle del ingreso de persona sin nombre/ })[0]);

    const texto = (await screen.findByRole('dialog')).textContent ?? '';
    expect(texto).toMatch(/Sin nombre registrado/);
    expect(texto).toMatch(/Tipo de reservaSin tipo/);
    expect(texto).toMatch(/Sin cobro registrado/);
  });

  it('un ingreso que el administrador no admitió lo avisa en la fila y en el detalle', async () => {
    await abrirTabla([ingreso({ admitido: false })]);

    expect(within(screen.getByRole('table')).getByText('No admitido')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Ver detalle/ }));

    expect((await screen.findByRole('note')).textContent).toMatch(/no cuenta en la\s+ocupación/);
  });

  it('un ingreso admitido no muestra el aviso de "No admitido"', async () => {
    await abrirTabla();

    expect(within(screen.getByRole('table')).queryByText('No admitido')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: /Ver detalle/ })[0]);
    await screen.findByRole('dialog');
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('muestra el socio no válido en el detalle', async () => {
    await abrirTabla([{ ...MANUAL, socio_no_valido: 'DNI 30111222: cuota vencida' }]);

    fireEvent.click(screen.getByRole('button', { name: /Ver detalle/ }));

    expect((await screen.findByRole('dialog')).textContent).toMatch(/Socio no válido: DNI 30111222: cuota vencida/);
  });

  it('"Cerrar" cierra el detalle y devuelve el foco al botón de la fila', async () => {
    await abrirTabla();
    const boton = screen.getByRole('button', { name: /Ver detalle del ingreso de Marta Díaz/ });
    boton.focus();
    fireEvent.click(boton);
    const dialogo = await screen.findByRole('dialog');

    fireEvent.click(within(dialogo).getByRole('button', { name: 'Cerrar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(boton));
  });

  it('con Escape también se cierra el detalle', async () => {
    await abrirTabla();
    fireEvent.click(screen.getAllByRole('button', { name: /Ver detalle/ })[0]);
    const dialogo = await screen.findByRole('dialog');

    fireEvent.keyDown(dialogo, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('"Ver reserva completa" cierra el detalle y abre la reserva del ingreso web', async () => {
    await abrirTabla();
    fireEvent.click(screen.getByRole('button', { name: /Ver detalle del ingreso de Ana Pérez/ }));
    await screen.findByRole('dialog', { name: 'Ingreso de Ana Pérez' });

    fireEvent.click(screen.getByRole('button', { name: 'Ver reserva completa' }));

    const reserva = await screen.findByRole('dialog', { name: 'Reserva completa' });
    expect(reserva.textContent).toBe('7c9e6679-7425-40de-944b-e07fc1f90ae7');
    expect(screen.queryByRole('dialog', { name: 'Ingreso de Ana Pérez' })).toBeNull();
  });
});
