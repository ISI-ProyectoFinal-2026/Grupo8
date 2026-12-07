import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatearMonto } from '@/lib/cotizacion';
import { FORMATO_FECHA_HORA, nombreDeDispositivo } from '@/lib/incidentes';
import { ETIQUETA_TIPO_CLIENTE, numeroReserva } from '@/lib/reservasAdmin';
import type { IngresoAdmin } from '@/services/ingresosAdminService';

const ETIQUETA_TIPO_INGRESO = { web: 'Web (QR de una reserva)', manual: 'Manual (cargado por el guardia)' } as const;
const ETIQUETA_FORMA_PAGO = { efectivo: 'Efectivo', transferencia: 'Transferencia' } as const;

interface Props {
  /** Ingreso a mostrar; null cierra la ventana. */
  ingreso: IngresoAdmin | null;
  onCerrar: () => void;
  /** Abre el detalle completo de la reserva (solo en los ingresos web). */
  onVerReserva: (reservaId: string) => void;
}

function Dato({ etiqueta, children }: { etiqueta: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-zinc-600">{etiqueta}</dt>
      <dd className="text-sm text-zinc-900">{children}</dd>
    </div>
  );
}

/**
 * Detalle de una fila del historial de ingresos (30.6): quién ingresó, cuántas personas, qué reservó,
 * cuánto se cobró y cómo. Los datos ya vienen en la fila; para ver la reserva completa hay un botón.
 */
export default function DetalleIngreso({ ingreso, onCerrar, onVerReserva }: Props) {
  return (
    <Dialog open={ingreso !== null} onOpenChange={(abierto) => !abierto && onCerrar()}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        {ingreso && (
          <>
            <DialogHeader>
              <DialogTitle>{`Ingreso de ${ingreso.titular ?? 'persona sin nombre registrado'}`}</DialogTitle>
              <DialogDescription>
                {ingreso.reserva_id
                  ? `Reserva ${numeroReserva(ingreso.reserva_id)}`
                  : 'Ingreso manual, sin reserva'}
              </DialogDescription>
            </DialogHeader>

            {!ingreso.admitido && (
              <p role="note" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                No admitido: un administrador lo dejó afuera al resolver un QR duplicado, así que no cuenta en la
                ocupación.
              </p>
            )}

            <dl className="grid grid-cols-2 gap-3">
              <Dato etiqueta="Escaneado el">{FORMATO_FECHA_HORA.format(new Date(ingreso.fecha_hora_ingreso))}</Dato>
              <Dato etiqueta="Tipo de ingreso">{ETIQUETA_TIPO_INGRESO[ingreso.tipo_ingreso]}</Dato>
              <Dato etiqueta="Titular">{ingreso.titular ?? 'Sin nombre registrado'}</Dato>
              <Dato etiqueta="DNI">{ingreso.dni ?? '—'}</Dato>
              <Dato etiqueta="Personas">{ingreso.personas}</Dato>
              <Dato etiqueta="Tipo de cliente">{ETIQUETA_TIPO_CLIENTE[ingreso.tipo_cliente]}</Dato>
              <Dato etiqueta="Tipo de reserva">
                {ingreso.reserva_id ? (ingreso.tipo_reserva ?? 'Sin tipo') : 'No tiene (ingreso manual)'}
              </Dato>
              <Dato etiqueta="Monto cobrado">
                {ingreso.monto_cobrado !== null ? formatearMonto(ingreso.monto_cobrado) : 'Sin cobro registrado'}
              </Dato>
              {ingreso.tipo_ingreso === 'manual' && (
                <Dato etiqueta="Forma de pago">
                  {ingreso.forma_pago ? ETIQUETA_FORMA_PAGO[ingreso.forma_pago] : 'No registrada'}
                </Dato>
              )}
              {ingreso.reserva_id && ingreso.monto_cobrado !== null && (
                <Dato etiqueta="Medio de cobro">Mercado Pago</Dato>
              )}
              <Dato etiqueta="Registrado en">{nombreDeDispositivo(ingreso.dispositivo_id)}</Dato>
              <Dato etiqueta="Estado">
                <Badge variant={ingreso.admitido ? 'secondary' : 'outline'}>
                  {ingreso.admitido ? 'Admitido' : 'No admitido'}
                </Badge>
              </Dato>
            </dl>

            {ingreso.socio_no_valido && (
              <p className="text-sm font-medium text-amber-800">{`Socio no válido: ${ingreso.socio_no_valido}`}</p>
            )}
          </>
        )}

        <DialogFooter>
          {ingreso?.reserva_id && (
            <Button variant="outline" onClick={() => onVerReserva(ingreso.reserva_id as string)}>
              Ver reserva completa
            </Button>
          )}
          <Button onClick={onCerrar}>Cerrar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
