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

// Cuántas personas entran en un tramo de edad (el guardia cuenta, no carga edades una por una)
const cargarTramo = (etiqueta: RegExp, valor: string) =>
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

  it('con descuentos por edad pide cuántas personas entran en cada tramo, no la edad de cada una', async () => {
    await dbService.guardarDescuentosActivos([MENORES, JUBILADOS]);
    mostrar();
    completarVisitante('9'); // 10 personas: nada se lista de a una

    await elegirTipo(CARPA.id);

    expect(await screen.findByLabelText(/^Menores de 12/)).toBeTruthy();
    expect(screen.getByLabelText(/^Jubilados/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Edad del/)).toBeNull();
  });

  it('calcula el monto con las personas de cada tramo', async () => {
    await dbService.guardarDescuentosActivos([MENORES, JUBILADOS]);
    mostrar();
    completarVisitante('2'); // 3 personas
    await elegirTipo(CARPA.id);
    await screen.findByLabelText(/^Menores de 12/);

    cargarTramo(/^Menores de 12/, '1');
    cargarTramo(/^Jubilados/, '1');

    // 5000 + 2500 (menor, 50 %) + 3500 (jubilado, 30 %)
    await waitFor(() => expect(campoMonto().value).toBe('11.000'));
    expect(screen.getByText(/Incluye descuento en 2 personas/)).toBeTruthy();
  });

  it('un tramo no puede tener más personas que las que hay', async () => {
    await dbService.guardarDescuentosActivos([MENORES, JUBILADOS]);
    mostrar();
    completarVisitante('1'); // 2 personas
    await elegirTipo(CARPA.id);
    await screen.findByLabelText(/^Menores de 12/);

    cargarTramo(/^Menores de 12/, '5');
    expect(
      (screen.getByLabelText(/^Menores de 12/) as HTMLInputElement).value
    ).toBe('2');
    // los dos lugares ya están ocupados: otro tramo no puede sumar a nadie
    cargarTramo(/^Jubilados/, '1');

    expect(
      (screen.getByLabelText(/^Jubilados/) as HTMLInputElement).value
    ).toBe('0');
    await waitFor(() => expect(campoMonto().value).toBe('5.000'));
  });

  it('multiplica por las noches antes de aplicar el descuento', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    mostrar();
    completarVisitante('1');
    await elegirTipo(CARPA.id);
    await screen.findByLabelText(/^Menores de 12/);
    fireEvent.change(screen.getByLabelText(/^Noches/), {
      target: { value: '2' },
    });

    cargarTramo(/^Menores de 12/, '1');

    // 10000 + 5000 (50 % de 10000)
    await waitFor(() => expect(campoMonto().value).toBe('15.000'));
  });

  it('guarda el monto con descuentos y la cantidad de personas, sin conexión', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    mostrar();
    completarVisitante('1');
    await elegirTipo(CARPA.id);
    await screen.findByLabelText(/^Menores de 12/);
    cargarTramo(/^Menores de 12/, '1');
    await waitFor(() => expect(campoMonto().value).toBe('7.500'));

    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload).toMatchObject({
      tipo_ingreso: 'MANUAL',
      cantidad_personas: 2,
      monto_cobrado: 7500,
    });
  });

  it('sin descuentos por edad no pide tramos y cobra el precio completo', async () => {
    await dbService.guardarDescuentosActivos([SOCIO]);
    mostrar();
    completarVisitante('1');

    await elegirTipo(CARPA.id);

    await waitFor(() => expect(campoMonto().value).toBe('10.000'));
    expect(screen.queryByLabelText(/^Menores de 12/)).toBeNull();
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
    await screen.findByLabelText(/^Adultos jóvenes/);

    cargarTramo(/^Adultos jóvenes/, '1');

    await waitFor(() => expect(campoMonto().value).toBe('4.500'));
  });

  it('en la cabaña no pide tramos de edad: se cobra por noche', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    mostrar();
    completarVisitante('1');

    await elegirTipo(CABANA.id);

    await waitFor(() => expect(campoMonto().value).toBe('25.000'));
    expect(screen.queryByLabelText(/^Menores de 12/)).toBeNull();
  });

  it('si el dispositivo nunca descargó los descuentos lo avisa', async () => {
    mostrar();
    completarVisitante('0');

    await elegirTipo(CARPA.id);

    expect(
      await screen.findByText(/todavía no descargó los descuentos/)
    ).toBeTruthy();
    await waitFor(() => expect(campoMonto().value).toBe('5.000'));
  });
});
