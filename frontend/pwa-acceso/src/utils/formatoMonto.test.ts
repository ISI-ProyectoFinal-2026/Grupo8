import { describe, expect, it } from 'vitest';
import {
  calcularNuevaPosicionCursor,
  corregirBorradoDePunto,
  formatearMontoVisual,
  numeroAMontoVisual,
  parsearMontoNumerico,
} from './formatoMonto';

describe('formatearMontoVisual (28.5)', () => {
  it.each([
    ['100000', '100.000'],
    ['1000000', '1.000.000'],
    ['999', '999'],
    ['1000', '1.000'],
    ['12500,75', '12.500,75'],
    ['0', '0'],
    ['', ''],
  ])('"%s" → "%s"', (entrada, esperado) => {
    expect(formatearMontoVisual(entrada)).toBe(esperado);
  });

  it('es idempotente: formatear lo ya formateado no cambia nada', () => {
    expect(formatearMontoVisual('1.234.567,89')).toBe('1.234.567,89');
  });

  describe('estados intermedios mientras se escribe', () => {
    it('conserva la coma recién escrita', () => {
      expect(formatearMontoVisual('12500,')).toBe('12.500,');
    });

    it('conserva los ceros decimales', () => {
      expect(formatearMontoVisual('12500,0')).toBe('12.500,0');
      expect(formatearMontoVisual('12500,00')).toBe('12.500,00');
    });

    it('una coma sola se muestra como "0,"', () => {
      expect(formatearMontoVisual(',')).toBe('0,');
      expect(formatearMontoVisual(',5')).toBe('0,5');
    });
  });

  describe('caracteres inválidos', () => {
    it('ignora letras y símbolos', () => {
      expect(formatearMontoVisual('1a2b3$')).toBe('123');
      expect(formatearMontoVisual('$ 1.500')).toBe('1.500');
    });

    it('ignora el signo menos: no hay montos negativos', () => {
      expect(formatearMontoVisual('-500')).toBe('500');
    });

    it('el punto que se escribe se ignora: los pone la función', () => {
      expect(formatearMontoVisual('1.5')).toBe('15');
    });

    it('acepta una sola coma decimal', () => {
      expect(formatearMontoVisual('1,2,3')).toBe('1,23');
      expect(formatearMontoVisual('1,,5')).toBe('1,5');
    });
  });

  describe('límites', () => {
    it('hasta 2 decimales', () => {
      expect(formatearMontoVisual('10,999')).toBe('10,99');
    });

    it('hasta 8 dígitos enteros, como NUMERIC(10, 2) del servidor', () => {
      expect(formatearMontoVisual('123456789')).toBe('12.345.678');
    });

    it('sin ceros de más a la izquierda', () => {
      expect(formatearMontoVisual('007')).toBe('7');
      expect(formatearMontoVisual('000,5')).toBe('0,5');
    });
  });

  it('pegar un número con formato de otro lugar no rompe el campo', () => {
    expect(formatearMontoVisual('1234567,891')).toBe('1.234.567,89');
  });
});

describe('parsearMontoNumerico (28.5)', () => {
  it.each([
    ['100.000,50', 100000.5],
    ['12500,75', 12500.75],
    ['100.000', 100000],
    ['0,5', 0.5],
    ['0', 0],
    ['0,00', 0],
    ['1.234.567,89', 1234567.89],
  ])('"%s" → %s', (visual, numero) => {
    expect(parsearMontoNumerico(visual)).toBe(numero);
  });

  it('un campo vacío da null, no 0', () => {
    expect(parsearMontoNumerico('')).toBeNull();
  });

  it('una coma sola no es un monto', () => {
    expect(parsearMontoNumerico(',')).toBeNull();
  });

  it('los estados intermedios dan el número que ya se escribió', () => {
    expect(parsearMontoNumerico('12.500,')).toBe(12500);
    expect(parsearMontoNumerico('12.500,0')).toBe(12500);
  });

  it('devuelve un number, no un string', () => {
    expect(typeof parsearMontoNumerico('1.000,5')).toBe('number');
  });

  it('ida y vuelta: formatear y parsear conserva el valor', () => {
    for (const texto of [
      '1',
      '10',
      '999999',
      '12345678,99',
      '0,01',
      '5000,5',
    ]) {
      const esperado = Number(texto.replace(',', '.'));
      expect(parsearMontoNumerico(formatearMontoVisual(texto))).toBe(esperado);
    }
  });
});

describe('calcularNuevaPosicionCursor (28.5)', () => {
  const posicion = (escrito: string, cursor: number) =>
    calcularNuevaPosicionCursor(escrito, cursor, formatearMontoVisual(escrito));

  it('al final del texto, el cursor queda al final', () => {
    expect(posicion('1000', 4)).toBe(5); // "1.000"
  });

  it('al agregar un punto de miles a la izquierda, el cursor se corre con él', () => {
    // "100" + un "0" al final → "1.000": el cursor estaba después del último dígito
    expect(posicion('1000', 4)).toBe('1.000'.length);
  });

  it('insertar un dígito en el medio deja el cursor justo después de ese dígito', () => {
    // "1.000" con un "5" después del 1: "15.000", cursor después del 5
    expect(posicion('15.000', 2)).toBe(2);
    // "100" con un "2" después del 1: "1200" → "1.200", cursor después del 2
    expect(posicion('1200', 2)).toBe(3);
  });

  it('borrar un dígito en el medio mantiene el cursor en su lugar', () => {
    // "1.000.000" → se borra el primer 0 de la segunda tanda: "1.00.000", cursor en 2
    expect(posicion('1.00.000', 2)).toBe(1); // "100.000", después del 1
  });

  it('cuenta la coma como parte del número', () => {
    expect(posicion('1000,5', 6)).toBe(7); // "1.000,5"
    expect(posicion('1000,', 5)).toBe(6); // "1.000,"
  });

  it('un carácter descartado no mueve el cursor', () => {
    // "1.000" con una "a" después del 1: "1a.000", cursor en 2 → sigue después del 1
    expect(posicion('1a.000', 2)).toBe(1);
  });

  it('cursor al principio queda al principio', () => {
    expect(posicion('1.000', 0)).toBe(0);
  });

  it('no se pasa del largo del texto', () => {
    expect(calcularNuevaPosicionCursor('99', 50, '99')).toBe(2);
  });
});

describe('corregirBorradoDePunto (28.5)', () => {
  it('Backspace sobre un punto borra el dígito de la izquierda', () => {
    // "12.345" con el cursor después del punto; el navegador dejó "12345" y cursor en 2
    expect(
      corregirBorradoDePunto('12.345', '12345', 2, 'deleteContentBackward')
    ).toEqual({ texto: '1345', posicion: 1 });
  });

  it('Supr sobre un punto borra el dígito de la derecha', () => {
    expect(
      corregirBorradoDePunto('12.345', '12345', 2, 'deleteContentForward')
    ).toEqual({ texto: '1245', posicion: 2 });
  });

  it('si se borró un dígito, no corrige nada', () => {
    expect(
      corregirBorradoDePunto('12.345', '12.45', 4, 'deleteContentBackward')
    ).toBeNull();
  });

  it('si no es un borrado, no corrige nada', () => {
    expect(
      corregirBorradoDePunto('12.345', '12345', 2, 'insertText')
    ).toBeNull();
    expect(corregirBorradoDePunto('12.345', '12345', 2, undefined)).toBeNull();
  });

  it('si se cambió más de un carácter (cortar, pegar), no corrige nada', () => {
    expect(
      corregirBorradoDePunto('12.345', '1', 1, 'deleteContentBackward')
    ).toBeNull();
  });
});

describe('numeroAMontoVisual (28.5)', () => {
  it.each([
    [3500, '3.500'],
    [3500.5, '3.500,5'],
    [1234567.89, '1.234.567,89'],
    [0, '0'],
    [0.5, '0,5'],
    [100000, '100.000'],
  ])('%s → "%s"', (numero, esperado) => {
    expect(numeroAMontoVisual(numero)).toBe(esperado);
  });

  it('descarta los restos de coma flotante', () => {
    expect(numeroAMontoVisual(0.1 + 0.2)).toBe('0,3');
  });

  it('un número inválido o negativo da texto vacío', () => {
    expect(numeroAMontoVisual(Number.NaN)).toBe('');
    expect(numeroAMontoVisual(-5)).toBe('');
  });

  it('ida y vuelta: mostrar un número y volver a parsearlo da el mismo número', () => {
    for (const n of [0, 1, 3500, 3500.5, 1234567.89]) {
      expect(parsearMontoNumerico(numeroAMontoVisual(n))).toBe(n);
    }
  });
});
