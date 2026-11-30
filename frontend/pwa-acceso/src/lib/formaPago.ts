/** Cómo pagó el visitante en un ingreso manual (29.3). Es el valor que viaja en bulk-sync. */
export type FormaPago = 'EFECTIVO' | 'TRANSFERENCIA';

export const FORMA_PAGO_POR_DEFECTO: FormaPago = 'EFECTIVO';

export const ETIQUETA_FORMA_PAGO: Record<FormaPago, string> = {
  EFECTIVO: 'Efectivo',
  TRANSFERENCIA: 'Transferencia',
};

/** Cualquier valor raro (o ausente, en un ingreso guardado antes de la 29.3) se toma como efectivo. */
export const normalizarFormaPago = (valor: unknown): FormaPago =>
  valor === 'TRANSFERENCIA' ? 'TRANSFERENCIA' : FORMA_PAGO_POR_DEFECTO;
