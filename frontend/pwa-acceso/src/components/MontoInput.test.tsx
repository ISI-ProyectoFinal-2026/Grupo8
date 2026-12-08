// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MontoInput } from './MontoInput';

/** Un campo controlado como el del formulario: guarda el texto y avisa el número. */
function Controlado({
  inicial = '',
  alCambiar = vi.fn(),
  error,
}: {
  inicial?: string;
  alCambiar?: (visual: string, numero: number | null) => void;
  error?: string | null;
}) {
  const [valor, setValor] = useState(inicial);
  return (
    <>
      <label htmlFor="monto">Monto</label>
      <MontoInput
        id="monto"
        value={valor}
        error={error}
        onValueChange={(visual, numero) => {
          setValor(visual);
          alCambiar(visual, numero);
        }}
      />
    </>
  );
}

const campo = () => screen.getByLabelText('Monto') as HTMLInputElement;

/** Pone el cursor en una posición del texto, como si el usuario tocara ahí. */
async function ponerCursor(
  usuario: ReturnType<typeof userEvent.setup>,
  posicion: number
) {
  await usuario.click(campo());
  campo().setSelectionRange(posicion, posicion);
}

afterEach(cleanup);

describe('MontoInput (28.5)', () => {
  describe('formateo mientras se escribe', () => {
    it('100000 se ve como 100.000', async () => {
      const usuario = userEvent.setup();
      render(<Controlado />);

      await usuario.type(campo(), '100000');

      expect(campo().value).toBe('100.000');
    });

    it('se va formateando dígito por dígito', async () => {
      const usuario = userEvent.setup();
      render(<Controlado />);

      await usuario.click(campo());
      const vistos: string[] = [];
      for (const digito of '1234567') {
        await usuario.keyboard(digito);
        vistos.push(campo().value);
      }

      expect(vistos).toEqual([
        '1',
        '12',
        '123',
        '1.234',
        '12.345',
        '123.456',
        '1.234.567',
      ]);
    });

    it('lo ya escrito se mantiene al seguir tipeando (el cursor queda al final)', async () => {
      const usuario = userEvent.setup();
      render(<Controlado />);

      await usuario.type(campo(), '1000');
      await usuario.keyboard('5');

      expect(campo().value).toBe('10.005');
      expect(campo().selectionStart).toBe(6);
    });
  });

  describe('decimales', () => {
    it('carga con coma decimal: 12500,75 → 12.500,75 y número 12500.75', async () => {
      const usuario = userEvent.setup();
      const alCambiar = vi.fn();
      render(<Controlado alCambiar={alCambiar} />);

      await usuario.type(campo(), '12500,75');

      expect(campo().value).toBe('12.500,75');
      expect(alCambiar).toHaveBeenLastCalledWith('12.500,75', 12500.75);
    });

    it('mantiene la coma recién escrita y los ceros decimales', async () => {
      const usuario = userEvent.setup();
      const alCambiar = vi.fn();
      render(<Controlado alCambiar={alCambiar} />);

      await usuario.type(campo(), '12500,');
      expect(campo().value).toBe('12.500,');
      expect(alCambiar).toHaveBeenLastCalledWith('12.500,', 12500);

      await usuario.keyboard('0');
      expect(campo().value).toBe('12.500,0');
      expect(alCambiar).toHaveBeenLastCalledWith('12.500,0', 12500);
    });

    it('no deja escribir una segunda coma ni un tercer decimal', async () => {
      const usuario = userEvent.setup();
      render(<Controlado />);

      await usuario.type(campo(), '10,5,99');

      expect(campo().value).toBe('10,59');
    });

    it('una coma al principio se muestra como "0,"', async () => {
      const usuario = userEvent.setup();
      render(<Controlado />);

      await usuario.type(campo(), ',5');

      expect(campo().value).toBe('0,5');
    });
  });

  describe('conversión numérica', () => {
    it('avisa un number sin puntos de miles', async () => {
      const usuario = userEvent.setup();
      const alCambiar = vi.fn();
      render(<Controlado alCambiar={alCambiar} />);

      await usuario.type(campo(), '100000,5');

      const [visual, numero] = alCambiar.mock.lastCall as [string, number];
      expect(visual).toBe('100.000,5');
      expect(numero).toBe(100000.5);
      expect(typeof numero).toBe('number');
    });

    it('vacío da null y vaciar el campo también', async () => {
      const usuario = userEvent.setup();
      const alCambiar = vi.fn();
      render(<Controlado inicial="1.500" alCambiar={alCambiar} />);

      await usuario.clear(campo());

      expect(campo().value).toBe('');
      expect(alCambiar).toHaveBeenLastCalledWith('', null);
    });

    it('pegar un número con formato lo normaliza', async () => {
      const usuario = userEvent.setup();
      const alCambiar = vi.fn();
      render(<Controlado alCambiar={alCambiar} />);

      await usuario.click(campo());
      await usuario.paste('1234567,891');

      expect(campo().value).toBe('1.234.567,89');
      expect(alCambiar).toHaveBeenLastCalledWith('1.234.567,89', 1234567.89);
    });
  });

  describe('caracteres inválidos', () => {
    it('las letras y símbolos no entran', async () => {
      const usuario = userEvent.setup();
      render(<Controlado />);

      await usuario.type(campo(), 'a1b2$c3');

      expect(campo().value).toBe('123');
    });

    it('un carácter descartado en el medio no mueve el cursor al final', async () => {
      const usuario = userEvent.setup();
      render(<Controlado inicial="1.000" />);

      await ponerCursor(usuario, 1);
      await usuario.keyboard('a');

      expect(campo().value).toBe('1.000');
      expect(campo().selectionStart).toBe(1);
    });
  });

  describe('cursor al editar en el medio', () => {
    it('borrar un dígito en el medio de 1.000.000 no manda el cursor al final', async () => {
      const usuario = userEvent.setup();
      render(<Controlado inicial="1.000.000" />);

      // "1.0|00.000": el cursor está después del primer 0 de la segunda tanda
      await ponerCursor(usuario, 3);
      await usuario.keyboard('{Backspace}');

      expect(campo().value).toBe('100.000');
      // Quedó después del 1, donde se borró, y no en el final (7)
      expect(campo().selectionStart).toBe(1);
      expect(campo().selectionEnd).toBe(1);
    });

    it('insertar un dígito en el medio deja el cursor después de ese dígito', async () => {
      const usuario = userEvent.setup();
      render(<Controlado inicial="1.000" />);

      await ponerCursor(usuario, 1);
      await usuario.keyboard('5');

      expect(campo().value).toBe('15.000');
      expect(campo().selectionStart).toBe(2);
    });

    it('si aparece un punto de miles nuevo, el cursor se corre con el dígito', async () => {
      const usuario = userEvent.setup();
      render(<Controlado inicial="100" />);

      await ponerCursor(usuario, 1);
      await usuario.keyboard('2');

      // "1" + "2" + "00" = "1.200": el cursor queda después del 2, con el punto ya puesto
      expect(campo().value).toBe('1.200');
      expect(campo().selectionStart).toBe(3);
    });

    it('si desaparece un punto de miles, el cursor se corre hacia atrás', async () => {
      const usuario = userEvent.setup();
      render(<Controlado inicial="1.000" />);

      // "1.000|" → se borra el último 0: "1.00" → "100"
      await ponerCursor(usuario, 5);
      await usuario.keyboard('{Backspace}');

      expect(campo().value).toBe('100');
      expect(campo().selectionStart).toBe(3);
    });

    it('Backspace sobre un punto de miles borra el dígito anterior en vez de trabarse', async () => {
      const usuario = userEvent.setup();
      render(<Controlado inicial="12.345" />);

      // "12.|345"
      await ponerCursor(usuario, 3);
      await usuario.keyboard('{Backspace}');

      expect(campo().value).toBe('1.345');
      expect(campo().selectionStart).toBe(1);
    });

    it('Supr sobre un punto de miles borra el dígito siguiente', async () => {
      const usuario = userEvent.setup();
      render(<Controlado inicial="12.345" />);

      // "12|.345"
      await ponerCursor(usuario, 2);
      await usuario.keyboard('{Delete}');

      expect(campo().value).toBe('1.245');
      expect(campo().selectionStart).toBe(3);
    });

    it('insertar varios dígitos seguidos en el medio mantiene la posición', async () => {
      const usuario = userEvent.setup();
      render(<Controlado inicial="1.000" />);

      await ponerCursor(usuario, 1);
      await usuario.keyboard('99');

      // "1" + "99" + "000": el cursor sigue después del segundo 9
      expect(campo().value).toBe('199.000');
      expect(campo().selectionStart).toBe(3);
    });
  });

  describe('accesibilidad y props nativas', () => {
    it('es un campo de texto con teclado decimal, no un input numérico', () => {
      render(<Controlado />);

      expect(campo().type).toBe('text');
      expect(campo().getAttribute('inputmode')).toBe('decimal');
      expect(campo().getAttribute('autocomplete')).toBe('off');
    });

    it('se asocia a su label por htmlFor', () => {
      render(<Controlado />);

      expect(campo().id).toBe('monto');
    });

    it('con error: aria-invalid, aria-describedby y mensaje con role="alert"', () => {
      render(<Controlado error="Ingresá el monto" />);

      expect(campo().getAttribute('aria-invalid')).toBe('true');
      expect(campo().getAttribute('aria-describedby')).toBe('monto-error');
      const alerta = screen.getByRole('alert');
      expect(alerta.id).toBe('monto-error');
      expect(alerta.textContent).toBe('Ingresá el monto');
    });

    it('sin error no agrega aria-invalid ni mensaje', () => {
      render(<Controlado />);

      expect(campo().getAttribute('aria-invalid')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('conserva el aria-describedby propio junto al del error', () => {
      render(
        <MontoInput
          id="monto"
          value=""
          error="Mal"
          aria-describedby="ayuda"
          onValueChange={() => {}}
        />
      );

      expect(
        document.getElementById('monto')?.getAttribute('aria-describedby')
      ).toBe('ayuda monto-error');
    });

    it('sin la prop error, respeta el aria-invalid que pase el padre', () => {
      render(
        <MontoInput
          id="monto"
          value=""
          aria-invalid
          aria-describedby="otro"
          onValueChange={() => {}}
        />
      );

      const input = document.getElementById('monto') as HTMLInputElement;
      expect(input.getAttribute('aria-invalid')).toBe('true');
      expect(input.getAttribute('aria-describedby')).toBe('otro');
    });

    it('propaga el resto de las props y el ref', () => {
      const ref = createRef<HTMLInputElement>();
      render(
        <MontoInput
          id="monto"
          ref={ref}
          name="importe"
          required
          placeholder="0,00"
          disabled
          value=""
          onValueChange={() => {}}
        />
      );

      expect(ref.current).toBe(document.getElementById('monto'));
      expect(ref.current?.name).toBe('importe');
      expect(ref.current?.required).toBe(true);
      expect(ref.current?.placeholder).toBe('0,00');
      expect(ref.current?.disabled).toBe(true);
    });
  });

  it('también funciona con fireEvent.change (los tests existentes lo usan)', () => {
    const alCambiar = vi.fn();
    render(<Controlado alCambiar={alCambiar} />);

    fireEvent.change(campo(), { target: { value: '3500' } });

    expect(campo().value).toBe('3.500');
    expect(alCambiar).toHaveBeenLastCalledWith('3.500', 3500);
  });
});
