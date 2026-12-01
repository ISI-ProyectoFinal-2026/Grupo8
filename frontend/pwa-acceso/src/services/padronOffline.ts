import { AUTH_EXPIRED_EVENT, leerTokenGuardia } from '@/context/AuthContext';
import {
  armarPadron,
  esSocioPadronValido,
  type SocioPadron,
} from '@/lib/padronSocios';
import { dbService } from './dbService';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000';
const TIEMPO_MAXIMO_MS = 8000;

async function pedirPadron(signal: AbortSignal): Promise<unknown> {
  const token = await leerTokenGuardia();
  const response = await fetch(`${API_URL}/socios/padron`, {
    signal,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  // Con 401 la sesión ya no vale: se pide un nuevo login, igual que en el resto de las descargas
  if (response.status === 401)
    window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
  if (!response.ok) throw new Error(`Falla HTTP: ${response.status}`);
  return response.json();
}

/**
 * Descarga el padrón de socios y lo guarda en el dispositivo, para verificar socios en el
 * registro manual sin conexión (29.5).
 *
 * Devuelve true si se guardó. Nunca lanza: sin red o con una respuesta inválida se sigue usando
 * el último padrón guardado (una lista a medias no lo reemplaza).
 */
export async function sincronizarPadron(): Promise<boolean> {
  const control = new AbortController();
  const temporizador = setTimeout(() => control.abort(), TIEMPO_MAXIMO_MS);
  try {
    const socios = await pedirPadron(control.signal);
    if (!Array.isArray(socios) || !socios.every(esSocioPadronValido)) {
      console.warn('[Padrón] La lista de socios vino con un formato inválido.');
      return false;
    }
    await dbService.guardarPadronSocios(armarPadron(socios as SocioPadron[]));
    return true;
  } catch (error) {
    console.warn(
      '[Padrón] No se pudo descargar el padrón de socios:',
      error instanceof Error ? error.message : error
    );
    return false;
  } finally {
    clearTimeout(temporizador);
  }
}
