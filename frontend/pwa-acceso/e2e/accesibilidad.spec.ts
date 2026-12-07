import { expect, test, type Page } from '@playwright/test';
import { CREDENCIALES } from './entorno';
import { revisarAccesibilidad } from './helpers/accesibilidad';
import { barraDeOcupacion } from './helpers/panel';
import { crearReservaPagada } from './helpers/reservaPagada';
import {
  LOGIN,
  hoyEnArgentina,
  iniciarSesion,
  tokenPorApi,
} from './helpers/sesion';

/**
 * Sub-issue 27.1: revisión automática de accesibilidad (WCAG 2.2 AA) con axe en las pantallas
 * principales de las tres apps. Cada prueba abre la pantalla como lo haría una persona,
 * comprueba el título de la pestaña y corre axe cuando la pantalla terminó de cargar.
 *
 * Las pantallas que todavía no están integradas quedan marcadas con `pendiente` y Playwright
 * las saltea (test.fixme). Cuando se integra la sub-issue, se borra esa línea.
 */

type Actor = 'socio' | 'guardia' | 'admin';

const LOGIN_DE: Record<Actor, (typeof LOGIN)[keyof typeof LOGIN]> = {
  socio: LOGIN.cliente,
  guardia: LOGIN.guardia,
  admin: LOGIN.admin,
};

interface Pantalla {
  nombre: string;
  /** Quién tiene que iniciar sesión antes. Sin actor, la pantalla es pública. */
  actor?: Actor;
  titulo: string;
  /** Abre la pantalla y espera a que muestre su contenido principal. */
  abrir: (page: Page) => Promise<void>;
  /** Sub-issue que crea la pantalla, si todavía no está integrada. */
  pendiente?: string;
}

/** Disponibilidad no se abre con la URL: necesita la búsqueda de Home, igual que en la 24.1. */
async function abrirDisponibilidad(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Fecha de ingreso').fill(hoyEnArgentina());
  await page.getByLabel(/Cantidad de personas/).fill('1');
  await page.getByRole('combobox', { name: 'Tipo de reserva' }).click();
  await page.getByRole('option', { name: /Entrada general/ }).click();
  await page.getByLabel(/Cantidad de noches/).fill('0');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Continuar con la reserva' })
  ).toBeVisible();
}

async function abrirReservas(page: Page): Promise<void> {
  await abrirDisponibilidad(page);
  await page.getByRole('button', { name: 'Continuar con la reserva' }).click();
  await expect(
    page.getByRole('heading', { name: 'Completá tu Reserva' })
  ).toBeVisible();
}

/** Sección del panel que se abre con su URL y se reconoce por su título principal. */
function seccionDelPanel(
  nombre: string,
  ruta: string,
  titulo: string,
  encabezado: string
): Pantalla {
  return {
    nombre,
    actor: 'admin',
    titulo: `${titulo} | Qamp Panel`,
    abrir: async (page) => {
      await page.goto(ruta);
      await expect(
        page.getByRole('heading', { name: encabezado, level: 1 })
      ).toBeVisible();
    },
  };
}

const PANTALLAS: Pantalla[] = [
  // --- Web de reservas ---------------------------------------------------------------------
  {
    nombre: 'Home',
    titulo: 'Inicio | Qamp',
    abrir: async (page) => {
      await page.goto('/');
      await expect(page.getByLabel('Fecha de ingreso')).toBeVisible();
    },
  },
  {
    nombre: 'Disponibilidad',
    titulo: 'Disponibilidad | Qamp',
    abrir: abrirDisponibilidad,
  },
  {
    nombre: 'Reservas',
    titulo: 'Completá tu reserva | Qamp',
    abrir: abrirReservas,
  },
  {
    // Los mensajes de error también tienen que cumplir (contraste, asociación con el campo)
    nombre: 'Reservas con errores',
    titulo: 'Completá tu reserva | Qamp',
    abrir: async (page) => {
      await abrirReservas(page);
      await page
        .getByRole('button', { name: 'Pagar con Mercado Pago' })
        .click();
      await expect(page.getByRole('alert').first()).toBeVisible();
    },
  },
  {
    nombre: 'Iniciar sesión',
    titulo: 'Iniciar sesión | Qamp',
    abrir: async (page) => {
      await page.goto('/login');
      await expect(page.getByLabel('DNI o Email')).toBeVisible();
    },
  },
  {
    nombre: 'Mi perfil',
    actor: 'socio',
    titulo: 'Mi perfil | Qamp',
    abrir: async (page) => {
      await page.goto('/perfil');
      await expect(
        page.getByRole('heading', { name: 'Mi Perfil', level: 1 })
      ).toBeVisible();
    },
  },
  {
    nombre: 'Beneficios',
    titulo: 'Beneficios | Qamp',
    abrir: async (page) => {
      await page.goto('/beneficios');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    },
  },
  {
    nombre: 'Acerca de',
    titulo: 'Acerca de | Qamp',
    abrir: async (page) => {
      await page.goto('/acerca');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    },
  },
  {
    nombre: 'Contacto',
    titulo: 'Contacto | Qamp',
    abrir: async (page) => {
      await page.goto('/contacto');
      await expect(page.getByLabel('Mensaje')).toBeVisible();
    },
  },
  {
    nombre: 'Mis reservas',
    actor: 'socio',
    titulo: 'Mis reservas | Qamp',
    abrir: async (page) => {
      await page.goto('/mis-reservas');
      await expect(page.getByRole('tab', { name: 'Próximas' })).toBeVisible();
    },
  },
  {
    nombre: 'Botón de arrepentimiento',
    titulo: 'Botón de arrepentimiento | Qamp',
    abrir: async (page) => {
      await page.goto('/arrepentimiento');
      await expect(
        page.getByRole('button', { name: 'Enviar enlace' })
      ).toBeVisible();
    },
  },

  // --- Panel de administración -------------------------------------------------------------
  {
    nombre: 'Inicio del panel',
    actor: 'admin',
    titulo: 'Inicio | Qamp Panel',
    abrir: async (page) => {
      await page.goto('/admin');
      await expect(barraDeOcupacion(page)).toBeVisible();
    },
  },
  {
    nombre: 'Gestión de reservas',
    actor: 'admin',
    titulo: 'Gestión de reservas | Qamp Panel',
    abrir: async (page) => {
      await page.goto('/admin/reservas');
      await expect(
        page.getByRole('heading', { name: 'Gestión de reservas', level: 1 })
      ).toBeVisible();
    },
  },
  seccionDelPanel('Socios', '/admin/socios', 'Socios', 'Socios'),
  seccionDelPanel('Egresos', '/admin/egresos', 'Egresos', 'Egresos'),
  seccionDelPanel(
    'Descuentos',
    '/admin/descuentos',
    'Descuentos',
    'Descuentos'
  ),
  seccionDelPanel(
    'Tipos de reserva',
    '/admin/tipos-reserva',
    'Tipos de reserva',
    'Tipos de reserva'
  ),
  {
    nombre: 'Configuración',
    actor: 'admin',
    titulo: 'Configuración | Qamp Panel',
    abrir: async (page) => {
      await page.goto('/admin/configuracion');
      await expect(
        page.getByRole('heading', {
          name: 'Configuración del camping',
          level: 1,
        })
      ).toBeVisible();
      // Se espera a que termine de cargar: el formulario aparece con los valores del backend
      await expect(page.getByLabel(/Cupo máximo del camping/)).toBeVisible();
    },
  },
  seccionDelPanel('Alertas', '/admin/alertas', 'Alertas', 'Alertas de acceso'),
  seccionDelPanel(
    'Historial de incidentes',
    '/admin/historial-incidentes',
    'Historial de incidentes',
    'Historial de incidentes'
  ),
  {
    // El formulario abierto con sus errores a la vista
    nombre: 'Socios: formulario con errores',
    actor: 'admin',
    titulo: 'Socios | Qamp Panel',
    abrir: async (page) => {
      await page.goto('/admin/socios');
      await page.getByRole('button', { name: 'Nuevo socio' }).click();
      await page.getByRole('button', { name: 'Guardar' }).click();
      await expect(page.getByRole('alert').first()).toBeVisible();
    },
  },
  {
    nombre: 'Ingreso al panel',
    titulo: 'Ingreso al panel | Qamp Panel',
    abrir: async (page) => {
      await page.goto('/admin/login');
      await expect(page.getByLabel('DNI o Email')).toBeVisible();
    },
  },
  {
    nombre: 'Historial de ingresos',
    actor: 'admin',
    titulo: 'Historial de ingresos | Qamp Panel',
    abrir: async (page) => {
      await page.goto('/admin/historial-ingresos');
      await expect(
        page.getByRole('heading', { name: 'Historial de ingresos', level: 1 })
      ).toBeVisible();
    },
  },

  // --- PWA del guardia ---------------------------------------------------------------------
  {
    nombre: 'Escáner',
    actor: 'guardia',
    titulo: 'Escáner | Qamp Acceso',
    abrir: async (page) => {
      await page.goto('/acceso');
      // La capacidad aparece cuando terminó la descarga inicial (bootstrap)
      await expect(page.getByText('Capacidad Disponible')).toBeVisible();
    },
  },
  {
    // Sin cámara en la prueba: se ve el aviso de cámara y el campo para el token
    nombre: 'Escáner abierto',
    actor: 'guardia',
    titulo: 'Escáner | Qamp Acceso',
    abrir: async (page) => {
      await page.goto('/acceso');
      await expect(page.getByText('Capacidad Disponible')).toBeVisible();
      await page.getByRole('button', { name: 'Escanear QR' }).click();
      await expect(page.getByLabel('Token del QR')).toBeVisible();
    },
  },
  {
    // El resultado tiene que cumplir contraste con su color de fondo y borde
    nombre: 'Escáner con resultado',
    actor: 'guardia',
    titulo: 'Escáner | Qamp Acceso',
    abrir: async (page) => {
      await page.goto('/acceso');
      await expect(page.getByText('Capacidad Disponible')).toBeVisible();
      await page.getByRole('button', { name: 'Escanear QR' }).click();
      await page.getByLabel('Token del QR').fill('token-que-no-es-un-qr');
      await page.getByRole('button', { name: 'Validar' }).click();
      await expect(page.getByRole('alert')).toContainText('Acceso Denegado');
    },
  },
  {
    nombre: 'Historial de la PWA',
    actor: 'guardia',
    titulo: 'Historial | Qamp Acceso',
    abrir: async (page) => {
      await page.goto('/acceso/historial');
      await expect(
        page.getByRole('heading', { name: 'Historial', level: 1 })
      ).toBeVisible();
    },
  },
  {
    nombre: 'Registro manual',
    actor: 'guardia',
    titulo: 'Registro manual | Qamp Acceso',
    abrir: async (page) => {
      await page.goto('/acceso/manual');
      await expect(
        page.getByRole('heading', { name: 'Registro manual', level: 1 })
      ).toBeVisible();
    },
  },
  {
    nombre: 'Estado de sincronización',
    actor: 'guardia',
    titulo: 'Estado de sincronización | Qamp Acceso',
    abrir: async (page) => {
      await page.goto('/acceso/sincronizacion');
      await expect(
        page.getByRole('heading', {
          name: 'Estado de sincronización',
          level: 1,
        })
      ).toBeVisible();
    },
  },
  {
    nombre: 'Ingreso del guardia',
    titulo: 'Ingreso del guardia | Qamp Acceso',
    abrir: async (page) => {
      await page.goto('/acceso/login');
      await expect(page.getByLabel('DNI o Email')).toBeVisible();
    },
  },
];

test.describe('Accesibilidad (axe, WCAG 2.2 AA)', () => {
  for (const pantalla of PANTALLAS) {
    test(pantalla.nombre, async ({ page }, testInfo) => {
      test.fixme(
        Boolean(pantalla.pendiente),
        `La pantalla llega con la sub-issue ${pantalla.pendiente}`
      );

      if (pantalla.actor) {
        await iniciarSesion(
          page,
          LOGIN_DE[pantalla.actor],
          CREDENCIALES[pantalla.actor]
        );
      }
      await pantalla.abrir(page);

      // WCAG 2.4.2: cada pantalla tiene su propio título en la pestaña
      await expect(page).toHaveTitle(pantalla.titulo);
      await revisarAccesibilidad(page, testInfo);
    });
  }
});

// =========================================================================================
// Sub-issue 27.2: la web de reservas se usa solo con teclado
// =========================================================================================
test.describe('Teclado en la web de reservas', () => {
  test('el primer Tab ofrece "Saltar al contenido" y lleva el foco al contenido', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByLabel('Fecha de ingreso')).toBeVisible();

    await page.keyboard.press('Tab');
    const saltar = page.getByRole('link', { name: 'Saltar al contenido' });
    await expect(saltar).toBeFocused();
    await expect(saltar).toBeVisible();

    await page.keyboard.press('Enter');
    await expect(page.getByRole('main')).toBeFocused();
  });

  test('al enviar con errores, el foco va al primer campo y el campo describe su error', async ({
    page,
  }) => {
    await abrirReservas(page);
    await page.getByRole('button', { name: 'Pagar con Mercado Pago' }).click();

    const email = page.getByLabel('Email de contacto');
    await expect(email).toBeFocused();
    await expect(email).toHaveAttribute('aria-invalid', 'true');
    await expect(email).toHaveAccessibleDescription(/.+/);
  });

  test('el diálogo de cancelación encierra el foco y lo devuelve al cerrar', async ({
    page,
    request,
  }) => {
    const tokenSocio = await tokenPorApi(request, CREDENCIALES.socio);
    const { reservaId } = await crearReservaPagada(request, ['Teo Teclado'], {
      tokenSocio,
    });

    await iniciarSesion(page, LOGIN.cliente, CREDENCIALES.socio);
    await page.goto('/mis-reservas');
    await page.getByRole('tab', { name: 'Próximas' }).click();
    const cancelar = page
      .getByRole('article', { name: `Reserva ${reservaId.slice(0, 8)}` })
      .getByRole('button', { name: 'Cancelar' });

    // Se abre con el teclado
    await cancelar.focus();
    await page.keyboard.press('Enter');
    const dialogo = page.getByRole('dialog', { name: 'Cancelar reserva' });
    await expect(dialogo).toBeVisible();
    await expect(dialogo.getByRole('button', { name: 'Volver' })).toBeVisible();

    // Con Tab el foco no sale del diálogo
    const focoAdentro = () =>
      dialogo.evaluate((nodo) => nodo.contains(document.activeElement));
    await expect.poll(focoAdentro).toBe(true);
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      expect(await focoAdentro()).toBe(true);
    }

    // Esc lo cierra y el foco vuelve al botón que lo abrió
    await page.keyboard.press('Escape');
    await expect(dialogo).toBeHidden();
    await expect(cancelar).toBeFocused();
  });
});

// =========================================================================================
// Sub-issue 27.3: el panel se usa solo con teclado
// =========================================================================================
test.describe('Teclado en el panel', () => {
  test.beforeEach(async ({ page }) => {
    await iniciarSesion(page, LOGIN.admin, CREDENCIALES.admin);
  });

  test('el primer Tab ofrece "Saltar al contenido", que deja atrás el menú lateral', async ({
    page,
  }) => {
    await page.goto('/admin/socios');
    await expect(
      page.getByRole('heading', { name: 'Socios', level: 1 })
    ).toBeVisible();

    await page.keyboard.press('Tab');
    await expect(
      page.getByRole('link', { name: 'Saltar al contenido' })
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('main')).toBeFocused();
  });

  test('"Ver detalle" abre la reserva en una ventana y al cerrarla el foco vuelve al botón', async ({
    page,
    request,
  }) => {
    await crearReservaPagada(request, ['Dora Detalle']);
    await page.goto('/admin/reservas');
    await page.getByLabel('Buscar').fill('Dora Detalle');
    const verDetalle = page
      .getByRole('row', { name: /Dora Detalle/ })
      .getByRole('button', { name: 'Ver detalle' });

    await verDetalle.focus();
    await page.keyboard.press('Enter');
    const dialogo = page.getByRole('dialog');
    await expect(dialogo).toBeVisible();
    await expect
      .poll(() =>
        dialogo.evaluate((nodo) => nodo.contains(document.activeElement))
      )
      .toBe(true);

    await page.keyboard.press('Escape');
    await expect(dialogo).toBeHidden();
    await expect(verDetalle).toBeFocused();
  });

  test('"Editar" lleva el foco al formulario y "Cancelar" lo devuelve a la fila', async ({
    page,
  }) => {
    await page.goto('/admin/socios');
    const editar = page.getByRole('button', { name: 'Editar Socio E2E' });

    await editar.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Nombre', { exact: true })).toBeFocused();

    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(editar).toBeFocused();
  });
});

// =========================================================================================
// Sub-issue 27.4: la PWA del guardia se usa solo con teclado
// =========================================================================================
test.describe('Teclado en la PWA del guardia', () => {
  test.beforeEach(async ({ page }) => {
    await iniciarSesion(page, LOGIN.guardia, CREDENCIALES.guardia);
    await page.goto('/acceso');
    await expect(page.getByText('Capacidad Disponible')).toBeVisible();
  });

  test('se valida un QR a mano y el foco queda listo para el próximo visitante', async ({
    page,
  }) => {
    const escanear = page.getByRole('button', { name: 'Escanear QR' });
    await escanear.focus();
    await page.keyboard.press('Enter');

    // El foco va a la indicación, no al campo: en el celular no se abre el teclado
    await expect(
      page.getByRole('heading', { name: 'Apunte al código del visitante' })
    ).toBeFocused();

    // Con Tab se llega al campo del token (con un tope, por si el orden se rompe)
    const token = page.getByLabel('Token del QR');
    const tieneElFoco = () =>
      token.evaluate((nodo) => nodo === document.activeElement);
    for (let i = 0; i < 10 && !(await tieneElFoco()); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(token).toBeFocused();
    await page.keyboard.type('token-que-no-es-un-qr');
    await page.keyboard.press('Enter');

    await expect(page.getByRole('alert')).toContainText('Acceso Denegado');
    await expect(escanear).toBeFocused();
  });

  test('la barra inferior se recorre con Tab y lleva el foco a la pantalla elegida', async ({
    page,
  }) => {
    const historial = page.getByRole('link', { name: 'Historial' });
    await historial.focus();
    await page.keyboard.press('Enter');

    await expect(
      page.getByRole('heading', { name: 'Historial', level: 1 })
    ).toBeVisible();
    await expect(page.getByRole('main')).toBeFocused();
    await expect(historial).toHaveAttribute('aria-current', 'page');
  });

  test('las opciones de la barra inferior miden al menos 24 × 24 px', async ({
    page,
  }) => {
    const opciones = page
      .getByRole('navigation', { name: 'Navegación de la app del guardia' })
      .locator('a, button');
    await expect(opciones).toHaveCount(5);

    for (const opcion of await opciones.all()) {
      const caja = await opcion.boundingBox();
      expect(caja?.width ?? 0).toBeGreaterThanOrEqual(24);
      expect(caja?.height ?? 0).toBeGreaterThanOrEqual(24);
    }
  });
});
