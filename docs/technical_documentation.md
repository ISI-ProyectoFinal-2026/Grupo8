# Documentación Técnica 

Este documento centraliza las decisiones de arquitectura, el diseño de la base de datos, los motores de validación criptográfica y la topología de la infraestructura de Qamp. El sistema opera bajo un enfoque B2B2C, separando la lógica de software de la oferta física del camping.

## 1. Arquitectura de Despliegue e Integración Continua (CI/CD)

El sistema está orquestado mediante un pipeline de CI/CD configurado en GitHub Actions (`.github/workflows/test.yml`) que exige una cobertura mínima de código del 80%.

### 1.1. Frontend (Vercel)

* **Alojamiento y Compilación:** La Progressive Web App (PWA) se aloja en Vercel, apuntando el directorio raíz a `frontend/pwa-acceso` para aislar el entorno de Vite dentro del monorepo.


* **Punto de Entrada:** Se validó la trazabilidad desde `src/main.tsx` y la compilación es automatizada mediante Node.js (v20.19.0) y Vite.


* **Gestión de Claves:** La clave pública asimétrica (`VITE_PUBLIC_KEY`) requerida para verificar los QR se inyecta de forma segura a través del dashboard de Vercel.


* **Gatillos de Despliegue:** Se configuraron webhooks para ejecutar redespliegues automáticos ante integraciones exitosas en la rama `main`.


* **Rutas de la SPA (Issue 21.1):** `frontend/pwa-acceso/vercel.json` reescribe todas las rutas a `index.html`. Sin esa regla, entrar directo a una ruta interna (por ejemplo `/pago/exito`, a donde vuelve Mercado Pago) devuelve 404 en Vercel. La dirección del backend se inyecta con `VITE_API_URL`.



### 1.2. Backend (Render)

* **Entorno y Configuración:** El servidor API REST (FastAPI) está alojado en Render (plan Free) apuntando al directorio `backend`, con Python 3.13 (`PYTHON_VERSION`). El build convierte el `Pipfile.lock` en `requirements.txt` con `pipenv requirements` y lo instala con pip, así se usan exactamente las versiones bloqueadas.


* **Inicialización (Issue 21.1):** El comando de arranque es `alembic upgrade head && uvicorn main:app --host 0.0.0.0 --port $PORT`: las migraciones se aplican solas antes de cada arranque y, si una falla, el servicio no se publica. Expone además un endpoint de salud (`/health`). En el plan Free el servicio se suspende tras 15 minutos sin tráfico y tarda cerca de un minuto en volver.


* **Secretos (Fail-Fast):** El archivo `core/config.py` usa `pydantic-settings` para abortar el arranque de FastAPI inmediatamente si faltan variables esenciales (como `DATABASE_URL` o `JWT_PRIVATE_KEY`). Todos los secretos están encriptados en el hardware virtual de Render, ignorando el `.env` en el control de versiones.



### 1.3. Base de Datos (Neon)

* **Elección (Issue 21.1):** La base PostgreSQL publicada está en Neon (plan Free) y no en Render, porque la base gratuita de Render vence a los 30 días de creada y el sistema tiene que seguir disponible hasta la presentación final. La base gratuita de Neon no vence; se suspende tras unos minutos sin consultas y se reactiva sola.


* **Conexión:** El backend recibe la cadena de conexión directa de Neon (sin `-pooler`, con `sslmode=require`) en `DATABASE_URL`, cargada como variable de entorno en Render.


El detalle de la configuración de cada plataforma, las variables y el resultado de la prueba del pago con el sandbox está en la [Guía de Despliegue](./deployment.md).

## 2. Capa de Datos, Modelos y ORM

La base de datos relacional PostgreSQL administra las transacciones del sistema con un diseño centrado en la integridad y la trazabilidad.

### 2.1. Conexión y Motor

* **Infraestructura Base:** El módulo `core/database.py` utiliza SQLAlchemy con `create_engine` conectado al puerto local 5435 (para evitar bloqueos con servicios de Windows), utilizando el driver sincrónico `psycopg2-binary`.


* **Gestión de Sesiones:** Se emplea `sessionmaker` con las propiedades `autocommit=False` y `autoflush=False` para un control fino sobre el ciclo de transacciones.



### 2.2. Entidades Principales

* **Modelo Usuario (`models/user.py`):** Utiliza UUID como identificador único principal. Incluye atributos clave como correo electrónico, hash de contraseña, DNI, indicador de membresía (`is_socio`), fecha de vencimiento de la cuota (`membresia_vence`, Issue 13.3), baja lógica (`activo`), marcas de auditoría (`created_at`, `updated_at`) y un rol de sistema basado en `RoleEnum` (Admin, Seguridad, Cliente).


* **Modelo Reserva (`models/reserva.py`):** Almacena el ID (`UUID`), una clave foránea (`user_id`), fecha y hora, cantidad de personas y el `jwt_jti` (identificador único para el código QR). Controla su avance mediante `EstadoPagoEnum` (Pendiente, Pagado, Cancelado). Desde la Issue 19.3 guarda también el tipo elegido (`tipo_reserva_id`) y su precio en ese momento (`precio_tipo`); las reservas anteriores los tienen en nulo. Desde la Issue 14.5, `user_id` admite nulo: una reserva hecha sin cuenta no tiene usuario asociado. Las reservas por unidad (cabaña) hechas por un socio guardan además `dni_titular` y `descuento_pct`, el descuento aplicado en ese momento (Issue 31.2); en el resto son nulos.


* **Modelo Personas de la Reserva (`ReservaPersona`, `models/reserva.py`, Issue 14.1):** tabla `reserva_personas` (una fila por persona, con `orden`: la 0 es el titular) con `nombre`, `edad`, `condicion` (`visitante` o `socio`), `dni` y una foto del cobro (`precio_base`, `descuento_pct`, `precio_final`). La reserva y todas sus personas se guardan en la misma transacción: si falla una, no se crea nada. El DNI es obligatorio para los socios y no se repite dentro de la reserva, y las filas se borran en cascada con la reserva. `cantidad_personas` es el largo de la lista y el titular, la primera persona. Las reservas anteriores a la tabla no tienen personas y las reservas por unidad tampoco las guardan.


* **Modelo Descuento (`models/descuento.py`, Issue 14.2):** tabla `descuentos` con `codigo` (único y fijo), `nombre`, `aplica_a` (`socio` o `edad`), `porcentaje` (0 a 100), `edad_min` y `edad_max` (solo en los de edad) y `activo`. La migración carga solo el descuento `socio`, con el valor que tenía `PORCENTAJE_DESCUENTO_SOCIO`; esa variable ya no se usa como fuente del descuento. El administrador los gestiona con `/admin/descuentos` (no se borran: se desactivan) y la PWA del guardia lee los activos con `GET /api/v1/descuentos`. Cambiar un descuento no altera las reservas ya creadas, porque cada una guarda su propio porcentaje.


* **Configuración del camping (`models/configuracion.py`):** una fila por camping con `capacidad_total`, `porcentaje_buffer_offline` y `max_personas_por_reserva` (Issue 19.1), además de las reglas de cancelación (Issue 22.1): `dias_cancelacion` (1 por defecto) y `porcentaje_devolucion` (100 por defecto). El administrador la edita desde el panel; los valores del `.env` solo se usan para crearla la primera vez.


* **Modelo Tipo de Reserva (`models/tipo_reserva.py`, Issue 19.2):** `nombre` (único sin distinguir mayúsculas), `precio`, `forma_cobro` (`POR_PERSONA` o `POR_UNIDAD`), `max_personas`, `cantidad_unidades` (vacío = sin límite; siempre vacío en los tipos por persona) y `activo`. La migración crea Entrada general, Carpa y Cabaña.


* **Modelo Pago (`models/pago.py`, Issue 17.1):** Un registro por cada pago que informa Mercado Pago, aprobado o no: `reserva_id`, `mp_payment_id` (único), estado, detalle, monto, moneda, medio de pago, fechas y `respuesta_mp` (JSONB). Si se borra la reserva, el pago se conserva con `reserva_id` en nulo. Desde la Issue 22.2 registra también la devolución: `monto_devuelto`, `fecha_devolucion` y `devolucion_estado` (`devuelto` o `pendiente_revision`, cuando Mercado Pago no pudo devolver y hay que hacerlo a mano). Las tres quedan en nulo si nunca hubo devolución.



### 2.3. Control de Versiones y Seeding

* **Migraciones:** Alembic mantiene la sincronización entre SQLAlchemy y la base de datos. La revisión automática `f30ae74360fe_initial_schema.py` tradujo los modelos ORM a instrucciones DDL, aplicables con el comando `alembic upgrade head`.


* **Conexión de Alembic (Issue 21.1):** `alembic/env.py` usa `DATABASE_URL` cuando está definida (la misma que la app), y si no, arma la conexión local con las variables `POSTGRES_*`. Así las mismas migraciones se aplican en el contenedor local y en la base publicada.


* **Inicialización de Datos (`seed.py`):** Este script resetea tablas relacionales de manera inversa (primero reservas, luego usuarios) y genera automáticamente un Administrador, personal de Seguridad y cinco usuarios de prueba junto con 15 registros de reservas mixtas (pasadas y futuras) para visualizar métricas.



## 3. Core de Negocio y Seguridad de Endpoints

El núcleo (FastAPI) está organizado de forma modular (`api/`, `core/`, `models/`, `schemas/`, `services/`, `security/`).

### 3.1. Motores Internos

* **Capacidad (`services/capacity_service.py`):** Audita el aforo del camping devolviendo un error HTTP 400 si las peticiones superan el límite máximo establecido.
  * `lugares_ocupados` calcula cuántos lugares están ocupados en las fechas pedidas. Ocupan cupo las reservas confirmadas, finalizadas y en alerta de clonación, y las `PENDIENTE` que están dentro del plazo `RESERVA_PENDIENTE_TTL_MINUTES` (10 minutos por defecto, configurable en el `.env`). No ocupan cupo las `CANCELADA` ni las `PENDIENTE` más antiguas que ese plazo. `cancelar_reservas_vencidas` pasa esas pendientes a `CANCELADA` al crear y al consultar reservas. Una pendiente que cumple justo el plazo todavía cuenta.
  * `check_availability` compara lo ocupado más el margen offline contra la capacidad total. `crear_reserva` solo invoca estos dos métodos.


* **Tarifas (`services/pricing_service.py`):** es el único lugar donde se calcula el precio: lo usan `POST /reservas/cotizar` y `POST /reservas`, y `POST /api/payments/create` cobra el `monto_total` que esa cuenta dejó guardado. Así el total que ve el cliente, el guardado y el que cobra Mercado Pago son siempre el mismo (Issue 14.3), y el frontend no tiene precios ni descuentos propios.
  * **Por persona (Issues 14.3 y 31.1):** cada persona paga el precio del tipo (`PRECIO_BASE_POR_PERSONA` si la reserva no tiene tipo) × las jornadas. Las jornadas son las noches de la estadía, o una sola si se viene por el día (0 noches) o no hay fechas (`PricingService.jornadas`). El descuento se aplica sobre el subtotal de cada persona ya multiplicado por las jornadas y el redondeo se hace sobre ese importe, no noche por noche.
  * **Descuentos (Issues 14.2 y 14.3):** se leen de la tabla `descuentos`, solo los activos. A cada persona le corresponde el mayor descuento entre el de socio (si su condición es `socio`) y los de edad cuyo rango la incluye; no se acumulan y, ante un empate, gana el de código menor. El importe de cada persona se redondea a dos decimales (mitad hacia arriba) antes de sumar.
  * **Por unidad (Issues 19.3 y 31.2):** `cotizar_unidad` calcula el precio de la unidad × noches y, si el titular es socio, le aplica el descuento de socio activo sobre el total, con el mismo redondeo. El DNI del titular se valida con `socio_service.verificar_dni_socio`, la misma regla que `GET /socios/validar/{dni}`: el backend no confía en lo que manda el formulario. Los descuentos por edad no aplican a una unidad.


* **Endpoints Transaccionales (`api/reservas.py`):** Emplean Pydantic (`ReservaCreate` y `ReservaResponse`) para la serialización estricta de entrada y salida.



### 3.2. Middleware de Autenticación

* **RBAC (Control de Acceso Basado en Roles):** Se blindan rutas (como `GET /reservas/`) requiriendo tokens JWT asíncronos mediante `OAuth2PasswordBearer`.


* La dependencia `get_current_user` verifica el atributo `sub` del token y confirma la existencia del usuario en PostgreSQL, mientras que `require_role` valida los permisos administrativos.


* Este token de sesión interno se firma con el algoritmo simétrico HS256 utilizando `AUTH_SECRET_KEY`.


* **Inicio de sesión (Issue 13.1):** `POST /auth/login` (`api/auth.py` y `services/auth_service.py`) recibe DNI o correo y contraseña. Las contraseñas se guardan con bcrypt (mínimo 8 caracteres y máximo 72 bytes) y cualquier falla responde 401 con el mismo mensaje. Si el usuario no existe se compara contra un hash ficticio, para que el tiempo de respuesta no delate qué cuentas existen. No hay registro público: las cuentas las da de alta el administrador.


* **Duración de la sesión:** el token dura `AUTH_TOKEN_EXPIRE_MINUTES` (60 minutos) para clientes, socios y administradores, y `GUARD_TOKEN_EXPIRE_HOURS` (168 horas) para el guardia. No hay *refresh token*: al vencer, se vuelve a iniciar sesión.


* **Autorización por rol (Issue 13.2):** `get_current_user_optional` (sin token devuelve `None`; con un token inválido o vencido responde 401) y `require_role(*roles)`, que acepta uno o varios roles. Solo se aceptan tokens HS256: los tokens ES256 de los QR no sirven para iniciar sesión. El rol se lee de la base en cada petición, así que el claim `rol` del token nunca da permisos.


* **`bulk-sync` solo para el guardia (Issue 13.5):** `POST /api/v1/ingresos/bulk-sync` exige el rol `SEGURIDAD`. Sin token responde 401 y con otro rol, incluido `ADMIN`, 403; en ambos casos no se guarda nada del lote.


* **Usuarios dados de baja:** un JWT no se puede anular, pero el backend busca al usuario en cada petición. Si está inactivo responde 401, así que una sesión abierta deja de valer en la petición siguiente, sin lista de tokens revocados. En el login, el inactivo se rechaza después de comprobar la contraseña, con el mismo "Credenciales inválidas", para no revelar si la cuenta existe.



### 3.3. Configuración del Camping y Tipos de Reserva (Issue 19)

* **Configuración editable (Issue 19.1):** cupo, buffer offline y máximo de personas por reserva se leen de `configuracion_camping` y no de `settings`. Los usan `capacity_service.py`, la validación de reservas, el bootstrap de la PWA y el monitor de ocupación. Se editan con `GET` y `PUT /api/v1/admin/configuracion`.


* **Buffer como porcentaje:** se guarda como porcentaje del cupo y se convierte a personas redondeando hacia arriba. Cupo online = capacidad − buffer en personas − reservas activas. El máximo por reserva no puede superar ese cupo online, para que una reserva con el máximo siempre se pueda vender por la web.


* **El máximo de personas se controla en el endpoint:** los validadores de Pydantic no tienen acceso a la base, así que `POST /reservas` y `POST /reservas/cotizar` comparan la cantidad con la configuración guardada y con el máximo del tipo (`services/tipo_reserva_service.py`).


* **Tipos de reserva (Issue 19.2):** ABM solo para `ADMIN` en `/api/v1/admin/tipos-reserva` y listado público de los activos en `/api/v1/tipos-reserva`. No se borran: se desactivan. La clave foránea desde `reservas` es `RESTRICT`, así que un tipo con reservas no se puede eliminar. El máximo de personas de un tipo no puede superar el máximo general por reserva.


* **Precio del momento (Issue 19.3):** la reserva guarda `precio_tipo`. Si después el administrador cambia el precio del tipo, las reservas ya hechas no cambian.


* **Unidades por noche:** `unidades_ocupadas()` en `capacity_service.py` cuenta noche por noche (una reserva del 10 al 12 ocupa las noches del 10 y del 11, y el día de egreso libera la unidad). Cuentan las mismas reservas que para la capacidad: confirmadas, finalizadas, en alerta y pendientes dentro del plazo de pago. Si en alguna noche están todas ocupadas, la reserva se rechaza con 409. Las personas de una cabaña también cuentan para la capacidad total del camping.


* **Última unidad con pedidos simultáneos:** al reservar un tipo por unidad, la fila del tipo se bloquea (`SELECT ... FOR UPDATE`) hasta el commit. Así, dos pedidos a la vez por la última cabaña no se venden los dos: el segundo espera y después la ve ocupada.


* **`tipo_reserva_id` sigue siendo opcional en el backend:** la web lo envía siempre, pero sin tipo la reserva funciona como antes de la Issue 19, con `PRECIO_BASE_POR_PERSONA`. Así no hubo que cambiar los tests que reservan sin tipo.


## 4. Sistema Offline-First y Motor Criptográfico (PWA)

La aplicación del guardia resuelve los cuellos de botella mediante una descentralización basada en la Web Crypto API y JWT, obteniendo validaciones en 2 a 5 milisegundos.

### 4.1. Generación de Credenciales (Servidor)

* Al pagarse una reserva, el módulo `SecurityService` instancia el esquema `JWTPayloadSchema` validando tipos de datos estrictos (identificador único `jti`, ID de reserva, clasificación, aforo y expiración `exp`).


* **Fechas de la estadía (Issue 28.1):** el payload lleva `dat` (día de ingreso) y `egr` (día de egreso), los dos en formato AAAA-MM-DD y obligatorios (un QR de un solo día tiene el mismo valor en ambos). Quedan dentro de la firma, así que el guardia no puede cambiarlas. `exp` sigue siendo la medianoche de Buenos Aires posterior al egreso.


* La librería `PyJWT` firma este paquete usando la curva elíptica P-256 y hash SHA-256 (ES256) empleando la `JWT_PRIVATE_KEY`. Las firmas de curva elíptica reducen enormemente la densidad visual del código QR resultante respecto al formato RSA.


* El script `generate_keys.py` es el encargado de generar este par de claves una única vez y es idempotente (no sobrescribe claves existentes).



### 4.2. Validación Offline y Decisión Tecnológica (Frontend)

* **Problema de Entorno:** Librerías convencionales como `jsonwebtoken` están diseñadas para Node.js y fallaban al compilar en el navegador.


* **Solución:** Se implementó la librería `jose`, la cual interactúa directamente con el motor nativo del navegador (*Web Crypto API*) utilizando la `VITE_PUBLIC_KEY` embebida.


* El validador `verifyQRToken` revisa la firma y los reclamos temporales. Falla automáticamente si el reloj interno supera la expiración (`exp`), o ante la menor alteración de caracteres, devolviendo `null` sin revelar estados ambiguos.


* **Vigencia del QR por día (Issue 28.1):** además de la firma, un QR solo sirve dentro de su estadía. `validarAccesoQR` (`services/accessValidationService.ts`) comprueba, en este orden, la firma, la vigencia, la lista negra y el ingreso duplicado. `evaluarVigenciaQR` (`utils/vigenciaQR.ts`) compara el día de hoy con `dat` y `egr`, con los dos extremos incluidos. Si no corresponde devuelve `FUERA_DE_FECHA` y el guardia ve "Este QR no es válido para hoy"; un QR auténtico pero vencido también es `FUERA_DE_FECHA`, no `INVALID_TOKEN`. El mismo resultado vale para el registro manual con reserva, que usa la misma función.
* **"Hoy" es el día de Buenos Aires:** `diaEnArgentina` usa `Intl.DateTimeFormat` con la zona `America/Argentina/Buenos_Aires`. No se usa `toISOString()` (es UTC y desde las 21:00 ya marca el día siguiente) ni la zona del celular (puede estar mal configurada). Sirve sin conexión y da el mismo día en cualquier dispositivo.
* **QR sin `egr` o con fechas inválidas:** los QR emitidos antes de la 28.1 no traen `egr`; para ellos se usa `exp`, que ya está firmado (queda marcado con un `TODO` para borrar esa rama cuando venzan todos). Si falta `dat` o una fecha no tiene forma de fecha, el QR se rechaza como `INVALID_TOKEN`: no se adivina un rango.
* **El servidor lo vuelve a controlar:** `bulk-sync` (`_validar_vigencia_qr` en `api/ingresos.py`) rechaza el ingreso con QR, y el manual con reserva, cuyo día de `fecha_escaneo` (de Buenos Aires) queda fuera de `fecha_ingreso` a `fecha_egreso` de la reserva guardada en la base, con los dos extremos incluidos. Usa la hora real del escaneo y no la de llegada del lote, porque el lote puede llegar horas o días después; y usa las fechas de la base, no las del token, porque la PWA no es de confianza. El motivo va a `errores` ("QR fuera de fecha: …") y el hecho queda en el log. Las pruebas están en `tests/test_ingresos_vigencia.py`.



## 5. Base de Datos Local y Tolerancia a Fallos de Red

La PWA emplea IndexedDB envuelta en promesas con la librería Dexie.js (archivo `dbService.ts`), estructurada en *stores*: `configuracion`, `ingresos_pendientes`, `historial` y `blacklist`. `ingresos_pendientes` es la cola que se envía al servidor; `historial` es solo lo que ve el guardia (ver 5.4).

### 5.1. Bootstrap y Lista Negra

* Al abrir la pantalla del guardia y al volver la conexión, el frontend consume `GET /api/v1/sincronizacion/bootstrap` con el token del guardia y descarga todas las páginas de la lista de reservas canceladas que todavía pueden presentarse (egreso hoy o posterior). La lista local se **reemplaza** completa en una sola transacción; si falla cualquier página, se conserva la anterior. Detalle en [pwa-bootstrap-y-blacklist.md](./pwa-bootstrap-y-blacklist.md).


* Descarga también la configuración guardada desde el panel: aforo máximo (50 por defecto) y margen offline en personas (10 % de la capacidad, redondeado hacia arriba: 5 por defecto).



### 5.2. Control de Aforo Local y Transacciones ACID

* Al detectar un QR válido, la base local realiza una transacción indivisible (ACID): revisa si el identificador `jti` ya existe en `ingresos_pendientes` para evitar lectura múltiple, suma la cantidad de personas al aforo local y registra el ticket. Si la lectura excede la capacidad o la transacción falla por error de hardware, Dexie ejecuta un *rollback* de los datos.


* **Sin conexión no se muestra la ocupación (Issue 30.1):** el contador local (`configuracion.ocupacion_actual`) solo suma los escaneos de ese celular, así que sin Internet no es la ocupación real. `ControlAcceso.tsx` usa `useConexion` y, con `enLinea` en falso, reemplaza el bloque de capacidad por "Sin conexión" (`role="status"`), sin porcentaje ni lugares. El cupo se sigue controlando por debajo, con la última cuenta guardada, y el botón de escaneo se bloquea igual cuando el camping está lleno. Si el celular nunca descargó la capacidad máxima, el cartel lo avisa. El monitor del panel (`useOcupacion.ts`) hace lo mismo: el estado `sin_conexion` se activa con el evento `offline` del navegador o con un `TypeError` de `fetch` (servidor inalcanzable), y descarta el valor para que, al volver la red, no aparezca uno viejo antes de la respuesta nueva.


* **Ocupación real al sincronizar (Issue 30.2):** `syncService.actualizarOcupacion()` pide `GET /api/v1/ocupacion` con el token del guardia (el endpoint se abrió al rol `SEGURIDAD`) y reemplaza el contador local con `dbService.reemplazarOcupacionConServidor()`. Al valor del servidor se le suman las personas que siguen en la cola (`sincronizado = false`), porque el servidor todavía no las cuenta; todo va en una transacción de Dexie junto con la cola, así un escaneo que se guarde en ese momento no se pierde. Se ejecuta al terminar cada envío, con la cola vacía (al abrir la app, al volver `online` y en el chequeo periódico) y con el botón "Sincronizar ahora" (`sincronizarAhora()`, que con la cola vacía igual lee la ocupación y avisa `completado` con 0 enviados). Al terminar emite `EVENTO_OCUPACION_ACTUALIZADA` (`lib/eventosSync.ts`) para que el escáner vuelva a leer el contador.
* **Nunca rompe la sincronización:** `actualizarOcupacion()` no lanza. Sin sesión, sin red o con una respuesta inválida (no entera o negativa) devuelve `false` y el contador queda como estaba; un 401 emite `AUTH_EXPIRED_EVENT`. También actualiza `ultima_sincronizacion`, porque el celular quedó al día con el servidor.



### 5.3. Background Sync y Sincronización

* El archivo `syncService.ts` escucha el evento `online` en `window`.


* Las entradas se leen en orden FIFO absoluto según la marca temporal `fecha_escaneo.getTime()` y se despachan en lote hacia `POST /api/v1/ingresos/bulk-sync`.


* Se emplea un mecanismo de mitigación de red intermitente mediante *Backoff Exponencial* (reintentos con retrasos de 5s, 15s y 45s).


* **Éxito parcial:** cada registro del lote se valida y se guarda por separado (un *savepoint* por registro). Uno inválido va a `errores` y el resto se guarda. La PWA borra de su cola solo los `jti` confirmados en `sincronizados_jti`; los que fallaron quedan para el próximo intento.


* **El `jti` se genera una sola vez**, al registrar el ingreso (`crypto.randomUUID()`), y viaja igual en cada reintento. Así un reintento nunca duplica un cobro.


* **Sesión del guardia al sincronizar (Issue 13.5):** cada lote viaja con `Authorization: Bearer <token>`. El token del guardia dura 168 horas y, sin conexión, su vencimiento no interrumpe nada: escanear QR e ingresar personas a mano son operaciones locales que no usan el token, y los ingresos quedan en la cola de IndexedDB. Si la app se abre sin red con el token vencido, la sesión se conserva (solo para el guardia y solo sin conexión; con conexión un token vencido se descarta). Al volver la red, si el servidor responde 401, `syncService.ts` pausa el envío sin reintentos con *backoff* (con el mismo token fallarían igual), conserva toda la cola, avisa "Iniciá sesión de nuevo para sincronizar" y emite `AUTH_EXPIRED_EVENT` para llevar al guardia al login. Con 403 conserva la cola sin cerrar la sesión, y sin token guardado no envía nada. Después de iniciar sesión, la cola sale en el siguiente evento `online` o en el chequeo periódico de 5 minutos, ya con el token nuevo; como el `jti` no cambia, no se duplica ningún ingreso.


* **Sesión del guardia guardada en IndexedDB (Issue 28.2):** el token del guardia ya no vive en `localStorage` sino en la tabla `configuracion` de Dexie, con la clave `sesion_guardia` (`{ token, rol, guardada_en }`). Se eligió esa tabla y no una nueva porque es un par clave-valor (no hace falta una migración de Dexie) y porque borrar la sesión no puede tocar `ingresos_pendientes`, que es otra tabla. Las sesiones de la web de reservas y del panel siguen en `localStorage`. Al abrir la app, `AuthContext` ejecuta `recuperarSesionGuardia`:
  * token vigente: se conserva, con o sin conexión;
  * vencido y sin conexión: se conserva y `sesionVencidaOffline` muestra "Tu sesión venció. Podés seguir escaneando: los ingresos quedan guardados en este dispositivo.";
  * vencido y con conexión: se descarta y se pide iniciar sesión, con el aviso de sesión vencida;
  * ilegible o de otro rol: se descarta sin aviso.
* **Qué pasa mientras se lee la sesión:** IndexedDB responde de forma asíncrona, así que `AuthContext` expone `cargando` y `RutaProtegida` muestra "Abriendo la sesión…" para las rutas del guardia en vez de mandarlo al login. Si IndexedDB no está disponible (por ejemplo, navegación privada), la sesión vive solo en memoria. Un token de guardia que había quedado en `localStorage` con la versión anterior de la app se pasa a IndexedDB al primer arranque, para que la actualización no lo saque de la sesión.
* **Lectura del vencimiento (`utils/sesionToken.ts`):** `leerExpiracion` y `tokenVencido` decodifican el payload con `decodeJwt` (de `jose`) sin verificar la firma. No hace falta: `exp` es un dato público y solo decide qué se le muestra al guardia. La autoridad es el servidor, que revalida firma y vencimiento en cada request, incluido `bulk-sync`. Un token ilegible o sin `exp` no cuenta como vencido.
* **Cerrar sesión con confirmación (Issue 28.3):** el botón "Cerrar sesión" de `BarraNavegacionInferior` abre `ConfirmarCerrarSesion` (diálogo de Radix) en vez de cerrar de inmediato. Con ingresos pendientes avisa cuántos son, pero no lo impide: la cola no se borra al salir y bloquear podría dejar al guardia sin poder entrar si su token ya venció. El foco arranca en "Cancelar", la opción segura. Si no se pudo leer la cola (`pendientes` en `null`), lo avisa con otro texto.
* **Sin conexión no se cierra la sesión (Issue 28.3):** volver a iniciar sesión necesita Internet, así que salir sin conexión dejaría al guardia afuera. El botón queda a la vista con `aria-disabled` (y no `disabled`, para que siga en el orden de Tab y el lector lo anuncie) y no hace nada; un aviso permanente explica "Sin conexión no se puede cerrar sesión: si salís ahora, no vas a poder volver a ingresar hasta recuperar Internet.". Si se corta la conexión con el diálogo abierto, se cierra solo. Cerrar la sesión borra únicamente `sesion_guardia` con `dbService.eliminarSesion()`; la cola de ingresos y el historial quedan como estaban.


* **QR clonado (doble gasto offline):** la columna `jti` es única, así que la base es el árbitro final, incluso con dos pedidos simultáneos. El mismo `jti` desde el mismo `dispositivo_id` es un reintento de red; desde otro dispositivo es un clon: el primero que llegó queda como ingreso, el segundo se guarda en `conflictos_sincronizacion` y la reserva pasa a `ALERTA_CLONACION`. No se expulsa a nadie automáticamente, porque el titular real puede ser el que sincronizó segundo: decide un administrador.


* **La alerta no se puede pisar:** el estado de la reserva solo cambia por métodos del modelo que se niegan a tocar una reserva en alerta, y la fila se bloquea (`SELECT ... FOR UPDATE`). Un pago que llega durante la alerta se registra, pero no confirma ni cancela la reserva.


* **Resolución:** al entrar en alerta se guarda el estado anterior (`estado_antes_alerta`). Cuando el administrador resuelve el incidente, la reserva vuelve a ese estado, ajustado al pago actual, y queda una fila de auditoría en `resoluciones_alerta` con quién resolvió, cuándo y qué decidió. Qué se admite se explica en [9.7](#97-incidentes-de-qr-duplicado-issue-30).


* **Hora del escaneo:** se guarda la hora en que se escaneó, no la de la sincronización, en UTC (`timestamptz`). El sistema confía en el reloj del celular del guardia; ver [zonas-horarias.md](./zonas-horarias.md).


* **Arranque (Issue 26.4):** `LayoutAcceso.tsx` inicia la sincronización de fondo, así funciona en cualquier pantalla de la PWA. `iniciarBackgroundSync()` es idempotente: volver a llamarla no suma listeners ni intervalos.


* **Última sincronización (Issue 26.3):** con cada respuesta OK de `bulk-sync` (también con éxito parcial), `syncService.ts` guarda la hora en `configuracion` (`ultima_sincronizacion`, ISO en UTC). Ante un error no la cambia.


* **Aviso de sesión vencida (Issue 26.3):** el 401 emite `AUTH_EXPIRED_EVENT` con `detail.mensaje`; `AuthContext` lo guarda al cerrar la sesión y el login del guardia lo muestra. Los cierres sin mensaje (por ejemplo, desde el panel) no muestran aviso.



### 5.4. Historial del Dispositivo y Estado de la Conexión (Issue 26)

* **Cola y vista separadas:** cada ingreso aceptado (QR o manual) se guarda en `ingresos_pendientes` y en `historial` dentro de la misma transacción. El historial se recorta a `MAX_HISTORIAL` (50, en `dbService.ts`) borrando los más viejos **solo** de `historial`: un ingreso sin sincronizar se sigue enviando aunque ya no aparezca en la lista. El historial no guarda nombre, DNI ni monto.


* **Confirmación:** `marcarComoSincronizados()` borra de la cola los `jti` de `sincronizados_jti` y los marca como `sincronizado` en `historial`, en una sola transacción. Si falla, la cola queda intacta y el reenvío no duplica nada, porque el backend reconoce el mismo `jti`.


* **Migración a `version(4)`:** solo se redeclara `historial` (índice `jti`, `reserva_id` pasa a texto); las demás tablas y la clave primaria no cambian, así la actualización no toca la cola. Los pendientes de antes de la v4 se envían igual, pero no aparecen en el historial.


* **Reactividad:** `hooks/useConexion.ts` combina los eventos `online`/`offline`, el conteo de pendientes con `useLiveQuery` de Dexie (se actualiza solo cuando cambia la tabla, sin *polling*) y el evento `sync-status` para saber si hay un envío en curso. Lo usan la barra superior y Estado de sincronización.


* **Rutas sin conexión:** `/acceso`, `/acceso/manual`, `/acceso/historial` y `/acceso/sincronizacion` comparten `LayoutAcceso` y están protegidas para `SEGURIDAD`. Funcionan offline porque el service worker (Workbox, `NavigationRoute`) responde cualquier navegación con el `index.html` guardado.



### 5.5. Registro Manual en la PWA (Issue 29)

Pantalla `pages/RegistroManual.tsx`. Con reserva (29.1) pide el código del QR y lo verifica con `validarAccesoQR`, la misma función del escáner, así que sirve sin conexión y rechaza códigos inválidos, fuera de fecha, cancelados o ya ingresados. Sin reserva (29.2 a 29.5) calcula el monto en el dispositivo.

* **Datos guardados para trabajar sin conexión:** tres claves de la tabla `configuracion` (Dexie): `tipos_reserva`, `descuentos_activos` y `padron_socios`. `LayoutAcceso` las descarga al montarse y cada vez que vuelve la conexión (`sincronizarTiposReserva`, `sincronizarDescuentos` y `sincronizarPadron`). Una descarga fallida no pisa lo guardado ni lanza errores, y una lista con formato inesperado no se guarda. `null` significa "nunca se descargó" y la pantalla lo avisa. El padrón usa el token del guardia: un 401 emite `AUTH_EXPIRED_EVENT`.
* **Monto (`utils/montoManual.ts`):** repite la regla de `PricingService` para que el total sea el que cobraría la web. Por persona: precio × max(noches, 1) y a cada persona se le aplica su descuento; por unidad: precio × noches. Cada persona recibe un solo descuento, el más alto entre el de edad y el de socio. El importe de cada una se redondea al centavo (mitad hacia arriba) antes de sumar y todo se calcula en centavos enteros. Al servidor solo viaja el monto cobrado, que el guardia puede corregir a mano; si lo edita, deja de recalcularse hasta que cambie un dato que lo afecta.
* **Descuentos por edad contados por tramo:** el formulario pide cuántas personas hay en cada descuento por edad activo, no la edad de cada una. Así no crece con el número de acompañantes. `PersonaMonto.porcentajeEdad` permite calcular con el porcentaje ya elegido; un tramo no puede superar a las personas que quedan sin contar a los socios (el campo lo limita y `guardar` lo valida).
* **Socios:** solo se cargan las personas marcadas como socio (el titular con su DNI debajo de la casilla y los acompañantes con "Agregar socio acompañante"). En un tipo por unidad solo se pregunta por el titular y se usa `calcularMontoUnidadConDescuento`. Los DNI de los socios son numéricos (7 u 8 dígitos) y no pueden repetirse.
* **Padrón (`lib/padronSocios.ts`):** se guarda como `{dni: vencimiento}` más la hora de descarga. `verificarSocio` devuelve `VIGENTE`, `VENCIDA`, `NO_FIGURA` o `SIN_PADRON`. Compara el vencimiento con el día de Buenos Aires del momento de uso, no del de la descarga, con la misma regla que el servidor (el día del vencimiento todavía vale). Un socio sin vencimiento cargado es `VENCIDA`. Se avisa que puede estar desactualizado sin conexión o con más de 24 horas.
* **Padrón en el servidor:** `GET /socios/padron` (`padron_de_socios()` en `socio_service.py`) trae a los socios activos con o sin vencimiento. Los dados de baja no van, así que en el dispositivo figuran como "No figura".
* **Revisión al sincronizar:** el ingreso manual lleva `dnis_socios`, los DNI a los que se aplicó el descuento (incluidos los marcados "de todas formas"). `revisar_socios_de_ingreso()` los valida con `validar_socio()` al día del ingreso y guarda el detalle en `ingresos_fisicos.socio_no_valido`. Nunca rechaza el ingreso: el administrador lo ve como etiqueta en el historial.
* **DNI del titular:** sin reserva solo se pide, y se guarda, si el titular es socio; el servidor acepta el DNI vacío (se guarda `NULL`). Con reserva sigue siendo obligatorio.
* **Monto con puntos de miles (Issue 28.5):** el campo "Monto cobrado" es `components/MontoInput.tsx`, un `<input type="text" inputMode="decimal">` y no `type="number"`: un input numérico no admite "100.000,50" ni deja leer o mover el cursor con `selectionStart`, y `inputMode="decimal"` mantiene el teclado numérico del celular. Mientras se escribe se ve con el formato es-AR (100000 → `100.000`, coma decimal y hasta 2 decimales, hasta 8 dígitos enteros como el `NUMERIC(10, 2)` de `ingresos_fisicos.monto_cobrado`). Las funciones puras están en `utils/formatoMonto.ts`.
* **Texto para mostrar, número para guardar:** el estado del formulario (`form.monto`) es el texto que ve el guardia y el número se calcula con `parsearMontoNumerico` solo al guardar (`"100.000,50"` → `100000.5`, vacío → `null`). Nunca se vuelve a convertir un número en texto salvo para mostrar el monto calculado solo (`numeroAMontoVisual`), así que `"12.500,"` y `"12.500,0"` se conservan tal cual mientras se escribe y no hay redondeos prematuros. A IndexedDB y a `bulk-sync` siempre llega un `number` (`monto_cobrado`), sin puntos. En es-AR el punto es el separador de miles: un punto que se escribe se ignora.
* **El cursor no salta al editar en el medio:** al formatear aparecen y desaparecen puntos, y con ellos cambia la posición en el texto aunque el guardia no se haya movido. `calcularNuevaPosicionCursor` cuenta cuántos dígitos (y la coma) quedaron a la izquierda del cursor y busca el mismo lugar en el texto formateado; `MontoInput` lo aplica en un `useLayoutEffect`, antes de que el navegador pinte, así no se ve el salto. También escribe el texto formateado en el campo dentro del manejador para que, si se descarta un carácter, React no devuelva el cursor al final. `corregirBorradoDePunto` hace que Backspace o Supr sobre un punto de miles borre el dígito vecino en lugar de quedar trabado.
* **Forma de pago (29.3):** `EFECTIVO` o `TRANSFERENCIA` en la columna `ingresos_fisicos.forma_pago`. Los ingresos anteriores, sin dato, cuentan como efectivo.
* **Migraciones:** `f8b3d1a6c427` (forma de pago) y `b7c1e5a93d08` (`socio_no_valido`). Ver [guia_migraciones.md](./guia_migraciones.md).

## 6. Módulo de Pagos y Reconciliación Transaccional

La integración oficial con Mercado Pago gestiona todo el ciclo financiero en `services/payment_service.py` y `api/payments.py`.

### 6.1. Generación de Orden y Webhooks

* El método `POST /api/payments/create` envía las preferencias al SDK vinculando el UUID local mediante el parámetro `external_reference`. Define también las `back_urls` (éxito, fallo, pendiente) y la `notification_url`, que salen de `FRONTEND_URL` y `BACKEND_PUBLIC_URL` (Issue 17.4). Con un backend local la preferencia se crea sin `notification_url`, porque Mercado Pago no acepta direcciones locales.


* **Importe cobrado (Issue 14.3):** el `unit_price` de la preferencia es `reserva.monto_total`, el que guardó `PricingService`; el cliente no manda ningún importe. Un test compara la cotización, la reserva creada y la preferencia de Mercado Pago, y otro comprueba que la preferencia cobra el monto guardado en la reserva.


* **Registro de pagos (Issue 17.1):** el webhook y la reconciliación guardan cada pago en la tabla `pagos` con un único `INSERT ... ON CONFLICT DO UPDATE` sobre `mp_payment_id`: un aviso repetido actualiza la fila en lugar de crear otra. `respuesta_mp` guarda solo una lista de campos permitidos, así nunca se almacenan los datos del pagador ni de la tarjeta (`payer`, `card`, `additional_info`, `point_of_interaction`).


* **Avisos auténticos (Issue 17.3):** el webhook valida la firma `x-signature` (HMAC-SHA256 sobre el `data.id` de la URL, el `x-request-id` y el `ts`) con `MERCADOPAGO_WEBHOOK_SECRET`, usando el validador del SDK. Si no es válida responde 401 sin consultar a Mercado Pago; sin clave configurada se rechazan todos los avisos.


* El webhook transaccional (`POST /api/payments/webhook`) mitiga vulnerabilidades de suplantación de origen (*spoofing*) consumiendo activamente `payment().get()` antes de ejecutar el `db.commit()` que cambia el estado a `PAGADO`.


* **Confirmación única (Issues 17.2 y 17.3):** el webhook y la reconciliación confirman por la misma función, `confirmar_pago()`. Bloquea la reserva (`SELECT ... FOR UPDATE`), compara al centavo el importe cobrado con `monto_total`, la marca como pagada y programa el correo con el QR. El correo sale solo cuando la reserva pasa a pagada: un aviso repetido o una segunda reconciliación no lo reenvían. Si el importe no coincide, la reserva no se confirma y el pago queda en `pagos` para revisarlo. Un pago rechazado deja la reserva pendiente, para poder reintentar dentro del plazo.


* **Tipo del QR (Issue 17.2):** el `typ` sale de las personas de la reserva: `socio` solo si todas son socias; con algún visitante, o sin personas cargadas, `visitante`.


### 6.2. Plazo de Pago (Issue 17.5)

* Una reserva pendiente tiene `RESERVA_PENDIENTE_TTL_MINUTES` (10 minutos) para pagarse, contados desde `fecha_reserva`. `POST /reservas` devuelve el vencimiento en `vencimiento_pago`.


* La preferencia vence a la misma hora (`expires` y `expiration_date_to`) y excluye los medios que se acreditan días después (`ticket` y `atm`: Pago Fácil y Rapipago).


* Las pendientes vencidas pasan a `CANCELADA` al crear y al consultar reservas (`cancelar_reservas_vencidas()`), sin tarea programada, y liberan el cupo.


* **Pago tardío:** si igual llega un pago aprobado de una reserva vencida (por ejemplo, una tarjeta que quedó en revisión), se confirma si todavía hay cupo. Si no hay cupo, se devuelve el dinero con la API de reembolsos de Mercado Pago y se avisa al titular por correo; si el reembolso falla, el correo avisa que la devolución está en proceso y hay que hacerla a mano. En todos los casos el pago queda registrado.


* En la web, después de crear la reserva se pasa a una pantalla propia (`/reservas/pagar`) con la cuenta regresiva y el botón "Ir a pagar". La reserva pendiente se guarda en `sessionStorage`, así sobrevive a la ida y vuelta a Mercado Pago y se puede reintentar después de un rechazo.



### 6.3. Auditoría y Contingencia de Huérfanas

* En caso de pérdida de webhooks (fallo de servidor o red), se implementó el endpoint contingente `GET /api/payments/reconcile/{reserva_id}`. Usa el filtro `.search()` de Mercado Pago sobre el `external_reference` para asentar cobros ignorados. Solo lo puede pedir el dueño de la reserva o un ADMIN (Issue 17.3); las reservas sin cuenta solo las verifica un ADMIN.
* Al volver de Mercado Pago, la pantalla `/pago/exito` consulta `GET /api/payments/estado/{reserva_id}` con el `payment_id` de la URL, sin sesión. Comprueba el pago con Mercado Pago y confirma la reserva por el mismo camino que el webhook, así que también cubre a los visitantes cuando el aviso no llega (por ejemplo, con el backend local, sin `notification_url`).


* `GET /api/payments/test-user` es un auxiliar de desarrollo y responde 404 con `ENVIRONMENT=production` (Issue 17.3).
* **Errores sin detalles internos (Issue 35.4):** si falla `POST /api/payments/create` o `GET /api/payments/reconcile/{reserva_id}`, la respuesta 500 lleva un mensaje genérico y la excepción completa se registra en el servidor. Las pruebas están en `tests/test_seguridad_cors_errores.py`.
* **Título del checkout (Issue 35.4):** `POST /api/payments/create` recibe solo `reserva_id`; el título de la preferencia lo arma el servidor con el tipo y la cantidad de personas de la reserva guardada, así que un título enviado por el cliente se ignora.


* **Retorno automático (Issue 21.1):** la preferencia incluye `auto_return: "approved"` solo cuando `FRONTEND_URL` es una dirección publicada (`usa_retorno_automatico()`), porque Mercado Pago no acepta `auto_return` con `back_urls` locales. Con el pago aprobado, Mercado Pago devuelve al cliente a `PagoExito.tsx` sin que tenga que tocar "Volver al sitio". En desarrollo local, las pantallas de resultado se prueban con ese botón.


* **Avisos con formato `id` + `topic`:** además del aviso con `data.id` y `type=payment`, Mercado Pago envía avisos en el formato anterior (`topic=payment` y `topic=merchant_order`). El webhook los rechaza con 401 porque no superan la validación de la firma. No afectan al pago, que se confirma con el primer aviso.



## 7. Módulo Cloud de Notificaciones y Credenciales

Orquesta el proceso inmediato desde la validación del pago hasta el envío del QR mediante correo, sin crear esperas que asfixien a la pasarela de pagos.

### 7.1. Generación del QR en Memoria RAM

* El `qr_service.py` emplea las librerías `qrcode` y `Pillow` con corrección de errores nivel "M" (15%).


* Para evitar la acumulación de archivos residuales (basura) y accesos lentos en disco, la imagen PNG de la credencial se dibuja exclusivamente en un buffer temporal de memoria.



### 7.2. Servicio de Correo Electrónico

* Implementado como un patrón Singleton (`services/email_service.py`), se integra con Resend (`RESEND_API_KEY`).


* Utiliza plantillas `Jinja2` modulares (`confirmacion_reserva.html`, `recibo_pago.html`, `cancelacion_reserva.html`, `arrepentimiento_enlaces.html`, `contacto_mensaje.html`) inyectando estilos CSS integrados (*inline*).


* **Mensajes del formulario de Contacto (Issue 31.5):** `EmailService.enviar_contacto()` envía en el momento y, a diferencia de los demás correos, no captura el error: quien lo llama (`api/contacto.py`) necesita saber si Resend falló para no avisarle al visitante que su mensaje salió. Va del remitente `CONTACTO_EMAIL_REMITENTE` al correo del camping, con el `reply_to` del visitante.


* La credencial se inserta directamente en el HTML referenciándola mediante un identificador de contenido (CID) como `cid:qr_code`.



### 7.3. Asincronía y Tareas en Segundo Plano

* FastAPI responde instantáneamente un `200 OK` al Webhook de Mercado Pago para evitar cancelaciones automáticas.


* El ensamblaje del PNG, compilado en Jinja2 y envío a Resend, es derivado a un hilo secundario empleando la funcionalidad nativa `BackgroundTasks`.


* El flujo cuenta con idempotencia: si el webhook notifica dos veces un cobro aprobado, el orquestador ignora la segunda alerta evitando duplicar envíos.



## 8. Web de Reservas y Panel de Administración (Frontend)

Las pantallas del cliente, la PWA del guardia y el panel del administrador conviven en la misma aplicación de React (`frontend/pwa-acceso`) y comparten una única sesión, pero cada una se usa como una app aparte, con su propio inicio de sesión y su propio marco: la web en `/`, el panel en `/admin` y la PWA del guardia en `/acceso`.

### 8.1. Sesión y Rutas por Rol

* **Sesión:** `context/AuthContext.tsx` guarda el token de `POST /auth/login` en `localStorage` (`qamp_token`) y lee el rol del claim `rol`. Ese rol solo decide qué se muestra: el backend vuelve a validar el rol en cada request.


* **Un inicio de sesión por app (Issue 23.1):** `/login` (clientes y socios), `/admin/login` (administrador) y `/acceso/login` (guardia), definidos en `LOGIN_POR_ROL` (`lib/auth.ts`). Las tres usan `FormularioLogin`, que lee el rol del token **antes** de guardar la sesión: si el rol no corresponde a esa app, muestra "Acceso denegado" y no inicia sesión. Así un guardia no entra al panel ni un administrador queda logueado en la web de reservas.


* **Ver la contraseña (Issue 28.4):** `FormularioLogin` usa `components/CampoContrasena.tsx`, un campo reutilizable con un botón con forma de ojo que alterna el `<input>` entre `type="password"` y `type="text"`. Como el formulario es el mismo de las tres apps, el botón aparece en `/login`, `/admin/login` y `/acceso/login` sin duplicar código. El botón es `type="button"` (no envía el formulario), cambia su nombre entre "Mostrar contraseña" y "Ocultar contraseña", expone su estado con `aria-pressed`, se opera con teclado (Tab, Enter y Espacio) y mide 44 × 44 px. El componente acepta todas las props nativas de `<input>` menos `type`, así que conserva el `id` para el `<label htmlFor>`, y también `aria-invalid` y `aria-describedby`.


* **Redirección:** Después del login, cada rol va a su pantalla (`RUTA_POR_ROL` en `lib/auth.ts`): `SEGURIDAD` a `/acceso`, `ADMIN` a `/admin` y `CLIENTE` a `/mis-reservas`. El menú del `Header` cambia según el rol.


* **Sesión vencida:** Cuando una pantalla recibe un 401, dispara el evento `AUTH_EXPIRED_EVENT` y el contexto cierra la sesión. La excepción es el guardia: si su token vence sin conexión, la sesión se conserva para que pueda seguir escaneando, y se le pide iniciar sesión cuando `bulk-sync` responde 401 al volver la red.


* **Guards:** `RutaProtegida` deja pasar solo a los roles indicados (sin sesión redirige al login de esa app, indicado en `rutaLogin`; con otro rol muestra "Acceso denegado"). `RutaSocio` consulta `GET /auth/me` y limita "Perfil" y "Mis reservas" a los socios; un socio con la cuota vencida entra igual para ver su estado.



### 8.2. Panel de Administración

* **Estructura:** `/admin/*` está protegido para `ADMIN` en `pages/admin/AdminRoutes.tsx` y usa un layout común con el menú lateral.


* **Agregar una pantalla:** Cada pantalla se registra con una entrada en `pages/admin/routes.tsx` (`path`, `titulo`, `icono`, `element`). El menú y las rutas se arman a partir de esa lista, por lo que no hace falta tocar `App.tsx` ni el layout.


* **Pantallas actuales:** Inicio (banner de alertas, monitor de ocupación, personas esperadas y resumen de cobros), Gestión de reservas, Socios, Descuentos, Historial de ingresos, Egresos, Alertas, Historial de incidentes, Tipos de reserva y Configuración. Las entradas con `alPie: true` (hoy, Configuración) se muestran al final del menú, encima de "Cerrar sesión".


* **Instalable (Issue 23.1):** el panel se puede instalar como app separada de la del guardia. Mientras está abierto, `hooks/useManifest.ts` cambia el manifest de la página por `public/manifest-admin.webmanifest` ("Qamp Admin", `start_url` y `scope` en `/admin/`). El service worker sigue siendo uno solo para todo el sitio.



### 8.3. Formulario de Reserva

* **Personas:** Se piden los datos de cada persona y se envía la lista completa al crear la reserva.


* **Tipo de reserva (Issue 19.4):** `Home.tsx` muestra los tipos activos de `GET /api/v1/tipos-reserva`, con estados de carga, error y vacío; ningún tipo ni precio está escrito en el frontend (`lib/tiposReserva.ts`). El tipo elegido viaja completo a las pantallas siguientes; si se recarga la página, se vuelve al inicio. El máximo de personas sale del tipo elegido. Se piden noches para todos los tipos: 0 significa pasar el día en los tipos por persona, y los tipos por unidad exigen al menos una noche.


* **Reserva por unidad:** con un tipo por unidad (cabaña), el formulario pide solo el titular y la cantidad de personas, sin la lista de personas, y el precio se muestra como precio × noches. También pide el DNI del titular, opcional: si es de un socio vigente se aplica el descuento de socio sobre el total (Issue 31.2). El de un socio con sesión y la cuota al día viene cargado y ya validado por `/auth/me`; el resto se verifica con `GET /socios/validar/{dni}`. Mientras el DNI no esté verificado se cotiza sin descuento, y el backend lo vuelve a validar al cotizar y al reservar.


* **Disponibilidad:** `Disponibilidad.tsx` es un resumen del tipo, su precio y, en la cabaña, el total estimado. El cupo de cada día se consulta antes, en el inicio, con `GET /disponibilidad` (ver 8.6). Aun así, el cupo se vuelve a validar en el backend al reservar.


* **Total:** Sale siempre de `POST /reservas/cotizar`; el frontend no tiene precios ni descuentos propios. Si la cotización falla por una regla del negocio (por ejemplo, más personas que el máximo del tipo), se muestra el motivo que devuelve el backend. Por persona, la cotización incluye las fechas y el total multiplica por las noches (una jornada si se viene por el día); el detalle muestra el precio por persona, las noches y el total (`lib/cotizacion.ts`, `etiquetaJornadas`; Issue 31.1).


* **Socios:** El DNI de cada persona marcada como socio se verifica con `GET /socios/validar/{dni}`. Si el DNI no existe, no es de un socio o tiene la cuota vencida, la reserva se bloquea. Si quien reserva es un socio con sesión, sus datos aparecen precargados.


* **Correo:** Se pide confirmar el email (no se puede pegar en ese campo) para evitar errores al enviar el QR. Si el email sale de la cuenta con sesión, no se pide confirmarlo. Es una validación solo del frontend: el backend recibe un único email.



### 8.4. Gestión de Reservas (Issue 23.3)

* La pantalla del panel lista todas las reservas con `GET /reservas/` y abre el detalle con `GET /reservas/{id}` (personas, tipo de reserva, pagos de Mercado Pago y si ya ingresó). Es solo de consulta: no modifica reservas.


* **Filtros y paginación en el backend:** estado de pago, estado de la reserva, rango de fechas de ingreso, socio o visitante y un campo de búsqueda. La respuesta trae `total` e `items`, y el panel pide de a 20.


* **Búsqueda:** por titular (cada palabra, en cualquier orden), email o comienzo del número de reserva (con o sin `#`), sin importar acentos ni mayúsculas. Reutiliza la misma tabla de letras que la búsqueda del padrón de socios (ver 10.3). La lógica vive en `services/reservas_admin_service.py`.


* **Socio o visitante:** una reserva es "de socio" si la hizo una cuenta con sesión o si el titular se cargó como socio. La misma regla se usa en el filtro (SQL) y en el campo `tipo_cliente` de la respuesta, para que nunca den resultados distintos.



### 8.5. Estilo Común (Issue 24.5)

* Las tres apps comparten colores, tipografía y componentes. Todo se define en `src/index.css` (variables) y `tailwind.config.js` (escalas `tierra` y `bosque`); las pantallas no usan colores sueltos. La guía completa, con el contraste verificado de cada combinación, está en [ux-ui/estilo.md](./ux-ui/estilo.md).


* **Marca:** el panel y la PWA dicen "Qamp". La web de reservas muestra el nombre y los datos de contacto del camping que contrató el sistema, tomados de las variables `VITE_CAMPING_*` del `.env` del frontend (`src/lib/camping.ts`), así se adapta a otro camping sin tocar código.


* **PWA del guardia (Issue 26):** `components/layout/LayoutAcceso.tsx` arma una barra superior (título, indicador Online/Offline y contador de pendientes) y `BarraNavegacionInferior.tsx`, con Historial, Registro manual, Escáner, Sincronización y Cerrar sesión. La pantalla actual se marca con `aria-current="page"`. El registro manual es una pantalla propia (`RegistroManual.tsx`) con la confirmación "Ingreso registrado" y el ID local.


* **Accesibilidad:** todos los textos cumplen un contraste mínimo de 4,5:1, el foco del teclado se ve siempre y ningún estado se comunica solo con color (se suma ícono y texto).



### 8.6. Cupo por Día, Contacto y Teléfono (Issue 31)

* **Cupo exacto de cada día (31.4):** `Home.tsx` usa `useDisponibilidad(fecha, egreso)` (`lib/disponibilidad.ts`), que consulta `GET /disponibilidad` con el día elegido y los 6 siguientes (`DIAS_MOSTRADOS`, 7 en total) y, si hay noches válidas, también el egreso de la estadía. `components/DisponibilidadDias.tsx` lista cada día con sus lugares libres sobre el cupo máximo y los ocupados; los días completos dicen "Completo" y su botón queda deshabilitado, y al tocar un día se elige como fecha. Los números salen del backend (`CapacityService`, la misma regla que valida la reserva): el frontend no calcula cupo.


* **Qué se muestra y cuándo:** la respuesta se guarda con una clave por fecha y egreso, así que nunca se ve el resultado de una consulta anterior con otra fecha, y una respuesta vieja que llega tarde se descarta. Con la consulta en curso aparece "Consultando la disponibilidad…" y, si falla, "No pudimos consultar la disponibilidad. Podés continuar: el cupo se confirma al reservar." con un botón "Reintentar". Con la disponibilidad ya consultada, el formulario no deja seguir con un día completo ("Ese día está completo. Elegí otro día de la lista.") ni con más personas que los lugares que quedan en la estadía; si no se pudo consultar, decide el backend al reservar.


* **Cartel de contacto (31.3):** `components/CartelContacto.tsx` muestra "¿No te llegó el mail? Contactanos", con el enlace a `/contacto`. Está en la pantalla del botón de arrepentimiento (`Arrepentimiento.tsx`), porque los enlaces llegan por correo, y en la del QR tras el pago (`PagoExito.tsx`). El texto va completo y el enlace dice a dónde lleva, así no depende del color ni de un ícono.


* **Formulario de Contacto (31.5):** `pages/Contacto.tsx` y `lib/contacto.ts`. Valida nombre, correo y mensaje en el cliente con las mismas reglas que el backend (`MENSAJE_MIN` y `MENSAJE_MAX`), envía a `POST /contacto` y muestra los estados enviando, éxito (`role="status"`, con "Enviar otro mensaje") y error, sin `alert()`. Si el envío falla conserva lo escrito para reintentar; en 429, 502 y 503 muestra el motivo que explica el backend y en 422, un mensaje genérico. Los datos de contacto (teléfono, correo y dirección) salen de `CAMPING` (`VITE_CAMPING_*`), no están escritos en el componente.


* **Límite de envíos:** `services/contacto_service.py` lleva el límite en la memoria del proceso: 5 mensajes cada 10 minutos por visitante y 30 por hora en total, con ventana deslizante. Sirve mientras el backend corra en un solo proceso (hoy, un `uvicorn` en Render): se reinicia con cada reinicio del servicio y no se comparte entre procesos o instancias, así que con varios el límite real sería el de uno multiplicado por su cantidad. Detrás del proxy de Render hay que poner `CONTACTO_IP_DESDE_PROXY=true`; la IP del visitante es el último valor de `X-Forwarded-For`, porque los anteriores los puede escribir el propio visitante.


* **Teléfono (31.6):** el pie (`Footer.tsx`) y la pantalla Contacto muestran `CAMPING.telefono` como enlace `tel:` (sin espacios), a partir de `VITE_CAMPING_TELEFONO`; si la variable está vacía, no aparece. No hizo falta cambiar código: ya se mostraba y faltaba cargar la variable en Vercel. Como Vite la incorpora al compilar, después de cambiarla hay que volver a desplegar.




## 9. Ocupación, Egresos y Cobros

Permite al administrador saber cuántas personas hay dentro del camping y cuánto se cobró. La lógica vive en `services/ocupacion_service.py` y `services/cobros_service.py`.

### 9.1. Cálculo de la Ocupación

* **Fórmula:** Personas de los ingresos aceptados menos personas egresadas. Se cuentan todos los movimientos y no solo los del día, porque hay estadías de varias noches.


* **Personas por ingreso:** Los ingresos con QR guardan la cantidad que trae el token y los manuales la que anota el guardia. Los registros anteriores sin cantidad cuentan como 1 persona.


* **QR clonados:** No suman mientras el incidente está pendiente, porque el segundo escaneo de un mismo `jti` queda en `conflictos_sincronizacion` y no llega a `ingresos_fisicos`. Si un administrador lo admite (Issue 30.4), se crea un ingreso real y desde ahí cuenta.


* **Solo los admitidos (Issue 30.4):** `ingresos_fisicos.admitido` (booleano, `true` por defecto). `personas_dentro()` suma solo los ingresos con `admitido = true`; un ingreso que un administrador decidió no admitir se conserva con `false` y no cuenta. Los ingresos anteriores a la columna quedan en `true`.


* **Nunca negativa:** Si se registran egresos antes de que lleguen los ingresos offline, la ocupación queda en 0 hasta que los guardias sincronicen.


* **Capacidad y buffer:** Salen de `configuracion_camping`, que el administrador edita desde el panel (Issue 19.1). El buffer es un margen configurable, 20 % por defecto: la web vende hasta el 80 % del cupo y el resto queda para los ingresos en la puerta. Se guarda como porcentaje y se informa en personas, redondeado hacia arriba. Cambiar el valor por defecto no modifica los campings que ya tienen uno guardado.



### 9.2. Egresos

* El administrador registra las salidas desde el panel. No se puede egresar más gente de la que hay dentro (409).


* Un candado de PostgreSQL (`pg_advisory_xact_lock`) evita que dos egresos simultáneos se validen contra la misma ocupación.



### 9.3. Resumen de Cobros

* **Efectivo:** Lo cobrado en los ingresos manuales pagados en efectivo, en el día del escaneo. Los ingresos anteriores a la forma de pago (`forma_pago` nulo) cuentan como efectivo.


* **Transferencia:** Lo cobrado en los ingresos manuales pagados por transferencia, en el mismo día.


* **Mercado Pago:** Solo los pagos aprobados de la tabla `pagos`, en el día de la aprobación. Un reembolso total cambia el estado del pago y deja de contarse. En una devolución parcial el pago sigue aprobado, así que se le resta `monto_devuelto` (solo si `devolucion_estado` es `devuelto`: si quedó pendiente de revisión, la plata todavía no salió).


* **Días:** Se agrupa por día de Buenos Aires, no de UTC, para que un cobro a las 23:30 cuente en el día correcto.



### 9.4. Monitor del Panel

* El Inicio muestra la ocupación sobre la capacidad, el porcentaje y el tramo de la barra reservado al buffer offline. Se actualiza cada 30 segundos y al registrar un egreso.


* **Sin conexión (Issue 30.1):** si el panel pierde Internet, el monitor muestra "Sin conexión" y no un número (ver 5.2).


* **Banner de alertas (Issue 26.5):** arriba del monitor. Sus cuatro estados (cargando, sin incidentes, error y con incidentes) usan la misma caja con alto mínimo, así la respuesta de la API no desplaza el monitor (CLS).


* **Colores:** Verde por debajo del 70 %, amarillo desde el 70 % y rojo desde el 90 % (`lib/ocupacion.ts`). El nivel también se muestra en texto ("normal", "alta", "crítica").


* Debajo del monitor está el resumen de cobros, con la última semana por defecto y un rango elegible de hasta 92 días.



### 9.5. Personas Esperadas (Issue 23.2)

* Junto al monitor, el Inicio muestra cuántas reservas y personas se esperan hoy y todavía no llegaron (`GET /api/v1/admin/esperados`).


* **Qué cuenta:** reservas pagadas y no canceladas cuya estadía incluye hoy (del ingreso al egreso, ambos incluidos) y que no tienen ningún ingreso registrado. Con el primer escaneo dejan de contarse. "Hoy" es el día de Buenos Aires.


* **No se suma a la ocupación**, que solo cuenta a quienes ya entraron. Igual que la ocupación, un escaneo hecho sin conexión se descuenta recién cuando la PWA sincroniza.



### 9.6. Historial de Ingresos (Issue 26.6)

* `GET /api/v1/admin/ingresos` (`api/admin_ingresos.py` + `services/ingresos_admin_service.py`) devuelve los ingresos aceptados, del más nuevo al más viejo, paginados con `skip`/`limit` y con el total. Es de solo lectura y está separado del router transaccional de `bulk-sync`.


* **Días de Buenos Aires:** `limites_dias_negocio()` (`core/tiempo.py`) convierte el rango en un intervalo semiabierto, de las 00:00 del primer día a las 00:00 del día siguiente al último, con zona. Se compara contra la columna sin envolverla, así el corte cae en la medianoche argentina y se usa el índice.


* **Qué no muestra:** los QR rechazados por clonación no llegan a `ingresos_fisicos` mientras el incidente está pendiente (quedan en `conflictos_sincronizacion`), por eso no hace falta filtrarlos; si un administrador los admite, pasan a ser un ingreso web más. Tampoco hay estado de sincronización: el servidor solo conoce lo que ya llegó, y la pantalla lo aclara. Un ingreso que se resolvió como no admitido (Issue 30.4) sí figura, con `admitido = false`, y la tabla lo marca como "No admitido".


* **Tipo de cliente:** con reserva, la misma regla que Gestión de reservas (`es_reserva_de_socio()`); en los manuales, socio si el DNI es de un socio activo.


* **Forma de pago y socios no válidos (Issue 29):** cada fila trae `forma_pago` (nula en los QR) y `socio_no_valido`, el texto que deja la revisión de socios al sincronizar un ingreso manual.


* **Detalle de cada fila (Issue 30.6):** la misma consulta suma `titular`, `dni`, `tipo_reserva`, `monto_cobrado`, `dispositivo_id` y `admitido`, con *outer joins* a `Reserva` y `TipoReserva`, sin consultas por fila. Los datos salen de la reserva en un ingreso web y de las columnas del propio ingreso en uno manual (`nombre`, `dni`, `monto_cobrado`).
* **`monto_cobrado` de un ingreso web:** `_cobrado_por_mercado_pago()` suma, por reserva, los `Pago.monto` aprobados menos `monto_devuelto` cuando `devolucion_estado` es `devuelto`, el mismo criterio de [9.3](#93-resumen-de-cobros). Es el cobro de la **reserva**, no del escaneo: dos ingresos de la misma reserva muestran el mismo monto. Sin pagos aprobados es `null`.
* **Pantalla:** `HistorialIngresos.tsx` agrega las columnas Titular, Tipo de reserva, Monto cobrado y Detalle. "Ver detalle" abre `components/admin/DetalleIngreso.tsx` (diálogo con todos los datos) y, en un ingreso web, "Ver reserva completa" reutiliza el `DetalleReserva` de Gestión de reservas, sin endpoint nuevo.


### 9.7. Incidentes de QR Duplicado (Issue 30)

La lógica vive en `services/alerta_clonacion_service.py` y los endpoints en `api/admin_alertas.py`; el detalle de cada ruta está en la [Referencia de la API](./api_reference.md), sección 9.


* **No hay una tabla de incidentes.** Un incidente pendiente es una reserva en `ALERTA_CLONACION`; uno resuelto es una fila de `resoluciones_alerta`. Los intentos salen de `ingresos_fisicos` (el que entró) y `conflictos_sincronizacion` (los rechazados).


* **Escaneos de un incidente (Issue 30.3):** `intentos_por_reserva()` junta ingresos y conflictos y los ordena por la hora real de escaneo (`fecha_hora_ingreso`, y `fecha_registro` en los conflictos, donde se guarda `fecha_escaneo`), no por la de llegada al servidor: el que se aceptó es el primero en sincronizar, no necesariamente el primero en escanearse. En un empate va primero el aceptado. Cada intento trae el `dispositivo_id` (la PWA lo manda en cada registro de `bulk-sync`; `null` en datos anteriores). La interfaz muestra los primeros 8 caracteres (`nombreDeDispositivo`).


* **Tres decisiones (Issue 30.4):** `aplicar_decision()` recibe `ambos`, `uno` (con `intento_id`) o `ninguno`, y en una sola transacción: crea el ingreso de cada intento admitido (`tipo_ingreso = WEB`, sin `jti`, porque el del QR ya lo tiene el ingreso original), marca `admitido` en ingresos y conflictos, devuelve la reserva a su estado anterior y guarda la resolución. Nunca borra: lo que no se admite queda con `admitido = false`. Un intento rechazado guarda `cantidad_personas` para poder admitirse después; los anteriores a esa columna cuentan como 1 persona.
* **Datos nuevos:** `ingresos_fisicos.admitido`; `conflictos_sincronizacion.cantidad_personas`, `admitido` (`NULL` = sin decidir) e `ingreso_creado_id`; y `resoluciones_alerta.decision` (enum `decisionalertaenum`, valores `AMBOS`/`UNO`/`NINGUNO`) e `intento_admitido_id`.
* **Validaciones:** `decision` es obligatoria; `intento_id` es obligatorio con `uno` y se rechaza con las otras dos; un intento que no pertenece al incidente da 422 y no cambia nada. Resolver un incidente que ya no está en alerta da 409.
* **Reintentos de un ingreso no admitido:** si el celular reenvía un `jti` ya guardado desde el mismo dispositivo sigue siendo un reintento de red, aunque ese ingreso haya quedado `admitido = false`.


* **Historial (Issue 30.5):** `listar_incidentes()` devuelve pendientes y resueltos, paginados (`skip`/`limit`) con el total, con filtro por `estado` y por `desde`/`hasta` sobre la fecha de detección (días de Buenos Aires, con `limites_dias_negocio()`). `conflictos_sincronizacion.resolucion_id` (FK a `resoluciones_alerta`, `SET NULL`) vincula cada intento rechazado con la resolución que lo decidió: así cada incidente resuelto muestra exactamente sus intentos, incluido uno que se escaneó antes de resolver pero se sincronizó después, que pasa al incidente siguiente. `resoluciones_alerta.fecha_deteccion` es `NULL` en las resoluciones anteriores: quedan fuera cuando se filtra por fechas.
* **Pantallas:** `Alertas.tsx` y `TarjetaIncidente.tsx` (resolver, con los escaneos y las tres opciones) e `HistorialIncidentes.tsx` (consulta, ruta `/admin/historial-incidentes` registrada en `pages/admin/routes.tsx`). Los textos y formatos comunes están en `lib/incidentes.ts`.
* **Migraciones:** `c4d8a2f61b95` (admitido, personas y decisión) y `d5e9b3a72c16` (vínculo con la resolución y fecha de detección). Ver [guia_migraciones.md](./guia_migraciones.md).



## 10. Socios y Membresías

### 10.1. Baja lógica y vigencia

* Un socio no se borra: se da de baja con la columna `activo`. Así las reservas y los pagos siguen apuntando a la persona, la baja se puede deshacer ("Reactivar") y queda el historial.
* Son dos datos distintos: `activo` responde "¿la cuenta existe para el sistema?" y `membresia_vence` responde "¿la cuota está al día?".

| `activo` | Cuota | ¿Vale como socio? | ¿Puede iniciar sesión? |
|---|---|---|---|
| sí | al día (el día del vencimiento todavía vale) | sí | sí |
| sí | vencida o sin fecha | no (`CUOTA_VENCIDA`) | sí, para ver su estado |
| no | cualquiera | no (`NO_ES_SOCIO`) | no |

* **Padrón del guardia y revisión de ingresos (Issue 29.5):** `padron_de_socios()` entrega el DNI y el vencimiento de los socios activos para la copia del celular, y `revisar_socios_de_ingreso()` revisa los socios de un ingreso manual a la fecha en que ocurrió. Las dos salen de la regla de abajo; ver [5.5](#55-registro-manual-en-la-pwa-issue-29).
* **Una sola regla:** la vigencia se decide solo en `socio_service.py` (`membresia_vigente()` y `validar_socio()`), con la fecha de Buenos Aires. La usan la validación por DNI, `/auth/me`, el padrón y las reservas.
* **El descuento de socio lo decide el backend:** al crear una reserva, cada persona marcada como socia se valida con esa regla. Si no vale, se responde 422 con el DNI y el motivo, en vez de cobrarla como visitante sin avisar.
* **Editar no es lo mismo que renovar o dar de baja:** el `PUT` solo corrige datos personales. El vencimiento y la baja tienen sus propias operaciones, con sus reglas, para que nadie las saltee cambiando un campo.

### 10.2. Alta de socios (Issue 13.4)

* `POST /admin/socios` crea un usuario con rol `CLIENTE` y `is_socio = true`; el body no puede cambiar ninguno de los dos. La fecha `membresia_vence` es obligatoria: sin ella el socio nacería con la cuota vencida.
* Validaciones (`SocioCreate`): nombre de 2 a 100 caracteres, DNI de 7 u 8 dígitos (la misma regla que el frontend y las reservas), correo válido (`EmailStr`) y contraseña de 8 a 72 bytes.
* **La contraseña no se recorta:** el socio tiene que poder entrar con exactamente lo que cargó el administrador. El resto de los textos sí se recortan.
* Un DNI o un correo repetido responde 409. El correo se compara sin distinguir mayúsculas y se guarda en minúsculas. Si dos altas iguales llegan a la vez, la restricción única de la base frena a la segunda y también se responde 409.
* La lógica está en `services/alta_socio_service.py` y no en `socio_service.py`, para que `auth_service.py` pueda importar la regla de vigencia sin un import circular.

### 10.3. Búsqueda del padrón

* Un solo campo de búsqueda: si son números (con o sin puntos), busca DNI que empiecen así; si tiene letras, cada palabra tiene que aparecer en el nombre, en cualquier orden.
* No distingue acentos ni mayúsculas. Se usa `translate()` con la misma tabla de letras en Python y en SQL, sin la extensión `unaccent`, que pide permisos de superusuario.
* El texto viaja como parámetro (nunca pegado al SQL), con `%` y `_` escapados y un máximo de 100 caracteres. El filtrado lo hace la base.
* En el panel, la búsqueda espera 300 ms desde la última tecla (*debounce*) y descarta respuestas viejas que lleguen tarde.

## 11. Cancelaciones y Botón de Arrepentimiento (Issues 22 y 25)

Una reserva pagada se cancela de dos formas: el socio, desde Mis reservas (con sesión), o cualquier persona, con o sin cuenta, desde el "Botón de arrepentimiento" (con el email de la reserva). Las dos usan las mismas reglas y la misma función de cancelación (`services/cancelacion_service.py`).

### 11.1. Reglas de Cancelación

Primero se mira el plazo de arrepentimiento; si no rige, se aplican las reglas que configura el administrador en el panel (Configuración → Cancelaciones: días de anticipación y porcentaje de devolución).

| Situación | ¿Se puede cancelar? | Devolución |
|---|---|---|
| Dentro de los `ARREPENTIMIENTO_DIAS` (10) corridos desde la reserva **y** antes del día de ingreso | Siempre | 100 % |
| Fuera de esa ventana, hasta N días antes del ingreso (N configurado; 0 = hasta el mismo día) | Sí | El porcentaje configurado (el monto se redondea hacia abajo, al centavo) |
| Fuera de esa ventana y después del plazo del camping | No (422 "Lo sentimos, las reservas solo se pueden cancelar hasta N días antes del ingreso.") | — |

* **Base legal del arrepentimiento:** el art. 34 de la Ley 24.240 da 10 días corridos para revocar una compra a distancia sin costo, y la Disposición 954/2025 obliga a ofrecer un "Botón de arrepentimiento" visible y usable sin registrarse. Para servicios turísticos con fecha determinada, hay que avisar al menos 24 horas antes del inicio; el sistema lo aplica como "hasta el día anterior al ingreso". El arrepentimiento está por encima de la configuración del camping.
* **Cómputo de días:** el día de la reserva no cuenta. Una reserva del 1/11 se puede cancelar por arrepentimiento hasta el 11/11 inclusive (si el ingreso es después del 12/11).
* **Zona horaria:** `fecha_reserva` se guarda en UTC sin zona. Antes de comparar se pasa a la fecha de Buenos Aires con `a_zona_negocio()` (ver [Manejo de zonas horarias](./zonas-horarias.md)): una reserva hecha a las 22 h en Argentina ya es del día siguiente en UTC.
* **Lo que el arrepentimiento no habilita:** siguen sin poder cancelarse las reservas ya canceladas, en alerta de clonación, sin pagar o con un ingreso registrado.
* **Respuesta:** `GET /reservas/{id}/cancelacion` informa `arrepentimiento: true` cuando rige; en ese caso `fecha_limite` es el último día del arrepentimiento y la pantalla lo explica ("Estás dentro del plazo de arrepentimiento: se te devuelve el total.").

### 11.2. Cancelación y Devolución

* **Búsqueda separada de la cancelación:** `cancelar_reserva()` recibe la reserva ya encontrada. Mis reservas la busca por dueño (`reserva_del_usuario`) y el botón de arrepentimiento por el enlace del correo. Así hay una sola implementación de la regla, del reembolso y del correo.
* **Sin devoluciones dobles:** `cancelar_reserva()` bloquea la fila (`SELECT … FOR UPDATE`) y la vuelve a leer antes de evaluar. Si llegan dos pedidos a la vez, o se usa dos veces el mismo enlace, el segundo encuentra la reserva cancelada y responde 422 "La reserva ya está cancelada.".
* **Efectos:** la reserva pasa a `CANCELADA` (libera el cupo y su id entra en la lista negra que la PWA usa para rechazar el QR sin internet); el pago sigue `PAGADO` y la devolución se registra en `pagos` (`monto_devuelto`, `fecha_devolucion`, `devolucion_estado`). Si Mercado Pago rechaza el reembolso, la reserva igual queda cancelada y el pago queda en `pendiente_revision` (la misma marca usa el pago tardío sin cupo de la Issue 17.5).
* **Por qué el pago sigue `PAGADO`:** después de una devolución parcial Mercado Pago vuelve a avisar el pago como aprobado. Si la reserva quedara en `CANCELADO`, la confirmación de pagos la volvería a confirmar; con `PAGADO` ese aviso se ignora.
* **Reembolso:** con el 100 % se pide la devolución total (Mercado Pago marca el pago como `refunded`); con menos, solo el monto (`{"amount": ...}`); con 0 % no se llama a Mercado Pago.
* **Correo:** el de cancelación indica el motivo (Mis reservas o botón de arrepentimiento), si se aplicó el arrepentimiento y un **código de gestión**, que es el id de la reserva.

### 11.3. Enlaces del Botón de Arrepentimiento (sin cuenta)

* **Solo el email:** `POST /arrepentimiento/solicitud` busca las reservas pagadas, confirmadas y con ingreso de hoy en adelante de ese email (sin distinguir mayúsculas) y manda **un correo con un enlace por reserva**. Así quien tiene varias elige cuál cancelar, y cada una tiene su propia confirmación.
* **No revela datos:** responde siempre 202 con el mismo mensaje, haya o no reservas; el correo sale en segundo plano.
* **Token del enlace:** JWT HS256 firmado con `ARREPENTIMIENTO_SECRET_KEY` (distinta de la de sesión), con `sub` (id de una sola reserva), `email`, `purpose = "arrepentimiento"` y vencimiento (`ARREPENTIMIENTO_TOKEN_MINUTOS`, 60). Al usarlo se verifican firma, vencimiento y propósito, y que la reserva exista y tenga ese email.
* **Por qué un enlace por correo:** sabiendo solo el email de otra persona no se puede cancelar su reserva, porque el enlace llega únicamente a su casilla. Cambiar el id dentro del token invalida la firma.
* **Errores:** enlace vencido → 401 "El enlace venció. Pedí uno nuevo desde el botón de arrepentimiento."; alterado, de otro propósito o de otra reserva → 401 "El enlace no es válido. Pedí uno nuevo desde el botón de arrepentimiento.".
* **Correo del QR:** incluye el enlace a `/arrepentimiento`, armado con `FRONTEND_URL`.

### 11.4. Pantallas (Web de Reservas)

* En Mis reservas, el botón "Cancelar" aparece en todas las reservas próximas y abre `components/DialogoCancelacion.tsx` (Dialog de `radix-ui`: se cierra con Esc y mantiene el foco adentro). Pide las condiciones a `GET /reservas/{id}/cancelacion`; fuera de plazo muestra el mensaje del backend y solo "Volver". Al confirmar, la reserva pasa a "Canceladas" con la respuesta del `POST`, sin volver a pedir la lista, y arriba se muestra el resultado.
* El enlace "Botón de arrepentimiento" está en el pie de `LayoutPublico`, así que aparece en todas las pantallas de la web, con o sin sesión.
* `/arrepentimiento` (`pages/Arrepentimiento.tsx`) pide solo el email y luego muestra "Si hay reservas con ese email, te enviamos un correo con un enlace para cada una.".
* `/cancelar-reserva?token=` (`pages/CancelarReserva.tsx`) muestra las condiciones y confirma, con estados de carga, enlace vencido o no válido, fuera de plazo, éxito (con el código de gestión) y error. Las condiciones se dibujan con `DetalleCondiciones`, el mismo componente del diálogo de Mis reservas.
* Las llamadas están en `lib/arrepentimiento.ts` y no reutilizan las de Mis reservas: ahí un 401 cierra la sesión, y acá significa "enlace vencido".

### 11.5. Fuentes

* Ley 24.240 de Defensa del Consumidor, art. 34 (revocación de la aceptación en 10 días corridos).
* Disposición 954/2025 de la Subsecretaría de Defensa del Consumidor y Lealtad Comercial (Botón de Arrepentimiento; servicios turísticos con fecha determinada: aviso 24 horas antes). Boletín Oficial: https://www.boletinoficial.gob.ar/detalleAviso/primera/330827/20250904
* Código Civil y Comercial de la Nación, art. 6 (los plazos de días se cuentan desde el día siguiente). Citado sin consultar el texto oficial: conviene verificarlo.

> La regla se implementó a partir de estas normas, pero no es asesoramiento legal: conviene que la valide alguien con formación jurídica.

## 12. Calidad de Software (QA), Pruebas y Cobertura

Se consolidó un esfuerzo masivo de aserción elevando la calidad técnica de las bases estructurales.

### 12.1. Pruebas de Backend (`pytest`)

* Se desarrollaron tests asíncronos configurando `AnyIO` y evadiendo errores de integridad referencial inyectando usuarios efímeros pre-reservas en GitHub Actions.


* **Corrección Crítica (`conflictos.py`):** Durante el QA se detectó que la tabla de auditoría de conflictos carecía del modelo `declarative_base` (`core.database.Base`) y poseía errores de tipo (Integer vs UUID). Fue corregido y empujado en la migración `7224388d1b53`.


* La cobertura general subió del 78.11% al 91.11% testeando a fondo el endpoint masivo `/bulk-sync` y la paginación de `/bootstrap`.


* Las pruebas de las Issues 14 (reservas con personas, descuentos y cotización), 17 (pagos), 25 (botón de arrepentimiento) y 31 (precios, cupo y contacto) están en la [Guía de Pruebas](./testing_guide.md), secciones 1.11 a 1.14 y 2.11 a 2.14.



### 12.2. Pruebas de Frontend (`vitest`)

* Se utilizó la dependencia de desarrollo `fake-indexeddb` para someter a prueba a Dexie fuera del navegador.


* **Criptografía Aislada:** Se crearon tests simulando interceptaciones (*tampering*); ejemplo: extrayendo un token, alterando `cantidad_personas` de 2 a 5, y volviéndolo a armar sin la firma correcta. La librería lo rechaza efectivamente.


* **Ordenamiento FIFO:** Se parchó un comportamiento indeseado donde IndexedDB leía prioridades basándose en claves autoincrementales, corrigiendo el código de producción a un orden cronológico absoluto (`a.fecha_escaneo.getTime() - b.fecha_escaneo.getTime()`).


* Se simularon caídas de `navigator.onLine`, validando intercepciones transparentes mediante `try/catch` sin generar cierres de aplicación inesperados.


### 12.3. Pruebas de punta a punta (Playwright)

* `npm run test:e2e` levanta una base `_e2e` limpia, el backend, el build de la PWA y un Mercado Pago y un Resend falsos, y recorre el sistema con varios navegadores a la vez (cliente o socio, guardia y administrador).
* Cubren el recorrido feliz, el trabajo del guardia sin conexión, la cancelación hasta el rechazo del QR en la puerta y un visitante sin cuenta que cancela una de sus dos reservas con el botón de arrepentimiento. Las decisiones y la forma de correrlas están en la [Guía de Pruebas](./testing_guide.md), secciones 3.3 a 3.5.1.
