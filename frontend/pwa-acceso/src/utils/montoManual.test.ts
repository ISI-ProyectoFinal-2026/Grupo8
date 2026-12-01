import { describe, expect, it } from 'vitest';
import type { DescuentoActivo } from '@/lib/descuentosActivos';
import {
  calcularMontoManual,
  calcularMontoManualConDescuentos,
  calcularMontoUnidadConDescuento,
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

describe('calcularMontoManualConDescuentos con socios (29.5)', () => {
  const persona = (edad: number | null, socio: boolean) => ({ edad, socio });

  it('a un socio se le aplica el descuento de socio', () => {
    const monto = calcularMontoManualConDescuentos(
      { precio: 5000 },
      [persona(null, true), persona(null, false)],
      1,
      [SOCIO]
    );
    expect(monto.total).toBe(9000); // 4000 + 5000
    expect(monto.descuento).toBe(1000);
    expect(monto.personasConDescuento).toBe(1);
  });

  it('si le tocan edad y socio se usa solo el más alto, sin sumarlos', () => {
    const edadAlta = [edad('menores', 50, 0, 11), SOCIO];
    // 8 años: 50 % de menores le gana al 20 % de socio
    expect(
      calcularMontoManualConDescuentos(
        { precio: 1000 },
        [persona(8, true)],
        1,
        edadAlta
      ).total
    ).toBe(500);
    // 30 años: solo corresponde el 20 % de socio
    expect(
      calcularMontoManualConDescuentos(
        { precio: 1000 },
        [persona(30, true)],
        1,
        edadAlta
      ).total
    ).toBe(800);
  });

  it('sin descuento de socio activo, marcar socio no cambia el precio', () => {
    expect(
      calcularMontoManualConDescuentos(
        { precio: 1000 },
        [persona(30, true)],
        1,
        [edad('menores', 50, 0, 11)]
      ).total
    ).toBe(1000);
  });

  it('multiplica por las noches antes de aplicar el descuento de socio', () => {
    expect(
      calcularMontoManualConDescuentos(
        { precio: 5000 },
        [persona(null, true)],
        3,
        [SOCIO]
      ).total
    ).toBe(12000);
  });
});

describe('personas contadas por tramo de edad y tipos por unidad (29.5)', () => {
  const MENORES: DescuentoActivo = {
    codigo: 'menores',
    nombre: 'Menores',
    aplica_a: 'edad',
    porcentaje: 50,
    edad_min: 0,
    edad_max: 11,
  };
  const SOCIO_20: DescuentoActivo = {
    codigo: 'socio',
    nombre: 'Socios',
    aplica_a: 'socio',
    porcentaje: 20,
    edad_min: null,
    edad_max: null,
  };

  it('una persona con el porcentaje de su tramo ya elegido paga ese descuento sin necesitar su edad', () => {
    const monto = calcularMontoManualConDescuentos(
      { precio: 1000 },
      [
        { edad: null, socio: false, porcentajeEdad: 50 },
        { edad: null, socio: false },
      ],
      1,
      [MENORES]
    );
    expect(monto.total).toBe(1500);
    expect(monto.personasConDescuento).toBe(1);
  });

  it('si además es socio se usa el más alto, sin sumarlos', () => {
    const monto = calcularMontoManualConDescuentos(
      { precio: 1000 },
      [{ edad: null, socio: true, porcentajeEdad: 10 }],
      1,
      [SOCIO_20]
    );
    expect(monto.total).toBe(800);
  });

  it('en una cabaña el titular socio recibe el descuento sobre todo el importe', () => {
    const monto = calcularMontoUnidadConDescuento(CABANA, 2, true, [SOCIO_20]);
    expect(monto.total).toBe(40000); // 25000 × 2 − 20 %
    expect(monto.descuento).toBe(10000);
    expect(monto.personasConDescuento).toBe(1);
  });

  it('en una cabaña, sin socio o sin descuento de socio activo, no hay descuento', () => {
    expect(
      calcularMontoUnidadConDescuento(CABANA, 2, false, [SOCIO_20]).total
    ).toBe(50000);
    expect(
      calcularMontoUnidadConDescuento(CABANA, 2, true, [MENORES]).total
    ).toBe(50000);
  });

  it('redondea al centavo, mitad hacia arriba, como el servidor', () => {
    // 100,05 × 1 noche con 15 % = 85,0425 → 85,04
    const monto = calcularMontoUnidadConDescuento({ precio: 100.05 }, 1, true, [
      { ...SOCIO_20, porcentaje: 15 },
    ]);
    expect(monto.total).toBe(85.04);
  });
});
