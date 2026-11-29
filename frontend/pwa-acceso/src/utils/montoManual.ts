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

export interface MontoConDescuentos {
  total: number;
  /** Cuánto se ahorró el visitante respecto del precio sin descuentos. */
  descuento: number;
  personasConDescuento: number;
}

/**
 * Monto por persona con los descuentos por edad activos (29.4). Repite la regla de
 * PricingService del backend, que es la que usa la web de reservas, para que el total sea el mismo:
 * - cada persona paga precio × jornadas, y a ese importe se le aplica su descuento;
 * - si le corresponden varios descuentos se usa solo el más alto, no se suman;
 * - el importe de cada persona se redondea al centavo (mitad hacia arriba) antes de sumar.
 */
export function calcularMontoManualConDescuentos(
  tipo: Pick<TipoReserva, 'precio'>,
  edades: readonly number[],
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

  let total = 0;
  let personasConDescuento = 0;
  for (const edad of edades) {
    const pct = porEdad
      .filter((d) => edad >= d.desde && edad <= d.hasta)
      .reduce((mayor, d) => Math.max(mayor, d.pct), 0);
    if (pct > 0) personasConDescuento += 1;
    total += Math.floor((base * (10000 - pct) + 5000) / 10000);
  }
  return {
    total: total / 100,
    descuento: (base * edades.length - total) / 100,
    personasConDescuento,
  };
}
