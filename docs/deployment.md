# Guía de Despliegue e Infraestructura 

Esta guía documenta la infraestructura en la nube, el flujo de Integración y Despliegue Continuo (CI/CD), y los pasos necesarios para levantar los entornos locales y de producción de Qamp. 

## 1. Requisitos Previos y Entorno Local

Para inicializar y probar el proyecto en un entorno de desarrollo, el sistema host debe contar con las siguientes herramientas instaladas:

* Python 3.11 y el gestor de entornos virtuales Pipenv.
* Node.js y npm para compilar y ejecutar el entorno de desarrollo Frontend y la PWA.
* Docker Desktop para la orquestación de la base de datos PostgreSQL en contenedores locales.


### 1.1. Inicialización Local del Backend

* **Instalación:** Dentro del directorio clonado, se deben instalar las dependencias con `pipenv install --dev`.
* **Variables de Entorno:** Se requiere configurar un archivo `.env` tomando `.env.example` como referencia. Es crucial mantener el puerto de base de datos en 5435 para evitar conflictos con otros servicios locales de PostgreSQL.
* **Generación de Claves:** Para habilitar el sistema de validación QR (Offline First), se debe ejecutar el script `python security/generate_keys.py` dentro del entorno virtual. Este script inyecta la clave privada ES256 (`PRIVATE_KEY`) en el `.env` del backend e imprime la clave pública necesaria para el frontend.
* **Base de Datos y Seeding:** El contenedor se inicia mediante `docker-compose up -d`. Las tablas se generan aplicando las migraciones con `alembic upgrade head`. Los datos base y usuarios de prueba se insertan ejecutando `python seed.py` (el cual borra registros previos) o `python seed_usuario_prueba.py` de forma no destructiva.

### 1.2. Inicialización Local del Frontend

* **Instalación:** En una terminal separada, se debe navegar al directorio `pwa-acceso` y ejecutar `npm install`.
* **Configuración:** Crear un archivo `.env` inyectando la clave generada en el paso anterior bajo la variable `VITE_PUBLIC_KEY`.
* **Ejecución:** La versión optimizada se levanta ejecutando `npm run build` seguido de `npm run preview`.

## 2. Pipeline de Integración Continua (CI/CD)

El proyecto utiliza GitHub Actions (`.github/workflows/test.yml`) para automatizar la ejecución de pruebas antes de cualquier integración en las ramas `main` o `dev`.

* **Job del Backend:** Se ejecuta en una imagen `ubuntu-latest` instanciando un contenedor efímero de `postgres:15` en el puerto 5435 con credenciales de prueba. Configura el entorno Python 3.13.7, instala dependencias vía Pipenv, ejecuta el generador de claves efímeras y finalmente corre la suite de `pytest` exigiendo una cobertura mínima del 80% (`--cov-fail-under=80`). Define variables de entorno ficticias para todos los pasos (`AUTH_SECRET_KEY`, `ARREPENTIMIENTO_SECRET_KEY`, y valores de prueba de Mercado Pago y Resend): ambos servicios están mockeados en los tests, así que el job nunca hace pagos ni envía correos reales.

* **Job del Frontend:** Se ejecuta en paralelo utilizando la versión Node.js 20.19.0. Instala dependencias con `npm ci` aprovechando la caché, valida la compilación TypeScript mediante `npm run build` y ejecuta la suite de pruebas locales con `vitest` y `fake-indexeddb`.


## 3. Entorno publicado

El sistema se publica en tres plataformas. Ninguna credencial se guarda en el repositorio: todas se cargan en el panel de cada plataforma.

| Parte | Plataforma | Plan |
|---|---|---|
| Backend (FastAPI) | Render, *Web Service* | Free |
| Base de datos (PostgreSQL) | Neon | Free |
| Frontend (web de reservas, panel y PWA) | Vercel | Hobby |

Se usa Neon y no la base gratuita de Render porque esta vence a los 30 días de creada, y el proyecto tiene que seguir funcionando hasta la presentación.

### 3.1. Base de datos (Neon)

* Un proyecto de Neon con una base de datos. La cadena de conexión (*Connection string*) se copia desde el botón **Connect** del proyecto y se usa como `DATABASE_URL` del backend.
* Se usa la conexión directa (sin `-pooler` en el host). La cadena incluye `sslmode=require`.
* La base gratuita se suspende después de 5 minutos sin consultas y se reactiva sola con la siguiente consulta.

### 3.2. Backend (Render)

* **Repositorio y rama:** `ISI-ProyectoFinal-2026/Grupo8`, rama `main`. Render vuelve a desplegar con cada cambio en `main`.
* **Root Directory:** `backend`.
* **Runtime:** Python 3.
* **Build Command:** `pip install pipenv && pipenv requirements > requirements.txt && pip install -r requirements.txt`. Instala exactamente las versiones de `Pipfile.lock`.
* **Start Command:** `alembic upgrade head && uvicorn main:app --host 0.0.0.0 --port $PORT`. Las migraciones se aplican solas en cada despliegue; si una falla, el servicio no arranca y el error queda en los logs.
* **Health Check Path:** `/health`.
* **Variables de entorno** (*Environment*):

| Variable | Valor |
|---|---|
| `PYTHON_VERSION` | `3.13` (la que pide el `Pipfile`) |
| `PYTHONUNBUFFERED` | `1`, para que los registros aparezcan en los logs al momento |
| `ENVIRONMENT` | `production`. Deshabilita los endpoints de prueba y la documentación de la API (`/docs`, `/redoc` y `/openapi.json` responden 404), hace que `reset_db.py` y los seeds se nieguen a correr y activa la validación de la configuración al arrancar (ver más abajo). Solo acepta `development`, `production` o `test` |
| `LOG_LEVEL` | Opcional, `INFO` por defecto. `DEBUG` para investigar un problema, `WARNING` para ver solo avisos y errores |
| `DATABASE_URL` | Cadena de conexión de Neon |
| `AUTH_SECRET_KEY` | Texto aleatorio de al menos 32 caracteres, distinto del de desarrollo y de `ARREPENTIMIENTO_SECRET_KEY` |
| `JWT_PRIVATE_KEY` / `VITE_PUBLIC_KEY` | Par de claves ES256 en una sola línea con `\n`, sin comillas |
| `MERCADOPAGO_ACCESS_TOKEN` / `MERCADOPAGO_PUBLIC_KEY` | Credenciales de prueba de la aplicación (`APP_USR-...`) |
| `MERCADOPAGO_WEBHOOK_SECRET` | Clave secreta de Tus integraciones > Webhooks. En producción no puede estar vacía |
| `RESEND_API_KEY` | Clave de Resend |
| `CONTACTO_EMAIL_DESTINO` | Correo del camping que recibe los mensajes de la pantalla Contacto. Vacío = el formulario responde 503 |
| `CONTACTO_EMAIL_REMITENTE` | Remitente de esos correos, por ejemplo `Camping <contacto@tudominio.com>`, de un dominio verificado en Resend. Con `onboarding@resend.dev` (por defecto) Resend solo entrega al correo dueño de la cuenta |
| `CONTACTO_IP_DESDE_PROXY` | `true` en Render: el límite de envíos toma la IP del visitante de `X-Forwarded-For` |
| `FRONTEND_URL` | Dirección de Vercel, por ejemplo `https://qamp.vercel.app`. En producción no puede apuntar a localhost |
| `BACKEND_PUBLIC_URL` | Dirección de Render, por ejemplo `https://qamp-api.onrender.com`. En producción no puede apuntar a localhost |
| `CORS_ORIGINS` | Webs que pueden llamar a la API desde el navegador, separadas por coma, sin `/` final y sin `*`, por ejemplo `https://qamp.vercel.app`. En producción no puede estar vacía. Las direcciones de vista previa de Vercel (una por rama) no están permitidas salvo que se agreguen |
| `ARREPENTIMIENTO_SECRET_KEY` | Obligatoria. Texto aleatorio de al menos 32 caracteres, distinto de `AUTH_SECRET_KEY` y de la clave de `.env.example`: firma los enlaces del botón de arrepentimiento. Sin ella el backend no arranca |
| `ARREPENTIMIENTO_TOKEN_MINUTOS` | Opcional, `60` por defecto: validez de cada enlace |
| `ARREPENTIMIENTO_DIAS` | Opcional, `10` por defecto: días corridos del plazo de arrepentimiento (art. 34 de la Ley 24.240) |
| `AUTH_TOKEN_EXPIRE_MINUTES` | Opcional, `60` por defecto: duración de la sesión de clientes, socios y administradores |
| `GUARD_TOKEN_EXPIRE_HOURS` | Opcional, `168` por defecto: duración de la sesión del guardia, que puede trabajar días sin conexión |
| `RESERVA_PENDIENTE_TTL_MINUTES` | Opcional, `10` por defecto: minutos que una reserva pendiente ocupa cupo mientras espera el pago |
| `CAMPING_TOTAL_CAPACITY`, `CAMPING_PORCENTAJE_BUFFER_OFFLINE`, `MAX_PERSONAS_POR_RESERVA` | Opcionales (`50`, `20` y `10` por defecto). Solo crean la configuración del camping la primera vez; después se cambian desde el panel (Configuración) y estas variables ya no tienen efecto |
| `CAMPING_DIAS_CANCELACION`, `CAMPING_PORCENTAJE_DEVOLUCION` | Opcionales (`1` y `100` por defecto): reglas de cancelación iniciales. Igual que las anteriores, solo se usan al crear la configuración; después se cambian desde el panel |

Para generar una clave: `python -c "import secrets; print(secrets.token_hex(32))"` (64 caracteres).

**Validación al arrancar (Issue 35.2).** Con `ENVIRONMENT=production`, `core/config.py` impide que el backend arranque si:

* `AUTH_SECRET_KEY` o `ARREPENTIMIENTO_SECRET_KEY` tienen menos de 32 caracteres, son iguales a las de `.env.example` o son iguales entre sí.
* `MERCADOPAGO_WEBHOOK_SECRET` está vacía.
* `CORS_ORIGINS` está vacía (Issue 35.4). Con `*` el backend no arranca en ningún entorno.
* `FRONTEND_URL` o `BACKEND_PUBLIC_URL` apuntan a localhost (`localhost`, `127.x.x.x`, `::1` o `0.0.0.0`).

El error lista todas las variables incorrectas, sin mostrar sus valores, y aparece en los logs de Render. Con `development` o `test` no se valida nada de esto. Como `alembic upgrade head` corre antes que uvicorn, las migraciones se aplican igual aunque el arranque falle. Antes de mergear a `main` hay que revisar estas variables en Render (con la 35.4, también `CORS_ORIGINS`): cada merge redespliega y, con una clave débil, el servicio no levanta.

El resto de las variables de `.env.example` tienen valores por defecto en `core/config.py`.

* **Plan Free:** el servicio se suspende después de 15 minutos sin tráfico y tarda alrededor de un minuto en volver. Antes de una prueba o de la demo conviene abrir `/health` para despertarlo.

### 3.3. Frontend (Vercel)

* **Root Directory:** `frontend/pwa-acceso`. **Framework Preset:** Vite.
* **Variables de entorno:** `VITE_API_URL` (dirección de Render, sin `/` final), `VITE_PUBLIC_KEY` (la misma clave pública que tiene el backend) y las `VITE_CAMPING_*` con los datos del camping que muestra la web (ver `frontend/pwa-acceso/.env.example`). El teléfono sale de `VITE_CAMPING_TELEFONO` (con código de país, por ejemplo `+54 9 260 412-3456`) y se muestra en el pie y en Contacto como enlace `tel:`; si falta, no aparece. Vite las incorpora al compilar, así que después de cambiarlas hay que volver a desplegar.
* `vercel.json` reescribe todas las rutas a `index.html`. Sin ese archivo, entrar directo a una ruta como `/pago/exito` (que es a donde vuelve Mercado Pago) da 404.
* `vercel.json` también agrega las cabeceras de seguridad HTTP a todas las rutas (Issue 35.4, ver la sección 7).

### 3.4. Datos iniciales

`seed.py` borra los usuarios y las reservas y carga los de prueba. Solo se ejecuta en el entorno de prueba, desde una PC del equipo, apuntando a la base publicada:

* `PIPENV_DONT_LOAD_ENV=1` evita que `pipenv run` pise `DATABASE_URL` con la del `.env` local.
* Antes de ejecutarlo se verifica a qué base apunta con `python -c "from core.database import engine; print(engine.url.host)"`.

En producción no se ejecuta el seed de pruebas: `reset_db.py`, `seed.py`, `seed_qr.py` y `seed_usuario_prueba.py` se niegan a correr con `ENVIRONMENT=production`. La guarda mira esa variable, no la base a la que apunta `DATABASE_URL`: al cargar la base publicada desde una PC del equipo, `ENVIRONMENT` tiene que ser `development` en esa terminal.

## 4. Integraciones de terceros

### 4.1. Mercado Pago

* **Credenciales:** las de prueba de la aplicación (empiezan con `APP_USR-`). El pago se hace con la cuenta de prueba comprador y las tarjetas de prueba.
* **Webhook:** la preferencia envía `notification_url` a partir de `BACKEND_PUBLIC_URL`. Además, en Tus integraciones > Webhooks > Configurar notificaciones se carga `https://<backend>/api/payments/webhook` con el evento **Pagos**. De ahí sale la clave secreta (`MERCADOPAGO_WEBHOOK_SECRET`) y desde ahí se puede simular un aviso. La URL de la preferencia tiene prioridad sobre la del panel.
* **Desarrollo local:** Mercado Pago no envía avisos a `localhost`. Para recibirlos se expone el puerto 8000 con un túnel (`ngrok http 8000`) y se carga esa URL en `BACKEND_PUBLIC_URL`; sin túnel, el pago se confirma con "Verificar pago".
* **`auto_return`:** con el pago aprobado, Mercado Pago devuelve solo al cliente a `/pago/exito`. Solo se envía cuando `FRONTEND_URL` es una dirección publicada, porque Mercado Pago no acepta `auto_return` con direcciones locales.

### 4.2. Resend

* Mientras no haya un dominio verificado, el remitente es `onboarding@resend.dev` y Resend solo entrega correos al email del dueño de la cuenta (a cualquier otro responde 403). En las pruebas, el email del titular de la reserva tiene que ser ese.
* Para enviar a cualquier destinatario hace falta un dominio propio verificado en Resend (registros SPF y DKIM en el DNS del dominio).
* **Formulario de Contacto (Issue 31.5):** envía los mensajes con Resend desde `CONTACTO_EMAIL_REMITENTE` hacia `CONTACTO_EMAIL_DESTINO`. Con el remitente por defecto (`onboarding@resend.dev`) Resend solo entrega al correo del dueño de la cuenta, así que, mientras no haya un dominio verificado, el destino tiene que ser ese correo. Si `CONTACTO_EMAIL_DESTINO` está vacío, el formulario responde 503 ("El formulario de contacto no está disponible por el momento") y no envía nada; si Resend rechaza el envío, responde 502.

## 5. Prueba del pago con el sandbox (sub-issue 21.1)

Esta prueba se planificó primero como la sub-issue 17.6 ("Prueba con el sandbox en un entorno publicado") y se resolvió acá, en la 21.1. La verificación de `auto_return` (vuelta automática a la web tras el pago) quedó pendiente en la 17.4 hasta tener un frontend publicado: se comprobó en esta prueba.

Fecha: 14/11/2026 · Backend: https://qamp.onrender.com · Frontend: https://grupo8.vercel.app

### 5.1. Checklist

- [x] `/health` del backend publicado responde `status: ok`.
- [x] Los logs de Render muestran las migraciones aplicadas hasta el head, y en Neon `alembic_version` coincide con `alembic heads`.
- [x] Ninguna credencial en el repositorio: `.env` no está versionado y `git grep -l "APP_USR\|BEGIN PRIVATE KEY" -- . ":!docs"` no devuelve nada.
- [x] Datos iniciales cargados en Neon con `seed.py`.
- [x] El frontend publicado carga y entrar directo a `/pago/exito` no da 404.
- [x] Reserva creada desde el frontend publicado, con el email del dueño de la cuenta de Resend.
- [x] Mercado Pago abre el checkout de prueba.
- [x] Pago aprobado con la cuenta de prueba comprador y una tarjeta de prueba (titular `APRO`).
- [x] `auto_return`: Mercado Pago vuelve solo a `/pago/exito`.
- [x] Webhook recibido: los logs de Render muestran `AVISO DE MERCADO PAGO RECIBIDO`, `El pago … es real y su estado es: approved` y la reserva actualizada a PAGADO, con respuesta `200`.
- [x] La reserva figura pagada en la base (`estado_pago = PAGADO`) y tiene su fila en `pagos` con estado `approved`.
- [x] Llegó el correo con el QR adjunto (en los logs: `Correo de confirmación despachado con éxito`).
- [x] Pago rechazado (titular `OTHE`): queda en `pagos` con estado `rejected`, la reserva sigue pendiente y no se envía correo.

### 5.2. Problemas encontrados

| Problema | Solución |
|---|---|
| Sin `vercel.json`, volver de Mercado Pago a `/pago/exito` daba 404 en Vercel. | Se agregó `frontend/pwa-acceso/vercel.json` con la reescritura a `index.html`. |
| `alembic/env.py` armaba la conexión con `POSTGRES_*` y `127.0.0.1`, así que no podía migrar la base publicada. El primer despliegue en Render falló con `connection to server at "127.0.0.1" … refused`. | `env.py` usa `DATABASE_URL` si está definida. Render publica desde `main`, así que el cambio tuvo que estar integrado antes del despliegue. |
| `auto_return` estaba desactivado porque Mercado Pago lo rechaza con direcciones locales. | Se envía solo cuando `FRONTEND_URL` es una dirección publicada. |
| `pipenv run` carga el `.env` local por encima de las variables de la terminal, y el seed podía terminar borrando la base local. | `PIPENV_DONT_LOAD_ENV=1` y verificación del host antes del seed. |
| En local, correr los tests con la base atrasada hizo que `create_all` creara `tipos_reserva`, y después la migración falló con `DuplicateTable`. | Se borró esa tabla y se aplicaron las migraciones. Después de cada `git pull`, correr `alembic upgrade head` antes que los tests. |
| La base gratuita de Render vence a los 30 días. | Base en Neon. |
| El backend gratuito se suspende tras 15 minutos sin tráfico; el primer aviso de Mercado Pago puede llegar con el servicio dormido. | Abrir `/health` antes de pagar. Mercado Pago reintenta los avisos y queda "Verificar pago". |
| Además del aviso con `data.id` y `type=payment` (aceptado con `200`), Mercado Pago envía avisos en el formato `id` + `topic` (`payment` y `merchant_order`), que el backend rechaza con `401 SignatureMismatch`. Mercado Pago los reintenta. | No afecta al pago: la reserva se confirma con el primer aviso. Queda pendiente decidir si esos avisos se responden con `200` sin procesarlos, para que Mercado Pago deje de reintentarlos. |
| En el checkout de prueba no se pudieron agregar tarjetas nuevas a la cuenta de prueba comprador. | Se usaron las tarjetas que ya tenía la cuenta, con titular `APRO` y `OTHE`. |

## 6. Despliegue final (sub-issue 21.2)

Fecha: 18/11/2026 · Backend: https://qamp.onrender.com · Frontend: https://grupo8.vercel.app · Versión: `main` congelado (#325)

Se reutilizó el entorno de la 21.1 (Render, Neon y Vercel) como producción, con las credenciales de prueba de Mercado Pago.

### 6.1. Pasos

1. **Render:** se agregó `ARREPENTIMIENTO_SECRET_KEY` (generada en el panel de Render) y se verificó que el último despliegue corresponda al último commit de `main`.
2. **Migraciones:** el comando de arranque las aplica; `alembic_version` en Neon coincide con `alembic heads`.
3. **Vercel:** se agregaron `VITE_CAMPING_NOMBRE`, `VITE_CAMPING_EMAIL` y `VITE_CAMPING_HORARIOS`, y se volvió a desplegar para que Vite tome las variables.
4. **Datos:** se vació la base con `TRUNCATE usuarios, reservas CASCADE;` (borra también pagos, ingresos y personas de las reservas, pero no la configuración ni los tipos de reserva) y se cargó `seed.py` como en la sección 3.4. El `TRUNCATE` hace falta porque `seed.py` solo borra usuarios y reservas, y fallaría si quedan pagos o ingresos que apuntan a ellas.

### 6.2. Checklist

- [x] Variables de entorno cargadas en Render y Vercel, ninguna en el repositorio.
- [x] Migraciones aplicadas en la base de producción sin errores.
- [x] `/health` responde `status: ok`.
- [x] Inicio de sesión de cada rol en su app: socio en `/login`, administrador en `/admin/login` y guardia en `/acceso/login`.
- [x] Reserva pagada con el sandbox (titular `APRO`): webhook recibido y correo con el QR.
- [x] Escaneo del QR desde la app del guardia.
- [x] Monitor del panel: la ocupación sube con el ingreso.

### 6.4. Variables agregadas después del despliegue final (Issue 31)

La Issue 31 sumó variables al entorno publicado. Son configuración y no se guardan en el repositorio.

| Dónde | Variable | Valor y uso |
|---|---|---|
| Render | `CONTACTO_EMAIL_DESTINO` | Correo del camping que recibe los mensajes del formulario de Contacto. |
| Render | `CONTACTO_EMAIL_REMITENTE` | Remitente de esos correos (de un dominio verificado en Resend, o el de prueba de Resend). |
| Render | `CONTACTO_IP_DESDE_PROXY` | `true`: Render es un proxy y el límite de envíos debe tomar la IP del visitante de `X-Forwarded-For`. |
| Vercel | `VITE_CAMPING_TELEFONO` | Teléfono del camping, que se muestra en el pie y en Contacto. Vite lo incorpora al compilar: hay que volver a desplegar después de cargarla. |

* **Confirmación de la carga en Render:** la descripción del PR #360 indica que las variables `CONTACTO_*` quedaron cargadas; el valor de cada una no se documenta.
* **Teléfono en Vercel:** la sub-issue 31.6 no cambió código: el pie ya mostraba el teléfono si la variable estaba configurada y lo que faltaba era cargarla en Vercel. Carga y nuevo despliegue confirmados: 18/11/2026.

### 6.3. Observaciones

| Observación | Qué hacer |
|---|---|
| Las tres apps comparten la sesión en el mismo navegador: con la sesión de socio abierta, `/admin/login` muestra "Acceso denegado". | Cerrar sesión antes de entrar con otro rol, o usar una ventana distinta por rol (por ejemplo, incógnito para la web de reservas). |
| El panel no mostraba el ingreso escaneado mientras la app del guardia ya contaba la ocupación. | Es el funcionamiento sin conexión: el escaneo se guarda en el dispositivo y llega al panel al sincronizar. Desde Estado de sincronización se puede sincronizar a mano. |
| El backend gratuito se suspende tras 15 minutos sin tráfico. | Abrir `/health` unos minutos antes de una demostración. |

## 7. Seguridad HTTP: CORS, errores y cabeceras (Issue 35.4)

### 7.1. CORS

El backend solo acepta pedidos del navegador desde los orígenes de `CORS_ORIGINS`. Un origen que no está en la lista no recibe `Access-Control-Allow-Origin` y el navegador bloquea la respuesta.

* La variable es una lista separada por comas. Se le sacan los espacios y la barra final a cada origen, y se ignoran los vacíos.
* Con `*` el backend no arranca. Con `ENVIRONMENT=production` tampoco arranca si la lista está vacía.
* Local: `CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173` (ya viene en `backend/.env.example`).
* Pruebas E2E: `e2e/entorno.ts` le pasa `CORS_ORIGINS` con la dirección del frontend de pruebas.
* Producción: la dirección de Vercel, por ejemplo `https://qamp.vercel.app`.

### 7.2. Documentación de la API

Con `ENVIRONMENT=production`, `/docs`, `/redoc` y `/openapi.json` responden 404. En desarrollo y pruebas siguen disponibles.

### 7.3. Cabeceras de seguridad (Vercel)

`frontend/pwa-acceso/vercel.json` las agrega a todas las rutas:

| Cabecera | Valor | Qué protege |
|---|---|---|
| `X-Content-Type-Options` | `nosniff` | Evita que el navegador interprete un archivo como otro tipo |
| `X-Frame-Options` | `DENY` | Evita que otra web muestre la app dentro de un iframe (clickjacking) |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Fuera del sitio solo se envía el origen, no la ruta completa |
| `Strict-Transport-Security` | `max-age=31536000` | El navegador usa siempre HTTPS. No lleva `includeSubDomains` ni `preload` para no afectar otros subdominios |
| `Content-Security-Policy-Report-Only` | Ver abajo | Informa en la consola qué recursos no cumplirían la política, sin bloquear nada |

La política de contenido arranca en modo solo informe para no romper el escáner QR, el Service Worker ni el pago con Mercado Pago: permite `blob:` y `mediastream:` para la cámara, `blob:` para los workers, `data:` y `blob:` para imágenes, y los dominios de Mercado Pago para marcos. `connect-src` admite cualquier `https:` porque la dirección del backend no puede escribirse fija en `vercel.json`. Para pasar a bloquear hay que usar la app completa con la consola abierta y, si no aparecen avisos de "Content Security Policy", cambiar el nombre de la cabecera a `Content-Security-Policy` y acotar `connect-src` a la dirección del backend.

### 7.4. Errores de pagos

Un error interno en `POST /api/payments/create` o en `GET /api/payments/reconcile/{reserva_id}` responde 500 con un mensaje genérico. El detalle completo queda en el log del servidor (`logger.exception`).

### 7.5. Título del checkout

`POST /api/payments/create` recibe solo `reserva_id`. El título de la preferencia de Mercado Pago lo arma el servidor con el tipo y la cantidad de personas de la reserva guardada; un `title` enviado por el cliente se ignora.

### 7.6. Verificación

```
curl -s -D - -o NUL https://TU-BACKEND.onrender.com/health -H "Origin: https://sitio-malicioso.com"
curl -sI https://TU-APP.vercel.app
curl -s -o NUL -w "%{http_code}" https://TU-BACKEND.onrender.com/docs
```

* La primera respuesta no debe incluir `access-control-allow-origin`.
* La segunda debe mostrar las cinco cabeceras de la sección 7.3.
* La tercera debe devolver `404`.
* Repetir la primera con el origen de Vercel debe devolver `access-control-allow-origin` con esa dirección.
