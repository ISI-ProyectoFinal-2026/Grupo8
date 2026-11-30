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
import type { DescuentoActivo } from '@/lib/descuentosActivos';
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
const MENORES: DescuentoActivo = {
  codigo: 'menores',
  nombre: 'Menores de 12',
  aplica_a: 'edad',
  porcentaje: 50,
  edad_min: 0,
  edad_max: 11,
};
const JUBILADOS: DescuentoActivo = {
  codigo: 'jubilados',
  nombre: 'Jubilados',
  aplica_a: 'edad',
  porcentaje: 30,
  edad_min: 65,
  edad_max: 120,
};
const SOCIO: DescuentoActivo = {
  codigo: 'socio',
  nombre: 'Socios',
  aplica_a: 'socio',
  porcentaje: 20,
  edad_min: null,
  edad_max: null,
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
  screen.getByLabelText(/Monto cobrado/) as HTMLInputElement;

function completarVisitante(acompanantes: string) {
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

const cargarEdad = (etiqueta: string, valor: string) =>
  fireEvent.change(screen.getByLabelText(etiqueta), {
    target: { value: valor },
  });

const guardar = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

describe('Registro manual: varias personas y descuentos por edad (29.4)', () => {
  const limpiar = async () => {
    await db.ingresos_pendientes.clear();
    await db.historial.clear();
    await db.configuracion.clear();
  };

  beforeEach(async () => {
    simularConexion(false);
    await limpiar();
    await dbService.guardarTiposReserva([CARPA, CABANA]);
  });

  afterEach(async () => {
    cleanup();
    simularConexion(true);
    await limpiar();
  });

  it('con descuentos por edad pide la edad de cada persona, titular y acompañantes', async () => {
    await dbService.guardarDescuentosActivos([MENORES, SOCIO]);
    mostrar();
    completarVisitante('2'); // 3 personas

    await elegirTipo(CARPA.id);

    expect(await screen.findByLabelText('Edad del titular')).toBeTruthy();
    expect(screen.getByLabelText('Edad del acompañante 1')).toBeTruthy();
    expect(screen.getByLabelText('Edad del acompañante 2')).toBeTruthy();
    expect(screen.queryByLabelText('Edad del acompañante 3')).toBeNull();
  });

  it('calcula el monto por persona con el descuento de cada edad', async () => {
    await dbService.guardarDescuentosActivos([MENORES, JUBILADOS]);
    mostrar();
    completarVisitante('2'); // 3 personas
    await elegirTipo(CARPA.id);
    await screen.findByLabelText('Edad del titular');

    cargarEdad('Edad del titular', '40');
    cargarEdad('Edad del acompañante 1', '8');
    cargarEdad('Edad del acompañante 2', '70');

    // 5000 + 2500 (menor, 50 %) + 3500 (jubilado, 30 %)
    await waitFor(() => expect(campoMonto().value).toBe('11000'));
    expect(
      screen.getByText(/Incluye descuento por edad en 2 personas/)
    ).toBeTruthy();
  });

  it('no calcula hasta que todas las edades estén cargadas, y se recalcula al cambiarlas', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    mostrar();
    completarVisitante('1');
    await elegirTipo(CARPA.id);
    await screen.findByLabelText('Edad del titular');

    cargarEdad('Edad del titular', '30');
    expect(campoMonto().value).toBe('');

    cargarEdad('Edad del acompañante 1', '30');
    await waitFor(() => expect(campoMonto().value).toBe('10000'));

    cargarEdad('Edad del acompañante 1', '5');
    await waitFor(() => expect(campoMonto().value).toBe('7500'));
  });

  it('multiplica por las noches antes de aplicar el descuento', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    mostrar();
    completarVisitante('1');
    await elegirTipo(CARPA.id);
    await screen.findByLabelText('Edad del titular');
    fireEvent.change(screen.getByLabelText(/^Noches/), {
      target: { value: '2' },
    });

    cargarEdad('Edad del titular', '30');
    cargarEdad('Edad del acompañante 1', '10');

    // 10000 + 5000 (50 % de 10000)
    await waitFor(() => expect(campoMonto().value).toBe('15000'));
  });

  it('guarda el monto con descuentos y la cantidad de personas, sin conexión', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    mostrar();
    completarVisitante('1');
    await elegirTipo(CARPA.id);
    await screen.findByLabelText('Edad del titular');
    cargarEdad('Edad del titular', '35');
    cargarEdad('Edad del acompañante 1', '9');
    await waitFor(() => expect(campoMonto().value).toBe('7500'));

    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload).toMatchObject({
      tipo_ingreso: 'MANUAL',
      cantidad_personas: 2,
      monto_cobrado: 7500,
    });
  });

  it('sin la edad de alguna persona avisa cuál falta y no guarda', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    mostrar();
    completarVisitante('1');
    await elegirTipo(CARPA.id);
    await screen.findByLabelText('Edad del titular');
    cargarEdad('Edad del titular', '35');
    fireEvent.change(campoMonto(), { target: { value: '5000' } });

    guardar();

    expect((await screen.findByRole('alert')).textContent).toContain(
      'edad válida para el acompañante 1'
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('sin descuentos por edad no pide edades y cobra el precio completo', async () => {
    await dbService.guardarDescuentosActivos([SOCIO]);
    mostrar();
    completarVisitante('1');

    await elegirTipo(CARPA.id);

    await waitFor(() => expect(campoMonto().value).toBe('10000'));
    expect(screen.queryByLabelText('Edad del titular')).toBeNull();
  });

  it('un descuento nuevo creado desde el panel también se tiene en cuenta', async () => {
    await dbService.guardarDescuentosActivos([
      {
        codigo: 'adultos_jovenes',
        nombre: 'Adultos jóvenes',
        aplica_a: 'edad',
        porcentaje: 10,
        edad_min: 25,
        edad_max: 35,
      },
    ]);
    mostrar();
    completarVisitante('0');
    await elegirTipo(CARPA.id);
    await screen.findByLabelText('Edad del titular');

    cargarEdad('Edad del titular', '30');

    await waitFor(() => expect(campoMonto().value).toBe('4500'));
  });

  it('en la cabaña no pide edades: se cobra por noche', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    mostrar();
    completarVisitante('1');

    await elegirTipo(CABANA.id);

    await waitFor(() => expect(campoMonto().value).toBe('25000'));
    expect(screen.queryByLabelText('Edad del titular')).toBeNull();
  });

  it('si el dispositivo nunca descargó los descuentos lo avisa', async () => {
    mostrar();
    completarVisitante('0');

    await elegirTipo(CARPA.id);

    expect(
      await screen.findByText(/todavía no descargó los descuentos/)
    ).toBeTruthy();
    await waitFor(() => expect(campoMonto().value).toBe('5000'));
  });
});
