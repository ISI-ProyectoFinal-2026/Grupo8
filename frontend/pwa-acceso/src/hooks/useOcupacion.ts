import { useCallback, useEffect, useRef, useState } from 'react';
import { AUTH_EXPIRED_EVENT, useAuth } from '@/context/AuthContext';
import {
  mensajeDeError,
  obtenerOcupacion,
  OcupacionApiError,
  type Ocupacion,
} from '@/services/ocupacionService';

/** Cada cuánto se vuelve a consultar la ocupación mientras la pantalla está abierta. */
export const INTERVALO_ACTUALIZACION_MS = 30_000;

export type EstadoOcupacion = 'cargando' | 'error' | 'vacio' | 'listo' | 'sin_conexion';

export interface UseOcupacion {
  ocupacion: Ocupacion | null;
  estado: EstadoOcupacion;
  error: string | null;
  recargar: () => Promise<void>;
}

export function useOcupacion(): UseOcupacion {
  const { token } = useAuth();
  // null significa que todavía no se cargó nunca: solo ahí se muestra el "cargando"
  const [ocupacion, setOcupacion] = useState<Ocupacion | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Sin internet no hay ocupación real que mostrar: ni el último valor ni un 0 inventado
  const [enLinea, setEnLinea] = useState<boolean>(() => navigator.onLine);
  const [falloDeRed, setFalloDeRed] = useState(false);
  const peticion = useRef<AbortController | null>(null);

  const recargar = useCallback(async (): Promise<void> => {
    // Si había una petición en curso se cancela, para que una respuesta lenta no pise a la nueva
    peticion.current?.abort();
    const control = new AbortController();
    peticion.current = control;
    try {
      const datos = await obtenerOcupacion(token, control.signal);
      if (control.signal.aborted) return;
      setOcupacion(datos);
      setError(null);
      setFalloDeRed(false);
    } catch (e) {
      if (control.signal.aborted) return;
      // fetch lanza TypeError cuando no puede llegar al servidor (sin internet o servidor caído)
      if (e instanceof TypeError) {
        setOcupacion(null);
        setError(null);
        setFalloDeRed(true);
        return;
      }
      setFalloDeRed(false);
      // Una sesión vencida cierra la sesión desde el AuthContext
      if (e instanceof OcupacionApiError && e.status === 401) {
        window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
      }
      setError(mensajeDeError(e));
    }
  }, [token]);

  useEffect(() => {
    const alVolverLaRed = () => {
      setEnLinea(true);
      void recargar();
    };
    const alPerderLaRed = () => {
      setEnLinea(false);
      // Se descarta el valor para que, al volver la conexión, no aparezca uno viejo
      setOcupacion(null);
    };
    window.addEventListener('online', alVolverLaRed);
    window.addEventListener('offline', alPerderLaRed);
    return () => {
      window.removeEventListener('online', alVolverLaRed);
      window.removeEventListener('offline', alPerderLaRed);
    };
  }, [recargar]);

  useEffect(() => {
    void recargar();
    const intervalo = window.setInterval(() => void recargar(), INTERVALO_ACTUALIZACION_MS);
    return () => {
      window.clearInterval(intervalo);
      peticion.current?.abort();
    };
  }, [recargar]);

  const sinConexion = !enLinea || falloDeRed;

  let estado: EstadoOcupacion;
  if (sinConexion) estado = 'sin_conexion';
  else if (ocupacion === null) estado = error ? 'error' : 'cargando';
  else estado = ocupacion.ocupacion_actual === 0 ? 'vacio' : 'listo';

  return { ocupacion: sinConexion ? null : ocupacion, estado, error, recargar };
}