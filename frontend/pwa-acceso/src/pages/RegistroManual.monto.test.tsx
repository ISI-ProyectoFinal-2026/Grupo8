// @vitest-environment jsdom

import 'fake-indexeddb/auto';

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/db/db';
import RegistroManual from './RegistroManual';

// El monto del registro manual se ve con puntos de miles (28.5), pero lo que se guarda en
// IndexedDB y se manda al servidor es siempre un number.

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

const monto = () => screen.getByLabelText(/Monto cobrado/) as HTMLInputElement;

async function guardarCon(
  usuario: ReturnType<typeof userEvent.setup>,
  textoMonto: string
) {
  await usuario.type(
    screen.getByLabelText('Nombre completo'),
    'Elena Efectivo'
  );
  if (textoMonto) await usuario.type(monto(), textoMonto);
  await usuario.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));
}

describe('Registro manual: monto con puntos de miles (28.5)', () => {
  beforeEach(async () => {
    await db.ingresos_pendientes.clear();
    await db.historial.clear();
    await db.configuracion.clear();
  });

  afterEach(async () => {
    cleanup();
    await db.ingresos_pendientes.clear();
    await db.historial.clear();
    await db.configuracion.clear();
  });

  it('el campo muestra los puntos de miles y es de texto con teclado decimal', async () => {
    const usuario = userEvent.setup();
    mostrar();

    await usuario.type(monto(), '100000');

    expect(monto().value).toBe('100.000');
    expect(monto().type).toBe('text');
    expect(monto().getAttribute('inputmode')).toBe('decimal');
  });

  it('guarda en IndexedDB un number sin puntos: "100.000,50" → 100000.5', async () => {
    const usuario = userEvent.setup();
    mostrar();

    await guardarCon(usuario, '100000,50');

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    const guardado = (pendiente.qr_payload as { monto_cobrado: unknown })
      .monto_cobrado;
    expect(guardado).toBe(100000.5);
    expect(typeof guardado).toBe('number');
  });

  it('guarda un entero con miles como number: "1.250" → 1250', async () => {
    const usuario = userEvent.setup();
    mostrar();

    await guardarCon(usuario, '1250');

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(
      (pendiente.qr_payload as { monto_cobrado: number }).monto_cobrado
    ).toBe(1250);
  });

  it('un monto en 0 se guarda como 0: "0" es válido, vacío no', async () => {
    const usuario = userEvent.setup();
    mostrar();

    await guardarCon(usuario, '0');

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(
      (pendiente.qr_payload as { monto_cobrado: number }).monto_cobrado
    ).toBe(0);
  });

  it('con el monto vacío avisa y no guarda', async () => {
    const usuario = userEvent.setup();
    mostrar();

    await guardarCon(usuario, '');

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Ingresá el monto cobrado/
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('una coma sola se ve como "0," y se guarda como 0, lo mismo que se ve', async () => {
    const usuario = userEvent.setup();
    mostrar();

    await guardarCon(usuario, ',');

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(
      (pendiente.qr_payload as { monto_cobrado: number }).monto_cobrado
    ).toBe(0);
  });

  it('la confirmación muestra el monto cobrado como antes', async () => {
    const usuario = userEvent.setup();
    mostrar();

    await guardarCon(usuario, '3500');

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    expect(
      screen.getByText('Monto cobrado').nextElementSibling?.textContent
    ).toBe('$3500.00');
  });
});
