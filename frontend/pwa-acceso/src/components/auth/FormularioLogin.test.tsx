// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/context/AuthContext';
import { FormularioLogin } from './FormularioLogin';

function mostrar() {
  return render(
    <MemoryRouter>
      <AuthProvider>
        <FormularioLogin roles={['SEGURIDAD']} />
      </AuthProvider>
    </MemoryRouter>
  );
}

const campo = () => screen.getByLabelText('Contraseña') as HTMLInputElement;

describe('Formulario de login: ver la contraseña (28.4)', () => {
  beforeEach(() => {
    // Si algún toque llegara a enviar el formulario, saldría un pedido de login
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {}))
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('la contraseña empieza oculta y hay un botón para mostrarla', () => {
    mostrar();

    expect(campo().type).toBe('password');
    expect(
      screen.getByRole('button', { name: 'Mostrar contraseña' })
    ).toBeTruthy();
  });

  it('el botón alterna entre mostrar y ocultar sin enviar el formulario', () => {
    mostrar();
    fireEvent.change(campo(), { target: { value: 'clave1234' } });

    fireEvent.click(screen.getByRole('button', { name: 'Mostrar contraseña' }));
    expect(campo().type).toBe('text');
    expect(campo().value).toBe('clave1234');
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar contraseña' }));

    expect(campo().type).toBe('password');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('el campo conserva su autocompletado y sigue siendo obligatorio', () => {
    mostrar();

    expect(campo().getAttribute('autocomplete')).toBe('current-password');
    expect(campo().required).toBe(true);
  });

  it('en el orden de Tab: usuario, contraseña, ojo y Ingresar', () => {
    mostrar();

    const enOrden = Array.from(
      document.querySelectorAll<HTMLElement>('input, button')
    );

    expect(
      enOrden.map(
        (el) => el.id || el.getAttribute('aria-label') || el.textContent
      )
    ).toEqual(['identificacion', 'password', 'Mostrar contraseña', 'Ingresar']);
  });

  it('con el botón de envío, el formulario sí se envía (con la contraseña visible o no)', () => {
    mostrar();
    fireEvent.change(screen.getByLabelText('DNI o Email'), {
      target: { value: 'guardia@camping.com' },
    });
    fireEvent.change(campo(), { target: { value: 'clave1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar contraseña' }));

    fireEvent.click(screen.getByRole('button', { name: 'Ingresar' }));

    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
