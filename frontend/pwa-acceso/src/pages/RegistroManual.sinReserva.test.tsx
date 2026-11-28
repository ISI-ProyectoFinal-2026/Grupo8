// @vitest-environment jsdom

import 'fake-indexeddb/auto';

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/db/db';
import type { TipoReserva } from '@/lib/tiposReserva';
import { dbService } from '@/services/dbService';
import RegistroManual from './RegistroManual';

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

const campoMonto = () =>
  screen.getByLabelText(/Monto cobrado en efectivo/) as HTMLInputElement;

function completarVisitante(acompanantes = '1') {
  fireEvent.change(screen.getByLabelText('DNI / Pasaporte'), {
    target: { value: '30111222' },
  });
  fireEvent.change(screen.getByLabelText('Nombre completo'), {
    target: { value: 'Elena Efectivo' },
  });
  fireEvent.change(screen.getByLabelText('Acompañantes'), {
    target: { value: acompanantes },
  });
}

async function elegirTipo(id: string) {
  const selector = await screen.findByLabelText('Tipo de reserva');
  fireEvent.change(selector, { target: { value: id } });
}

const cambiarNoches = (valor: string) =>
  fireEvent.change(screen.getByLabelText(/^Noches/), {
    target: { value: valor },
  });

const guardar = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

describe('Registro manual sin reserva: tipo, noches y monto automático (29.2)', () => {
  const limpiar = async () => {
    await db.ingresos_pendientes.clear();
    await db.historial.clear();
    await db.configuracion.clear();
  };

  beforeEach(async () => {
    simularConexion(false);
    await limpiar();
  });

  afterEach(async () => {
    cleanup();
    simularConexion(true);
    await limpiar();
  });

  it('sin tipos descargados avisa y deja cargar el monto a mano', async () => {
    mostrar();
    expect(
      await screen.findByText(/todavía no descargó los tipos de reserva/)
    ).toBeTruthy();
    expect(screen.queryByLabelText('Tipo de reserva')).toBeNull();

    completarVisitante('0');
    fireEvent.change(campoMonto(), { target: { value: '3500' } });
    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload.monto_cobrado).toBe(3500);
  });

  it('con tipos guardados ofrece los activos y calcula el monto sin conexión', async () => {
    await dbService.guardarTiposReserva([CARPA, CABANA]);
    mostrar();
    completarVisitante('1'); // 2 personas

    await elegirTipo(CARPA.id);
    cambiarNoches('2');

    expect(campoMonto().value).toBe('20000'); // 5000 × 2 personas × 2 noches
    expect(screen.getByRole('option', { name: /Carpa/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /Cabaña/ })).toBeTruthy();
  });

  it('por persona, pasar el día (0 noches) cobra una jornada', async () => {
    await dbService.guardarTiposReserva([CARPA]);
    mostrar();
    completarVisitante('1');

    await elegirTipo(CARPA.id);

    expect(campoMonto().value).toBe('10000'); // 5000 × 2 personas × 1 jornada
  });

  it('en la cabaña cobra el precio por noche, sin importar las personas, y arranca en 1 noche', async () => {
    await dbService.guardarTiposReserva([CARPA, CABANA]);
    mostrar();
    completarVisitante('2'); // 3 personas

    await elegirTipo(CABANA.id);
    expect((screen.getByLabelText(/^Noches/) as HTMLInputElement).value).toBe(
      '1'
    );
    expect(campoMonto().value).toBe('25000');

    cambiarNoches('3');
    expect(campoMonto().value).toBe('75000');
  });

  it('el monto se recalcula al cambiar las personas', async () => {
    await dbService.guardarTiposReserva([CARPA]);
    mostrar();
    completarVisitante('0');
    await elegirTipo(CARPA.id);
    cambiarNoches('1');
    expect(campoMonto().value).toBe('5000');

    fireEvent.change(screen.getByLabelText('Acompañantes'), {
      target: { value: '2' },
    });

    expect(campoMonto().value).toBe('15000');
  });

  it('el guardia puede corregir el monto, y se guarda lo que escribió', async () => {
    await dbService.guardarTiposReserva([CARPA]);
    mostrar();
    completarVisitante('1');
    await elegirTipo(CARPA.id);
    cambiarNoches('2');

    fireEvent.change(campoMonto(), { target: { value: '18000' } });
    expect(campoMonto().value).toBe('18000');
    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload).toMatchObject({
      cantidad_personas: 2,
      monto_cobrado: 18000,
    });
  });

  it('al cambiar las noches después de editar el monto, vuelve el calculado', async () => {
    await dbService.guardarTiposReserva([CARPA]);
    mostrar();
    completarVisitante('0');
    await elegirTipo(CARPA.id);
    fireEvent.change(campoMonto(), { target: { value: '1' } });

    cambiarNoches('2');

    expect(campoMonto().value).toBe('10000');
  });

  it('guarda el monto calculado en el ingreso, sin conexión', async () => {
    await dbService.guardarTiposReserva([CARPA]);
    mostrar();
    completarVisitante('1');
    await elegirTipo(CARPA.id);
    cambiarNoches('2');

    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload).toMatchObject({
      tipo_ingreso: 'MANUAL',
      cantidad_personas: 2,
      monto_cobrado: 20000,
    });
    await waitFor(() =>
      expect(
        screen.getByText('Monto cobrado').nextElementSibling?.textContent
      ).toBe('$20000.00')
    );
  });

  it('sin elegir el tipo avisa y no guarda', async () => {
    await dbService.guardarTiposReserva([CARPA]);
    mostrar();
    completarVisitante('0');
    await screen.findByLabelText('Tipo de reserva');

    guardar();

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Elegí el tipo de reserva/
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('una cabaña con 0 noches avisa y no guarda', async () => {
    await dbService.guardarTiposReserva([CABANA]);
    mostrar();
    completarVisitante('0');
    await elegirTipo(CABANA.id);
    cambiarNoches('0');

    guardar();

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /al menos 1 noche/
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('más personas que el máximo del tipo avisa y no guarda', async () => {
    await dbService.guardarTiposReserva([CABANA]);
    mostrar();
    completarVisitante('4'); // 5 personas, la cabaña admite 4
    await elegirTipo(CABANA.id);

    guardar();

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /admite como máximo 4 personas/
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('con reserva no pide tipo ni noches', async () => {
    await dbService.guardarTiposReserva([CARPA]);
    mostrar();
    await screen.findByLabelText('Tipo de reserva');

    fireEvent.change(screen.getByLabelText('Tipo de Ingreso'), {
      target: { value: 'Manual con Reserva' },
    });

    expect(screen.queryByLabelText('Tipo de reserva')).toBeNull();
    expect(screen.queryByLabelText(/^Noches/)).toBeNull();
  });
});
