import {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentProps,
} from 'react';
import { ErrorDeCampo } from '@/components/ErrorDeCampo';
import { Input } from '@/components/ui/input';
import { atributosDeError } from '@/lib/errorDeCampo';
import {
  calcularNuevaPosicionCursor,
  corregirBorradoDePunto,
  formatearMontoVisual,
  parsearMontoNumerico,
} from '@/utils/formatoMonto';

export type MontoInputProps = Omit<
  ComponentProps<'input'>,
  'type' | 'value' | 'onChange' | 'inputMode'
> & {
  /** Lo que se ve en el campo, ya formateado ("12.500,5"). Es el estado del formulario. */
  value: string;
  /** Recibe el texto formateado y el número que representa (null si el campo está vacío). */
  onValueChange: (visual: string, numero: number | null) => void;
  /** Mensaje de error del campo: se dibuja debajo y el input lo referencia con aria. */
  error?: string | null;
};

/**
 * Campo de monto en pesos con puntos de miles mientras se escribe (28.5).
 *
 * Es type="text" y no "number": un input numérico no admite "100.000,50" ni deja leer o
 * mover el cursor con selectionStart. inputMode="decimal" mantiene el teclado numérico
 * en el celular.
 */
export const MontoInput = forwardRef<HTMLInputElement, MontoInputProps>(
  ({ value, onValueChange, error, id, ...props }, ref) => {
    const inputRef = useRef<HTMLInputElement>(null);
    useImperativeHandle(ref, () => inputRef.current as HTMLInputElement);

    // El cursor se acomoda después de renderizar y antes de que el navegador pinte, así no
    // se ve que salta. `revision` hace que esto corra también cuando el texto no cambia
    // (por ejemplo si se tipea una letra, que se descarta).
    const cursorPendiente = useRef<number | null>(null);
    const [revision, setRevision] = useState(0);
    useLayoutEffect(() => {
      const posicion = cursorPendiente.current;
      if (posicion === null) return;
      cursorPendiente.current = null;
      inputRef.current?.setSelectionRange(posicion, posicion);
    }, [value, revision]);

    const alCambiar = (evento: ChangeEvent<HTMLInputElement>) => {
      const input = evento.currentTarget;
      let texto = input.value;
      let posicion = input.selectionStart ?? texto.length;

      const tipoDeEntrada = (evento.nativeEvent as InputEvent).inputType;
      const borrado = corregirBorradoDePunto(
        value,
        texto,
        posicion,
        tipoDeEntrada
      );
      if (borrado) {
        texto = borrado.texto;
        posicion = borrado.posicion;
      }

      const formateado = formatearMontoVisual(texto);
      cursorPendiente.current = calcularNuevaPosicionCursor(
        texto,
        posicion,
        formateado
      );
      // Si se descarta un carácter, el campo tiene que volver al texto formateado ya mismo:
      // si lo hace React después, deja el cursor al final
      input.value = formateado;

      onValueChange(formateado, parsearMontoNumerico(formateado));
      setRevision((anterior) => anterior + 1);
    };

    return (
      <>
        <Input
          {...props}
          {...(error && id
            ? atributosDeError(id, error, props['aria-describedby'])
            : {})}
          ref={inputRef}
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          onChange={alCambiar}
        />
        {id && <ErrorDeCampo idCampo={id} mensaje={error} />}
      </>
    );
  }
);
MontoInput.displayName = 'MontoInput';
