// @vitest-environment jsdom

import 'fake-indexeddb/auto';

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/db/db';
import { dbService } from '@/services/dbService';
import type { IJwtPayload } from '@/types/security';
import { verificarQR } from '@/utils/security';
import { diaEnArgentina } from '@/utils/vigenciaQR';
import RegistroManual from './RegistroManual';

// La firma del QR se prueba en accessValidationService; acá interesa qué hace la pantalla con el resultado
vi.mock('@/utils/security', () => ({ verificarQR: vi.fn() }));

function simularConexion(enLinea: boolean) {
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    get: () => enLinea,
  });
}

function mostrar() {
  return render(
    <MemoryRouter initialEntries={['/acceso/manual']}>
      <Routes>
        <Route path="/acceso/manual" element={<RegistroManual />} />
        <Route path="/acceso" element={<p>Pantalla del escáner</p>} />
      </Routes>
    </MemoryRouter>
  );
}

function completar({
  nombre = 'Elena Efectivo',
  acompanantes = '1',
  monto = '3500',
} = {}) {
  fireEvent.change(screen.getByLabelText('Nombre completo'), {
    target: { value: nombre },
  });
  fireEvent.change(screen.getByLabelText('Acompañantes'), {
    target: { value: acompanantes },
  });
  fireEvent.change(screen.getByLabelText(/Monto cobrado/), {
    target: { value: monto },
  });
}

describe('Registro manual en su propia pantalla (26.4)', () => {
  beforeEach(async () => {
    simularConexion(false);
    await db.ingresos_pendientes.clear();
    await db.historial.clear();
    await db.configuracion.clear();
  });

  afterEach(async () => {
    cleanup();
    simularConexion(true);
    await db.ingresos_pendientes.clear();
    await db.historial.clear();
    await db.configuracion.clear();
  });

  it('muestra el formulario con su título', () => {
    mostrar();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Registro manual' })
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Guardar Ingreso' })
    ).toBeTruthy();
  });

  it('al guardar muestra la confirmación de la pantalla 4 con el ID local y lo deja en la cola', async () => {
    mostrar();
    completar();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

    const titulo = await screen.findByRole('heading', {
      level: 1,
      name: 'Ingreso registrado',
    });
    // El foco pasa a la confirmación para que el lector la anuncie
    await waitFor(() => expect(document.activeElement).toBe(titulo));
    expect(
      screen.getByText('Se sincronizará cuando regrese Internet.')
    ).toBeTruthy();

    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(screen.getByText('ID local').nextElementSibling?.textContent).toBe(
      pendiente.jti
    );
    expect(pendiente.qr_payload).toMatchObject({
      dni: '', // sin reserva y sin socios no se pide el DNI
      cantidad_personas: 2,
      monto_cobrado: 3500,
    });
    expect(screen.getByText('Personas').nextElementSibling?.textContent).toBe(
      '2'
    );
    expect(
      screen.getByText('Monto cobrado').nextElementSibling?.textContent
    ).toBe('$3500.00');
  });

  it('"Aceptar" vuelve al escáner', async () => {
    mostrar();
    completar();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Aceptar' }));

    expect(screen.getByText('Pantalla del escáner')).toBeTruthy();
  });

  it('con conexión, la confirmación no dice que falta Internet', async () => {
    simularConexion(true);
    mostrar();
    completar();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

    expect(
      await screen.findByText(
        'Se envía al servidor en la próxima sincronización.'
      )
    ).toBeTruthy();
  });

  it('"Cancelar" vuelve al escáner sin guardar nada', async () => {
    mostrar();
    completar();

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    expect(screen.getByText('Pantalla del escáner')).toBeTruthy();
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('sin reserva no pide el DNI al principio', () => {
    mostrar();

    expect(screen.queryByLabelText('DNI / Pasaporte')).toBeNull();
  });

  it('sin nombre o sin monto avisa en la pantalla y no guarda', async () => {
    mostrar();
    completar({ nombre: '' });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Completá el nombre/
    );

    completar({ monto: '' });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Ingresá el monto cobrado/
    );

    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('con el camping lleno no deja guardar', async () => {
    await dbService.guardarCapacidadMaxima(2);
    await dbService.guardarConfiguracion('ocupacion_actual', '2');
    mostrar();

    expect(
      await screen.findByText(
        /CAMPING LLENO: no se pueden registrar más ingresos/
      )
    ).toBeTruthy();
    expect(
      (
        screen.getByRole('button', {
          name: 'Guardar Ingreso',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
  });

  it('si el grupo no entra en el cupo, muestra el motivo y sigue en el formulario', async () => {
    await dbService.guardarCapacidadMaxima(3);
    await dbService.guardarConfiguracion('ocupacion_actual', '2');
    mostrar();
    completar({ acompanantes: '1' });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));
    });

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /CAPACIDAD_EXCEDIDA/
    );
    expect(
      screen.getByRole('heading', { level: 1, name: 'Registro manual' })
    ).toBeTruthy();
  });
});

describe('Registro manual con reserva: pedir el código del QR (29.1)', () => {
  const RESERVA_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const qrReserva = (cambios: Partial<IJwtPayload> = {}): IJwtPayload => ({
    jti: 'qr-reserva-1',
    reserva_id: RESERVA_ID,
    camping_id: 'CAMP-01',
    iat: 1,
    exp: 9999999999,
    cantidad_personas: 3,
    typ: 'visitante',
    // Estadía de hoy: la 28.1 rechaza el código de una reserva que no incluye el día de hoy
    dat: diaEnArgentina(),
    egr: diaEnArgentina(),
    ...cambios,
  });

  const limpiar = async () => {
    await db.ingresos_pendientes.clear();
    await db.historial.clear();
    await db.configuracion.clear();
    await db.blacklist.clear();
  };

  // Elige "Manual con Reserva" y completa el formulario con el código indicado
  function completarConReserva({
    codigo = 'token-de-prueba',
    monto = '0',
  } = {}) {
    fireEvent.change(screen.getByLabelText('Nombre completo'), {
      target: { value: 'Elena Reserva' },
    });
    fireEvent.change(screen.getByLabelText('Tipo de Ingreso'), {
      target: { value: 'Manual con Reserva' },
    });
    fireEvent.change(screen.getByLabelText('DNI / Pasaporte'), {
      target: { value: '30111222' },
    });
    if (codigo !== '') {
      fireEvent.change(screen.getByLabelText(/Código de la reserva/), {
        target: { value: codigo },
      });
    }
    fireEvent.change(screen.getByLabelText(/Monto cobrado/), {
      target: { value: monto },
    });
  }

  beforeEach(async () => {
    simularConexion(false);
    vi.mocked(verificarQR).mockReset();
    await limpiar();
  });

  afterEach(async () => {
    cleanup();
    simularConexion(true);
    await limpiar();
  });

  it('el campo del código aparece solo al elegir "Manual con Reserva"', () => {
    mostrar();
    expect(screen.queryByLabelText(/Código de la reserva/)).toBeNull();
    expect(screen.getByLabelText('Acompañantes')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Tipo de Ingreso'), {
      target: { value: 'Manual con Reserva' },
    });

    expect(screen.getByLabelText(/Código de la reserva/)).toBeTruthy();
    // La cantidad de personas la define la reserva
    expect(screen.queryByLabelText('Acompañantes')).toBeNull();
  });

  it('sin código avisa y no guarda', async () => {
    mostrar();
    completarConReserva({ codigo: '' });

    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Ingresá el código de la reserva/
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('un código inexistente o inválido muestra un error claro y no guarda', async () => {
    vi.mocked(verificarQR).mockResolvedValue({
      ok: false,
      motivo: 'FIRMA_INVALIDA',
    });
    mostrar();
    completarConReserva();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Código inválido/
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('un código válido guarda el ingreso vinculado a la reserva, sin conexión', async () => {
    vi.mocked(verificarQR).mockResolvedValue({
      ok: true,
      payload: qrReserva(),
    });
    mostrar();
    completarConReserva();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

    await screen.findByRole('heading', {
      level: 1,
      name: 'Ingreso registrado',
    });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.jti).toBe('qr-reserva-1');
    expect(pendiente.qr_payload).toMatchObject({
      tipo_ingreso: 'MANUAL',
      reserva_id: RESERVA_ID,
      dni: '30111222',
      cantidad_personas: 3,
    });
    expect(screen.getByText('Personas').nextElementSibling?.textContent).toBe(
      '3'
    );
  });

  it('un código ya ingresado muestra un error claro y no vuelve a guardar', async () => {
    vi.mocked(verificarQR).mockResolvedValue({
      ok: true,
      payload: qrReserva(),
    });
    await dbService.registrarIngresoManualConReserva(
      '30111222',
      'Elena Reserva',
      qrReserva(),
      0
    );
    mostrar();
    completarConReserva();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Esta reserva ya ingresó/
    );
    expect(await db.ingresos_pendientes.count()).toBe(1);
  });

  it('una reserva cancelada (en la lista del dispositivo) no puede ingresar', async () => {
    vi.mocked(verificarQR).mockResolvedValue({
      ok: true,
      payload: qrReserva(),
    });
    await dbService.agregarABlacklist(RESERVA_ID);
    mostrar();
    completarConReserva();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Reserva cancelada/
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('un código de otro día muestra "Este QR no es válido para hoy" y no guarda', async () => {
    vi.mocked(verificarQR).mockResolvedValue({
      ok: true,
      payload: qrReserva({ dat: '2020-01-01', egr: '2020-01-03' }),
    });
    mostrar();
    completarConReserva();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Este QR no es válido para hoy/
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
    expect(await db.historial.count()).toBe(0);
  });

  it('un código auténtico pero vencido muestra el mismo mensaje y no guarda', async () => {
    vi.mocked(verificarQR).mockResolvedValue({ ok: false, motivo: 'VENCIDO' });
    mostrar();
    completarConReserva();

    fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Este QR no es válido para hoy/
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });
});
