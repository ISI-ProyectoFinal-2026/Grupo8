import { describe, expect, it } from 'vitest';
import { calcularMontoManual } from './montoManual';

const CARPA = { precio: 5000, forma_cobro: 'POR_PERSONA' } as const;
const CABANA = { precio: 25000, forma_cobro: 'POR_UNIDAD' } as const;

describe('calcularMontoManual (29.2)', () => {
  it.each([
    [1, 1, 5000],
    [2, 2, 20000],
    [3, 5, 75000],
  ])(
    'por persona: %i personas y %i noches cuestan %i',
    (personas, noches, esperado) => {
      expect(calcularMontoManual(CARPA, personas, noches)).toBe(esperado);
    }
  );

  it('por persona, pasar el día (0 noches) cobra una jornada', () => {
    expect(calcularMontoManual(CARPA, 2, 0)).toBe(10000);
  });

  it.each([
    [1, 25000],
    [2, 50000],
    [5, 125000],
  ])(
    'por unidad: %i noches cuestan %i, sin importar las personas',
    (noches, esperado) => {
      expect(calcularMontoManual(CABANA, 1, noches)).toBe(esperado);
      expect(calcularMontoManual(CABANA, 4, noches)).toBe(esperado);
    }
  );

  it('con precios con centavos no arrastra errores de decimales', () => {
    expect(
      calcularMontoManual({ precio: 1234.56, forma_cobro: 'POR_PERSONA' }, 3, 2)
    ).toBe(7407.36);
    expect(
      calcularMontoManual({ precio: 0.1, forma_cobro: 'POR_PERSONA' }, 3, 1)
    ).toBe(0.3);
  });
});
