import { describe, expect, it } from 'vitest';
import type { DescuentoActivo } from '@/lib/descuentosActivos';
import {
  calcularMontoManual,
  calcularMontoManualConDescuentos,
} from './montoManual';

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

const edad = (
  codigo: string,
  porcentaje: number,
  edad_min: number,
  edad_max: number
): DescuentoActivo => ({
  codigo,
  nombre: codigo,
  aplica_a: 'edad',
  porcentaje,
  edad_min,
  edad_max,
});
const SOCIO: DescuentoActivo = {
  codigo: 'socio',
  nombre: 'Socios',
  aplica_a: 'socio',
  porcentaje: 20,
  edad_min: null,
  edad_max: null,
};
const DESCUENTOS = [
  edad('menores', 50, 0, 11),
  edad('jubilados', 30, 65, 120),
  edad('juveniles', 33.33, 12, 17),
  edad('chicos', 20, 5, 11),
  SOCIO,
];

describe('calcularMontoManualConDescuentos (29.4)', () => {
  // Los esperados salen de PricingService del backend con los mismos datos
  it.each([
    [5000, [30, 8, 70, 15], 2, 28667, 11333],
    [99.99, [15, 15, 3], 2, 366.65, 233.29],
    [5000, [30], 0, 5000, 0],
    [333.33, [8, 70, 40], 3, 2199.98, 799.99],
    [0.05, [15], 1, 0.03, 0.02],
  ])(
    'precio %f, edades %j, %i noches: total %f y descuento %f, igual que el backend',
    (precio, edades, noches, total, descuento) => {
      const monto = calcularMontoManualConDescuentos(
        { precio },
        edades,
        noches,
        DESCUENTOS
      );
      expect(monto.total).toBe(total);
      expect(monto.descuento).toBe(descuento);
    }
  );

  it('si le tocan varios descuentos se usa solo el más alto, sin sumarlos', () => {
    // 8 años entra en "menores" (50 %) y en "chicos" (20 %)
    const monto = calcularMontoManualConDescuentos(
      { precio: 1000 },
      [8],
      1,
      DESCUENTOS
    );
    expect(monto.total).toBe(500);
    expect(monto.personasConDescuento).toBe(1);
  });

  it('los límites de edad son inclusivos', () => {
    const edades = [11, 12, 64, 65];
    const montos = edades.map(
      (e) =>
        calcularMontoManualConDescuentos({ precio: 1000 }, [e], 1, DESCUENTOS)
          .total
    );
    expect(montos).toEqual([500, 666.7, 1000, 700]);
  });

  it('sin descuentos por edad cobra el precio completo a todos (el de socio no se aplica acá)', () => {
    const monto = calcularMontoManualConDescuentos(
      { precio: 5000 },
      [3, 40, 80],
      2,
      [SOCIO]
    );
    expect(monto.total).toBe(30000);
    expect(monto.descuento).toBe(0);
    expect(monto.personasConDescuento).toBe(0);
  });

  it('sin descuentos da lo mismo que calcularMontoManual', () => {
    expect(
      calcularMontoManualConDescuentos({ precio: 5000 }, [10, 20], 0, []).total
    ).toBe(calcularMontoManual(CARPA, 2, 0));
  });

  it('sirve para cualquier rango que cree el administrador, no solo los de siempre', () => {
    const monto = calcularMontoManualConDescuentos(
      { precio: 1000 },
      [30, 45],
      1,
      [edad('adultos_jovenes', 10, 25, 35)]
    );
    expect(monto.total).toBe(1900);
  });
});
