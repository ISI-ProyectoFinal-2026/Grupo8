// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CampoContrasena } from './CampoContrasena';

const MOSTRAR = 'Mostrar contraseña';
const OCULTAR = 'Ocultar contraseña';

/** Un formulario como el del login: etiqueta, campo, botón de envío y el botón de enviar como espía. */
function Formulario({
  onSubmit = vi.fn(),
  inicial = '',
}: {
  onSubmit?: () => void;
  inicial?: string;
}) {
  const [valor, setValor] = useState(inicial);
  return (
    <form
      onSubmit={(evento) => {
        evento.preventDefault();
        onSubmit();
      }}
    >
      <label htmlFor="password">Contraseña</label>
      <CampoContrasena
        id="password"
        name="clave"
        required
        autoComplete="current-password"
        value={valor}
        onChange={(evento) => setValor(evento.target.value)}
      />
      <button type="submit">Ingresar</button>
    </form>
  );
}

const campo = () => screen.getByLabelText('Contraseña') as HTMLInputElement;
const ojo = () => screen.getByRole('button', { name: /contraseña/i });

afterEach(cleanup);

describe('CampoContrasena (28.4)', () => {
  describe('estado inicial', () => {
    it('la contraseña empieza oculta y el botón ofrece mostrarla', () => {
      render(<Formulario />);

      expect(campo().type).toBe('password');
      expect(ojo().getAttribute('aria-label')).toBe(MOSTRAR);
      expect(ojo().getAttribute('aria-pressed')).toBe('false');
    });
  });

  describe('alternar con el botón', () => {
    it('al tocarlo muestra la contraseña y el botón pasa a ofrecer ocultarla', () => {
      render(<Formulario />);

      fireEvent.click(ojo());

      expect(campo().type).toBe('text');
      expect(ojo().getAttribute('aria-label')).toBe(OCULTAR);
      expect(ojo().getAttribute('aria-pressed')).toBe('true');
    });

    it('al tocarlo de nuevo vuelve a ocultarla', () => {
      render(<Formulario />);

      fireEvent.click(ojo());
      fireEvent.click(ojo());

      expect(campo().type).toBe('password');
      expect(ojo().getAttribute('aria-label')).toBe(MOSTRAR);
      expect(ojo().getAttribute('aria-pressed')).toBe('false');
    });

    it('lo escrito se conserva al mostrar y al ocultar', () => {
      render(<Formulario />);
      fireEvent.change(campo(), { target: { value: 'clave-secreta-1' } });

      fireEvent.click(ojo());
      expect(campo().value).toBe('clave-secreta-1');
      fireEvent.click(ojo());

      expect(campo().value).toBe('clave-secreta-1');
    });

    it('es el mismo input antes y después (no se vuelve a crear, así que no pierde el foco ni el valor)', () => {
      render(<Formulario />);
      const antes = campo();

      fireEvent.click(ojo());

      expect(campo()).toBe(antes);
    });

    it('el foco queda en el botón después de usarlo', () => {
      render(<Formulario />);
      ojo().focus();

      fireEvent.click(ojo());

      expect(document.activeElement).toBe(ojo());
    });
  });

  describe('dentro de un formulario', () => {
    it('tocar el botón NO envía el formulario (es type="button")', () => {
      const onSubmit = vi.fn();
      render(<Formulario onSubmit={onSubmit} />);

      expect(ojo().getAttribute('type')).toBe('button');
      fireEvent.click(ojo());
      fireEvent.click(ojo());

      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('el botón de envío sigue enviando (la prueba anterior detectaría un envío)', () => {
      const onSubmit = vi.fn();
      // Con el campo lleno: es obligatorio y vacío el navegador no deja enviar
      render(<Formulario onSubmit={onSubmit} inicial="abc" />);

      fireEvent.click(screen.getByRole('button', { name: 'Ingresar' }));

      expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    it('la etiqueta sigue asociada al input, antes y después de mostrar la contraseña', () => {
      render(<Formulario />);
      const input = document.getElementById('password');

      expect(screen.getByLabelText('Contraseña')).toBe(input);
      fireEvent.click(ojo());
      expect(screen.getByLabelText('Contraseña')).toBe(input);
    });

    it('el botón no se confunde con el campo: la etiqueta "Contraseña" apunta solo al input', () => {
      render(<Formulario />);

      expect(screen.getAllByLabelText('Contraseña')).toHaveLength(1);
    });
  });

  describe('operable con el teclado', () => {
    // jsdom no convierte Enter o Espacio en un clic: eso lo hace el navegador con todo <button>.
    // Lo que se puede asegurar acá es que lo sea de verdad y que esté en el orden de Tab.
    it('es un <button> nativo, enfocable y no sale del orden de Tab', () => {
      render(<Formulario />);

      expect(ojo().tagName).toBe('BUTTON');
      expect((ojo() as HTMLButtonElement).disabled).toBe(false);
      expect(ojo().getAttribute('tabindex')).toBeNull();
      ojo().focus();
      expect(document.activeElement).toBe(ojo());
    });

    it('el orden de Tab es: campo, botón del ojo y botón de envío', () => {
      render(<Formulario />);

      const enOrden = Array.from(
        document.querySelectorAll<HTMLElement>('input, button')
      );

      expect(enOrden).toEqual([
        campo(),
        ojo(),
        screen.getByRole('button', { name: 'Ingresar' }),
      ]);
    });

    it('tiene un indicador de foco visible', () => {
      render(<Formulario />);

      expect(ojo().className).toMatch(/focus-visible:ring-2/);
    });
  });

  describe('accesibilidad', () => {
    it('el ícono es decorativo: está oculto para el lector de pantalla', () => {
      render(<Formulario />);

      const icono = ojo().querySelector('svg');
      expect(icono?.getAttribute('aria-hidden')).toBe('true');

      fireEvent.click(ojo());
      expect(ojo().querySelector('svg')?.getAttribute('aria-hidden')).toBe(
        'true'
      );
    });

    it('el ícono cambia al alternar, pero el nombre accesible sale solo del aria-label', () => {
      render(<Formulario />);
      const iconoOculta = ojo().querySelector('svg')?.getAttribute('class');

      fireEvent.click(ojo());

      expect(ojo().querySelector('svg')?.getAttribute('class')).not.toBe(
        iconoOculta
      );
      expect(ojo().textContent).toBe('');
    });

    it('el botón mide al menos 44 x 44 px para tocarlo con el pulgar', () => {
      render(<Formulario />);

      expect(ojo().className).toMatch(/\bh-11\b/);
      expect(ojo().className).toMatch(/\bw-11\b/);
    });

    it('el input deja lugar al botón para que un texto largo no se pise con el ícono', () => {
      render(<Formulario />);

      expect(campo().className).toMatch(/\bpr-12\b/);
    });

    it('un pr-* propio no se pierde: la clase extra se suma a las del campo', () => {
      render(<CampoContrasena aria-label="x" className="h-12 border-2" />);

      const input = document.querySelector('input')!;
      expect(input.className).toMatch(/\bh-12\b/);
      expect(input.className).toMatch(/\bborder-2\b/);
      expect(input.className).toMatch(/\bpr-12\b/);
    });
  });

  describe('propaga las props nativas del input', () => {
    it('conserva id, name, required, autoComplete y el valor', () => {
      render(<Formulario inicial="abc" />);

      expect(campo().id).toBe('password');
      expect(campo().name).toBe('clave');
      expect(campo().required).toBe(true);
      expect(campo().getAttribute('autocomplete')).toBe('current-password');
      expect(campo().value).toBe('abc');
    });

    it('conserva el estado de error (aria-invalid y aria-describedby)', () => {
      render(
        <>
          <CampoContrasena
            id="clave"
            aria-label="Clave"
            aria-invalid
            aria-describedby="error-clave"
          />
          <p id="error-clave">Clave incorrecta</p>
        </>
      );

      const input = screen.getByLabelText('Clave');
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.getAttribute('aria-describedby')).toBe('error-clave');
    });

    it('avisa los cambios con onChange', () => {
      const onChange = vi.fn();
      render(
        <CampoContrasena aria-label="Clave" value="" onChange={onChange} />
      );

      fireEvent.change(screen.getByLabelText('Clave'), {
        target: { value: 'x' },
      });

      expect(onChange).toHaveBeenCalledTimes(1);
    });

    it('pasa la ref al input', () => {
      const ref = createRef<HTMLInputElement>();
      render(<CampoContrasena ref={ref} aria-label="Clave" />);

      expect(ref.current).toBeInstanceOf(HTMLInputElement);
      expect(ref.current?.type).toBe('password');
    });

    it('deshabilitado, bloquea el campo y también el botón', () => {
      render(<CampoContrasena aria-label="Clave" disabled />);

      expect(
        (screen.getByLabelText('Clave') as HTMLInputElement).disabled
      ).toBe(true);
      expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(
        true
      );
    });
  });

  it('cada campo tiene su propio estado: mostrar uno no muestra el otro', () => {
    render(
      <>
        <CampoContrasena aria-label="Clave nueva" />
        <CampoContrasena aria-label="Repetir clave" />
      </>
    );

    fireEvent.click(screen.getAllByRole('button')[0]);

    expect(
      (screen.getByLabelText('Clave nueva') as HTMLInputElement).type
    ).toBe('text');
    expect(
      (screen.getByLabelText('Repetir clave') as HTMLInputElement).type
    ).toBe('password');
  });

  describe('teclado real (userEvent)', () => {
    it('Tab llega del campo al ojo y luego al botón de envío', async () => {
      const usuario = userEvent.setup();
      render(<Formulario />);

      await usuario.tab();
      expect(document.activeElement).toBe(campo());
      await usuario.tab();
      expect(document.activeElement).toBe(ojo());
      await usuario.tab();
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Ingresar' })
      );
    });

    it('Enter sobre el ojo muestra la contraseña sin enviar el formulario', async () => {
      const usuario = userEvent.setup();
      const onSubmit = vi.fn();
      render(<Formulario onSubmit={onSubmit} inicial="abc" />);

      await usuario.tab();
      await usuario.tab();
      await usuario.keyboard('{Enter}');

      expect(campo().type).toBe('text');
      expect(ojo().getAttribute('aria-label')).toBe(OCULTAR);
      expect(ojo().getAttribute('aria-pressed')).toBe('true');
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('Space sobre el ojo vuelve a ocultar la contraseña', async () => {
      const usuario = userEvent.setup();
      const onSubmit = vi.fn();
      render(<Formulario onSubmit={onSubmit} inicial="abc" />);

      await usuario.tab();
      await usuario.tab();
      await usuario.keyboard('{Enter}');
      await usuario.keyboard(' ');

      expect(campo().type).toBe('password');
      expect(ojo().getAttribute('aria-label')).toBe(MOSTRAR);
      expect(ojo().getAttribute('aria-pressed')).toBe('false');
      expect(document.activeElement).toBe(ojo());
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('con el campo completo, Enter en el botón de envío sí envía', async () => {
      const usuario = userEvent.setup();
      const onSubmit = vi.fn();
      render(<Formulario onSubmit={onSubmit} inicial="abc" />);

      await usuario.tab();
      await usuario.tab();
      await usuario.tab();
      await usuario.keyboard('{Enter}');

      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
  });
});
