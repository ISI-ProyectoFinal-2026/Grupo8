// @vitest-environment jsdom

import 'fake-indexeddb/auto';

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/db/db';
import type { DescuentoActivo } from '@/lib/descuentosActivos';
import { armarPadron } from '@/lib/padronSocios';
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
const SOCIO: DescuentoActivo = {
  codigo: 'socio',
  nombre: 'Socios',
  aplica_a: 'socio',
  porcentaje: 20,
  edad_min: null,
  edad_max: null,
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

// El DNI del titular que carga marcarTitular
const DNI_TITULAR = '30111222';
const DNI_ACOMPANANTE = '30111223';

const PADRON = armarPadron([
  { dni: DNI_TITULAR, membresia_vence: '2099-12-31' },
  { dni: DNI_ACOMPANANTE, membresia_vence: '2099-12-31' },
  { dni: '30111224', membresia_vence: '2000-01-01' },
]);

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

// El botón que suma una fila de DNI para un acompañante que es socio
const agregarSocio = () =>
  screen.findByRole('button', { name: 'Agregar socio acompañante' });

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

// Marca al titular como socio y carga su DNI, que aparece debajo de la casilla
async function marcarTitular(dni: string | null = DNI_TITULAR) {
  fireEvent.click(await screen.findByLabelText('El titular es socio'));
  if (dni !== null) {
    fireEvent.change(await screen.findByLabelText('DNI del titular'), {
      target: { value: dni },
    });
  }
}

async function elegirCarpa() {
  const selector = await screen.findByLabelText('Tipo de reserva');
  fireEvent.change(selector, { target: { value: CARPA.id } });
}

const guardar = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Guardar Ingreso' }));

describe('Registro manual: marcar socios y verificarlos con el padrón (29.5)', () => {
  const limpiar = async () => {
    await db.ingresos_pendientes.clear();
    await db.historial.clear();
    await db.configuracion.clear();
  };

  beforeEach(async () => {
    simularConexion(false);
    await limpiar();
    await dbService.guardarTiposReserva([CARPA]);
    await dbService.guardarDescuentosActivos([SOCIO]);
    await dbService.guardarPadronSocios(PADRON);
  });

  afterEach(async () => {
    cleanup();
    simularConexion(true);
    await limpiar();
  });

  it('con el descuento de socio activo se marca al titular y se agregan los acompañantes que son socios', async () => {
    mostrar();
    completarVisitante('1');

    await elegirCarpa();

    expect(await screen.findByLabelText('El titular es socio')).toBeTruthy();
    expect(await agregarSocio()).toBeTruthy();
    // no hay una fila por acompañante: solo aparecen los que se agregan
    expect(screen.queryByLabelText(/^DNI del/)).toBeNull();
  });

  it('con muchos acompañantes y ningún socio el formulario no se llena de casillas', async () => {
    mostrar();
    completarVisitante('9');

    await elegirCarpa();

    await screen.findByLabelText('El titular es socio');
    expect(
      screen.queryAllByRole('group', { name: /^Socio acompañante/ })
    ).toHaveLength(0);
    expect(screen.queryByLabelText(/^DNI del/)).toBeNull();
  });

  it('se puede quitar un socio agregado', async () => {
    mostrar();
    completarVisitante('1');
    await elegirCarpa();
    fireEvent.click(await agregarSocio());
    await screen.findByLabelText('DNI del socio acompañante 1');

    fireEvent.click(
      screen.getByRole('button', { name: 'Quitar al socio acompañante 1' })
    );

    expect(screen.queryByLabelText('DNI del socio acompañante 1')).toBeNull();
    expect(await agregarSocio()).toBeTruthy();
  });

  it('no se pueden agregar más socios acompañantes que acompañantes', async () => {
    mostrar();
    completarVisitante('1');
    await elegirCarpa();
    fireEvent.click(await agregarSocio());

    await screen.findByLabelText('DNI del socio acompañante 1');

    expect(
      screen.queryByRole('button', { name: 'Agregar socio acompañante' })
    ).toBeNull();
  });

  it('sin un descuento de socio activo no pregunta por socios', async () => {
    await dbService.guardarDescuentosActivos([MENORES]);
    mostrar();
    completarVisitante('0');

    await elegirCarpa();

    await screen.findByLabelText(/^Menores de 12/);
    expect(screen.queryByLabelText('El titular es socio')).toBeNull();
  });

  it('un socio vigente del padrón recibe el descuento, sin conexión', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();

    await marcarTitular();

    expect(await screen.findByText(/Socio vigente/)).toBeTruthy();
    await waitFor(() => expect(campoMonto().value).toBe('4.000')); // 5000 con 20 %
    expect(screen.getByText(/Incluye descuento en 1 persona/)).toBeTruthy();
  });

  it('avisa que el padrón puede estar desactualizado cuando se marca un socio sin conexión', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();
    await screen.findByLabelText('El titular es socio');
    expect(screen.queryByText(/Puede estar desactualizado/)).toBeNull();

    await marcarTitular();

    expect(await screen.findByText(/Puede estar desactualizado/)).toBeTruthy();
  });

  it('un DNI que no figura en el padrón no recibe el descuento y avisa', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();

    await marcarTitular('39999999');

    expect(
      await screen.findByText(/No figura en el padrón guardado/)
    ).toBeTruthy();
    await waitFor(() => expect(campoMonto().value).toBe('5.000'));
  });

  it('el guardia puede aplicar el descuento igual a quien no figura', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();
    await marcarTitular('39999999');

    fireEvent.click(
      await within(
        screen.getByRole('group', { name: 'Titular' })
      ).findByLabelText('Aplicar el descuento de todas formas')
    );

    await waitFor(() => expect(campoMonto().value).toBe('4.000'));
  });

  it('una cuota vencida no recibe el descuento y dice desde cuándo', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();

    await marcarTitular('30111224');

    expect(
      await screen.findByText(/Socio con la cuota vencida el 01\/01\/2000/)
    ).toBeTruthy();
    await waitFor(() => expect(campoMonto().value).toBe('5.000'));
  });

  it('sin padrón descargado avisa que no se puede verificar', async () => {
    await db.configuracion.delete('padron_socios');
    mostrar();
    completarVisitante('0');
    await elegirCarpa();

    await marcarTitular();

    expect(
      await screen.findByText(/todavía no descargó el padrón de socios/)
    ).toBeTruthy();
    await waitFor(() => expect(campoMonto().value).toBe('5.000'));
  });

  it('un acompañante socio se verifica con su propio DNI', async () => {
    mostrar();
    completarVisitante('1');
    await elegirCarpa();

    fireEvent.click(await agregarSocio());
    fireEvent.change(
      await screen.findByLabelText('DNI del socio acompañante 1'),
      {
        target: { value: DNI_ACOMPANANTE },
      }
    );

    // el titular paga 5000 y el acompañante socio 4000
    await waitFor(() => expect(campoMonto().value).toBe('9.000'));
  });

  it('guarda los DNI de los socios con descuento para que el servidor los revise', async () => {
    mostrar();
    completarVisitante('1');
    await elegirCarpa();
    await marcarTitular();
    fireEvent.click(await agregarSocio());
    fireEvent.change(
      await screen.findByLabelText('DNI del socio acompañante 1'),
      {
        target: { value: DNI_ACOMPANANTE },
      }
    );
    await waitFor(() => expect(campoMonto().value).toBe('8.000'));

    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload).toMatchObject({
      cantidad_personas: 2,
      monto_cobrado: 8000,
      dnis_socios: [DNI_TITULAR, DNI_ACOMPANANTE],
    });
  });

  it('si se aplica el descuento igual, el DNI también viaja para que quede señalado si no era socio', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();
    await marcarTitular('39999999');
    fireEvent.click(
      await within(
        screen.getByRole('group', { name: 'Titular' })
      ).findByLabelText('Aplicar el descuento de todas formas')
    );
    await waitFor(() => expect(campoMonto().value).toBe('4.000'));

    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload.dnis_socios).toEqual(['39999999']);
  });

  it('quien no recibió el descuento no viaja como socio', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();
    await marcarTitular('39999999');
    await screen.findByText(/No figura en el padrón guardado/);

    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload.dnis_socios).toEqual([]);
  });

  it('un acompañante socio sin DNI válido avisa y no guarda', async () => {
    mostrar();
    completarVisitante('1');
    await elegirCarpa();
    fireEvent.click(await agregarSocio());
    fireEvent.change(campoMonto(), { target: { value: '9000' } });

    guardar();

    expect((await screen.findByRole('alert')).textContent).toContain(
      'DNI del socio acompañante 1'
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('con descuentos por edad y de socio, los socios pagan el de socio y los menores su tramo', async () => {
    await dbService.guardarDescuentosActivos([MENORES, SOCIO]);
    mostrar();
    completarVisitante('2'); // titular socio, un acompañante socio y un menor que no es socio
    await elegirCarpa();
    await marcarTitular();
    fireEvent.click(await agregarSocio());
    fireEvent.change(
      await screen.findByLabelText('DNI del socio acompañante 1'),
      {
        target: { value: DNI_ACOMPANANTE },
      }
    );
    fireEvent.change(screen.getByLabelText(/^Menores de 12/), {
      target: { value: '1' },
    });

    // titular socio 4000, acompañante socio 4000, menor 2500
    await waitFor(() => expect(campoMonto().value).toBe('10.500'));
  });

  it('a los socios no se les pide la edad: los descuentos no se suman, se usa un solo tramo por persona', async () => {
    await dbService.guardarDescuentosActivos([MENORES, SOCIO]);
    mostrar();
    completarVisitante('1');
    await elegirCarpa();
    await marcarTitular();
    fireEvent.click(await agregarSocio());

    await screen.findByLabelText('DNI del socio acompañante 1');

    expect(screen.queryByLabelText(/^Edad del/)).toBeNull();
  });

  it('en la cabaña solo se pregunta por el titular y el descuento va sobre el total', async () => {
    await dbService.guardarTiposReserva([CARPA, CABANA]);
    mostrar();
    completarVisitante('3');

    const selector = await screen.findByLabelText('Tipo de reserva');
    fireEvent.change(selector, { target: { value: CABANA.id } });
    fireEvent.change(screen.getByLabelText(/^Noches/), {
      target: { value: '2' },
    });
    await marcarTitular();

    expect(
      screen.queryByRole('button', { name: 'Agregar socio acompañante' })
    ).toBeNull();
    expect(await screen.findByText(/Socio vigente/)).toBeTruthy();
    // 25000 × 2 noches con 20 % de socio
    await waitFor(() => expect(campoMonto().value).toBe('40.000'));
    expect(screen.getByText(/Incluye el descuento de socio/)).toBeTruthy();
  });

  it('en la cabaña, si el titular no figura, el guardia puede aplicar el descuento igual', async () => {
    await dbService.guardarTiposReserva([CARPA, CABANA]);
    mostrar();
    completarVisitante('0');
    fireEvent.change(await screen.findByLabelText('Tipo de reserva'), {
      target: { value: CABANA.id },
    });
    fireEvent.change(screen.getByLabelText(/^Noches/), {
      target: { value: '1' },
    });
    await marcarTitular('39999999');
    await waitFor(() => expect(campoMonto().value).toBe('25.000'));

    fireEvent.click(
      await within(
        screen.getByRole('group', { name: 'Titular' })
      ).findByLabelText('Aplicar el descuento de todas formas')
    );

    await waitFor(() => expect(campoMonto().value).toBe('20.000'));
  });

  it('el DNI del titular no se pide al principio: aparece al marcarlo como socio', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();
    expect(screen.queryByLabelText('DNI / Pasaporte')).toBeNull();
    expect(screen.queryByLabelText('DNI del titular')).toBeNull();

    fireEvent.click(await screen.findByLabelText('El titular es socio'));

    expect(await screen.findByLabelText('DNI del titular')).toBeTruthy();
  });

  it('el DNI del titular solo acepta números', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();
    fireEvent.click(await screen.findByLabelText('El titular es socio'));

    const campo = (await screen.findByLabelText(
      'DNI del titular'
    )) as HTMLInputElement;
    fireEvent.change(campo, { target: { value: '30a.111-222' } });

    expect(campo.value).toBe('30111222');
  });

  it('el titular no necesita DNI si no se marca como socio', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();
    await screen.findByLabelText('El titular es socio');

    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload.dni).toBe('');
  });

  it('si se desmarca al titular como socio, su DNI no se guarda', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();
    await marcarTitular();
    fireEvent.click(screen.getByLabelText('El titular es socio'));
    await waitFor(() => expect(campoMonto().value).toBe('5.000'));

    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload.dni).toBe('');
    expect(pendiente.qr_payload.dnis_socios).toEqual([]);
  });

  it('si se marca al titular como socio, el DNI pasa a ser obligatorio', async () => {
    mostrar();
    completarVisitante('0');
    await elegirCarpa();
    await marcarTitular(null);
    fireEvent.change(campoMonto(), { target: { value: '5000' } });

    guardar();

    expect((await screen.findByRole('alert')).textContent).toContain(
      'DNI del titular'
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('los DNI de los socios solo aceptan números', async () => {
    mostrar();
    completarVisitante('1');
    await elegirCarpa();
    fireEvent.click(await agregarSocio());

    const campo = (await screen.findByLabelText(
      'DNI del socio acompañante 1'
    )) as HTMLInputElement;
    fireEvent.change(campo, { target: { value: '12a.345-678' } });

    expect(campo.value).toBe('12345678');
  });

  it('un socio con cuota vencida sin fecha cargada figura como vencido, no como ausente', async () => {
    await dbService.guardarPadronSocios(
      armarPadron([{ dni: '30111999', membresia_vence: null }])
    );
    mostrar();
    completarVisitante('0');
    await elegirCarpa();

    await marcarTitular('30111999');

    expect(await screen.findByText(/Socio con la cuota vencida/)).toBeTruthy();
    expect(screen.queryByText(/No figura/)).toBeNull();
  });

  it('dos personas con el mismo DNI avisan y no guardan', async () => {
    mostrar();
    completarVisitante('1');
    await elegirCarpa();
    await marcarTitular(DNI_TITULAR);
    fireEvent.click(await agregarSocio());
    fireEvent.change(
      await screen.findByLabelText('DNI del socio acompañante 1'),
      {
        target: { value: DNI_TITULAR },
      }
    );
    fireEvent.change(campoMonto(), { target: { value: '8000' } });

    guardar();

    expect((await screen.findByRole('alert')).textContent).toContain(
      'más de una persona'
    );
    expect(await db.ingresos_pendientes.count()).toBe(0);
  });

  it('con dos DNI que no figuran y el descuento aplicado igual, viajan los dos', async () => {
    mostrar();
    completarVisitante('1');
    await elegirCarpa();
    await marcarTitular('39999991');
    fireEvent.click(await agregarSocio());
    fireEvent.change(
      await screen.findByLabelText('DNI del socio acompañante 1'),
      {
        target: { value: '39999992' },
      }
    );
    fireEvent.click(
      await within(
        screen.getByRole('group', { name: 'Titular' })
      ).findByLabelText('Aplicar el descuento de todas formas')
    );
    fireEvent.click(
      await within(
        screen.getByRole('group', { name: 'Socio acompañante 1' })
      ).findByLabelText('Aplicar el descuento de todas formas')
    );

    guardar();

    await screen.findByRole('heading', { name: 'Ingreso registrado' });
    const [pendiente] = await db.ingresos_pendientes.toArray();
    expect(pendiente.qr_payload.dnis_socios).toEqual(['39999991', '39999992']);
  });
});
