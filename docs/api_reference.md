# Referencia de la API 

Esta documentación detalla los esquemas de datos, modelos de persistencia relacional y las interfaces HTTP (Endpoints) expuestas por el backend construido sobre FastAPI.

## 1. Modelos de Base de Datos (SQLAlchemy)

El sistema utiliza SQLAlchemy como ORM, mapeando clases Python a tablas en PostgreSQL. Todos los modelos heredan de una base declarativa común (`core.database.Base`).

* **Modelo de Usuario (`User`)**
* **Tabla:** `usuarios`
* **Campos Principales:** ID (`UUID` como identificador único), correo electrónico único, hash de contraseña, DNI.
* **Lógica de Negocio:** Atributo de membresía `is_socio`, `membresia_vence` (último día con la cuota al día: es lo que decide si la membresía está vigente, Issue 13.3), `activo` (baja lógica) y rol del sistema configurado mediante `RoleEnum` (Admin, Seguridad, Cliente). `estado_cuota` está en desuso y ya no decide nada.
* **Auditoría:** Marcas de tiempo `created_at` y `updated_at`.
* **Modelo de Reserva (`Reserva`)**
* **Tabla:** `reservas`
* **Campos Principales:** ID (`UUID`), `user_id` (clave foránea a usuarios; es nulo cuando la reserva se hizo sin iniciar sesión), `tipo_reserva_id` (clave foránea a `tipos_reserva`; nula en las reservas anteriores a la Issue 19), fecha y hora de la reserva, cantidad de personas. Las reservas por unidad (cabaña) hechas por un socio guardan además `dni_titular` y `descuento_pct` (el porcentaje de descuento aplicado en ese momento, Issue 31.2); en el resto son nulos.
* **Lógica de Negocio:** Estado de pago manejado por `EstadoPagoEnum` (Pendiente, Pagado, Cancelado).
* **Seguridad:** Identificador único para códigos QR (`jwt_jti`).
* **Modelo de Tipo de Reserva (`TipoReserva`)**
* **Tabla:** `tipos_reserva`
* **Campos Principales:** ID (`UUID`), `nombre` (único sin distinguir mayúsculas), `precio` (`Numeric(10, 2)`, mayor a 0), `forma_cobro` (`FormaCobroEnum`: `POR_PERSONA` o `POR_UNIDAD`), `max_personas` (máximo de personas de una reserva de ese tipo), `cantidad_unidades` (unidades por noche; vacío = sin límite, y siempre vacío en los tipos por persona) y `activo`.
* **Lógica de Negocio:** No se borran: se desactivan. La clave foránea desde `reservas` es `RESTRICT`, así que un tipo con reservas no se puede eliminar. La migración crea Entrada general y Carpa (por persona, $5.000) y Cabaña (por unidad, $25.000, 6 personas, 4 unidades).
* **Modelo de Personas de la Reserva (`ReservaPersona`)**
* **Tabla:** `reserva_personas`
* **Campos Principales:** ID (`UUID`), `reserva_id` (clave foránea a reservas, con borrado en cascada), `orden` (la posición 0 es el titular), `nombre`, `edad`, `condicion` (`visitante` o `socio`) y `dni`.
* **Precio:** Cada fila guarda una foto del cobro al momento de reservar (`precio_base`, `descuento_pct`, `precio_final`), por lo que cambios posteriores en tarifas o descuentos no alteran reservas ya creadas.
* **Restricciones:** El DNI no puede repetirse dentro de la misma reserva, la edad va de 0 a 120 y el descuento de 0 a 100 %. Las reservas creadas antes de esta tabla no tienen personas guardadas.
* **Modelo de Descuentos (`Descuento`)**
* **Tabla:** `descuentos`
* **Campos Principales:** ID (`UUID`), `codigo` (único y fijo, ej. `socio`), `nombre`, `aplica_a` (`socio` o `edad`), `porcentaje` (0 a 100, hasta 2 decimales), `edad_min` y `edad_max` (inclusivos, solo en los descuentos por edad) y `activo`.
* **Valor inicial:** La migración crea el descuento `socio` con el porcentaje que hasta ahora estaba en `PORCENTAJE_DESCUENTO_SOCIO`; esa variable deja de usarse como fuente del descuento y el resto lo define el administrador.
* **Restricciones:** Un descuento para socios no lleva límites de edad; uno por edad necesita los dos y `edad_min <= edad_max` (entre 0 y 120). Los descuentos no se borran: se desactivan.
* **Reservas anteriores:** Las reservas guardan su propia copia del porcentaje y del precio (`reserva_personas`), por lo que modificar un descuento no cambia reservas ya creadas.
* **Modelo de Pagos (`Pago`)**
* **Tabla:** `pagos` (Issue 17.1). Un registro por cada pago que informa Mercado Pago, sea cual sea su estado (aprobado, rechazado, pendiente, en revisión).
* **Campos Principales:** ID (`UUID`), `reserva_id` (clave foránea a reservas con `ON DELETE SET NULL`: si se borra la reserva, o si el pago llega con una referencia que no es de ninguna reserva, queda nulo y el pago se conserva), `mp_payment_id` (único), `estado` (tal cual lo informa Mercado Pago), `estado_detalle`, `monto`, `moneda`, `metodo_pago`, `fecha_creacion` y `fecha_aprobacion` (UTC) y `respuesta_mp` (`JSONB`).
* **Sin datos sensibles:** `respuesta_mp` guarda solo una lista de campos permitidos (id, estado, importes, moneda, medio de pago y fechas). Quedan afuera `payer`, `card`, `additional_info`, `point_of_interaction` y cualquier campo nuevo que agregue Mercado Pago.
* **Un pago, una fila:** si Mercado Pago informa dos veces el mismo pago (webhook y reconciliación, o un aviso repetido), se actualiza la misma fila con un `INSERT ... ON CONFLICT DO UPDATE` sobre `mp_payment_id`.
* **Devolución (Issue 22.2):** `monto_devuelto`, `fecha_devolucion` y `devolucion_estado` (`devuelto` o `pendiente_revision`); las tres son nulas si nunca hubo devolución.
* **Modelo de Ingresos Físicos (`IngresoFisico`)**
* **Campos Principales:** `reserva_id`, `fecha_hora_ingreso`, `tipo_ingreso` (ej. WEB), `sincronizado_offline` (Booleano que permite métricas analíticas).
* **Ingresos manuales (Issue 29):** `nombre`, `dni` (opcional: solo se guarda si el titular se marcó como socio, o con reserva), `monto_cobrado`, `forma_pago` (`EFECTIVO` o `TRANSFERENCIA`; los anteriores a la 29.3 no la tienen y cuentan como efectivo) y `socio_no_valido` (texto con los DNI de socios que no validaron al sincronizar; `NULL` si todo estaba en orden).
* **Personas:** `cantidad_personas` guarda cuántas personas entraron con ese ingreso (la que trae el QR o la que anota el guardia). Los ingresos anteriores a la Issue 16 no la tienen y cuentan como 1 persona a través de la propiedad `personas`, que también sirve en consultas (`func.sum(IngresoFisico.personas)`).
* **Modelo de Egresos Físicos (`EgresoFisico`)**
* **Tabla:** `egresos_fisicos`
* **Campos Principales:** ID (`UUID`), `cantidad_personas` (al menos 1, con restricción en la base), `fecha_hora_egreso` (`timestamptz`, en UTC) y `registrado_por_id` (administrador que lo cargó).
* **Uso:** Registra las salidas del camping. Junto con los ingresos permite calcular cuántas personas hay dentro.
* **Modelo de Conflictos de Sincronización (`ConflictosSincronizacion`)**
* **Campos Principales:** ID (`UUID`), `reserva_id` (`UUID`), `jti_involucrado`, `motivo`, `fecha_registro`.
* **Uso:** Tabla de auditoría para derivar reservas que presentan colisiones de concurrencia o duplicidad durante el escaneo offline.


## 2. Esquemas de Validación y Transferencia (Pydantic)

FastAPI utiliza Pydantic para garantizar la serialización y validación estricta de todos los *payloads* de entrada y salida, con mensajes de error normalizados en español.

* **`ReservaCreate` (Payload de Entrada)**
* **Personas (`personas`):** Lista de `PersonaReserva` con al menos 1 elemento y como máximo `max_personas_por_reserva` de la configuración del camping (10 por defecto). El máximo lo controla el endpoint, porque sale de la base: si se supera, responde 422 con `detail` en texto. La cantidad de personas de la reserva es el largo de la lista y el titular es la primera persona. Excepción: en las reservas por unidad (Issue 19.3) no se envía `personas`, sino `titular` y `cantidad_personas`.
* **`PersonaReserva`:** `nombre` (2 a 100 caracteres, solo letras, espacios, puntos, apóstrofes y guiones), `edad` (entero estricto entre 0 y 120), `condicion` (`visitante` o `socio`) y `dni` (7 u 8 dígitos; obligatorio para socios y sin repetirse dentro de la reserva).
* **Fechas:** Formato AAAA-MM-DD. El sistema valida que el ingreso no sea anterior a "hoy" (hora de Argentina), el egreso no sea anterior al ingreso y la estadía no supere `MAX_NOCHES_POR_RESERVA` (10).
* **Email:** Validado mediante `EmailStr` empleando la dependencia `email-validator`.
* **Teléfono:** Ya no se pide ni se valida al crear una reserva. Si un cliente anterior lo envía, se ignora y no se guarda.
* **`ReservaResponse` (Payload de Salida)**
* Esquema dedicado al formateo seguro de los datos de la reserva hacia el frontend, omitiendo datos sensibles internos.
* Incluye `telefono` solo para las reservas anteriores que lo tienen guardado (las nuevas lo devuelven en `null`; la columna se conserva para poder seguir leyéndolas).
* Incluye `personas` (lista de `PersonaOut`: nombre, edad, condición, DNI, precio base, porcentaje de descuento y precio final). Las reservas anteriores a la tabla de personas devuelven una lista vacía.
* Incluye `dni_titular` y `descuento_pct` (solo en las reservas por unidad hechas por un socio, Issue 31.2) y `descuento_total`, que calcula el backend: por persona, la suma de lo descontado a cada una; por unidad, el precio de la unidad por las noches menos lo cobrado.
* **`CotizarRequest` / `CotizarResponse`**
* **Request:** `tipo_reserva_id` (opcional), `personas` (por persona), con al menos 1 elemento y como máximo `max_personas_por_reserva` de la configuración del camping, de `PersonaCotizar`: `edad` (entero estricto entre 0 y 120) y `condicion` (`visitante` o `socio`). Por unidad se envían en cambio `cantidad_personas` y, opcionalmente, `dni_titular` (7 u 8 dígitos). `fecha_ingreso` y `fecha_egreso` (AAAA-MM-DD) son obligatorias por unidad y opcionales por persona (Issue 31.1). No se envía ningún importe: el sistema ignora cualquier precio que mande el cliente. Enviar `personas` junto con `cantidad_personas`, o `personas` junto con `dni_titular`, devuelve 422.
* **Response:** `moneda` (`ARS`), `subtotal`, `descuento_total`, `total`, `cantidad_socios` y `detalle` (por persona: `indice`, `condicion_efectiva`, `descuento_codigo`, `descuento_pct`, `precio_base` y `precio_final`). Los importes salen con dos decimales. Con un tipo de reserva suma `forma_cobro` y `precio_unitario`; por persona, `jornadas` (las noches que se cobraron a cada una; con 0 noches o sin fechas vale 1); por unidad, `noches` y `descuento_pct` (el descuento de socio aplicado, nulo si el titular no es socio).
* **`DescuentoCreate` / `DescuentoUpdate` / `DescuentoOut`**
* **Alta:** `codigo` (2 a 30 caracteres: minúsculas, números y guion bajo, empezando con una letra), `nombre` (2 a 100), `aplica_a`, `porcentaje` (número entre 0 y 100 con hasta 2 decimales), `edad_min` y `edad_max` (enteros entre 0 y 120, solo para `edad`) y `activo` (verdadero por defecto).
* **Modificación:** Se puede cambiar `nombre`, `porcentaje`, `edad_min`, `edad_max` y `activo`, enviando solo los campos a modificar. El `codigo` y `aplica_a` no se pueden cambiar.
* **`JWTPayloadSchema` (Contrato Criptográfico QR)**
* **Campos:** `jti` (UUID del token), `reserva_id` (Entero/UUID), `camping_id` (Entero), `typ` (Clasificación: `socio` o `visitante`), `cantidad_personas` (Entero), `iat` (Issued At), `exp` (Expiration Time), `dat` (día de ingreso de la reserva) y `egr` (día de egreso, obligatorio desde la Issue 28.1; los dos en formato AAAA-MM-DD). Este esquema es compartido exactamente con la interfaz `IJwtPayload` de TypeScript.
* **Qué significa `typ` en una reserva con socios y visitantes:** El QR es uno solo por reserva, no uno por persona, y `typ` no describe al titular ni a cada acompañante. Hoy se calcula al confirmar el pago a partir de la cuenta que hizo la reserva (`socio` si esa cuenta es socia; `visitante` si no lo es o si la reserva se hizo sin cuenta). Por eso, en una reserva mixta, la cantidad de socios no sale de `typ` sino de las personas de la reserva (`cantidad_socios` en `GET /reservas/mias`). El contrato del Sprint 4 (D4 y §4.4) reemplaza esto por un único `typ: "reserva"` con `cantidad_personas` y `cantidad_socios`; ese cambio de generación del QR y de la PWA no forma parte de la Issue 14.5. Los QR ya emitidos siguen siendo válidos.


## 3. Endpoints de Negocio y Reservas

Estos endpoints estructuran la operación principal del sistema de reservas y su seguridad de acceso.

* **`POST /reservas/cotizar`**
* **Descripción:** Calcula cuánto cuesta una reserva sin guardarla, para que el frontend muestre el total sin hacer cuentas propias. Es público (no pide sesión).
* **Cálculo:** Cada persona paga el precio base (`PRECIO_BASE_POR_PERSONA`) menos el mayor de los descuentos activos que le corresponden: el de socio si su condición es `socio` y los de edad cuyo rango incluye su edad. Los descuentos no se acumulan. El precio de cada persona se redondea a dos decimales (mitad hacia arriba) y el total es la suma de esos precios.
* **Tipo de reserva (Issue 19.3):** `tipo_reserva_id` es opcional en el backend, aunque la web de reservas lo envía siempre (Issue 19.4); sin tipo se cotiza como antes, con `PRECIO_BASE_POR_PERSONA`.
  * **Tipo por persona (Issue 31.1):** se envían `personas` y, opcionalmente, `fecha_ingreso` y `fecha_egreso`. Cada persona paga el precio del tipo × `jornadas` (precio × personas × noches en el total): las noches de la estadía, o una sola jornada si se viene por el día (0 noches) o si no se envían fechas. El descuento se aplica sobre el subtotal de cada persona ya multiplicado por las jornadas y el redondeo (mitad hacia arriba) se hace sobre ese importe. Con una sola de las dos fechas devuelve 422 ("Indicá las fechas de ingreso y egreso."), y también si el egreso es anterior al ingreso o la estadía supera `MAX_NOCHES_POR_RESERVA`. Sin tipo de reserva también se cobra por noche.
  * **Tipo por unidad:** se envían `cantidad_personas`, `fecha_ingreso` y `fecha_egreso` (sin `personas`). Total = precio de la unidad × noches (egreso − ingreso, al menos una). Si se envía `dni_titular` y corresponde a un socio vigente y sin baja (la misma validación que `GET /socios/validar/{dni}`), se aplica el descuento de socio activo sobre el total, con el mismo redondeo que por persona; los descuentos por edad no aplican a una unidad (Issue 31.2). Sin DNI no hay descuento ni error. Con un DNI que no valida responde 422 ("El DNI … no corresponde a un socio." o "El socio con DNI … tiene la membresía vencida."). `detalle` va vacío y `cantidad_socios` es 1 solo si se aplicó el descuento.
  * La respuesta suma `forma_cobro`, `precio_unitario` y, según el tipo, `jornadas` o `noches` y `descuento_pct`. No controla la disponibilidad de unidades.
  * Devuelve 422 si el tipo no existe o está desactivado, o si se supera el máximo de personas del tipo o el máximo general.
* **Manejo de Errores:** Devuelve 422 si no hay personas, hay más del máximo o alguna edad o condición es inválida.
* **`POST /reservas`**
* **Descripción:** Crea una nueva reserva inyectando datos a través de `ReservaCreate`. Funciona con o sin sesión: no recibe `user_id`. Si el pedido trae un token válido, la reserva queda asociada al usuario de ese token; sin token se crea igual y `user_id` queda nulo. Un `user_id` enviado en el cuerpo se ignora.
* **Sesión opcional:** Usa `get_current_user_optional` (`core/dependencies.py`). Con un token inválido o vencido responde 401 (no se trata como visitante) para que el frontend sepa que debe volver a iniciar sesión.
* **Cupo:** Las reservas canceladas y las pendientes con el plazo de pago vencido (más antiguas que `RESERVA_PENDIENTE_TTL_MINUTES`, 10 minutos por defecto) no ocupan cupo; las pendientes dentro del plazo sí, para evitar la sobreventa mientras se espera el pago.
* **Plazo de pago:** La respuesta incluye `vencimiento_pago` (UTC, con zona horaria): hasta cuándo se puede pagar. Es `null` en las reservas que no están pendientes. Las pendientes vencidas pasan a `CANCELADA` al crear y al consultar reservas (`POST /reservas`, `GET /reservas/mias`, `GET /reservas`), sin tarea programada.
* **Tipo de reserva (Issue 19.3):** `tipo_reserva_id` es opcional en el backend, aunque la web de reservas lo envía siempre (Issue 19.4); sin tipo, la reserva funciona como antes y `tipo_reserva_id` y `precio_tipo` quedan nulos. Con tipo, la reserva guarda `tipo_reserva_id` y `precio_tipo` (el precio del tipo en ese momento).
  * **Por persona:** todas las personas, DNI de socios y descuentos, con el precio del tipo como precio base multiplicado por las noches de la estadía (una jornada si se viene por el día, Issue 31.1). Es la misma cuenta que `POST /reservas/cotizar`.
  * **Por unidad:** se envían `titular` y `cantidad_personas` en lugar de `personas`, y opcionalmente `dni_titular`; no se guardan filas de personas. `monto_total` = precio de la unidad × noches. Si el `dni_titular` es de un socio vigente se aplica el descuento de socio sobre ese total y la reserva guarda `dni_titular` y `descuento_pct` (Issue 31.2); con un DNI que no valida responde 422 y no se guarda nada. Un DNI en blanco se trata como si no se hubiera enviado. Se exige al menos una noche.
  * **Unidades:** se cuentan noche por noche (una reserva del 10 al 12 ocupa las noches del 10 y del 11). Cuentan las confirmadas, finalizadas, en alerta y las pendientes dentro del plazo de pago. Si en alguna noche están todas ocupadas, devuelve 409. Sin `cantidad_unidades` no hay límite. La fila del tipo se bloquea hasta el commit, para que dos pedidos simultáneos no se lleven la última unidad.
  * **Capacidad:** las personas de una reserva por unidad cuentan para la capacidad total del camping como cualquier otra.
* **Manejo de Errores:** Devuelve código HTTP 400 si la petición supera el límite máximo calculado por `capacity_service.py`, 409 si no quedan unidades del tipo, o 422 si la validación falla (datos mal formados, tipo inexistente o desactivado, datos que no corresponden a la forma de cobro, o más personas que el máximo del tipo o el máximo general).
* **Lógica Interna:** Acciona `PricingService.cotizar`, la misma función que usa `POST /reservas/cotizar`, con los descuentos activos de la tabla `descuentos`; por eso el `monto_total` es igual al total cotizado con las mismas personas. La reserva y todas sus personas se guardan en la misma transacción: si falla alguna, no se crea nada.
* **`GET /reservas/mias`**
* **Descripción:** Devuelve solo las reservas del usuario autenticado (`ReservaDetalle[]`), ordenadas por fecha de ingreso descendente. Incluye las personas de cada reserva y `cantidad_socios` (cuántas personas tienen condición `socio`).
* **Seguridad:** Exige sesión (401 sin token o con token inválido). El usuario sale del token; no existe ningún parámetro para pedir las reservas de otro. Las reservas hechas sin cuenta no aparecen en ningún listado personal.
* **`GET /reservas/{id}/qr`**
* **Descripción:** Devuelve el QR de acceso de la reserva como imagen PNG descargable (`Content-Disposition: attachment`). Es el mismo QR del correo de confirmación: el `jti` se guarda en `reservas.jwt_jti` al confirmar el pago y la descarga usa ese mismo valor, así cada reserva tiene un único QR válido. Las reservas pagadas antes de guardar el `jti` reciben uno la primera vez que se descarga el QR.
* **Seguridad:** Exige sesión (401 sin token). Si la reserva no existe o es de otro usuario, devuelve 404; si no está pagada o fue cancelada, 403.
* **`GET /reservas/{id}/qr-pago?payment_id=...`**
* **Descripción:** El mismo QR que `GET /reservas/{id}/qr`, pero sin sesión. Lo usa la pantalla `/pago/exito`, que recibe de Mercado Pago la reserva (`external_reference`) y el pago (`payment_id`). Así lo pueden descargar también los visitantes, que reservan sin cuenta.
* **Seguridad:** Con el id de la reserva no alcanza: el `payment_id` tiene que estar registrado en la tabla `pagos`, aprobado y a nombre de esa reserva.
* **Respuestas:**
  * 200: PNG del QR (`Content-Disposition: attachment`).
  * 409 ("Tu QR todavía se está generando..."): el aviso de Mercado Pago todavía no llegó, el pago sigue en proceso o la reserva todavía no se confirmó. Se puede reintentar.
  * 404: la reserva no existe, o el pago es de otra reserva o no está aprobado.
  * 403: la reserva fue cancelada.
  * 422: falta `payment_id` o el id de la reserva no es válido.
* **`GET /reservas/`**
* **Descripción:** Listado de la pantalla Gestión de reservas del panel (Issue 23.3). Las más nuevas primero.
* **Seguridad:** Solo `ADMIN` (`require_role`): sin token devuelve 401 y con otro rol, 403.
* **Parámetros Query (todos opcionales y combinables):**
  * `skip` (desde 0) y `limit` (de 1 a 100, por defecto 10): paginación.
  * `estado`: estado de pago (`Pendiente`, `Pagado` o `Cancelado`). `estado_reserva`: estado de la reserva (`Pendiente`, `Confirmada`, `Cancelada`, ...). Se envía el texto tal como aparece en la respuesta.
  * `fecha_desde` y `fecha_hasta` (`AAAA-MM-DD`, ambas incluidas): filtran por fecha de ingreso.
  * `tipo_cliente`: `socio` (la hizo una cuenta con sesión o el titular se cargó como socio) o `visitante`.
  * `busqueda` (hasta 100 caracteres): titular (cada palabra, en cualquier orden), email o comienzo del número de reserva, con o sin `#`. No distingue acentos ni mayúsculas.
* **Respuesta (200 OK):** `{"total": 57, "items": [...]}`. `total` cuenta todas las reservas que cumplen los filtros (no solo la página) y cada ítem es la reserva con sus personas y `tipo_cliente`.
* Antes de responder cancela las pendientes con el plazo de pago vencido, igual que los demás listados.
* **`GET /reservas/{id}`**
* **Descripción:** Detalle de una reserva para el panel: todo lo del listado más `tipo_reserva_nombre`, `pagos` (cada pago de Mercado Pago con estado, monto, método, fechas y devolución si la hubo), `ya_ingreso` y `fecha_primer_ingreso` (UTC; nula si todavía no ingresó).
* **Seguridad:** Solo `ADMIN`. Devuelve 404 si la reserva no existe.
* **`/admin/descuentos`** (solo `ADMIN`: sin token devuelve 401 y con otro rol, 403)
* **`GET /admin/descuentos`:** Lista todos los descuentos, activos e inactivos.
* **`POST /admin/descuentos`:** Crea un descuento (201). Devuelve 409 si el código ya existe y 422 si algún valor es inválido.
* **`PUT /admin/descuentos/{id}`:** Modifica un descuento. Devuelve 404 si no existe y 422 si algún valor es inválido o los límites de edad quedan incoherentes. No hay endpoint para borrar.
* **`GET /usuarios/prueba`**
* **Descripción:** Endpoint auxiliar solo para desarrollo. Retorna un identificador de usuario válido para pruebas manuales (por ejemplo, armar un token y llamar a `GET /reservas/mias`). El frontend no lo usa: reservar no necesita `user_id`.
* **Seguridad:** Queda automáticamente deshabilitado si la variable `ENVIRONMENT` es igual a `production`.
* **`GET /disponibilidad`** (Issue 31.4)
* **Descripción:** Lugares ocupados y libres de cada día, para que la web de reservas muestre el cupo exacto antes de elegir fecha. Es público y de solo lectura: no pide sesión, no modifica nada y no devuelve ningún dato de las reservas, solo números.
* **Parámetros Query:** `desde` (AAAA-MM-DD, obligatorio; no puede ser anterior a hoy en hora de Argentina), `dias` (cuántos días consultar contando el primero; de 1 a 31, 7 por defecto) y `egreso` (opcional: calcula además la estadía de `desde` a `egreso`, con un máximo de `MAX_NOCHES_POR_RESERVA` noches).
* **Regla del cupo:** Usa `CapacityService`, la misma que valida la reserva. El cupo se mide en personas y no cuentan las reservas canceladas ni las pendientes con el plazo de pago vencido. `cupo_maximo` es lo que se vende por la web (la capacidad sin el buffer offline). `lugares_ocupados_por_dia` cuenta cada día por separado, incluidos el día de ingreso y el de egreso de cada reserva (igual que `lugares_ocupados`); la estadía se calcula con `lugares_ocupados` sobre todo el rango, igual que al reservar, no como el máximo de un día.
* **Respuesta (200 OK):**
```json
{
  "cupo_maximo": 40,
  "dias": [
    { "fecha": "2026-12-20", "ocupados": 12, "disponibles": 28, "completo": false },
    { "fecha": "2026-12-21", "ocupados": 40, "disponibles": 0, "completo": true }
  ],
  "estadia": { "ingreso": "2026-12-20", "egreso": "2026-12-22", "ocupados": 40, "disponibles": 0, "completo": true }
}
```
`estadia` es `null` si no se envió `egreso`. `disponibles` nunca es negativo, aunque la ocupación supere el cupo.
* **Errores:** 422 si la fecha es anterior a hoy o está mal escrita, si falta `desde`, si `dias` está fuera de 1 a 31, si `egreso` es anterior a `desde` o si la estadía supera el máximo de noches. Un día completo no se puede reservar: `POST /reservas` lo sigue rechazando por cupo, aunque alguien lo pida directo.
* **`POST /contacto`** (Issue 31.5)
* **Descripción:** Envía el mensaje del formulario de Contacto de la web al correo del camping con Resend. Es público (no pide sesión).
* **Request Body (`ContactoSolicitud`):** `nombre` (mismas reglas que el nombre de una persona de la reserva: solo letras, espacios, puntos, apóstrofes y guiones, sin saltos de línea), `email` (`EmailStr`) y `mensaje` (de 10 a 2000 caracteres; admite saltos de línea y no caracteres de control). Los espacios de los bordes se recortan.
* **Destinatario:** Sale siempre de `CONTACTO_EMAIL_DESTINO`, nunca de lo que manda el frontend. El correo usa `CONTACTO_EMAIL_REMITENTE` como remitente, lleva el asunto "Consulta desde la web de {nombre}" y su `reply_to` es el email del visitante, así el camping responde directo. El contenido del visitante se escapa en el HTML.
* **Límite de envíos:** en memoria del proceso, con ventana deslizante: 5 mensajes cada 10 minutos por visitante (IP) y 30 por hora en total entre todos. Con `CONTACTO_IP_DESDE_PROXY=true` (Render) la IP es el último valor de `X-Forwarded-For`, el que agrega el proxy; sin proxy se ignora ese encabezado. Los mensajes rechazados por validación no gastan el límite.
* **Respuestas:** 202 con `{"mensaje": "¡Mensaje enviado! Te vamos a responder por correo lo antes posible."}`, solo si Resend aceptó el envío. 422 si algún dato es inválido (no envía nada). 429 si superó el límite, con `Retry-After` y el tiempo de espera en `detail`. 502 si Resend falló (el error se registra sin la clave y al visitante no se le muestra nada interno). 503 si `CONTACTO_EMAIL_DESTINO` está vacío.


## 4. Endpoints de Sincronización Offline

Rutas operativas que soportan el comportamiento *offline-first* de la Progressive Web App en la barrera de acceso.

### `GET /api/v1/sincronizacion/bootstrap`

* **Tag:** Sincronización Offline.
* **Seguridad:** JWT con rol `SEGURIDAD` o `ADMIN`. Sin token responde 401 y con otro rol, 403.
* **Descripción:** Entrega la configuración inicial y la lista de reservas canceladas que la PWA usa para rechazar QR sin conexión.
* **Parámetros Query:** `page` (desde 1) y `limit` (de 1 a 1000, por defecto 1000). Fuera de rango responde 422.
* **Respuesta Exitosa (200 OK):**
```json
{
  "blacklist": ["3f2b8c1e-5d4a-4b6f-9a7e-1c2d3e4f5a6b"],
  "configuracion": {
    "capacidad_maxima": 50,
    "buffer_seguridad": 5
  },
  "clave_publica": "<clave pública de verificación ES256>",
  "pagina_actual": 1,
  "tiene_mas_paginas": false
}

```

`blacklist` trae los ids de las reservas `CANCELADA` cuya fecha de egreso es hoy o posterior (fecha de Buenos Aires), ordenadas por id para que recorrer las páginas no repita ni pierda ninguna. Las reservas en `ALERTA_CLONACION` no entran: una alerta es una sospecha, no una cancelación.

`capacidad_maxima` y `buffer_seguridad` salen de la configuración del camping guardada desde el panel. El buffer se envía en personas: el porcentaje de la capacidad redondeado hacia arriba.


### `POST /api/v1/ingresos/bulk-sync`

* **Tag:** Ingresos y Sincronización.
* **Seguridad:** Requiere el JWT de sesión de un usuario con rol `SEGURIDAD` (Header: `Authorization: Bearer <token>`). Emite código 401 si no hay un token válido o está vencido, y 403 si el usuario tiene otro rol (incluido `ADMIN`). En ambos casos no se procesa el lote.
* **Descripción:** Recibe en lote los ingresos registrados por la PWA sin conexión. Procesa el arreglo verificando cada reserva, detectando duplicidades y efectuando un *commit* único.
* **Request Body (`SyncIngresosRequest`):** Cada ingreso es de tipo `QR` o `MANUAL`. Los dos llevan `cantidad_personas`: en un QR es la que trae su payload (si un registro viejo de la cola no la trae, se guarda 1) y en uno manual es la que anota el guardia, junto con el monto cobrado.
```json
{
  "ingresos": [
    {
      "tipo_ingreso": "QR",
      "jti": "abc-123",
      "reserva_id": "3f2b8c1e-5d4a-4b6f-9a7e-1c2d3e4f5a6b",
      "fecha_escaneo": "2026-10-03T14:22:05Z",
      "cantidad_personas": 4,
      "dispositivo_id": "dispositivo-A"
    },
    {
      "tipo_ingreso": "MANUAL",
      "jti": "manual-7c1d…",
      "fecha_escaneo": "2026-10-03T14:25:00Z",
      "cantidad_personas": 2,
      "monto_cobrado": 4500.50,
      "forma_pago": "TRANSFERENCIA",
      "nombre": "Visitante Efectivo",
      "dni": "30123456",
      "dnis_socios": ["30123456"],
      "dispositivo_id": "dispositivo-A"
    }
  ]
}

```

* **Respuesta Exitosa (200 OK):**
```json
{
  "procesados": 2,
  "conflictos": 0,
  "sincronizados_jti": ["abc-123", "manual-7c1d…"],
  "errores": []
}

```

Un registro inválido va a `errores` (`indice`, `jti`, `motivo`) y no frena el resto del lote.

Campos de un ingreso `MANUAL`:

* `monto_cobrado`: número (nunca texto con puntos de miles), con hasta 2 decimales; se guarda como `NUMERIC(10, 2)`. La PWA muestra el monto con formato es-AR (`100.000,50`), pero envía `100000.5` (Issue 28.5).
* `forma_pago`: `EFECTIVO` (por defecto, para las colas de una PWA anterior) o `TRANSFERENCIA`.
* `reserva_id`: solo en el manual con reserva (Issue 29.1). Su `jti` es el del QR de la reserva y pasa por las mismas reglas que un ingreso con QR: reserva existente, vigencia y duplicados.
* `dni`: opcional (puede venir vacío; se guarda `NULL`). Máximo 20 caracteres.
* `dnis_socios`: DNI de las personas a las que el guardia aplicó el descuento de socio (hasta 50). El servidor los revisa con la misma regla que `GET /socios/validar/{dni}`, juzgando el vencimiento a la fecha del ingreso y no a la de la sincronización. Si alguno no es socio, está dado de baja o tiene la cuota vencida, el ingreso se guarda igual y se escribe el detalle en `socio_no_valido` (por ejemplo `DNI 30123456: cuota vencida; DNI 30999999: no figura como socio`); nunca se rechaza el ingreso ni el lote. Los DNI repetidos se cuentan una vez. Los ingresos de colas anteriores no traen el campo.

Reglas de cada registro:

* `fecha_escaneo` tiene que traer zona horaria; se guarda en UTC. Sin zona, el registro va a `errores` (ver [zonas-horarias.md](./zonas-horarias.md)).
* Un ingreso con reserva (QR o manual con reserva) solo se acepta si el día de `fecha_escaneo` en Buenos Aires está dentro de la estadía de la reserva, de `fecha_ingreso` a `fecha_egreso`, con los dos extremos incluidos (Issue 28.1). Se compara con las fechas de la reserva guardada en la base, no con las del token, y con la hora real del escaneo y no la de llegada del lote. Si no cumple, el registro va a `errores` con un motivo como `QR fuera de fecha: se escaneó el 2026-10-05 y la reserva es del 2026-10-01 al 2026-10-03.` y no frena el resto del lote.
* El `jti` es único en la base. Si llega uno ya guardado:
  * desde el **mismo** `dispositivo_id`, es un reintento de red: se confirma en `sincronizados_jti` sin crear nada;
  * desde **otro** dispositivo, es un QR clonado: se guarda en `conflictos_sincronizacion`, la reserva pasa a `ALERTA_CLONACION` y el `jti` también se confirma, para que la PWA lo saque de su cola.

* **Manejo de Errores:** Retorna HTTP 500 realizando un *rollback* de todo el lote ante un fallo crítico en la base de datos.


## 5. Endpoints del Panel: Ocupación, Esperados, Configuración, Tipos de Reserva, Egresos, Cobros e Historial de Ingresos

Todos son solo para `ADMIN`: sin token devuelven 401 y con otro rol, 403. Las horas se guardan en UTC y los días se cuentan con la hora de Buenos Aires (ver `zonas-horarias.md`).

### `GET /api/v1/ocupacion`

* **Descripción:** Personas dentro del camping, capacidad máxima y buffer offline. Lo consume el monitor del inicio del panel.
* **Permisos:** `ADMIN` y `SEGURIDAD` (Issue 30.2). La PWA del guardia la pide después de sincronizar para reemplazar su contador local por la ocupación real. Con rol `CLIENTE` devuelve 403.
* **Cálculo:** Personas de todos los ingresos aceptados menos personas egresadas. Cuenta todos los movimientos y no solo los del día, porque hay estadías de varias noches. Nunca es negativa.
* **Qué no suma:** Los QR clonados mientras el incidente está pendiente (quedan en `conflictos_sincronizacion`) ni los ingresos que un administrador decidió no admitir (`admitido = false`, Issue 30.4). Un clon que se admite se guarda como ingreso y desde ahí suma.
* **Capacidad y buffer:** Salen de la configuración del camping (`GET/PUT /api/v1/admin/configuracion`). `buffer_offline` se informa en personas: el porcentaje de la capacidad redondeado hacia arriba.
* **Atraso:** Los ingresos que el guardia registra sin conexión se cuentan recién cuando la PWA los sincroniza.
```json
{ "ocupacion_actual": 32, "capacidad_maxima": 50, "buffer_offline": 5 }
```

### `GET /api/v1/admin/esperados`

* **Descripción:** Reservas y personas que se esperan hoy y todavía no ingresaron (Issue 23.2). Lo muestra el Inicio del panel junto a la ocupación.
* **Qué cuenta:** reservas `PAGADO`, no canceladas, cuya estadía incluye hoy (de `fecha_ingreso` a `fecha_egreso`, ambas incluidas, con la fecha de Buenos Aires) y sin ningún ingreso registrado. No se suman a `ocupacion_actual`.
```json
{ "reservas": 3, "personas": 9 }
```

### `GET /api/v1/admin/configuracion`

* **Descripción:** Cupo máximo del camping, porcentaje de buffer offline, máximo de personas por reserva y reglas de cancelación (Issue 22.1), tal como están guardados en `configuracion_camping`. Si la fila no existe, se crea con los valores del `.env`.
* **Respuesta Exitosa (200 OK):**
```json
{ "capacidad_total": 50, "porcentaje_buffer_offline": 20, "max_personas_por_reserva": 10, "dias_cancelacion": 1, "porcentaje_devolucion": 100, "porcentaje_buffer_recomendado": 20 }
```
* `porcentaje_buffer_recomendado` es la sugerencia que muestra el formulario (20 %, que equivale a 10 lugares sobre 50); no se guarda.

### `PUT /api/v1/admin/configuracion`

* **Descripción:** Guarda los cinco valores juntos. Las reservas ya hechas no se modifican: si el cupo baja por debajo de lo reservado, se deja de vender hasta que se libere lugar.
* **Request Body (`ConfiguracionUpdate`):** `capacidad_total` (entero estricto entre 1 y 1.000.000), `porcentaje_buffer_offline` (entero estricto entre 0 y 100), `max_personas_por_reserva` (entero estricto mayor a 0, que no supere el cupo online), `dias_cancelacion` (entero estricto entre 0 y 365: hasta cuántos días antes del ingreso se puede cancelar; 0 = hasta el mismo día) y `porcentaje_devolucion` (entero estricto entre 0 y 100).
* **Cupo online:** `capacidad_total` menos el buffer en personas (`porcentaje × capacidad / 100`, redondeado hacia arriba). Es lo que se puede vender por la web; el resto queda para la puerta.
* **Errores:** 422 si algún valor es inválido o falta (no se guarda nada).
* **Respuesta Exitosa (200 OK):** La configuración guardada, con el mismo formato del `GET`.

### `GET /api/v1/descuentos`

* **Descripción:** Descuentos activos (Issue 29.4). Es público, igual que `GET /api/v1/tipos-reserva`: la PWA del guardia guarda una copia para calcular el monto del registro manual sin conexión. Usa la misma lectura que la cotización y la reserva, así que la copia no puede diferir de lo que cobra la web.
* **Respuesta:** lista de `{codigo, nombre, aplica_a, porcentaje, edad_min, edad_max}`. `edad_min` y `edad_max` son `null` en el descuento de socio. Los inactivos no se devuelven.

### `GET /api/v1/tipos-reserva`

* **Descripción:** Público, sin sesión. Lista los tipos de reserva activos, ordenados por precio y nombre.
* **Respuesta Exitosa (200 OK):**
```json
[{ "id": "uuid", "nombre": "Cabaña", "precio": 25000.0, "forma_cobro": "POR_UNIDAD", "max_personas": 6, "cantidad_unidades": 4 }]
```

### `GET /api/v1/admin/tipos-reserva`

* **Descripción:** Solo ADMIN. Lista todos los tipos, incluidos los desactivados, con el campo `activo`.

### `POST /api/v1/admin/tipos-reserva`

* **Descripción:** Solo ADMIN. Crea un tipo (`201 Created`).
* **Request Body (`TipoReservaCreate`):** `nombre` (2 a 80 caracteres), `precio` (número mayor a 0, hasta 2 decimales), `forma_cobro`, `max_personas` (entero estricto mayor a 0, que no supere el máximo general por reserva), `cantidad_unidades` (opcional; entero ≥ 1, solo en tipos por unidad) y `activo` (por defecto `true`).
* **Errores:** 409 si el nombre ya existe (sin distinguir mayúsculas), 422 si algún dato es inválido.

### `PUT /api/v1/admin/tipos-reserva/{id}`

* **Descripción:** Solo ADMIN. Modificación parcial: solo cambian los campos enviados. Desactivar es enviar `{"activo": false}`; las reservas que ya usan el tipo no se modifican. `cantidad_unidades: null` deja el tipo sin límite de unidades.
* **Errores:** 404 si el tipo no existe, 409 por nombre repetido, 422 si los datos son inválidos o si la forma de cobro y las unidades quedan incoherentes (un tipo por persona no lleva unidades).
* No hay endpoint para borrar.

### `POST /api/v1/egresos`

* **Descripción:** Registra una salida del camping.
* **Request Body (`EgresoCreate`):** `cantidad_personas` (entero, al menos 1) y `fecha_hora_egreso` (opcional, ISO 8601 con zona; si no se manda, se usa la hora en que llega el pedido).
* **Respuesta (201 Created):** El egreso guardado y `personas_dentro`, las personas que quedan después de registrarlo.
* **Manejo de Errores:**
  * 422 si la cantidad es menor a 1, si la hora no trae zona horaria o si está en el futuro (con 5 minutos de margen).
  * 409 si se quiere egresar más gente de la que hay dentro; el mensaje indica cuántas personas hay.
* **Concurrencia:** Un candado de PostgreSQL (`pg_advisory_xact_lock`) evita que dos egresos simultáneos se validen contra la misma ocupación.

### `GET /api/v1/admin/cobros`

* **Descripción:** Lo cobrado por día, separado en efectivo, transferencia y Mercado Pago, con los totales del período.
* **Parámetros Query:** `desde` y `hasta` (AAAA-MM-DD, ambos incluidos). Sin fechas devuelve la última semana, contando hoy. El rango máximo es de 92 días; un rango invertido o más largo devuelve 422.
* **Efectivo:** `monto_cobrado` de los ingresos manuales pagados en efectivo, en el día en que se escaneó el ingreso. Los ingresos anteriores a la forma de pago (sin dato) cuentan como efectivo.
* **Transferencia:** `monto_cobrado` de los ingresos manuales pagados por transferencia, en el mismo día.
* **Mercado Pago:** Solo pagos de la tabla `pagos` con estado `approved`, en el día de la aprobación (o el de creación, si no hay fecha de aprobación). Si un pago se reembolsa entero, cambia de estado y deja de contarse. En una devolución parcial (cancelación con menos del 100 %) Mercado Pago lo deja aprobado, así que se cuenta el monto menos lo devuelto.
* **Respuesta (200 OK):** Incluye todos los días del rango, también los que no tuvieron cobros.
```json
{
  "desde": "2026-11-03",
  "hasta": "2026-11-04",
  "total_efectivo": 2000.0,
  "total_transferencia": 3000.0,
  "total_mercado_pago": 20000.25,
  "total": 25000.25,
  "dias": [
    { "fecha": "2026-11-03", "efectivo": 2000.0, "transferencia": 3000.0, "mercado_pago": 15000.0, "total": 20000.0 },
    { "fecha": "2026-11-04", "efectivo": 0.0, "transferencia": 0.0, "mercado_pago": 5000.25, "total": 5000.25 }
  ]
}
```


### `GET /api/v1/admin/ingresos`

* **Descripción:** Ingresos aceptados por el servidor, del más nuevo al más viejo (Issue 26.6). Lo muestra "Historial de ingresos" del panel.
* **Parámetros Query:** `desde` y `hasta` (AAAA-MM-DD, días de Buenos Aires, ambos incluidos). Sin fechas, hoy; con una sola, ese día. Máximo 92 días; un rango invertido o más largo devuelve 422. `skip` (desde 0) y `limit` (1 a 100, 20 por defecto).
* **Qué no incluye:** los QR rechazados por clonación mientras el incidente está pendiente (quedan en `conflictos_sincronizacion`; si se admiten, aparecen como un ingreso web) ni los ingresos offline que todavía no se sincronizaron.
* **Campos:** `fecha_hora_ingreso` en UTC; `reserva_id` es `null` en los ingresos manuales; `tipo_cliente` es `socio` o `visitante`; `tipo_ingreso` es `web` (QR) o `manual`; `forma_pago` es `efectivo`, `transferencia` o `null` (en los ingresos con QR); `socio_no_valido` es el texto con los DNI de socios que no validaron al sincronizar (Issue 29.5) o `null`.
* **Detalle de cada fila (Issue 30.6):** además trae `titular` (el de la reserva en un ingreso web; el nombre que cargó el guardia en uno manual, o `null` en los manuales anteriores al registro del nombre), `dni` (el del guardia en un manual; el `dni_titular` de la reserva en un web, si lo guardó), `tipo_reserva` (nombre del tipo de la reserva: `null` en los manuales y en las reservas anteriores a los tipos), `monto_cobrado`, `dispositivo_id` y `admitido`. `monto_cobrado` es lo que cobró el guardia en un ingreso manual; en uno web es lo que Mercado Pago cobró de la reserva (pagos aprobados menos lo devuelto, el mismo criterio que `GET /api/v1/admin/cobros`), o `null` si no hay cobro registrado. Si una reserva tiene varios ingresos, cada fila muestra el mismo monto: es el de la reserva. `admitido` es `false` cuando un administrador resolvió un incidente de QR duplicado sin admitir ese ingreso (Issue 30.4): sigue en el historial como registro, pero no cuenta en la ocupación.
```json
{
  "desde": "2026-11-17",
  "hasta": "2026-11-17",
  "total": 1,
  "items": [
    {
      "id": "0b6f1c2e-5a1d-4f8e-9c3b-2d7e8a9f1b40",
      "fecha_hora_ingreso": "2026-11-17T03:30:00Z",
      "reserva_id": null,
      "personas": 3,
      "tipo_cliente": "visitante",
      "tipo_ingreso": "manual",
      "forma_pago": "transferencia",
      "socio_no_valido": null,
      "titular": "Marta Díaz",
      "dni": "28999111",
      "tipo_reserva": null,
      "monto_cobrado": 4500.0,
      "dispositivo_id": "a1b2c3d4-0000-1111-2222-333344445555",
      "admitido": true
    }
  ]
}
```


## 6. Endpoints de Pasarela de Pagos

Módulo encargado de la comunicación con los servidores de Mercado Pago (MP) y la acreditación de reservas.

* **`POST /api/payments/create`**
* **Descripción:** Configura el SDK de MP y genera la preferencia de pago. El `unit_price` que se envía es el `monto_total` guardado en la reserva; el cliente no manda ningún importe.
* **Vínculo:** Inyecta el UUID local de la reserva en el atributo `external_reference` de MP para garantizar trazabilidad. Configura el diccionario `back_urls` (rutas de éxito, fallo, pendiente) a partir de `FRONTEND_URL` y la `notification_url` a partir de `BACKEND_PUBLIC_URL`. Si `BACKEND_PUBLIC_URL` es una dirección local (`localhost`, `127.0.0.1`), la preferencia se crea sin `notification_url`.
* **Plazo:** La preferencia vence junto con la reserva (`expires` y `expiration_date_to`) y excluye los medios que se acreditan tarde (`ticket` y `atm`). Con el plazo vencido responde `409`. Si igual entra un pago aprobado de una reserva vencida, se confirma si hay cupo; si no, se reembolsa con la API de reembolsos de Mercado Pago y se avisa al titular por correo.
* **`POST /api/payments/webhook`**
* **Descripción:** Ruta de escucha asíncrona para notificaciones de MP.
* **Seguridad y Lógica:** Valida la firma `x-signature` del aviso con `MERCADOPAGO_WEBHOOK_SECRET` (HMAC-SHA256 sobre el `data.id` de la URL, el `x-request-id` y el `ts`); si no es válida responde `401` y no procesa nada. Para prevenir *spoofing*, ignora el contenido del aviso y ejecuta un `payment().get()` contra la API de MP. Si está "approved" y el importe cobrado coincide al centavo con el `monto_total`, actualiza atómicamente la reserva a estado `PAGADO` en PostgreSQL y dispara la emisión del código QR y correo mediante `BackgroundTasks` devolviendo inmediatamente `200 OK` a MP. Si el importe no coincide, la reserva no se confirma y el pago queda en la tabla `pagos` para revisarlo. Un pago rechazado deja la reserva pendiente.
* **`GET /api/payments/reconcile/{reserva_id}`**
* **Descripción:** Mecanismo de contingencia para operaciones huérfanas o fallos de webhook.
* **Acceso:** Requiere sesión (`Authorization: Bearer <token>`). Solo la puede pedir el dueño de la reserva o un `ADMIN` (`401` sin sesión, `403` para otro usuario). Las reservas sin cuenta solo las puede verificar un `ADMIN`.
* **Lógica Interna:** Utiliza el método `.search()` del SDK de MP filtrando por el `external_reference`. Si detecta un pago exitoso omitido localmente, ejecuta la misma confirmación que el webhook (incluida la comparación del importe). Responde `status`: `reconciliado`, `pendiente`, `importe_distinto` u `ok` (la reserva ya no estaba pendiente).
* **`GET /api/payments/estado/{reserva_id}?payment_id=...`**
* **Descripción:** Estado real del pago al volver de Mercado Pago. Lo usa la pantalla `/pago/exito`, también para los visitantes que reservan sin cuenta, así que no exige sesión.
* **Seguridad:** No confía en los datos de la URL: consulta el pago con `payment().get()` y comprueba que su `external_reference` sea la reserva pedida. Si la reserva no existe, el pago no existe o es de otra reserva, responde `404`. Si Mercado Pago no responde, `503`.
* **Lógica Interna:** Registra el pago en la tabla `pagos` y, si está aprobado y la reserva sigue pendiente, la confirma con la misma función que el webhook y la reconciliación (`confirmar_pago`). Por eso consultarlo varias veces (por ejemplo, al recargar la pantalla) no confirma ni manda el correo dos veces.
* **Respuesta (200 OK):** `{"estado": "...", "mensaje": "...", "reserva": {"id", "codigo", "fecha_ingreso", "fecha_egreso", "cantidad_personas"}}`, sin datos personales. `estado` es `confirmada`, `en_proceso` (el pago todavía no se aprobó o falta confirmarlo; la pantalla vuelve a consultar cada 3 segundos durante un minuto), `rechazado`, `cancelada` o `revision` (el importe cobrado no coincide).
* **`GET /api/payments/test-user`**
* **Descripción:** Auxiliar de desarrollo; responde `404` cuando `ENVIRONMENT=production`.


## 7. Dominios de Autenticación y Seguridad

FastAPI gestiona dos tipos de llaves criptográficas completamente separadas para evitar exposición sistémica.

* **Sesiones de API (HS256):** El sistema utiliza la variable `AUTH_SECRET_KEY` (criptografía simétrica) para firmar los tokens de los administradores y personal de barrera. Se verifica internamente en el backend.
* **Códigos QR de Acceso (ES256):** El sistema utiliza un par asimétrico de llaves de curva elíptica. El backend emplea la `JWT_PRIVATE_KEY` de manera exclusiva para emitir y firmar las credenciales QR. La `VITE_PUBLIC_KEY` se extrae mediante `/bootstrap` y permite a la aplicación PWA verificar la autenticidad matemática de los QRs sin capacidad de emitir nuevos.


### `POST /auth/login`

* **Tag:** Autenticación.
* **Descripción:** Inicia sesión con DNI o correo electrónico (Issue 13.1). No hay registro público: las cuentas las crea el administrador (`POST /admin/socios`) o el seed.
* **Request Body (`LoginRequest`):** `identificador` (si contiene `@` se busca por correo, sin distinguir mayúsculas; si no, por DNI; se recortan los espacios) y `password`.
* **Respuesta (200 OK, `LoginResponse`):** `access_token`, `token_type` (`bearer`), `expires_in` (segundos) y `usuario` (`UsuarioSesion`: `id`, `nombre`, `email`, `dni`, `rol`, `is_socio`, `membresia_vigente`, `membresia_vence`). Nunca incluye el hash de la contraseña.
* **Quién puede entrar:** el administrador, el guardia y los socios activos, tengan o no la cuota al día (así pueden ver su estado). No entran los usuarios dados de baja ni un cliente que no es socio.
* **Errores:** 401 con el mismo mensaje, "Credenciales inválidas", para cualquier falla: usuario inexistente, contraseña incorrecta, cuenta dada de baja o cliente que no es socio. Si el usuario no existe igual se compara la contraseña contra un hash ficticio, para que el tiempo de respuesta no revele qué DNI o correos están registrados. 422 si falta algún campo.
* **Contraseñas:** se guardan con bcrypt. Mínimo 8 caracteres y máximo 72 bytes (límite del algoritmo).

### `GET /auth/me`

* **Seguridad:** Exige sesión (401 sin token, o con un token inválido o vencido).
* **Descripción:** Devuelve el `UsuarioSesion` del usuario del token. `membresia_vigente` se calcula en el momento con la regla única de vigencia, así que la pantalla siempre ve el estado actual.

### Token de sesión y permisos por rol

* **Token:** JWT HS256 firmado con `AUTH_SECRET_KEY`, con los claims `sub` (id del usuario), `rol`, `iat` y `exp`. Dura `AUTH_TOKEN_EXPIRE_MINUTES` (60) para clientes, socios y administradores, y `GUARD_TOKEN_EXPIRE_HOURS` (168, siete días) para el guardia, que puede trabajar varios días sin conexión.
* **Dependencias (`core/dependencies.py`):**

| Dependencia | Qué hace |
|---|---|
| `get_current_user` | Devuelve el usuario del token. 401 sin token o con un token inválido, vencido, de otro algoritmo o con un `sub` que no sea un UUID, y si el usuario no existe o está dado de baja. |
| `get_current_user_optional` | Igual, pero sin token devuelve `None`. Con un token inválido o vencido responde 401 (no lo trata como visitante). La usa `POST /reservas`. |
| `require_role(*roles)` | Acepta uno o varios roles. 403 si el rol del usuario no está entre ellos. Declararla sin roles es un error de programación (`ValueError`). |

* **El rol sale de la base:** se lee en cada petición. El claim `rol` del token solo sirve para decidir qué pantallas mostrar; no da ni quita permisos. Si el rol de un usuario cambia, rige desde la petición siguiente con el mismo token.
* **Quién accede a qué:** `ADMIN` a las rutas de administración (`/admin/...`, `GET /reservas/`, ocupación, egresos y configuración); `SEGURIDAD` a `POST /api/v1/ingresos/bulk-sync` (el `ADMIN` recibe 403); `SEGURIDAD` y `ADMIN` a `GET /api/v1/sincronizacion/bootstrap`; cualquier usuario con sesión a lo suyo (`GET /reservas/mias`, `GET /auth/me`).

## 8. Socios y Membresías

Todas las rutas de `/admin/socios` exigen rol `ADMIN`.

| Método y ruta | Qué hace |
|---|---|
| `GET /socios/padron` | Solo `SEGURIDAD` y `ADMIN`. Lista `{dni, membresia_vence}` de los socios activos, incluidos los de cuota vencida y los que no tienen vencimiento cargado (`membresia_vence` null, que el servidor juzga como cuota vencida). Los dados de baja no figuran. La PWA del guardia la guarda para verificar socios sin conexión (Issue 29.5). |
| `GET /socios/validar/{dni}` | Público. Responde `valido` y, si no vale, el `motivo`: `NO_EXISTE`, `NO_ES_SOCIO` (también para los dados de baja) o `CUOTA_VENCIDA`. |
| `GET /admin/socios?buscar=&estado=` | Padrón. `buscar`: comienzo del DNI (acepta puntos) o palabras del nombre, sin importar acentos ni mayúsculas. `estado`: `vigente`, `vencida` o `baja`. Sin parámetros devuelve todos. |
| `POST /admin/socios` | Alta de un socio (Issue 13.4). Se crea siempre con rol `CLIENTE` y `is_socio = true`; un `rol` o `is_socio` enviado en el body se ignora. Pide `nombre`, `dni` (7 u 8 dígitos), `email`, `password` (8 a 72 bytes, no se recorta) y `membresia_vence` (obligatoria). Responde 201 con el socio, sin la contraseña. |
| `PUT /admin/socios/{id}` | Corrige `nombre`, `dni` o `email`. Aplica solo los campos enviados; cualquier otro (por ejemplo `membresia_vence` o `activo`) da 422. |
| `POST /admin/socios/{id}/renovar` | Body `{"membresia_vence": "AAAA-MM-DD"}`, con fecha de hoy o posterior. |
| `POST /admin/socios/{id}/baja` | Baja lógica (`activo = false`). |
| `POST /admin/socios/{id}/reactivar` | Deshace la baja sin tocar el vencimiento. |

Códigos: **404** si no existe o no es socio; **409** si choca con el estado actual (DNI o email repetido, renovar o dar de baja a un dado de baja, reactivar a un activo); **422** si los datos están mal formados.

## 9. Alertas de Clonación

Las tres rutas exigen rol `ADMIN`.

* **`GET /api/v1/admin/alertas`:** reservas en `ALERTA_CLONACION`, con `reserva_id`, `titular`, `fecha_ingreso`, `fecha_alerta_clonacion` (cuándo se detectó, es la hora de sincronización) e `intentos` (Issue 30.3). Cada intento trae `id` (del ingreso o del intento rechazado), `tipo` (`aceptado` o `rechazado`), `personas`, `admitido` (`true` cuenta en la ocupación, `false` un administrador no lo admitió, `null` intento rechazado todavía sin decidir; un intento rechazado que se admitió pasa a figurar como ingreso `aceptado`), `fecha_escaneo` (la hora real del escaneo en la PWA, no la de sincronización) y `dispositivo_id` (`null` en ingresos anteriores a que se guardara el dispositivo). Van ordenados por `fecha_escaneo`, del más antiguo al más nuevo; el aceptado es el primero en llegar al servidor y puede no ser el primero en escanearse. Incluyen todos los intentos guardados de la reserva, también los de incidentes ya resueltos.
```json
{ "reserva_id": "…", "titular": "Ana Pérez", "fecha_ingreso": "2026-12-07", "fecha_alerta_clonacion": "2026-12-07T18:30:00+00:00",
  "intentos": [
    { "tipo": "aceptado",  "fecha_escaneo": "2026-12-07T14:02:10+00:00", "dispositivo_id": "a1b2c3d4-…" },
    { "tipo": "rechazado", "fecha_escaneo": "2026-12-07T14:20:45+00:00", "dispositivo_id": "9f8e7d6c-…" }
  ] }
```
* **`POST /api/v1/admin/alertas/{reserva_id}/resolver`:** el administrador decide a quién se admite (Issue 30.4). Body: `{"decision": "ambos" | "uno" | "ninguno", "intento_id": "...", "nota": "..."}`. `decision` es obligatoria. `intento_id` (el `id` de un intento del listado) es obligatorio con `uno` y no se envía con las otras dos; la nota admite hasta 500 caracteres. Qué hace cada decisión:
  * `ambos`: cada intento rechazado pasa a ser un ingreso real (con la hora y el dispositivo del escaneo, las personas que declaraba y sin `jti`, porque el del QR ya lo tiene el ingreso original). El ingreso que ya estaba sigue contando.
  * `uno`: solo cuenta el intento elegido (si es un intento rechazado se crea su ingreso); los demás quedan sin admitir.
  * `ninguno`: nadie cuenta. El ingreso que ya estaba se conserva con `admitido = false` y los intentos quedan rechazados; no se borra nada.

  La ocupación (`GET /api/v1/ocupacion`) suma solo los ingresos con `admitido = true`. Un intento rechazado anterior a esta versión, sin cantidad guardada, se admite como 1 persona. Después devuelve la reserva al estado que tenía antes de la alerta, ajustado al pago actual: si estaba pendiente y el pago entró mientras tanto, queda `CONFIRMADA`. Guarda en `resoluciones_alerta` quién resolvió, cuándo, la decisión (`decision`), el intento admitido con `uno` (`intento_admitido_id`) y la nota. Responde con `decision`, `intento_admitido_id` y `personas_admitidas` (las personas que cuentan por lo decidido en este incidente). Responde 404 si la reserva no existe, 409 si ya no está en alerta (por ejemplo, porque otro administrador la resolvió antes) y 422 si falta la decisión, si `intento_id` no corresponde a la decisión o si el intento no pertenece al incidente. El cambio es atómico: si algo falla no se modifica ni la ocupación ni la reserva.
* **`GET /api/v1/admin/alertas/historial`:** historial de incidentes de QR duplicado, pendientes y resueltos, del más nuevo al más viejo (Issue 30.5). Solo ADMIN. Parámetros opcionales: `estado` (`pendiente` o `resuelto`; sin valor, todos), `desde` y `hasta` (`AAAA-MM-DD`, días de Buenos Aires, ambos incluidos; se puede mandar uno solo) y `skip`/`limit` (por defecto 0 y 20, máximo 100). Los días se aplican a la fecha de detección; las resoluciones anteriores a que se guardara esa fecha no tienen el dato y quedan fuera cuando se filtra por fechas. Responde 422 si `desde` es posterior a `hasta` o si `estado` no es válido. Devuelve `{"total": N, "items": [...]}`; cada incidente trae `id` (el de la resolución; en un pendiente, el de la reserva), `estado`, `reserva_id`, `titular`, `fecha_deteccion`, `fecha_resolucion`, `resuelto_por_nombre`, `decision` (`ambos`, `uno`, `ninguno`, o `null` en un pendiente o en resoluciones anteriores a la 30.4), `nota` e `intentos` (con los mismos campos que el listado de alertas, ordenados por hora de escaneo). Los intentos de un incidente son los rechazados que se vincularon a su resolución (`conflictos_sincronizacion.resolucion_id`) más el ingreso original de cada QR; un intento que se admitió figura como el rechazado con `admitido = true`. En un incidente pendiente, los intentos son los que todavía no se decidieron.

## 10. Cancelación y Botón de Arrepentimiento

Las reglas (arrepentimiento por encima de la configuración del camping) están en la [Documentación Técnica](./technical_documentation.md), sección 11.

**Condiciones de cancelación** (respuesta de los dos `GET`):

```json
{
  "puede_cancelar": true,
  "dias_minimos": 7,
  "fecha_limite": "2026-11-20",
  "porcentaje_devolucion": 100,
  "monto_devolucion": 15000.0,
  "mensaje": null,
  "arrepentimiento": true
}
```

`mensaje` explica por qué no se puede cancelar (nulo si se puede). `arrepentimiento` es `true` cuando rige la devolución total; entonces `fecha_limite` es el último día del arrepentimiento y `dias_minimos` sigue siendo el de la configuración.

**Desde Mis reservas** (exigen sesión; 404 si la reserva no existe o es de otro usuario):

| Método y ruta | Qué hace |
|---|---|
| `GET /reservas/{id}/cancelacion` | Condiciones de cancelación de la reserva. |
| `POST /reservas/{id}/cancelar` | Cancela y devuelve por Mercado Pago. Responde la reserva cancelada más `monto_devuelto`, `devolucion_realizada` y `mensaje`. 422 si no se puede cancelar, con el motivo en `detail`. |

**Botón de arrepentimiento** (sin sesión):

| Método y ruta | Qué hace |
|---|---|
| `POST /arrepentimiento/solicitud` | Body `{"email": "..."}`. Siempre **202** con `{"mensaje": "Si hay reservas con ese email, te enviamos un correo con un enlace para cada una."}`; si hay reservas pagadas y próximas, manda un correo con un enlace por reserva. 422 si el email está mal formado. |
| `GET /arrepentimiento/condiciones?token=...` | Condiciones de la reserva del enlace. |
| `POST /arrepentimiento/confirmar` | Body `{"token": "..."}`. Igual que `POST /reservas/{id}/cancelar`, más `codigo_gestion` (el id de la reserva). 422 si no se puede cancelar, por ejemplo "La reserva ya está cancelada." al usar el enlace dos veces. |

Con un enlace vencido, las dos rutas con token responden **401** "El enlace venció. Pedí uno nuevo desde el botón de arrepentimiento."; con uno alterado o de otra reserva, **401** "El enlace no es válido. Pedí uno nuevo desde el botón de arrepentimiento.".
