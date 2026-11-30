import { forwardRef, useState, type ComponentProps } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/** Todo lo de un <input> menos `type`, que lo maneja el propio campo. */
export type CampoContrasenaProps = Omit<ComponentProps<'input'>, 'type'>;

/**
 * Campo de contraseña con un botón "ojo" para mostrarla u ocultarla (28.4).
 * Pensado para usarse junto a un <Label htmlFor>: el id llega al <input> y la asociación
 * no cambia. Pasa al input todo lo demás (name, value, onChange, required, autoComplete,
 * aria-invalid, aria-describedby...), así que se puede usar en cualquier formulario.
 */
export const CampoContrasena = forwardRef<
  HTMLInputElement,
  CampoContrasenaProps
>(({ className, disabled, ...props }, ref) => {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      {/* pr-12 deja lugar al botón: una contraseña larga no se pisa con el ícono */}
      <Input
        ref={ref}
        type={visible ? 'text' : 'password'}
        disabled={disabled}
        className={cn('pr-12', className)}
        {...props}
      />
      {/* type="button": dentro de un <form> el valor por defecto sería "submit" y enviaría el formulario */}
      <button
        type="button"
        onClick={() => setVisible((actual) => !actual)}
        disabled={disabled}
        aria-label={visible ? 'Ocultar contraseña' : 'Mostrar contraseña'}
        aria-pressed={visible}
        // 44 x 44 px: el tamaño mínimo para tocarlo con el pulgar (WCAG 2.5.5)
        className="absolute right-0.5 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-tierra-700 transition-colors hover:bg-tierra-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
      >
        {visible ? (
          <EyeOff className="h-5 w-5" aria-hidden="true" focusable="false" />
        ) : (
          <Eye className="h-5 w-5" aria-hidden="true" focusable="false" />
        )}
      </button>
    </div>
  );
});
CampoContrasena.displayName = 'CampoContrasena';
