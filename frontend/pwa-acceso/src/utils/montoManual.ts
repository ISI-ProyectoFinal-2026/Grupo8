import { esPorUnidad, type TipoReserva } from '@/lib/tiposReserva';

/**
 * Monto de un ingreso manual sin reserva (29.2). Hace la misma cuenta que PricingService
 * del backend, sin descuentos (los descuentos por persona llegan con la 29.4):
 * - por persona: precio × personas × noches, y pasar el día (0 noches) cuenta como una jornada;
 * - por unidad (cabaña): precio × noches, sin importar cuántas personas sean.
 * Se calcula en centavos enteros para que no se arrastren errores de decimales.
 */
export function calcularMontoManual(
  tipo: Pick<TipoReserva, 'precio' | 'forma_cobro'>,
  personas: number,
  noches: number
): number {
  const centavos = Math.round(tipo.precio * 100);
  const total = esPorUnidad(tipo)
    ? centavos * noches
    : centavos * personas * Math.max(noches, 1);
  return total / 100;
}
