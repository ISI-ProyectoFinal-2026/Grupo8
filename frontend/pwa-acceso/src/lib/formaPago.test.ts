import { describe, expect, it } from 'vitest';
import {
  ETIQUETA_FORMA_PAGO,
  FORMA_PAGO_POR_DEFECTO,
  normalizarFormaPago,
} from './formaPago';

describe('forma de pago del ingreso manual (29.3)', () => {
  it('el valor por defecto es efectivo', () => {
    expect(FORMA_PAGO_POR_DEFECTO).toBe('EFECTIVO');
  });

  it('respeta transferencia y toma cualquier otro valor como efectivo', () => {
    expect(normalizarFormaPago('TRANSFERENCIA')).toBe('TRANSFERENCIA');
    expect(normalizarFormaPago('EFECTIVO')).toBe('EFECTIVO');
    expect(normalizarFormaPago(undefined)).toBe('EFECTIVO');
    expect(normalizarFormaPago(null)).toBe('EFECTIVO');
    expect(normalizarFormaPago('cheque')).toBe('EFECTIVO');
  });

  it('tiene una etiqueta legible para cada forma', () => {
    expect(ETIQUETA_FORMA_PAGO).toEqual({
      EFECTIVO: 'Efectivo',
      TRANSFERENCIA: 'Transferencia',
    });
  });
});
