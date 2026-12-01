import type { DescuentoActivo } from '@/lib/descuentosActivos';
import { esPorUnidad, type TipoReserva } from '@/lib/tiposReserva';

type PrecioDelTipo = Pick<TipoReserva, 'precio' | 'forma_cobro'>;

/**
 * Monto de un ingreso manual sin reserva (29.2), sin descuentos:
 * - por persona: precio × personas × noches, y pasar el día (0 noches) cuenta como una jornada;
 * - por unidad (cabaña): precio × noches, sin importar cuántas personas sean.
 * Se calcula en centavos enteros para que no se arrastren errores de decimales.
 */
export function calcularMontoManual(
  tipo: PrecioDelTipo,
  personas: number,
  noches: number
): number {
  const centavos = Math.round(tipo.precio * 100);
  const total = esPorUnidad(tipo)
    ? centavos * noches
    : centavos * personas * Math.max(noches, 1);
  return total / 100;
}

/** Una persona del ingreso: su edad (si algún descuento la necesita) y si se le aplica el descuento de socio. */
export interface PersonaMonto {
  edad: number | null;
  socio: boolean;
  /** Porcentaje de un descuento por edad ya elegido (el guardia cuenta personas por tramo, no edades). */
  porcentajeEdad?: number;
}

export interface MontoConDescuentos {
  total: number;
  /** Cuánto se ahorró el visitante respecto del precio sin descuentos. */
  descuento: number;
  personasConDescuento: number;
}

/**
 * Monto por persona con los descuentos activos (29.4 y 29.5). Repite la regla de
 * PricingService del backend, que es la que usa la web de reservas, para que el total sea el mismo:
 * - cada persona paga precio × jornadas, y a ese importe se le aplica su descuento;
 * - si le corresponden varios descuentos (por ejemplo edad y socio) se usa solo el más alto, no se suman;
 * - el importe de cada persona se redondea al centavo (mitad hacia arriba) antes de sumar.
 */
export function calcularMontoManualConDescuentos(
  tipo: Pick<TipoReserva, 'precio'>,
  personas: readonly (number | PersonaMonto)[],
  noches: number,
  descuentos: readonly DescuentoActivo[]
): MontoConDescuentos {
  const base = Math.round(tipo.precio * 100) * Math.max(noches, 1);
  // Porcentajes en centésimas (20,5 % = 2050) para trabajar con enteros
  const porEdad = descuentos
    .filter((d) => d.aplica_a === 'edad')
    .map((d) => ({
      desde: d.edad_min ?? 0,
      hasta: d.edad_max ?? -1,
      pct: Math.round(d.porcentaje * 100),
    }));

  // El descuento de socio: si hay varios activos, el más alto
  const pctSocio = descuentos
    .filter((d) => d.aplica_a === 'socio')
    .reduce((mayor, d) => Math.max(mayor, Math.round(d.porcentaje * 100)), 0);

  let total = 0;
  let personasConDescuento = 0;
  for (const persona of personas) {
    // Un número suelto es la edad de una persona que no es socia
    const { edad, socio, porcentajeEdad }: PersonaMonto =
      typeof persona === 'number' ? { edad: persona, socio: false } : persona;
    const pctEdad =
      porcentajeEdad !== undefined
        ? Math.round(porcentajeEdad * 100)
        : edad === null
          ? 0
          : porEdad
              .filter((d) => edad >= d.desde && edad <= d.hasta)
              .reduce((mayor, d) => Math.max(mayor, d.pct), 0);
    // Los descuentos no se acumulan: se usa el más alto
    const pct = Math.max(pctEdad, socio ? pctSocio : 0);
    if (pct > 0) personasConDescuento += 1;
    total += Math.floor((base * (10000 - pct) + 5000) / 10000);
  }
  return {
    total: total / 100,
    descuento: (base * personas.length - total) / 100,
    personasConDescuento,
  };
}

/**
 * Monto de un tipo por unidad (cabaña, casa) con el descuento de socio del titular (29.5):
 * precio × noches, y si el titular es socio se le aplica el descuento de socio más alto activo
 * sobre todo el importe. Mismo redondeo (mitad hacia arriba, al centavo) que el servidor.
 */
export function calcularMontoUnidadConDescuento(
  tipo: Pick<TipoReserva, 'precio'>,
  noches: number,
  socio: boolean,
  descuentos: readonly DescuentoActivo[]
): MontoConDescuentos {
  const base = Math.round(tipo.precio * 100) * noches;
  const pct = socio
    ? descuentos
        .filter((d) => d.aplica_a === 'socio')
        .reduce(
          (mayor, d) => Math.max(mayor, Math.round(d.porcentaje * 100)),
          0
        )
    : 0;
  const total = Math.floor((base * (10000 - pct) + 5000) / 10000);
  return {
    total: total / 100,
    descuento: (base - total) / 100,
    personasConDescuento: pct > 0 ? 1 : 0,
  };
}
