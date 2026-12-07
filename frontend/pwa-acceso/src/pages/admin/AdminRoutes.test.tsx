// @vitest-environment jsdom

import 'fake-indexeddb/auto';

import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { AuthProvider, TOKEN_KEY } from '@/context/AuthContext';
import { db } from '@/db/db';
import { dbService } from '@/services/dbService';
import AdminRoutes from './AdminRoutes';

// ControlAcceso arrastra Dexie/IndexedDB, jose y html5-qrcode; no es parte
// de este flujo, así que se aísla.
vi.mock('../ControlAcceso', () => ({ default: () => null }));

// Inicio y Egresos consultan la ocupación: acá no se prueba eso, así que la consulta queda pendiente
vi.mock('@/services/ocupacionService', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/services/ocupacionService')>();
  return { ...original, obtenerOcupacion: vi.fn(() => new Promise(() => {})) };
});

// El resumen de cobros del inicio tampoco es parte de este flujo
vi.mock('@/components/admin/ResumenCobros', () => ({ ResumenCobros: () => null }));

const NOMBRE_NAV = /navegación del panel de administración/i;
const loginPanel = () =>
  screen.queryByRole('heading', { level: 1, name: /panel de administración/i });

function base64Url(objeto: object) {
  return btoa(JSON.stringify(objeto))
    .replace(/=+$/, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

// JWT sin firma válida: la interfaz solo lee los claims `rol` y `exp`.
function crearToken(rol: string, exp = Math.floor(Date.now() / 1000) + 3600) {
  const cabecera = base64Url({ alg: 'HS256', typ: 'JWT' });
  const payload = base64Url({ sub: 'usuario-1', rol, exp });
  return `${cabecera}.${payload}.firma`;
}

function renderizarEn(ruta: string) {
  return render(
    <MemoryRouter initialEntries={[ruta]}>
      <AuthProvider>
        <Routes>
          <Route path="/admin/*" element={<AdminRoutes />} />
          <Route path="/login" element={<p>Pantalla de login</p>} />
          <Route path="/" element={<p>Inicio público</p>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );
}

describe('Shell del panel de administración (Issue 15.1)', () => {
  beforeEach(() => {
    localStorage.clear();
    // Las páginas del panel piden datos al montarse (socios, descuentos...). Acá solo se
    // prueba la navegación: los pedidos quedan pendientes y nunca salen al backend real
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  });
  afterEach(async () => {
    await db.configuracion.clear();
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
    window.history.pushState({}, '', '/');
  });

  describe('con sesión ADMIN', () => {
    beforeEach(() => localStorage.setItem(TOKEN_KEY, crearToken('ADMIN')));

    it.each([
      ['/admin', 'Inicio'],
      ['/admin/reservas', 'Gestión de reservas'],
      ['/admin/socios', 'Socios'],
      ['/admin/descuentos', 'Descuentos'],
      ['/admin/historial-ingresos', 'Historial de ingresos'],
      ['/admin/egresos', 'Egresos'],
      ['/admin/alertas', 'Alertas de acceso'],
      ['/admin/historial-incidentes', 'Historial de incidentes'],
      ['/admin/configuracion', 'Configuración del camping'],
      ['/admin/tipos-reserva', 'Tipos de reserva'],
    ])('renderiza %s con su página inicial', (ruta, titulo) => {
      renderizarEn(ruta);

      expect(
        screen.getByRole('heading', { level: 1, name: titulo })
      ).toBeTruthy();
    });

    it('muestra el layout común con un enlace por cada sección', () => {
      renderizarEn('/admin/socios');

      const nav = screen.getByRole('navigation', { name: NOMBRE_NAV });
      const hrefs = within(nav)
        .getAllByRole('link')
        .map((enlace) => enlace.getAttribute('href'));

      expect(hrefs).toEqual([
        '/admin',
        '/admin/reservas',
        '/admin/socios',
        '/admin/descuentos',
        '/admin/historial-ingresos',
        '/admin/egresos',
        '/admin/alertas',
        '/admin/historial-incidentes',
        '/admin/tipos-reserva',
        // Configuración va al pie de la barra lateral, justo encima de "Cerrar sesión"
        '/admin/configuracion',
      ]);
    });

    it('los incidentes de acceso tienen una sola entrada en el menú: "Alertas" (26.5)', () => {
      renderizarEn('/admin');

      const nav = screen.getByRole('navigation', { name: NOMBRE_NAV });
      expect(
        within(nav).getAllByRole('link', { name: /alertas/i })
      ).toHaveLength(1);
      expect(
        within(nav).queryByRole('link', { name: /^incidentes$/i })
      ).toBeNull();
    });

    it('la ruta vieja /admin/incidentes ya no existe y lleva al inicio del panel (26.5)', () => {
      renderizarEn('/admin/incidentes');

      expect(
        screen.getByRole('heading', { level: 1, name: 'Inicio' })
      ).toBeTruthy();
    });

    it('marca como activa solo la sección actual', () => {
      renderizarEn('/admin/descuentos');

      const nav = screen.getByRole('navigation', { name: NOMBRE_NAV });
      const activos = within(nav)
        .getAllByRole('link')
        .filter((enlace) => enlace.getAttribute('aria-current') === 'page');

      expect(activos).toHaveLength(1);
      expect(activos[0].textContent).toMatch(/descuentos/i);
    });

    it('redirige una ruta inexistente al inicio del panel', () => {
      renderizarEn('/admin/no-existe');

      expect(
        screen.getByRole('heading', { level: 1, name: 'Inicio' })
      ).toBeTruthy();
    });
  });

  describe('protección por rol', () => {
    it('sin sesión redirige a /admin/login y no muestra el panel', () => {
      renderizarEn('/admin/socios');

      expect(loginPanel()).toBeTruthy();
      expect(screen.queryByText('Pantalla de login')).toBeNull();
      expect(screen.queryByRole('navigation', { name: NOMBRE_NAV })).toBeNull();
    });

    it.each(['CLIENTE', 'SEGURIDAD'])(
      'el rol %s no accede al panel y ve "Acceso denegado"',
      async (rol) => {
        // El guardia guarda su sesión en IndexedDB (28.2); los demás roles, en localStorage
        if (rol === 'SEGURIDAD') await dbService.guardarSesion(crearToken(rol), rol);
        else localStorage.setItem(TOKEN_KEY, crearToken(rol));

        renderizarEn('/admin/alertas');

        expect(
          await screen.findByRole('heading', { level: 1, name: /acceso denegado/i })
        ).toBeTruthy();
        expect(
          screen.queryByRole('navigation', { name: NOMBRE_NAV })
        ).toBeNull();
      }
    );

    it('un token vencido se descarta y redirige a /admin/login', () => {
      const ayer = Math.floor(Date.now() / 1000) - 86400;
      localStorage.setItem(TOKEN_KEY, crearToken('ADMIN', ayer));

      renderizarEn('/admin');

      expect(loginPanel()).toBeTruthy();
      expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
    });

    it('un token ilegible redirige a /admin/login', () => {
      localStorage.setItem(TOKEN_KEY, 'no-es-un-jwt');

      renderizarEn('/admin');

      expect(loginPanel()).toBeTruthy();
    });
  });

  describe('integración con App', () => {
    it('/admin sin sesión muestra el login del panel', () => {
      window.history.pushState({}, '', '/admin');

      render(<App />);

      expect(loginPanel()).toBeTruthy();
      expect(screen.getByLabelText(/dni o email/i)).toBeTruthy();
    });

    it('el panel no muestra el encabezado ni el pie de la web de reservas', () => {
      localStorage.setItem(TOKEN_KEY, crearToken('ADMIN'));
      window.history.pushState({}, '', '/admin/socios');

      render(<App />);

      expect(screen.queryByRole('link', { name: /^beneficios$/i })).toBeNull();
      expect(screen.getByRole('button', { name: /cerrar sesión/i })).toBeTruthy();
    });

    it('la web de reservas sigue mostrando su encabezado', () => {
      window.history.pushState({}, '', '/beneficios');

      render(<App />);

      expect(
        screen.getAllByRole('link', { name: /^beneficios$/i }).length
      ).toBeGreaterThan(0);
    });

    it('/admin/socios con sesión ADMIN muestra el panel', () => {
      localStorage.setItem(TOKEN_KEY, crearToken('ADMIN'));
      window.history.pushState({}, '', '/admin/socios');

      render(<App />);

      expect(
        screen.getByRole('heading', { level: 1, name: 'Socios' })
      ).toBeTruthy();
    });
  });
});