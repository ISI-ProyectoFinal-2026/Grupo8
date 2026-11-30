import { useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface ConfirmarCerrarSesionProps {
  abierto: boolean;
  /**
   * Ingresos que todavía no llegaron al servidor, tal como los entrega useConexion:
   * `undefined` mientras se lee la cola y `null` si IndexedDB no respondió.
   */
  pendientes: number | null | undefined;
  onConfirmar: () => void;
  onCancelar: () => void;
}

/** Aviso sobre la cola de ingresos. Devuelve null cuando no hay nada que advertir. */
function avisoDePendientes(
  pendientes: number | null | undefined
): string | null {
  if (pendientes === null) {
    return 'No pudimos comprobar si quedan ingresos sin enviar. Lo que haya guardado en este dispositivo no se borra al cerrar sesión.';
  }
  if (pendientes === undefined || pendientes === 0) return null;
  const cantidad =
    pendientes === 1
      ? '1 ingreso pendiente'
      : `${pendientes} ingresos pendientes`;
  return `Tenés ${cantidad} de enviar al servidor. No se pierden: quedan guardados en este dispositivo y se envían cuando vuelvas a iniciar sesión con Internet.`;
}

/**
 * Confirmación antes de cerrar la sesión del guardia (28.3).
 * Con ingresos pendientes lo avisa, pero no lo impide: la cola no se borra al salir y bloquear
 * podría dejar al guardia sin poder entrar de nuevo si su token ya venció (ver 28.2).
 * El foco arranca en "Cancelar", la opción segura, para que un toque de más no cierre la sesión.
 */
export function ConfirmarCerrarSesion({
  abierto,
  pendientes,
  onConfirmar,
  onCancelar,
}: ConfirmarCerrarSesionProps) {
  const botonCancelar = useRef<HTMLButtonElement>(null);
  const aviso = avisoDePendientes(pendientes);

  return (
    <Dialog
      open={abierto}
      onOpenChange={(estaAbierto) => !estaAbierto && onCancelar()}
    >
      <DialogContent
        aria-modal="true"
        onOpenAutoFocus={(evento) => {
          evento.preventDefault();
          botonCancelar.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>¿Está seguro de que desea cerrar sesión?</DialogTitle>
          {/* Todo el texto va en la descripción para que el lector de pantalla lo lea junto con el título */}
          <DialogDescription asChild>
            <div className="space-y-3 text-base">
              <p>
                Para volver a ingresar vas a tener que iniciar sesión de nuevo.
              </p>
              {aviso && (
                <p className="flex items-start gap-2 rounded-2xl border border-amber-300 bg-amber-50 px-3 py-2 font-semibold text-amber-900">
                  <AlertTriangle
                    className="mt-0.5 h-5 w-5 shrink-0"
                    aria-hidden="true"
                  />
                  {aviso}
                </p>
              )}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            ref={botonCancelar}
            type="button"
            variant="outline"
            size="lg"
            onClick={onCancelar}
          >
            Cancelar
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="lg"
            onClick={onConfirmar}
          >
            Confirmar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
