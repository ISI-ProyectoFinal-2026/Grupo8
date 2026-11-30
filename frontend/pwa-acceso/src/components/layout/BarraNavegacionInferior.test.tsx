// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BarraNavegacionInferior } from './BarraNavegacionInferior';

const TITULO = '¿Está seguro de que desea cerrar sesión?';
const EXPLICACION = /Sin conexión no se puede cerrar sesión/;

interface Opciones {
  enLinea?: boolean;
  pendientes?: number | null | undefined;
}

function mostrar({ enLinea = true, pendientes = 0 }: Opciones = {}) {
  const onCerrarSesion = vi.fn();
  const vista = render(
    <MemoryRouter>
      <BarraNavegacionInferior
        enLinea={enLinea}
        pendientes={pendientes}
        onCerrarSesion={onCerrarSesion}
      />
    </MemoryRouter>
  );
  const rerenderizar = (nuevas: Opciones) =>
    vista.rerender(
      <MemoryRouter>
        <BarraNavegacionInferior
          enLinea={nuevas.enLinea ?? enLinea}
          pendientes={'pendientes' in nuevas ? nuevas.pendientes : pendientes}
          onCerrarSesion={onCerrarSesion}
        />
      </MemoryRouter>
    );
  return { onCerrarSesion, rerenderizar };
}

const botonCerrarSesion = () =>
  screen.getByRole('button', { name: 'Cerrar sesión' });
const dialogo = () => screen.queryByRole('dialog');
const abrirDialogo = () => fireEvent.click(botonCerrarSesion());

afterEach(cleanup);

describe('Cerrar sesión sin conexión (28.3)', () => {
  it('muestra a la vista por qué no se puede, y no cierra la sesión ni abre el diálogo', () => {
    const { onCerrarSesion } = mostrar({ enLinea: false });

    // La explicación está siempre visible: no hace falta tocar el botón para verla
    const explicacion = screen.getByText(EXPLICACION);
    expect(explicacion.textContent).toMatch(
      /no vas a poder volver a ingresar hasta recuperar Internet/
    );
    expect(explicacion.querySelector('svg')?.getAttribute('aria-hidden')).toBe(
      'true'
    );

    abrirDialogo();

    expect(dialogo()).toBeNull();
    expect(onCerrarSesion).not.toHaveBeenCalled();
  });

  it('el botón queda en el orden de Tab, marcado como no disponible y con la explicación como descripción', () => {
    mostrar({ enLinea: false });

    const boton = botonCerrarSesion();

    expect(boton.getAttribute('aria-disabled')).toBe('true');
    // Con `disabled` el lector de pantalla se lo saltearía: acá se lo puede enfocar y leer el motivo
    expect((boton as HTMLButtonElement).disabled).toBe(false);
    const idDescripcion = boton.getAttribute('aria-describedby');
    expect(idDescripcion).toBeTruthy();
    expect(document.getElementById(idDescripcion!)?.textContent).toMatch(
      EXPLICACION
    );
  });

  it('con pendientes tampoco deja cerrar la sesión sin conexión', () => {
    const { onCerrarSesion } = mostrar({ enLinea: false, pendientes: 4 });

    abrirDialogo();

    expect(dialogo()).toBeNull();
    expect(onCerrarSesion).not.toHaveBeenCalled();
    expect(screen.getByText(EXPLICACION)).toBeTruthy();
  });

  it('con conexión no aparece la explicación y el botón está disponible', () => {
    mostrar({ enLinea: true });

    expect(screen.queryByText(EXPLICACION)).toBeNull();
    expect(botonCerrarSesion().getAttribute('aria-disabled')).toBe('false');
    expect(botonCerrarSesion().getAttribute('aria-describedby')).toBeNull();
  });

  it('si vuelve la conexión, la explicación desaparece y se puede cerrar sesión', () => {
    const { rerenderizar } = mostrar({ enLinea: false });
    expect(screen.getByText(EXPLICACION)).toBeTruthy();

    rerenderizar({ enLinea: true });

    expect(screen.queryByText(EXPLICACION)).toBeNull();
    abrirDialogo();
    expect(dialogo()).toBeTruthy();
  });

  it('si se corta la conexión con el diálogo abierto, se cierra y no se puede confirmar', async () => {
    const { onCerrarSesion, rerenderizar } = mostrar({ enLinea: true });
    abrirDialogo();
    expect(dialogo()).toBeTruthy();

    rerenderizar({ enLinea: false });

    await waitFor(() => expect(dialogo()).toBeNull());
    expect(screen.getByText(EXPLICACION)).toBeTruthy();
    expect(onCerrarSesion).not.toHaveBeenCalled();
  });
});

describe('Cerrar sesión con conexión y sin pendientes (28.3)', () => {
  it('pide confirmación: no cierra la sesión al tocar el botón', () => {
    const { onCerrarSesion } = mostrar();

    abrirDialogo();

    expect(onCerrarSesion).not.toHaveBeenCalled();
    const ventana = screen.getByRole('dialog');
    expect(within(ventana).getByText(TITULO)).toBeTruthy();
    expect(
      within(ventana).getByRole('button', { name: 'Confirmar' })
    ).toBeTruthy();
    expect(
      within(ventana).getByRole('button', { name: 'Cancelar' })
    ).toBeTruthy();
  });

  it('es un diálogo modal con el texto de la pregunta como nombre', () => {
    mostrar();

    abrirDialogo();

    const ventana = screen.getByRole('dialog', { name: TITULO });
    expect(ventana.getAttribute('aria-modal')).toBe('true');
  });

  it('no menciona ingresos pendientes', () => {
    mostrar({ pendientes: 0 });

    abrirDialogo();

    expect(screen.queryByText(/pendiente/)).toBeNull();
  });

  it('"Cancelar" cierra el diálogo sin cerrar la sesión', async () => {
    const { onCerrarSesion } = mostrar();
    abrirDialogo();

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(dialogo()).toBeNull());
    expect(onCerrarSesion).not.toHaveBeenCalled();
  });

  it('"Confirmar" cierra la sesión una sola vez y cierra el diálogo', async () => {
    const { onCerrarSesion } = mostrar();
    abrirDialogo();

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));

    expect(onCerrarSesion).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(dialogo()).toBeNull());
  });

  it('Escape cierra el diálogo sin cerrar la sesión', async () => {
    const { onCerrarSesion } = mostrar();
    abrirDialogo();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    await waitFor(() => expect(dialogo()).toBeNull());
    expect(onCerrarSesion).not.toHaveBeenCalled();
  });

  it('el foco empieza en "Cancelar" (la opción segura)', async () => {
    mostrar();

    abrirDialogo();

    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Cancelar' })
      )
    );
  });

  it('al cancelar, el foco vuelve al botón "Cerrar sesión"', async () => {
    mostrar();
    botonCerrarSesion().focus();
    abrirDialogo();

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    await waitFor(() =>
      expect(document.activeElement).toBe(botonCerrarSesion())
    );
  });

  it('con el diálogo abierto, el resto de la barra queda fuera del alcance del lector de pantalla', () => {
    mostrar();

    abrirDialogo();

    // Es lo que hace modal al diálogo: lo de atrás no se puede leer ni tocar hasta que se cierre
    expect(screen.queryByRole('button', { name: 'Cerrar sesión' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Escáner' })).toBeNull();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });
});

describe('Cerrar sesión con conexión y con ingresos pendientes (28.3)', () => {
  it('el diálogo menciona la cantidad exacta antes de confirmar', () => {
    mostrar({ pendientes: 3 });

    abrirDialogo();

    const ventana = screen.getByRole('dialog');
    expect(within(ventana).getByText(TITULO)).toBeTruthy();
    expect(within(ventana).getByText(/3 ingresos pendientes/)).toBeTruthy();
  });

  it('aclara que no se pierden: quedan guardados y se envían al volver a iniciar sesión', () => {
    mostrar({ pendientes: 3 });

    abrirDialogo();

    const aviso = screen.getByText(/3 ingresos pendientes/);
    expect(aviso.textContent).toMatch(/No se pierden/);
    expect(aviso.textContent).toMatch(/guardados en este dispositivo/);
    expect(aviso.textContent).toMatch(/vuelvas a iniciar sesión/);
    expect(aviso.querySelector('svg')?.getAttribute('aria-hidden')).toBe(
      'true'
    );
  });

  it('con un solo pendiente lo dice en singular', () => {
    mostrar({ pendientes: 1 });

    abrirDialogo();

    expect(screen.getByText(/1 ingreso pendiente de enviar/)).toBeTruthy();
    expect(screen.queryByText(/1 ingresos/)).toBeNull();
  });

  it('advierte pero NO bloquea: se puede confirmar igual y se cierra la sesión', async () => {
    const { onCerrarSesion } = mostrar({ pendientes: 3 });
    abrirDialogo();

    const confirmar = screen.getByRole('button', {
      name: 'Confirmar',
    }) as HTMLButtonElement;
    expect(confirmar.disabled).toBe(false);
    fireEvent.click(confirmar);

    expect(onCerrarSesion).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(dialogo()).toBeNull());
  });

  it('también se puede cancelar sin cerrar la sesión', async () => {
    const { onCerrarSesion } = mostrar({ pendientes: 3 });
    abrirDialogo();

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

    await waitFor(() => expect(dialogo()).toBeNull());
    expect(onCerrarSesion).not.toHaveBeenCalled();
  });

  it('el aviso forma parte de la descripción del diálogo, para que el lector lo lea', () => {
    mostrar({ pendientes: 3 });

    abrirDialogo();

    const ventana = screen.getByRole('dialog');
    const idDescripcion = ventana.getAttribute('aria-describedby');
    expect(idDescripcion).toBeTruthy();
    expect(document.getElementById(idDescripcion!)?.textContent).toMatch(
      /3 ingresos pendientes/
    );
  });

  it('si no se pudo leer la cola (null), lo dice y deja confirmar', () => {
    const { onCerrarSesion } = mostrar({ pendientes: null });

    abrirDialogo();

    expect(
      screen.getByText(/No pudimos comprobar si quedan ingresos sin enviar/)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
    expect(onCerrarSesion).toHaveBeenCalledTimes(1);
  });

  it('mientras todavía se lee la cola (undefined) no inventa ningún aviso', () => {
    mostrar({ pendientes: undefined });

    abrirDialogo();

    expect(screen.queryByText(/pendiente/)).toBeNull();
    expect(screen.queryByText(/No pudimos comprobar/)).toBeNull();
  });

  it('si la cantidad cambia con el diálogo abierto, el aviso se actualiza', () => {
    const { rerenderizar } = mostrar({ pendientes: 3 });
    abrirDialogo();

    rerenderizar({ pendientes: 2 });

    expect(screen.getByText(/2 ingresos pendientes/)).toBeTruthy();
  });
});
