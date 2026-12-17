// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTH_EXPIRED_EVENT } from '@/context/AuthContext';
import { ErrorLogin, ErrorPerfil, obtenerUsuarioActual, solicitarLogin } from './auth';

const USUARIO = {
  id: 'u-1',
  nombre: 'Ana Pérez',
  email: 'ana@correo.com',
  dni: '41234567',
  rol: 'CLIENTE',
  is_socio: true,
  membresia_vigente: true,
  membresia_vence: '2030-12-31',
};

function respuesta(status: number, cuerpo: unknown) {
  return { ok: status < 400, status, json: async () => cuerpo } as unknown as Response;
}

describe('obtenerUsuarioActual (GET /auth/me)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('manda el token y devuelve los datos del usuario', async () => {
    const fetchFalso = vi.fn().mockResolvedValue(respuesta(200, USUARIO));
    vi.stubGlobal('fetch', fetchFalso);

    const usuario = await obtenerUsuarioActual('token-123');

    const [url, opciones] = fetchFalso.mock.calls[0];
    expect(String(url).endsWith('/auth/me')).toBe(true);
    expect(opciones.headers.Authorization).toBe('Bearer token-123');
    expect(usuario).toEqual(USUARIO);
  });

  it('con 401 avisa a la app para que cierre la sesión', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta(401, { detail: 'No autorizado' })));
    const aviso = vi.fn();
    window.addEventListener(AUTH_EXPIRED_EVENT, aviso);

    await expect(obtenerUsuarioActual('vencido')).rejects.toBeInstanceOf(ErrorPerfil);

    window.removeEventListener(AUTH_EXPIRED_EVENT, aviso);
    expect(aviso).toHaveBeenCalledTimes(1);
  });

  it('con otro error del servidor lanza ErrorPerfil con su estado', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta(500, {})));

    await expect(obtenerUsuarioActual('token')).rejects.toMatchObject({ status: 500 });
  });
});

describe('solicitarLogin (POST /auth/login)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('devuelve el token cuando las credenciales son correctas', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta(200, { access_token: 'tok-1' })));

    expect(await solicitarLogin('ana@correo.com', 'clave-segura')).toBe('tok-1');
  });

  it('con 401 avisa que los datos son incorrectos', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta(401, { detail: 'Credenciales inválidas' })));

    await expect(solicitarLogin('ana@correo.com', 'mala')).rejects.toThrow('DNI, correo o contraseña incorrectos.');
  });

  it('con 429 muestra cuánto esperar, tal como lo explica el backend', async () => {
    const detail = 'Hiciste demasiados intentos en poco tiempo. Probá de nuevo en 15 minutos.';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuesta(429, { detail })));

    const error = await solicitarLogin('ana@correo.com', 'clave').catch((e) => e);

    expect(error).toBeInstanceOf(ErrorLogin);
    expect((error as ErrorLogin).message).toBe(detail);
  });

  it('con 429 sin cuerpo legible usa un mensaje genérico', async () => {
    const sinCuerpo = {
      ok: false,
      status: 429,
      json: async () => {
        throw new Error('sin JSON');
      },
    } as unknown as Response;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sinCuerpo));

    await expect(solicitarLogin('ana@correo.com', 'clave')).rejects.toThrow(/demasiados intentos/i);
  });
});
