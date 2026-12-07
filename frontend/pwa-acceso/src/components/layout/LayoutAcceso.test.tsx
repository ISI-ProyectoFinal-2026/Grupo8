// @vitest-environment jsdom

// Dexie (useLiveQuery) solo emite si existe indexedDB, como en el navegador
import 'fake-indexeddb/auto';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, TOKEN_KEY } from '@/context/AuthContext';
import { dbService } from '@/services/dbService';
import { sincronizarDescuentos } from '@/services/descuentosOffline';
import { sincronizarPadron } from '@/services/padronOffline';
import { syncService } from '@/services/syncService';
import { sincronizarTiposReserva } from '@/services/tiposReservaOffline';
import { LayoutAcceso } from './LayoutAcceso';

vi.mock('@/services/dbService', () => ({
  dbService: {
    contarIngresosPendientes: vi.fn(),
    // La sesión del guardia vive en IndexedDB (28.2)
    obtenerSesion: vi.fn(),
    guardarSesion: vi.fn(),
    eliminarSesion: vi.fn(),
  },
}));
// La sincronización de fondo se prueba en syncService; acá interesa que el marco la arranque
vi.mock('@/services/syncService', () => ({
  syncService: { iniciarBackgroundSync: vi.fn(), sincronizarIngresosPendientes: vi.fn() },
}));

// Las descargas de tipos, descuentos y padrón se prueban en sus servicios; acá interesa cuándo las pide el marco
vi.mock('@/services/tiposReservaOffline', () => ({ sincronizarTiposReserva: vi.fn() }));
vi.mock('@/services/descuentosOffline', () => ({ sincronizarDescuentos: vi.fn() }));
vi.mock('@/services/padronOffline', () => ({ sincronizarPadron: vi.fn() }));

function base64Url(objeto: object) {
  return btoa(JSON.stringify(objeto)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

// JWT sin firma válida: la interfaz solo lee los claims `rol` y `exp`.
function crearToken(exp = Math.floor(Date.now() / 1000) + 3600) {
  const payload = base64Url({ sub: 'g-1', rol: 'SEGURIDAD', exp });
  return `${base64Url({ alg: 'HS256', typ: 'JWT' })}.${payload}.firma`;
}

function guardarSesionEnElDispositivo(token = crearToken()) {
  vi.mocked(dbService.obtenerSesion).mockResolvedValue({
    token,
    rol: 'SEGURIDAD',
    guardada_en: new Date().toISOString(),
  });
}

function mostrar(ruta = '/acceso') {
  return render(
    <MemoryRouter initialEntries={[ruta]}>
      <AuthProvider>
        <Routes>
          <Route element={<LayoutAcceso />}>
            <Route path="/acceso" element={<p>Pantalla del escáner</p>} />
            <Route path="/acceso/manual" element={<p>Pantalla del registro manual</p>} />
            <Route path="/acceso/historial" element={<p>Pantalla del historial</p>} />
            <Route path="/acceso/sincronizacion" element={<p>Pantalla de sincronización</p>} />
          </Route>
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );
}

function simularConexion(enLinea: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => enLinea });
}

describe('Marco de la app del guardia (24.5 y 26.1)', () => {
  beforeEach(() => {
    guardarSesionEnElDispositivo();
    vi.mocked(dbService.eliminarSesion).mockResolvedValue(undefined);
    vi.mocked(dbService.guardarSesion).mockResolvedValue(undefined);
    simularConexion(true);
    vi.mocked(dbService.contarIngresosPendientes).mockResolvedValue(0);
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    simularConexion(true);
  });

  it('muestra "Online" y cambia a "Offline" cuando se corta la conexión (26.1)', async () => {
    mostrar();
    const badge = screen.getByText('Online');
    expect(badge.getAttribute('role')).toBe('status');
    // El ícono acompaña al texto, pero el lector de pantalla solo lee el texto
    expect(badge.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    await screen.findByText('Todo sincronizado');

    simularConexion(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });

    // Es el mismo nodo: la región ya estaba en el DOM y solo cambió su texto, que es lo que se anuncia
    expect(badge.textContent).toBe('Offline');
    expect(screen.queryByText('Online')).toBeNull();
  });

  it('descarga tipos de reserva, descuentos y padrón al abrir la app y cada vez que vuelve la red (29.2, 29.4, 29.5)', async () => {
    const descargas = [sincronizarTiposReserva, sincronizarDescuentos, sincronizarPadron];
    descargas.forEach((descarga) => vi.mocked(descarga).mockClear());

    mostrar();
    await screen.findByText('Todo sincronizado');
    descargas.forEach((descarga) => expect(descarga).toHaveBeenCalledTimes(1));

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    descargas.forEach((descarga) => expect(descarga).toHaveBeenCalledTimes(2));
  });

  it('sin conexión no intenta descargar nada (29.5)', async () => {
    const descargas = [sincronizarTiposReserva, sincronizarDescuentos, sincronizarPadron];
    descargas.forEach((descarga) => vi.mocked(descarga).mockClear());
    simularConexion(false);

    mostrar();
    await screen.findByText('Todo sincronizado');

    descargas.forEach((descarga) => expect(descarga).not.toHaveBeenCalled());
  });

  it('muestra "N ingresos pendientes" en una región role="status" propia (26.1)', async () => {
    vi.mocked(dbService.contarIngresosPendientes).mockResolvedValue(3);
    mostrar();

    const contador = await screen.findByText('3 ingresos pendientes');
    expect(contador.getAttribute('role')).toBe('status');
    expect(screen.getAllByRole('status')).toHaveLength(2);
  });

  it('avisa "Sincronizando…" mientras syncService envía el lote (26.1)', async () => {
    vi.mocked(dbService.contarIngresosPendientes).mockResolvedValue(1);
    mostrar();
    await screen.findByText('1 ingreso pendiente');

    act(() => {
      window.dispatchEvent(new CustomEvent('sync-status', { detail: { estado: 'iniciando', detalles: { cantidad: 1 } } }));
    });

    expect(screen.getByText('Sincronizando 1 ingreso pendiente…')).toBeTruthy();
  });

  it('la barra inferior tiene las cinco opciones del documento, cada una con ícono y texto (26.4)', () => {
    mostrar();
    const nav = screen.getByRole('navigation', { name: 'Navegación de la app del guardia' });
    const opciones = within(nav).getAllByRole('listitem');

    expect(opciones.map((opcion) => opcion.textContent)).toEqual([
      'Historial',
      'Registro manual',
      'Escáner',
      'Sincronización',
      'Cerrar sesión',
    ]);
    for (const opcion of opciones) {
      expect(opcion.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    }
    // Las cuatro pantallas son enlaces; cerrar sesión es una acción, así que es un botón
    expect(within(nav).getAllByRole('link')).toHaveLength(4);
    expect(within(nav).getByRole('button', { name: 'Cerrar sesión' })).toBeTruthy();
  });

  it.each([
    ['Registro manual', 'Pantalla del registro manual'],
    ['Historial', 'Pantalla del historial'],
    ['Sincronización', 'Pantalla de sincronización'],
    ['Escáner', 'Pantalla del escáner'],
  ])('al tocar "%s" abre su pantalla y solo esa opción queda con aria-current="page" (26.4)', (opcion, pantalla) => {
    mostrar(opcion === 'Escáner' ? '/acceso/historial' : '/acceso');

    fireEvent.click(screen.getByRole('link', { name: opcion }));

    expect(screen.getByText(pantalla)).toBeTruthy();
    expect(screen.getByRole('link', { name: opcion }).getAttribute('aria-current')).toBe('page');
    const marcadas = screen.getAllByRole('link').filter((enlace) => enlace.getAttribute('aria-current') === 'page');
    expect(marcadas).toHaveLength(1);
  });

  it('el título de la barra superior sigue a la pantalla actual', () => {
    mostrar('/acceso/sincronizacion');
    expect(screen.getByRole('banner').textContent).toContain('Sincronización');
  });

  it('"Cerrar sesión" está en la barra inferior y ya no hay menú en la barra superior (26.4)', () => {
    mostrar();
    expect(screen.queryByRole('button', { name: 'Abrir menú' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Cerrar sesión' })).toBeTruthy();
  });

  describe('cerrar sesión con confirmación (28.3)', () => {
    const TITULO = '¿Está seguro de que desea cerrar sesión?';
    const tocarCerrarSesion = () => fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));

    it('con conexión pide confirmar; al confirmar borra la sesión del dispositivo', async () => {
      mostrar();
      await screen.findByText('Todo sincronizado');

      tocarCerrarSesion();
      // Tocar el botón no alcanza: hasta confirmar la sesión sigue abierta
      expect(screen.getByRole('dialog', { name: TITULO })).toBeTruthy();
      expect(dbService.eliminarSesion).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));

      expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
      // Y se borra la sesión guardada en IndexedDB (28.2)
      expect(dbService.eliminarSesion).toHaveBeenCalled();
    });

    it('al cancelar no se cierra la sesión', async () => {
      mostrar();
      await screen.findByText('Todo sincronizado');

      tocarCerrarSesion();
      fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));

      await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(dbService.eliminarSesion).not.toHaveBeenCalled();
    });

    it('con ingresos pendientes, el diálogo dice la cantidad que informa la cola del dispositivo', async () => {
      vi.mocked(dbService.contarIngresosPendientes).mockResolvedValue(3);
      mostrar();
      await screen.findByText('3 ingresos pendientes');

      tocarCerrarSesion();

      expect(within(screen.getByRole('dialog')).getByText(/Tenés 3 ingresos pendientes de enviar/)).toBeTruthy();
      // Advierte pero no bloquea: se puede confirmar
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
      expect(dbService.eliminarSesion).toHaveBeenCalled();
    });

    it('sin conexión muestra por qué no se puede y no cierra la sesión', async () => {
      simularConexion(false);
      mostrar();
      await screen.findByText('Todo sincronizado');

      expect(screen.getByText(/Sin conexión no se puede cerrar sesión/)).toBeTruthy();
      tocarCerrarSesion();

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(dbService.eliminarSesion).not.toHaveBeenCalled();
    });

    it('al cortarse y volver la conexión, la explicación aparece y desaparece sola', async () => {
      mostrar();
      await screen.findByText('Todo sincronizado');
      expect(screen.queryByText(/Sin conexión no se puede cerrar sesión/)).toBeNull();

      simularConexion(false);
      act(() => {
        window.dispatchEvent(new Event('offline'));
      });
      expect(screen.getByText(/Sin conexión no se puede cerrar sesión/)).toBeTruthy();

      simularConexion(true);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
      expect(screen.queryByText(/Sin conexión no se puede cerrar sesión/)).toBeNull();
    });
  });

  describe('aviso de sesión vencida sin conexión (28.2)', () => {
    const VENCIDO = () => crearToken(Math.floor(Date.now() / 1000) - 3600);
    const aviso = () => screen.queryByText(/Tu sesión venció/);

    it('sin conexión y con el token vencido muestra el aviso, accesible, y deja ver la pantalla', async () => {
      simularConexion(false);
      guardarSesionEnElDispositivo(VENCIDO());

      mostrar();

      const texto = await screen.findByText(/Tu sesión venció/);
      expect(texto.getAttribute('role')).toBe('status');
      expect(texto.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      // Dice qué puede hacer y qué no
      expect(texto.textContent).toMatch(/seguir escaneando/);
      expect(texto.textContent).toMatch(/iniciar sesión de nuevo/);
      expect(screen.getByText('Pantalla del escáner')).toBeTruthy();
    });

    it('con el token vigente no muestra el aviso, ni con ni sin conexión', async () => {
      simularConexion(false);
      mostrar();
      await screen.findByText('Pantalla del escáner');
      expect(aviso()).toBeNull();
    });

    it('con conexión y el token vencido no muestra el aviso: lo resuelve el login', async () => {
      guardarSesionEnElDispositivo(VENCIDO());

      mostrar();

      // Con conexión la sesión se descarta y el marco no se muestra
      await vi.waitFor(() => expect(dbService.eliminarSesion).toHaveBeenCalled());
      expect(aviso()).toBeNull();
    });

    it('el aviso desaparece cuando vuelve la conexión', async () => {
      simularConexion(false);
      guardarSesionEnElDispositivo(VENCIDO());
      mostrar();
      await screen.findByText(/Tu sesión venció/);

      simularConexion(true);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });

      expect(aviso()).toBeNull();
    });
  });

  it('arranca la sincronización de fondo, que ya no depende de estar en el escáner (26.4)', () => {
    mostrar('/acceso/historial');
    expect(syncService.iniciarBackgroundSync).toHaveBeenCalledTimes(1);
  });

  it('al abrir la app con conexión envía lo pendiente y toma la ocupación real (30.2)', () => {
    vi.mocked(syncService.sincronizarIngresosPendientes).mockClear();
    mostrar('/acceso');
    expect(syncService.sincronizarIngresosPendientes).toHaveBeenCalledTimes(1);
  });

  it('al abrir la app sin conexión no intenta sincronizar (30.2)', () => {
    vi.mocked(syncService.sincronizarIngresosPendientes).mockClear();
    simularConexion(false);
    mostrar('/acceso');
    expect(syncService.sincronizarIngresosPendientes).not.toHaveBeenCalled();
  });
});
