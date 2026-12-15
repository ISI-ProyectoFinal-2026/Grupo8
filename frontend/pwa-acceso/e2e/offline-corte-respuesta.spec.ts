import { expect, test, type Locator, type Page, type Response } from '@playwright/test';
import { CREDENCIALES, URL_BACKEND } from './entorno';
import {
  barraDeOcupacion,
  leerEfectivo,
  leerOcupacion,
  montoANumero,
  totalEfectivo,
} from './helpers/panel';
import { crearReservaPagada } from './helpers/reservaPagada';
import { LOGIN, iniciarSesion } from './helpers/sesion';

/**
 * Sub-issue 32.4: la conexión se corta DESPUÉS de que el servidor confirmó el lote.
 *
 * Es el caso más traicionero de un sistema offline-first: el servidor guardó los ingresos, pero la
 * tablet nunca recibió la respuesta, así que cree que no se enviaron nada y los vuelve a mandar.
 * Si el servidor no fuera idempotente (por el jti único), la ocupación y el efectivo del panel
 * quedarían duplicados.
 *
 * Cómo se simula: el navegador del guardia intercepta bulk-sync. La primera vez hace el pedido
 * de verdad con route.fetch() (el servidor procesa y confirma) y después descarta la respuesta
 * con route.abort(), igual que si se hubiera caído el 4G justo en ese momento. El segundo envío,
 * que la app hace sola a los 5 s por su política de reintentos, pasa sin tocar.
 */

const PERSONAS_RESERVA = ['Flor Corte', 'Gaston Corte'];
const MANUAL = { nombre: 'Hugo Efectivo', acompanantes: 1, monto: 4200 };
const PERSONAS_TOTALES = PERSONAS_RESERVA.length + MANUAL.acompanantes + 1;

const URL_BULK_SYNC = `${URL_BACKEND}/api/v1/ingresos/bulk-sync`;

interface RespuestaBulkSync {
  procesados: number;
  conflictos: number;
  sincronizados_jti: string[];
  errores: unknown[];
}

const esBulkSync = (respuesta: Response) =>
  respuesta.url() === URL_BULK_SYNC && respuesta.request().method() === 'POST';

const jtiDelEnvio = (cuerpo: { ingresos: { jti: string }[] } | null): string[] =>
  (cuerpo?.ingresos ?? []).map((i) => i.jti).sort();

/** El número que muestra "Ingresos pendientes" en la pantalla de sincronización. */
const pendientes = (guardia: Page): Locator =>
  guardia
    .locator('div')
    .filter({ has: guardia.getByText('Ingresos pendientes', { exact: true }) })
    .locator('dd')
    .last();

test('si se corta la red justo después de que el servidor confirmó el lote, el reintento no duplica nada', async ({
  browser,
  request,
}) => {
  // --- 1. Estado inicial (con conexión) ---------------------------------------------------
  const { tokenQr } = await crearReservaPagada(request, PERSONAS_RESERVA);

  const contextoAdmin = await browser.newContext();
  const panel = await contextoAdmin.newPage();
  await iniciarSesion(panel, LOGIN.admin, CREDENCIALES.admin);
  await panel.goto('/admin');
  const ocupacionInicial = await leerOcupacion(panel);
  const efectivoInicial = await leerEfectivo(panel);

  const contextoGuardia = await browser.newContext();
  const guardia = await contextoGuardia.newPage();
  await iniciarSesion(guardia, LOGIN.guardia, CREDENCIALES.guardia);
  await expect(guardia).toHaveURL(/\/acceso$/);
  await expect(guardia.getByText('Capacidad Disponible')).toBeVisible();
  await guardia.evaluate(() => navigator.serviceWorker.ready);

  // --- 2. Sin conexión el guardia registra un QR y un ingreso en efectivo ------------------
  await contextoGuardia.setOffline(true);
  await expect.poll(() => guardia.evaluate(() => navigator.onLine)).toBe(false);

  await test.step('escanea el QR y registra el ingreso manual sin red', async () => {
    await guardia.getByRole('button', { name: /Escanear QR/ }).click();
    await guardia.getByRole('textbox', { name: 'Token del QR' }).fill(tokenQr);
    await guardia.getByRole('button', { name: 'Validar' }).click();
    await expect(guardia.getByRole('heading', { name: /INGRESO CONFIRMADO/ })).toBeVisible();

    const barra = guardia.getByRole('navigation', { name: 'Navegación de la app del guardia' });
    await barra.getByRole('link', { name: 'Registro manual' }).click();
    await expect(guardia).toHaveURL(/\/acceso\/manual$/);
    // Sin reserva el DNI no se pide (solo si el titular es socio), así que no se completa
    await guardia.getByLabel('Nombre completo').fill(MANUAL.nombre);
    await guardia.getByLabel('Acompañantes').fill(String(MANUAL.acompanantes));
    await guardia.getByLabel('Tipo de Ingreso').selectOption({ label: 'Espontáneo (Sin reserva)' });
    await guardia.getByLabel('Tipo de reserva').selectOption({ index: 1 });
    await guardia.getByLabel(/Monto cobrado/).fill(String(MANUAL.monto));
    await guardia.getByRole('button', { name: 'Guardar Ingreso' }).click();
    await expect(guardia.getByRole('heading', { name: 'Ingreso registrado', level: 1 })).toBeVisible();
    await guardia.getByRole('button', { name: 'Aceptar' }).click();
    await expect(guardia).toHaveURL(/\/acceso$/);
  });

  // Se pasa a la pantalla de sincronización (navegando dentro de la app, sin recargar: una
  // recarga cancelaría el reintento agendado) para ver cuántos ingresos hay en la cola
  await guardia
    .getByRole('navigation', { name: 'Navegación de la app del guardia' })
    .getByRole('link', { name: 'Sincronización' })
    .click();
  await expect(guardia).toHaveURL(/\/acceso\/sincronizacion$/);
  await expect(pendientes(guardia)).toHaveText('2');

  // --- 3. Vuelve la red, pero la primera respuesta de bulk-sync se pierde -----------------
  const enviados: { ingresos: { jti: string }[] }[] = [];
  let respuestaPerdida: RespuestaBulkSync | null = null;
  let pedidos = 0;

  await guardia.route(URL_BULK_SYNC, async (ruta) => {
    pedidos += 1;
    if (ruta.request().method() !== 'POST' || pedidos > 1) {
      await ruta.continue();
      return;
    }
    enviados.push(ruta.request().postDataJSON());
    // El servidor recibe el lote, lo guarda y lo confirma de verdad...
    const real = await ruta.fetch();
    respuestaPerdida = (await real.json()) as RespuestaBulkSync;
    // ...pero la tablet nunca se entera: se cae la conexión antes de que llegue la respuesta
    await ruta.abort('connectionreset');
  });

  await test.step('el servidor confirma el lote pero la tablet no recibe la respuesta', async () => {
    const segundoEnvio = guardia.waitForResponse(esBulkSync, { timeout: 30_000 });
    await contextoGuardia.setOffline(false);

    // La app cree que falló: la cola sigue entera y el servidor ya contó los ingresos
    await expect.poll(() => pedidos, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    await expect.poll(() => respuestaPerdida, { timeout: 15_000 }).not.toBeNull();
    expect(respuestaPerdida).toMatchObject({ procesados: 2, conflictos: 0, errores: [] });
    expect(respuestaPerdida!.sincronizados_jti).toHaveLength(2);
    await expect(pendientes(guardia)).toHaveText('2');

    // El panel ya muestra los ingresos: el servidor los guardó aunque la tablet no lo sepa
    await panel.reload();
    await expect(barraDeOcupacion(panel)).toHaveAttribute(
      'aria-valuenow',
      String(ocupacionInicial + PERSONAS_TOTALES)
    );

    // --- 4. La app reintenta sola (a los 5 s) y el servidor responde "ya lo tenía" --------
    const respuesta = await segundoEnvio;
    enviados.push(respuesta.request().postDataJSON());
    expect(respuesta.status()).toBe(200);
    const reintento = (await respuesta.json()) as RespuestaBulkSync;

    // Mismos jti que en el primer envío: la app no inventa ingresos nuevos al reintentar
    expect(pedidos).toBe(2);
    expect(jtiDelEnvio(enviados[1])).toEqual(jtiDelEnvio(enviados[0]));
    // Vuelven como reintento: se confirman para sacarlos de la cola, pero no se procesan de nuevo
    expect(reintento.procesados).toBe(0);
    expect(reintento.conflictos).toBe(0);
    expect(reintento.errores).toEqual([]);
    expect([...reintento.sincronizados_jti].sort()).toEqual(jtiDelEnvio(enviados[0]));
  });

  // --- 5. La cola se vacía y el panel no cuenta nada dos veces ----------------------------
  await test.step('la cola queda vacía y la ocupación y el efectivo no se duplican', async () => {
    await expect(pendientes(guardia)).toHaveText('0');

    await panel.reload();
    await expect(barraDeOcupacion(panel)).toHaveAttribute(
      'aria-valuenow',
      String(ocupacionInicial + PERSONAS_TOTALES)
    );
    await expect(totalEfectivo(panel)).toBeVisible();
    expect(montoANumero(await totalEfectivo(panel).innerText())).toBe(
      efectivoInicial + MANUAL.monto
    );
  });

  await contextoGuardia.close();
  await contextoAdmin.close();
});
