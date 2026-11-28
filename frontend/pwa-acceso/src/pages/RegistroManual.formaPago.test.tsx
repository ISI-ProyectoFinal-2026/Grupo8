// @vitest-environment jsdom

import 'fake-indexeddb/auto';

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/db/db';
import RegistroManual from './RegistroManual';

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

const campoFormaPago = () =>
  screen.getByLabelText('Forma de pago') as HTMLSelectElement;

function completarVisitante() {
  fireEvent.change(screen.getByLabelText('DNI / Pasaporte'), {
    target: { value: '30111222' },
  });
  fireEvent.change(screen.getByLabelText('Nombre completo'), {
    target: { value: 'Elena Efectivo' },
  });
  fireEvent.change(screen.getByLabelText('Acompañantes'), {
    target: { value: '0' },
  });
  fireEvent.change(screen.getByLabelText(/Monto cobrado/), {
    target: { value: '5000' },
  });
}

const guardar = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

describe('Registro manual: forma de pago (29.3)', () => {
  const limpiar = async () => {
    await db.ingresos_pendientes.clear();
    await db.historial.clear();
    await db.configuracion.clear();
  };

  beforeEach(async () => {
    simularConexion(false);
    await limpiar();
    // Sin tipos descargados el monto se carga a mano, que es lo que necesita este caso
  });

  afterEach(async () => {
    cleanup();
    simularConexion(true);
    await limpiar();
  });

  it('ofrece efectivo y transferencia, con efectivo elegido por defecto', () => {
    mostrar();

    expect(campoFormaPago().value).toBe('EFECTIVO');
    expect(
      Array.from(campoFormaPago().options).map((o) => o.textContent)
    ).toEqual(['Efectivo', 'Transferencia']);
  });

  it('guarda en el ingreso la forma de pago elegida y la muestra al confirmar', async () => {
    mostrar();
    completarVisitante();
    fireEvent.change(campoFormaPago(), { target: { value: 'TRANSFERENCIA' } });

    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload).toMatchObject({
      tipo_ingreso: 'MANUAL',
      forma_pago: 'TRANSFERENCIA',
    });
    expect(
      screen.getByText('Forma de pago').nextElementSibling?.textContent
    ).toBe('Transferencia');
  });

  it('si no se toca, guarda efectivo', async () => {
    mostrar();
    completarVisitante();

    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload).toMatchObject({ forma_pago: 'EFECTIVO' });
  });
});
