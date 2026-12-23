# Guía de Pruebas (Testing y QA) 

Esta guía documenta la estrategia integral de aseguramiento de calidad (QA) y las suites de pruebas automatizadas y manuales implementadas. El proyecto utiliza herramientas especializadas para probar la criptografía, la lógica de negocio asíncrona y el comportamiento *offline-first* de la Progressive Web App (PWA).

## 1. Pruebas de Backend (`pytest`)

El backend implementa una suite de pruebas automatizadas utilizando `pytest` junto con `AnyIO` y `httpx.AsyncClient` para soportar la ejecución asíncrona de los tests de integración.

### 1.1. Seguridad y Motor Criptográfico

* Los tests unitarios ubicados en `modules/security/test_security_service.py` validan que los tokens generados con firmas legítimas devuelvan una coincidencia exacta de datos tras ser decodificados.

* Se evalúa la expiración temporal de los JWT, asegurando que el sistema rechace tokens vencidos lanzando explícitamente una `ExpiredSignatureError`.

* Se comprueba la validación estricta de esquemas Pydantic, asegurando que los *payloads* mal formados sean rechazados antes de llegar al proceso de firma matemática.

### 1.2. Lógica de Negocio y Endpoints de Integración

* Se desarrollaron tests asíncronos para simular el comportamiento de producción, orquestando las rutas de la API, los servicios de capacidad y las transacciones en PostgreSQL.

* Para evitar colisiones de integridad referencial (Error 500 por violaciones de clave foránea) durante ejecuciones en GitHub Actions, se implementó una función auxiliar que inyecta datos efímeros. Esta función crea un usuario temporal con DNI y correo aleatorio (UUID) justo antes de iniciar la simulación HTTP POST de una reserva.

* Se agregaron pruebas exhaustivas para los endpoints asíncronos de contingencia: `GET /api/v1/sincronizacion/bootstrap` (evaluando la paginación correcta) y `POST /api/v1/ingresos/bulk-sync` (evaluando lotes múltiples, reservas inexistentes e ingresos duplicados).

* Se testeó la idempotencia del script `security/generate_keys.py`, confirmando que no sobrescriba un par de claves ES256 preexistente.

### 1.3. Base de Datos Local y Datos de Prueba

* El script `seed.py` permite inicializar un estado base coherente borrando los registros en orden relacional inverso (primero reservas, luego usuarios) y generando usuarios de prueba y 15 registros de reservas para facilitar pruebas de desarrollo inmediatas.

### 1.4. Validación de Datos y Formularios (Schemas)
* Restricciones de Negocio: El archivo test_validacion_reservas.py evalúa de forma unitaria y a nivel API los límites de la reserva: el máximo de personas guardado en la configuración del camping (Issue 19.1) y `MAX_NOCHES_POR_RESERVA`, confirmando que la API rechace datos inválidos independientemente del frontend.

* Formatos y Saneamiento: Se verifica la correcta validación del EmailStr (mediante email-validator), la restricción de caracteres para el titular (solo letras, espacios, puntos, apóstrofes y guiones) y que la reserva ya no pida teléfono (se ignora si un cliente anterior lo envía), asegurando además que los espacios en blanco sean recortados.

* Fechas Relativas: Los tests de reservas (como test_reserva_normalizada.py) utilizan lógicas de fechas relativas a "hoy" (hora de Argentina) para evitar roturas temporales, asegurando que el ingreso no sea anterior a hoy y el egreso no sea anterior al ingreso.

* Ajustes de Capacidad: El test test_limite_de_capacidad se adaptó para inyectar y evaluar cantidades válidas (menores o iguales al máximo permitido) antes de forzar el fallo de aforo.

### 1.5. Tests sobre Totales de toda la Base (Ocupación y Cobros)

* La ocupación y el resumen de cobros suman todas las filas de `ingresos_fisicos`, `egresos_fisicos` y `pagos`, así que cualquier dato que haya quedado en la base cambiaría sus resultados.

* Por eso `test_ocupacion_api.py` y `test_cobros_api.py` usan el fixture `db_aislada`: abre una transacción, vacía esas tablas dentro de ella y reemplaza `get_db` para que los endpoints usen esa misma sesión. Con `join_transaction_mode="create_savepoint"`, los `commit()` de los endpoints no guardan nada y al final se deshace todo, por lo que la base local queda igual que antes.

* Los tests que crean filas sin esta transacción (por ejemplo, los de `bulk-sync` o egresos) deben borrar al terminar lo que crearon, incluidos los ingresos manuales, que no tienen reserva asociada.

### 1.6. Autenticación, Permisos y Cupo (Issue 13)

* **Login (`test_auth.py`):** ingreso con DNI y con correo (sin distinguir mayúsculas ni espacios), claims y duración del token (60 minutos, y 168 horas para el guardia), `GET /auth/me`, y que toda credencial inválida (usuario inexistente, contraseña incorrecta o muy larga, hash malformado) dé el mismo 401 sin revelar la causa.
* **Permisos (`test_autorizacion.py`):** las rutas de administrador responden 401 sin token, 403 con otro rol y 200 con `ADMIN`. Se prueba que el rol sale de la base y no del token, que se rechazan los tokens vencidos, sin firma, de otro algoritmo o con un `sub` inválido, y `require_role` con uno o varios roles. También cubre `bulk-sync`: 401 sin token o vencido, 403 para `ADMIN` y `CLIENTE` (sin guardar nada del lote) y 200 para el guardia.
* **Membresía y socios (`test_socios.py`, `test_admin_socios.py`):** los cuatro resultados de `GET /socios/validar/{dni}`, el borde del vencimiento con fecha fija (el día del vencimiento todavía vale), y el alta de socios (hash de la contraseña, 409 por DNI o correo repetido, 422 por datos inválidos y 401/403 según el rol). Un test verifica que Alembic tenga un único *head*.
* **Cupo (`test_capacity_service.py`):** casos límite de `lugares_ocupados` con una "hora actual" fija: canceladas, pendientes dentro y fuera del plazo, el límite exacto del plazo y un segundo después, plazo tomado de la configuración y solapamiento de fechas. `test_cupo_depende_del_estado_de_reserva_y_no_del_pago` lo comprueba por la API.
* **Fixtures:** los módulos que no prueban la autenticación usan `como_admin` o `como_guardia` (`conftest.py`), que reemplazan al usuario de la sesión solo durante el test y lo restauran al terminar.

### 1.7. Configuración y Tipos de Reserva (Issue 19)

* **Configuración (`test_configuracion_camping.py`):** lectura y edición de `GET` y `PUT /api/v1/admin/configuracion`, valores límite e inválidos (cupo, buffer entre 0 % y 100 %, máximo por reserva que no supere el cupo online), y 401/403 según el rol. También comprueba que la cotización y el monitor de ocupación usan los valores guardados; el bootstrap de la PWA se prueba en `test_sincronizacion_api.py`.
* **Tipos de reserva (`test_tipos_reserva.py`):** alta, edición parcial, desactivación, nombre repetido sin distinguir mayúsculas (409), coherencia entre forma de cobro y unidades, listado público solo con los activos, permisos, que no exista el borrado y que la base impida borrar un tipo con reservas.
* **Reserva según el tipo (`test_reserva_por_tipo.py`):** cada forma de cobro (por persona con descuentos, por unidad como precio × noches), precio del momento, máximo del tipo y máximo general, mínimo de una noche, unidades agotadas contadas noche por noche (el día de egreso libera la unidad; las canceladas y las pendientes vencidas no ocupan) y que las personas de una cabaña cuenten para la capacidad total.
* **Fixtures (`conftest.py`):** `configuracion_del_env` (automática, para toda la corrida) deja la configuración con los valores del `.env`, aunque se hayan cambiado desde el panel en la base local, y los restaura al terminar. `configurar_camping` cambia la configuración solo durante un test.

### 1.8. Cancelación de Reservas (Issue 22)

* **Cancelación (`test_cancelacion_reservas.py`):** Mercado Pago y el correo se reemplazan por dobles de prueba. Cubre dentro y fuera de plazo (con el mensaje exacto para 0, 1 y N días), el último día del plazo, otro usuario (404), sin token (401), reserva sin pagar, en alerta o con un ingreso registrado (422), reembolso total, parcial (solo el porcentaje, redondeado hacia abajo) y con 0 % (sin llamar a Mercado Pago), reembolso fallido (cancelada igual y `pendiente_revision`), cancelar dos veces (una sola devolución), cupo liberado, reserva en la lista de canceladas del bootstrap, QR que ya no se descarga y que un aviso posterior de Mercado Pago no la vuelve a confirmar. Los casos del arrepentimiento (Issue 25) están en el mismo archivo.
* **Reglas configurables (`test_configuracion_camping.py`):** `dias_cancelacion` entre 0 y 365, `porcentaje_devolucion` entre 0 y 100, valores por defecto (1 y 100) y que un camping creado sin esos campos los toma.
* **Devoluciones en otros módulos:** `test_plazo_de_pago.py` comprueba la marca de devolución del pago tardío (17.5) y `test_cobros_api.py`, que el resumen de cobros resta las devoluciones parciales.

### 1.9. Vigencia del QR al sincronizar (Issue 28.1)

* **`tests/test_ingresos_vigencia.py`:** `bulk-sync` acepta un QR escaneado dentro de la estadía de la reserva (con los dos extremos incluidos) y rechaza el de antes del ingreso o después del egreso, también en el manual con reserva. La estadía de las pruebas es de diciembre de 2099, para comprobar que se compara contra el día del escaneo (`fecha_escaneo`) y no contra la fecha de hoy. Cubre además que el rechazo no deja rastro ni pone la reserva en alerta, que el motivo dice el día escaneado y la estadía, que no frena al resto del lote, que reenviar un ingreso ya aceptado no se vuelve a validar y que el manual sin reserva no se ve afectado. Se ejecuta con `pipenv run pytest tests/test_ingresos_vigencia.py` desde `backend/`.
* **`security/test_security_service.py`:** el QR emitido lleva `dat` y `egr`, `egr` es obligatorio y un QR de un solo día puede tener el mismo valor en ambos.

### 1.10. Ocupación, Incidentes e Historial (Issue 30)

Se ejecutan desde `backend/`: `pipenv run pytest tests/test_ingresos_clonacion.py tests/test_ocupacion_api.py tests/test_admin_ingresos_api.py`.

* **30.2, `tests/test_ocupacion_api.py`:** el guardia (`SEGURIDAD`) puede consultar la ocupación, el cliente recibe 403, y lo que un guardia sincroniza aparece en la ocupación que ve el panel.
* **30.3 a 30.5, `tests/test_ingresos_clonacion.py`:**
  * *Intentos:* cada escaneo trae su hora real y su dispositivo; se ordenan por hora de escaneo y no de llegada, con el aceptado primero en un empate; un intento sin dispositivo no rompe el listado; cada incidente trae solo los intentos de su reserva, también cuando la misma reserva vuelve a entrar en alerta.
  * *Decisiones:* admitir ambos suma las personas de los dos; admitir solo el original deja la ocupación igual; admitir solo el clon resta el original y suma el clon; admitir ninguno resta y conserva el registro. Queda la auditoría (quién, cuándo y qué decidió), un conflicto viejo sin cantidad cuenta como 1, y un segundo incidente no vuelve a decidir los intentos del primero.
  * *Validaciones:* 422 sin decisión, con `uno` sin intento, con un intento enviado junto a `ambos` o `ninguno` y con un intento de otra reserva (sin cambiar nada); el reintento de un ingreso no admitido sigue siendo un reintento.
  * *Historial:* 401 y 403, pendientes y resueltos con sus datos, cada intento vinculado a su resolución, filtro por estado (422 si es desconocido), filtro por fechas con el día de Buenos Aires y los dos extremos incluidos, 422 si `desde` es posterior a `hasta`, orden del más nuevo al más viejo y paginación con un total que no depende de la página.
* **32.5, `tests/test_ingresos_clonacion.py` (deadlocks en `bulk-sync`):** `test_lotes_con_los_mismos_qr_en_orden_opuesto_no_se_bloquean_entre_si` lanza 2 y 4 lotes a la vez con `threading.Barrier`, todos con los mismos 30 QR pero en distinto orden (los pares de la primera a la última y los impares al revés). Comprueba que todos responden 200 sin errores, que cada QR queda con un solo ingreso y con un conflicto por cada otra tablet, que la ocupación sube solo por los ingresos que ganaron y que `sincronizados_jti` conserva el orden de cada lote. Sin el orden fijo de procesamiento falla por deadlock. `test_la_respuesta_conserva_el_orden_original_aunque_los_items_se_procesen_ordenados` comprueba que los `indice` de `errores` y el orden de `sincronizados_jti` son los del lote enviado, con un ítem inválido, una reserva inexistente y un ítem repetido.
* **30.6, `tests/test_admin_ingresos_api.py`:** titular, tipo de reserva y DNI de un ingreso web; que el monto cobrado no cuente pagos sin aprobar y reste lo devuelto (es la prueba que falla si se quita ese filtro); reservas sin pagos o sin tipo; que no se sumen pagos de otra reserva; nombre, DNI, forma de pago y monto de un manual; manual sin nombre; `admitido = false`; y varios ingresos de la misma reserva con el mismo monto.

### 1.11. Reservas con Personas, Descuentos y Cotización (Issue 14)

Se ejecutan desde `backend/`: `pipenv run pytest tests/test_reserva_personas.py tests/test_descuentos.py tests/test_descuentos_publicos_api.py tests/test_cotizacion.py tests/test_pricing_service.py tests/test_reservas_sin_cuenta.py tests/test_usuario_prueba.py`.

* **14.1, `tests/test_reserva_personas.py`:** se guardan los datos de todas las personas; cada una conserva su precio base, descuento y precio final; el monto total es la suma de lo que paga cada una; la respuesta devuelve las personas; un mismo DNI puede estar en reservas distintas; si falla el guardado de una persona no se crea nada (transacción única); al borrar la reserva se borran sus personas; el listado devuelve las personas y las reservas anteriores quedan sin ellas.
* **14.2, `tests/test_descuentos.py` y `tests/test_descuentos_publicos_api.py`:** sin token 401, con token inválido 401 y con un rol que no es administrador 403 (sin crear nada); el administrador lista, crea (por edad y para socios), modifica y activa o desactiva; no existe una ruta para borrar; el código se recorta pero no se acepta con mayúsculas y uno repetido devuelve 409. El endpoint público de descuentos devuelve solo los activos, con lo necesario para calcular y sin exponer ids ni pedir autenticación.
* **14.3, `tests/test_pricing_service.py` y `tests/test_cotizacion.py`:** el visitante paga el precio base, el socio recibe el descuento de la tabla (no de la configuración) y los límites de edad son inclusivos; los descuentos no se acumulan (se aplica el mayor y, en un empate, el de código menor); el importe se redondea por persona. `POST /reservas/cotizar` es público, detalla el precio de cada persona, no guarda ninguna reserva, no toma ningún importe del cliente y rechaza datos inválidos con 422; el total cotizado es el de la reserva y el que se manda a Mercado Pago.
* **14.4 y 14.5, `tests/test_reservas_sin_cuenta.py` y `tests/test_usuario_prueba.py`:** un visitante sin sesión puede reservar y la reserva se guarda sin usuario; con sesión queda asociada al usuario del token y el `user_id` que manda el cliente no se usa; un token inválido, vencido o de un usuario inexistente devuelve 401 y no crea la reserva; sin sesión se siguen validando los datos y controlando la capacidad, y el precio sale del backend; "Mis reservas" exige sesión. El usuario de prueba es idempotente y no está disponible en producción.

### 1.12. Pagos de Mercado Pago (Issues 17 y 21)

Se ejecutan desde `backend/`: `pipenv run pytest tests/test_registro_pagos.py tests/test_confirmacion_pago.py tests/test_confirmacion_pago_resend.py tests/test_avisos_autenticos.py tests/test_payments_reserva.py tests/test_plazo_de_pago.py tests/test_estado_pago_retorno.py tests/test_descarga_qr.py tests/test_pago_exitoso_integracion.py`.

* **17.1, `tests/test_registro_pagos.py`:** un pago aprobado queda registrado; uno repetido actualiza el mismo registro; uno rechazado se registra sin confirmar la reserva; la respuesta de Mercado Pago se guarda sin datos sensibles y se descartan los campos desconocidos; la reconciliación registra todos los intentos; el webhook y la reconciliación del mismo pago dejan una sola fila; un pago de una reserva inexistente se registra sin reserva; una respuesta sin id no se registra.
* **17.2, `tests/test_confirmacion_pago.py` y `tests/test_confirmacion_pago_resend.py`:** el webhook y la reconciliación confirman la reserva y envían el correo con el QR; un aviso repetido no reenvía el correo; el tipo del QR sale de las personas de la reserva; el correo lleva los datos de la reserva y el QR adjunto como PNG, firmado en un JWT; un pago rechazado no envía correo ni genera QR; si Resend falla, el pago igual queda confirmado.
* **17.3, `tests/test_avisos_autenticos.py`:** un aviso con firma válida se procesa y con firma inválida no; sin clave secreta configurada se rechazan los avisos; un importe distinto al de la reserva no confirma y registra el pago; la reconciliación exige sesión y solo la puede pedir el dueño de la reserva.
* **17.5 y direcciones de Mercado Pago, `tests/test_plazo_de_pago.py` y `tests/test_payments_reserva.py`:** el vencimiento es la fecha de la reserva más el plazo; solo se cancelan las pendientes fuera de plazo y una reserva dentro del plazo sigue ocupando cupo; la preferencia vence con la reserva y excluye el efectivo. Además, la preferencia cobra el monto guardado en la reserva y las direcciones (`back_urls`, `notification_url`, `auto_return`) salen de la configuración, sin direcciones fijas en el código: con el backend local no se envía `notification_url` y con el frontend local no se envía `auto_return`.
* **Retorno de Mercado Pago, `tests/test_estado_pago_retorno.py`, `tests/test_descarga_qr.py` y `tests/test_pago_exitoso_integracion.py`:** el estado del pago confirma la reserva una sola vez, no devuelve datos personales, ignora el pago de otra reserva y deja en revisión un importe distinto; el QR descargable usa el mismo `jti` que el del correo, solo lo descarga el dueño (o el visitante con un pago aprobado de esa reserva) y no existe para reservas sin pagar o canceladas; la integración de pago exitoso recorre el flujo completo.
* **21.1 y 21.2:** la prueba con las credenciales de prueba en el entorno publicado y el despliegue final se verifican a mano con las listas de comprobación de [deployment.md](./deployment.md); no tienen tests automáticos propios.

### 1.13. Botón de Arrepentimiento (Issue 25)

Se ejecutan desde `backend/`: `pipenv run pytest tests/test_arrepentimiento.py tests/test_cancelacion_reservas.py`.

* **25.1 y 25.2, `tests/test_arrepentimiento.py`:** un correo sin reservas recibe exactamente la misma respuesta que uno con reservas (no se puede averiguar qué correos existen) y no envía nada; uno con dos reservas recibe un enlace por reserva; solo se listan reservas pagadas y próximas; un correo inválido devuelve 422. El token válido devuelve las condiciones de la reserva y confirmar cancela solo la reserva del enlace; un token vencido, con la firma alterada o que no corresponde devuelve 401, uno de otra reserva no cancela la del mismo correo, un token reutilizado no devuelve el dinero dos veces y una reserva fuera de plazo no se cancela; el correo de cancelación informa el código de gestión y el correo del QR incluye el enlace al botón de arrepentimiento.
* **Plazo, `tests/test_cancelacion_reservas.py`:** los casos del arrepentimiento (reserva fuera de plazo, creada con una `fecha_reserva` de más de 10 días atrás) y de la cancelación del socio.
* **25.3:** el recorrido completo (solicitud, enlace por correo y confirmación) está en la sección 3.5.1.

### 1.14. Precios, Cupo y Contacto de la Web (Issue 31)

Se ejecutan desde `backend/`: `pipenv run pytest tests/test_reserva_por_tipo.py tests/test_pricing_service.py tests/test_descuento_socio_cabana.py tests/test_disponibilidad.py tests/test_contacto.py`.

* **31.1, `tests/test_reserva_por_tipo.py` y `tests/test_pricing_service.py`:** la carpa cobra precio × personas × noches y una jornada si es por el día; cotizar da lo mismo que crear la reserva; sin fechas se cobra una jornada; las fechas se controlan igual al cotizar y al reservar; sin tipo también se cobra por noche. El redondeo se hace por persona sobre el subtotal ya multiplicado.
* **31.2, `tests/test_descuento_socio_cabana.py`:** la cabaña sin DNI no tiene descuento; con el DNI de un socio vigente se descuenta sobre precio × noches y la reserva guarda el DNI y el porcentaje; un DNI en blanco se trata como no enviado; uno que no es socio vigente rechaza la reserva sin guardar nada (y con el mismo error al cotizar); una membresía que vence hoy todavía da descuento; el DNI del titular no se acepta junto con `personas`.
* **31.4, `tests/test_disponibilidad.py`:** un día sin reservas tiene todo el cupo libre, uno parcial informa la cantidad exacta y uno que llegó al cupo figura como completo; una ocupación mayor al cupo no da lugares negativos; sin indicar los días devuelve una semana; cada día coincide con `lugares_ocupados` de `CapacityService` (incluido el día de egreso); el cupo máximo es el que se vende por la web; las reservas canceladas y las pendientes vencidas no ocupan lugar y las pendientes dentro del plazo sí; la consulta no pide sesión, no modifica nada y no trae datos de las reservas; una fecha pasada, mal escrita o ausente, una cantidad de días fuera de límites, un egreso anterior al ingreso o una estadía más larga que el máximo devuelven 422; y un día completo también se rechaza al crear la reserva.
* **31.5, `tests/test_contacto.py`:** el envío con datos válidos responde 202; el correo lleva los datos del visitante, responde a él y va al destinatario de la configuración (no al que mande el frontend); el contenido se escapa en el HTML; los campos inválidos o ausentes se rechazan sin enviar; los espacios de los bordes se ignoran; si Resend falla no se informa éxito y la clave no aparece en respuestas, logs ni OpenAPI; sin destinatario configurado responde 503 y no envía. Cubre además el límite de envíos: se informa al superar el límite por visitante, los mensajes rechazados por validación no lo gastan, se libera al pasar la ventana, el tope global corta aunque cambie la IP y detrás del proxy se usa la última IP de `X-Forwarded-For`, no la que escribe el visitante (sin proxy se ignora).


## 2. Pruebas de Frontend (`vitest`)

La PWA emplea `vitest` para ejecutar pruebas unitarias y de integración que validan el comportamiento desconectado de la red, la criptografía en el navegador y el motor transaccional local.

### 2.1. Validación Criptográfica de QR

* Ubicada en `src/utils/security.test.ts`, la suite evalúa el motor `verifyQRToken` generando claves ES256 efímeras para cada test mediante `jose.generateKeyPair('ES256')`.

* Las aserciones verifican la detección de *tampering* (falsificación): utilizando funciones auxiliares para decodificar en Base64Url, se altera exclusivamente el contenido (ej. cambiando `cantidad_personas` de 2 a 5) manteniendo el encabezado y firma originales. El test comprueba que la librería rechaza el token al detectar inconsistencias matemáticas.

* Se confirma que un token con firma manipulada o con una fecha de expiración pasada (`exp` menor al reloj del sistema) retorna un acceso denegado (`null`).


### 2.2. Aislamiento y Listas Negras (IndexedDB)

* Se implementó la dependencia `fake-indexeddb` en el entorno de pruebas, ya que `jsdom` no implementa IndexedDB nativamente para soportar a Dexie.js.

* Ubicada en `src/services/accessValidationService.test.ts`, la suite comprueba la combinación del JWT con la verificación de revocación local, limpiando la tabla `db.blacklist` iterativamente mediante `afterEach` para evitar contaminación entre pruebas.

* Los tests asertan los estados `INVALID_TOKEN` (firma corrompida), `REVOKED` (identificador presente en la lista negra) y `VALID`.


### 2.3. Cola de Sincronización y Simulación Offline

* Ubicada en `src/services/dbService.test.ts`, la suite comprueba que la inserción de datos maneje un estricto orden cronológico (FIFO).

* El control de los tiempos simulados se realiza mediante `vi.useFakeTimers({ toFake: ['Date'] })`, limitándose a la clase `Date` para no colgar el *event loop* interno de `fake-indexeddb`.

* Ubicada en `src/services/syncService.test.ts`, se evalúa la tolerancia a fallos de red simulando un error `TypeError('Failed to fetch')` al registrar un ingreso. Se verifica que la excepción sea interceptada limpiamente y que el ingreso conserve el indicador `sincronizado: false`.

* El proceso de reintento mitiga un defecto de bloqueo conocido (donde `isSyncing` quedaba en verdadero permanentemente) reseteando `syncService.isSyncing = false` manualmente en el bloque `beforeEach` del test.

* **Tiempo máximo de `bulk-sync` (Issue 32.3):** el envío usa un `AbortController` con un tiempo máximo de 15 s (`TIEMPO_MAXIMO_BULK_SYNC_MS`, exportado). Está por encima del p99 esperado de un lote de 200 ingresos (8 s), para no cortar un envío válido que el servidor está terminando de confirmar, y por debajo de los 30 s de espera del pool de conexiones del backend. El temporizador se limpia y el candado `isSyncing` se libera siempre en un bloque `finally`. Los tests (describe "Tiempo máximo de espera de bulk-sync") simulan un `fetch` que nunca responde y comprueban que la señal se aborta a los 15 s y no antes, que el candado se libera, que la cola queda intacta, que el reintento reenvía los mismos jti y que la política 5 s, 15 s y 45 s se respeta con un aviso final de pausa. También comprueban que el temporizador queda limpio con una respuesta a tiempo, un 401 o un error de red.
* Estos tests simulan solo `setTimeout` y `clearTimeout` (`vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })`) y esperan al envío sin `vi.waitFor`, que adelanta el reloj simulado en cada chequeo y le quitaría exactitud a los tiempos.

### 2.4. Rutas Protegidas y Sesión (Issue 13.5)

* **`src/__tests__/rutasProtegidas.test.tsx`:** sin sesión, `/acceso` y `/admin` redirigen al login; con un rol incorrecto muestran "Acceso denegado" (y el enlace "Ir a mi pantalla" lleva a la del propio rol); con el rol correcto se entra. Cubre además el token vencido del guardia: con conexión se descarta y se pide el login, sin conexión la sesión se conserva, y para cualquier otro rol no se conserva.
* **`src/pages/admin/AdminRoutes.test.tsx`:** el panel solo se abre con `ADMIN`.
* **`src/services/syncService.test.ts`:** el lote viaja con el token en `Authorization`; sin sesión no se envía nada; un 401 conserva la cola, no reintenta y cierra la sesión; un 403 conserva la cola; y con un token nuevo la cola pendiente se sincroniza sin duplicar ingresos.

### 2.5. PWA del Guardia e Historial de Ingresos (Issue 26)

* **`src/hooks/useConexion.test.tsx`:** el contador sube al registrar ingresos y baja con `marcarComoSincronizados` sin que nadie le avise (IndexedDB en memoria); también eventos de red, `sync-status` y limpieza de listeners.
* **`src/services/dbService.test.ts` y `syncService.test.ts`:** alta en historial, recorte a 50 sin tocar la cola (con 51 ingresos), éxito parcial, envío de un ingreso que ya salió de la lista y hora de la última sincronización.
* **`src/db/db.migracion.test.ts`:** arma una base v3 con pendientes y montos, la abre con la v4 y comprueba que no se perdió nada.
* **Pantallas:** `HistorialAcceso`, `EstadoSincronizacion` (botón deshabilitado con motivo, envío, sesión vencida), `RegistroManual` (confirmación con el ID local) y `LayoutAcceso` (cinco opciones y `aria-current`).
* **`src/__tests__/rutasProtegidas.test.tsx`:** las cuatro rutas de la PWA por rol, sin conexión con el token vencido, y que `App` pone el título de la pestaña (si se pierde `<TituloDePagina />` en un merge, falla).
* **Backend (`tests/test_admin_ingresos_api.py`):** 401/403, hoy por defecto, bordes de medianoche de Buenos Aires, paginación sin filas repetidas, tipo de cliente y que un QR clonado no aparece. Usa `db_aislada`.

### 2.6. Tipos de Reserva en la Web y en el Panel (Issue 19)

* **`src/pages/Home.test.tsx`:** estados de carga, error con "Reintentar" y vacío; los tipos y precios vienen del backend (los tests usan nombres y precios que no existen en el frontend); 0 noches por persona y mínimo de una por unidad; máximo de personas del tipo.
* **`src/pages/Disponibilidad.test.tsx`:** resumen con el precio del tipo, total estimado de la cabaña y vuelta al inicio si faltan los datos.
* **`src/pages/ReservasPorUnidad.test.tsx`:** con un tipo por unidad se pide titular y cantidad, sin lista de personas; se cotiza y se reserva con esos datos, y se muestra el motivo del backend cuando no se puede cotizar.
* **`src/pages/admin/Configuracion.test.tsx`:** valores guardados, buffer recomendado, lugares online y para la puerta, validaciones y errores del backend.
* **`src/pages/admin/TiposReserva.test.tsx`:** carga, error y vacío, validaciones del formulario, errores del backend (409 y 422), edición y activar o desactivar sin borrado.

### 2.7. Cancelación en Mis Reservas y en el Panel (Issue 22)

* **`src/components/DialogoCancelacion.test.tsx`:** carga, condiciones dentro del plazo (fecha, porcentaje y monto), fuera de plazo con solo "Volver", confirmación con el botón deshabilitado mientras cancela, motivo del backend si la cancelación falla, error con "Reintentar", sin conexión y sesión vencida.
* **`src/pages/MisReservas.test.tsx`:** "Cancelar" solo en las próximas; al confirmar, la reserva pasa a "Canceladas" sin volver a pedir la lista.
* **`src/lib/misReservas.test.ts`:** las llamadas de cancelación (token, `POST`, motivo del 422, 404 y 401).
* **`src/pages/admin/Configuracion.test.tsx`:** el apartado "Cancelaciones" muestra, valida y guarda los dos valores, con el resumen para 0, 1 y N días.

### 2.8. Registro Manual (Issue 29)

* **`src/pages/RegistroManual.test.tsx`:** pantalla propia con confirmación, validaciones (nombre, monto, código) y, con reserva, código válido, ya ingresado, cancelado, de otro día y vencido. Sin reserva no se pide el DNI al principio.
* **`RegistroManual.sinReserva.test.tsx`, `RegistroManual.formaPago.test.tsx` y `RegistroManual.descuentos.test.tsx`:** tipo, noches y monto automático (con 0 noches una jornada, cabaña por noche), forma de pago guardada en el ingreso y descuentos por tramo de edad, con el tope de personas.
* **`RegistroManual.socios.test.tsx`:** marcar al titular, agregar y quitar socios acompañantes, DNI numérico y obligatorio al marcar, estados del padrón (vigente, vencida con y sin fecha, no figura, sin padrón), "aplicar el descuento de todas formas", DNI repetido, descuento de socio en cabaña y los DNI que viajan en `dnis_socios`.
* **`src/utils/montoManual.test.ts`:** precios por persona y por unidad, redondeo al centavo, el descuento más alto sin sumar, tramos y cabaña con socio.
* **`src/lib/padronSocios.test.ts`, `src/services/padronOffline.test.ts` y `LayoutAcceso.test.tsx`:** vigencia al día de Buenos Aires, formato del padrón, descargas que no pisan lo guardado y que `LayoutAcceso` descarga tipos, descuentos y padrón al abrir y al volver la conexión.
* **Backend:** `tests/test_socios_ingreso_manual.py` (padrón con vencidos y sin vencimiento, socio vigente, vencido, baja e inexistente señalados, varios DNI, ingreso sin DNI del titular y que nunca se rechaza el lote), `tests/test_descuentos_publicos_api.py` (solo activos, sin token) y `tests/test_admin_ingresos_api.py` (`forma_pago` y `socio_no_valido`).

### 2.9. Sesión, QR, Contraseña y Monto (Issue 28)

Se ejecutan desde `frontend/pwa-acceso`: `npx vitest run <archivo>`.

* **28.1, QR fuera de fecha:** `src/utils/vigenciaQR.test.ts` (días de Buenos Aires con los dos extremos incluidos, QR con y sin `egr`, fechas ilegibles que se rechazan sin adivinar un rango, QR de un solo día, antes o después de la estadía, y que a las 22:30 de Argentina la fecha UTC ya es la del día siguiente, por eso no se usa `toISOString()`) y `src/services/accessValidationService.test.ts` (`FUERA_DE_FECHA` según la hora, incluidos 23:59:59, 00:00:00 y 22:30).
* **28.2, sesión guardada:** `src/utils/sesionToken.test.ts` (vencimiento y tokens ilegibles), `src/services/dbService.sesion.test.ts` (guardar, leer y borrar la sesión sin tocar la cola) y `src/context/AuthContext.test.tsx` (token vigente y vencido, con y sin conexión; que un token vencido con conexión no borra los ingresos pendientes; otro rol; migración desde `localStorage`; y que las sesiones de socios siguen en `localStorage`).
* **28.3, cerrar sesión:** `src/components/layout/BarraNavegacionInferior.test.tsx` y `LayoutAcceso.test.tsx` (confirmar cierra la sesión una sola vez; Cancelar y Escape no; el foco empieza en "Cancelar" y vuelve al botón; el aviso con la cantidad de pendientes, que advierte pero no bloquea; el botón con `aria-disabled` sin conexión; y el diálogo que se cierra si se corta la red).
* **28.4, ver contraseña:** `src/components/CampoContrasena.test.tsx` (tipo del campo, nombre y `aria-pressed` del botón, que no envía el formulario, props nativas y teclado real con `userEvent`: Tab, Enter y Espacio), `src/components/auth/FormularioLogin.test.tsx` y `src/__tests__/rutasLogin.test.tsx` (el botón está en los tres inicios de sesión). Usa `@testing-library/user-event`.
* **28.5, monto con puntos de miles:** `src/utils/formatoMonto.test.ts` (formateo, decimales, caracteres inválidos, conversión a número y posición del cursor), `src/components/MontoInput.test.tsx` (tipeo con teclado real, borrar o insertar en el medio de `1.000.000` comprobando `selectionStart`, Backspace sobre un punto, accesibilidad) y `src/pages/RegistroManual.monto.test.tsx` (el monto se guarda en IndexedDB como `number` sin puntos). Los tests de `RegistroManual.*.test.tsx` comparan el monto calculado con el formato nuevo (`5.000`).
* **Qué no cubren las pruebas automáticas:** jsdom no reproduce lo que hace el navegador con el cursor cuando se descarta un carácter, ni el árbol de accesibilidad real. Se comprueba a mano con la guía de abajo.

**Verificación manual (QA):**

1. *Ver contraseña:* en cada login, Tab hasta el ojo, Enter muestra la contraseña y Espacio la oculta, sin enviar el formulario. En Chrome DevTools, pestaña Accessibility, el botón figura como `button` "Mostrar contraseña" con `pressed: false` y, activado, "Ocultar contraseña" con `pressed: true`.
2. *Monto:* escribir `100000`, agregar `,50` y ver `100.000,50`. Poner el cursor después del primer `1` y apretar Backspace, o escribir un dígito: el cursor debe quedar en ese lugar. Escribir una letra en el medio: no entra y el cursor no se mueve.
3. *Monto guardado:* con la red cortada, guardar un ingreso manual y en DevTools, Application, IndexedDB, `ingresos_pendientes`, comprobar que `monto_cobrado` es un número (`100000.5`).
4. *Cerrar sesión:* con conexión, "Cerrar sesión" pide confirmación. Sin conexión, el botón no cierra y el cartel lo explica.
5. *Sesión guardada:* iniciar sesión como guardia, cerrar la pestaña, cortar la red y abrir `/acceso`: la app abre sin pedir usuario.

### 2.10. Ocupación, Incidentes e Historial (Issue 30)

Se ejecutan desde `frontend/pwa-acceso`: `npx vitest run <archivo>`.

* **30.1, `src/pages/ControlAcceso.test.tsx` y `src/pages/admin/Inicio.test.tsx`:** sin Internet el escáner dice "Sin conexión" y no muestra porcentaje ni lugares; el primer arranque sin capacidad guardada lo avisa; con el camping lleno el botón sigue bloqueado; al volver la conexión se muestra la ocupación. En el panel, el monitor oculta el valor apenas el navegador avisa que no hay red, no muestra uno viejo al volver y se recupera solo si el servidor no responde.
* **30.2:** `src/services/syncService.test.ts` (el contador local se reemplaza por la ocupación real y se le suma lo que sigue en la cola; con la cola vacía igual la lee; una respuesta inválida no pisa el contador; sin sesión no consulta; un 401 cierra la sesión; `sincronizarAhora`), `src/services/dbService.test.ts` (la transacción que suma las personas pendientes, con un ingreso viejo sin cantidad contado como 1), `src/pages/EstadoSincronizacion.test.tsx` (sin pendientes el botón sigue habilitado y explica por qué) y `src/components/layout/LayoutAcceso.test.tsx` (al abrir con conexión sincroniza y toma la ocupación; sin conexión no lo intenta).
* **30.3 y 30.4, `src/pages/admin/Alertas.test.tsx`, `BannerAlertas.test.tsx` y `src/services/alertasService.test.ts`:** cada escaneo con su hora real, su dispositivo y sus personas; "Dispositivo desconocido" y "sin hora" sin inventar datos; las tres opciones sin ninguna marcada de antemano; el foco en la primera opción; que cada opción mande la decisión correcta (`ambos`, `uno` con el id del intento, `ninguno` sin intento); que los intentos ya descartados no se ofrezcan; y que ante un error del servidor la elección se conserve para reintentar.
* **30.5, `src/pages/admin/HistorialIncidentes.test.tsx` y `AdminRoutes.test.tsx`:** pendientes y resueltos con sus datos; filtros por estado y fecha (también con una sola fecha); el error de un rango invertido sin hacer ninguna consulta; "Limpiar filtros"; los estados de carga, error con "Reintentar" y vacío (con y sin filtros); paginación que conserva los filtros; singular y plural del contador; y los nombres accesibles del formulario, los campos y la lista.
* **30.6, `src/pages/admin/HistorialIngresos.test.tsx`:** las columnas nuevas de un ingreso web y de uno manual; un nombre accesible distinto para cada botón "Ver detalle"; el diálogo con todos los datos; los textos de datos vacíos ("Sin cobro registrado"); la marca de "No admitido"; que el diálogo se cierre con "Cerrar" y con Escape devolviendo el foco al botón; y "Ver reserva completa".
* **Qué no cubren:** las pruebas automáticas no usan un navegador real. Para el diálogo de detalle abierto y las pantallas de incidentes con datos conviene una revisión manual con la guía de abajo.

**Verificación manual (QA):**

1. *Ocupación sin Internet:* con la PWA del guardia abierta, cortar la red (DevTools, Network, Offline): el escáner pasa a "Sin conexión" sin números, y al volver la red muestra la ocupación sola.
2. *Ocupación real:* sincronizar desde dos celulares (o dos perfiles) y apretar "Sincronizar ahora" sin pendientes: el contador coincide con el monitor del panel.
3. *Incidente:* sincronizar el mismo QR desde dos dispositivos. En "Alertas" deben verse los dos escaneos con su hora y su celular. Probar las tres decisiones en incidentes distintos y comprobar que el monitor de ocupación cambia como corresponde.
4. *Historial de incidentes:* el incidente resuelto aparece con su decisión y quién lo resolvió; filtrar por estado y por fecha.
5. *Historial de ingresos:* abrir "Ver detalle" con el mouse y con el teclado (Enter, y Escape para cerrar), en un ingreso web y en uno manual.

### 2.11. Reservas, Descuentos y Cotización (Issue 14)

* **`src/pages/Reservas.test.tsx`, `src/pages/ReservasPorUnidad.test.tsx` y `src/lib/cotizacion.test.ts`:** el formulario cotiza con el backend (no calcula precios ni descuentos), muestra el subtotal, el descuento y el total que devuelve, y reserva sin cuenta.
* **`src/lib/misReservas.test.ts` y `src/pages/MisReservas.test.tsx`:** el listado de reservas muestra las personas y el descuento aplicado.
* **`src/lib/descuentos.test.ts` y `src/pages/admin/Descuentos.test.tsx`:** validaciones del formulario de descuentos del panel (código, porcentaje de 0 a 100 y edades), alta, edición y activación o desactivación.
* **`src/lib/validaciones.test.ts`:** el teléfono ya no se pide en el formulario de reserva.

### 2.12. Pagos (Issues 17 y 21)

* **`src/components/CuentaRegresiva.test.tsx` y `src/pages/PagarReserva.test.tsx`:** la cuenta regresiva del plazo de pago, el botón "Ir a pagar" y el vencimiento de la reserva.
* **`src/pages/PagoExito.test.tsx` y `src/pages/PagoRechazado.test.tsx`:** la pantalla de éxito consulta el estado real del pago (muestra "Estamos confirmando tu pago" mientras no esté confirmado) y ofrece la descarga del QR; en el rechazo, "Intentar nuevamente" vuelve a pagar con el tiempo que queda.

### 2.13. Botón de Arrepentimiento (Issue 25)

* **`src/pages/Arrepentimiento.test.tsx` y `src/lib/arrepentimiento.test.ts`:** la solicitud con el correo (siempre el mismo mensaje de respuesta), el enlace con token válido, vencido o inválido, y la confirmación.
* **`src/pages/CancelarReserva.test.tsx` y `src/components/DialogoCancelacion.test.tsx`:** las condiciones de la cancelación y el diálogo de confirmación.
* **E2E:** `arrepentimiento.spec.ts` (sección 3.5.1).

### 2.14. Precios, Cupo y Contacto de la Web (Issue 31)

* **`src/components/CartelContacto.test.tsx`:** el aviso "¿No te llegó el mail? Contactanos" con su enlace a `/contacto`.
* **`src/pages/Home.test.tsx` y `src/lib/disponibilidad.test.ts`:** la lista de días con su cupo, los días completos deshabilitados, el mensaje de la estadía, el estado de error con "Reintentar", el bloqueo de un día completo al enviar y el descarte de respuestas viejas.
* **`src/pages/Contacto.test.tsx` y `src/lib/contacto.test.ts`:** validación del formulario con los límites de 10 a 2000 caracteres, estados enviando, éxito y error, conservación del texto ante un fallo y bloqueo del doble envío.
* **`src/components/layout/Footer.test.tsx`:** el teléfono se muestra como enlace `tel:` solo si está configurado.


## 3. Pruebas End-to-End (E2E) y Dispositivos Reales

### 3.1. Pruebas de Estrés y Contingencia

* Se ejecutaron simulaciones de estrés E2E provocando una pérdida de conexión intencional a través del panel de control *Network* en las herramientas de desarrollo de Chrome (DevTools).

* Al reconectar la red, se verificó el disparo automático del vaciado de la cola local sin generar duplicaciones en PostgreSQL.


### 3.2. Túneles Locales para Cámara Móvil

* Dado que navegadores como Chrome y Safari en iOS/Android bloquean el acceso al hardware de la cámara si la página no se sirve mediante el protocolo HTTPS, se estableció un flujo de pruebas utilizando la herramienta `ngrok`.

* El proceso requiere levantar la aplicación localmente en el puerto 4173 (`npm run preview`) y abrir un túnel HTTP hacia dicho puerto mediante el comando `ngrok http 4173`. La URL pública resultante (`[https://...ngrok-free.app](https://...ngrok-free.app)`) se utiliza en el dispositivo móvil real para probar el módulo de escaneo.


### 3.3. Recorrido feliz automatizado con Playwright (Issue 24.1)

La prueba `frontend/pwa-acceso/e2e/happy-path.spec.ts` recorre el sistema completo con tres navegadores separados (cliente, guardia y administrador): reserva, pago con Mercado Pago, QR por correo, escaneo en la puerta, ocupación del panel y egreso.

#### Preparación (una sola vez por máquina)

1. PostgreSQL encendido y `backend/.env` completo (con las claves de `security/generate_keys.py`), igual que para desarrollo.
2. `VITE_PUBLIC_KEY` en `frontend/pwa-acceso/.env`, igual que para desarrollo.
3. Dependencias del backend: `pipenv install --dev` (carpeta `backend`).
4. Desde `frontend/pwa-acceso`:

```bash
npm install
npm run e2e:instalar   # descarga Chromium para Playwright
```

#### Ejecución (un solo comando)

Desde `frontend/pwa-acceso`:

```bash
npm run test:e2e
```

Ese comando:

1. Prepara la base de pruebas `<POSTGRES_DB>_e2e` (la crea si no existe, la vacía y aplica todas las migraciones) y crea un administrador y un guardia con contraseñas generadas al azar en cada corrida. El script (`backend/e2e_preparar_db.py`) se niega a trabajar sobre una base que no termine en `_e2e`, así que nunca toca la base de desarrollo.
2. Levanta el backend en el puerto **8001**.
3. Compila la PWA (`npm run build`) y la sirve con `vite preview` en el puerto **4173**. Se prueba el build porque el service worker solo existe ahí (lo necesitan las pruebas sin conexión).
4. Levanta un Mercado Pago y un Resend falsos en el puerto **8090**: no se hacen pagos reales ni se envían correos.
5. Corre las pruebas y apaga todo al terminar.

Los puertos son distintos a los de desarrollo (8000 y 5173), así que se puede correr con el entorno de desarrollo encendido.

#### Firefox y Microsoft Edge (RNF-12)

`npm run test:e2e` corre solo en Chromium. Para los otros navegadores, desde `frontend/pwa-acceso`:

```bash
npm run e2e:instalar:firefox   # una sola vez
npm run test:e2e:firefox
npm run test:e2e:edge
```

Edge usa el que ya está instalado en Windows. En Linux hay que instalarlo antes con `npx playwright install msedge`.

Cada navegador se corre aparte y de a uno: los puertos son fijos y todas las pruebas comparten la base, que se prepara al arrancar cada corrida. Por eso no conviene usar `npx playwright test` sin `--project`, que corre los tres navegadores seguidos sobre la misma base.

Para guardar los resultados como evidencia, en PowerShell:

```powershell
$env:PLAYWRIGHT_HTML_OPEN="never"

$env:PLAYWRIGHT_JSON_OUTPUT_NAME="resultados-firefox.json"
$env:PLAYWRIGHT_HTML_OUTPUT_DIR="playwright-report-firefox"
npx playwright test --project=firefox --reporter="json,list,html"

$env:PLAYWRIGHT_JSON_OUTPUT_NAME="resultados-edge.json"
$env:PLAYWRIGHT_HTML_OUTPUT_DIR="playwright-report-edge"
npx playwright test --project=edge --reporter="json,list,html"
```

Cada informe queda en su carpeta (se abre con `npx playwright show-report playwright-report-firefox`). Los JSON y esas carpetas no se suben al repositorio.

Otros comandos útiles:

| Comando | Para qué sirve |
|---|---|
| `npm run test:e2e:ui` | Modo visual: paso a paso, con la pantalla de cada acción |
| `npm run test:e2e:informe` | Abre el informe HTML de la última corrida |
| `npx playwright show-trace test-results/<carpeta>/trace.zip` | Reproduce una prueba fallida (se guarda la traza, captura y video solo cuando falla) |
| `npm run typecheck:e2e` | Revisa los tipos de los archivos de `e2e/` |

#### Decisiones de diseño

* **Selectores accesibles.** Las pruebas buscan los elementos como los ve una persona o un lector de pantalla: `getByRole`, `getByLabel` y `getByText`, nunca clases CSS ni XPath. Esto obligó a asociar etiquetas que faltaban (nombre y edad de cada visitante, email de contacto y el campo del token en el escáner). La ocupación se lee del `aria-valuenow` de la barra de progreso del monitor.
* **Mercado Pago simulado.** El backend no confía en el aviso: con el id del pago consulta a Mercado Pago. Por eso no alcanza con mandar un aviso falso: el SDK apunta a un Mercado Pago falso con `MERCADOPAGO_API_URL` (solo se respeta fuera de producción). El cliente pasa por una pantalla de pago simulada, vuelve a `/pago/exito` con el `payment_id` en la URL y la prueba manda el aviso firmado con HMAC (la misma firma `x-signature` que valida el backend) al endpoint `/api/payments/webhook`.
* **QR.** Resend también apunta al servidor falso (`RESEND_API_URL`). La prueba toma el PNG adjunto del correo, lo decodifica con `jsqr` (lo mismo que haría la cámara) y lo ingresa en el campo manual del escáner, que pasa por la misma validación que el QR leído con la cámara.
* **Sincronización.** La PWA envía los ingresos al detectar que vuelve la conexión o cada 5 minutos. La prueba adelanta el reloj del navegador del guardia 5 minutos (`page.clock`) en vez de esperar.
* **Sin secretos en el repositorio.** Las contraseñas del administrador y del guardia y la clave del webhook se generan al azar en cada corrida (`e2e/entorno.ts`).
* **De a una prueba por vez** (`workers: 1`): todas comparten la base y el contador de ocupación. Las aserciones comparan contra la ocupación inicial y no contra 0.

#### Errores habituales

* `No existe .../backend/.env`: copiar `backend/.env.example` a `backend/.env` y completarlo.
* `Process from config.webServer was not able to start`: revisar el texto anterior al error. Suele ser PostgreSQL apagado, `pipenv` sin instalar o un puerto (8001, 4173 u 8090) ocupado.
* `Executable doesn't exist`: falta el navegador; correr `npm run e2e:instalar`.
* La prueba falla al validar el QR: `VITE_PUBLIC_KEY` del frontend no corresponde a `JWT_PRIVATE_KEY` del backend.

### 3.4. Corte de internet y cobro en efectivo con Playwright (Issue 24.2)

La prueba `frontend/pwa-acceso/e2e/offline-sync.spec.ts` corre con el mismo comando que la 3.3 (`npm run test:e2e`). Comprueba que el guardia puede trabajar sin conexión y que, al volver la red, todo llega al panel.

Qué hace:

1. Prepara por API una reserva pagada y obtiene su QR. Es el mismo camino que la 3.3 recorre por pantalla, pero más rápido.
2. El administrador anota la ocupación y el efectivo de partida. El guardia abre la app con internet, como al empezar el turno.
3. Se corta internet **solo en el navegador del guardia** (`context.setOffline(true)`). El backend y el panel siguen conectados.
4. La app se recarga sin conexión y abre igual, gracias al service worker.
5. Sin conexión, el guardia escanea el QR y registra un ingreso manual cobrado en efectivo. La prueba comprueba los mensajes de la pantalla y que, en ese momento, el panel no cambió: nada salió del celular.
6. Vuelve la conexión. La prueba espera la respuesta real del envío en lote (`POST /api/v1/ingresos/bulk-sync`), comprueba que el servidor confirmó los dos ingresos y recién después mira el panel.
7. El panel muestra la ocupación y el efectivo actualizados.

Decisiones:

* **`context.setOffline` y no `page.route`.** Es lo más parecido a un celular que pierde el 4G: el navegador pasa a `navigator.onLine = false`, dispara los eventos `offline` y `online` y corta también lo que pide el service worker. `page.route` solo simula un error en pedidos puntuales y no dispara esos eventos.
* **Sin esperas fijas.** No se usa `waitForTimeout`: la prueba avanza cuando llega la respuesta del servidor (`waitForResponse`) o cuando la pantalla muestra lo esperado.
* **Sin leer IndexedDB desde la prueba.** El guardado local se comprueba por lo que ve el guardia y porque, al reconectar, el lote enviado tiene exactamente esos dos ingresos.
* **Solo cambia el contexto del guardia.** El `request` de Playwright (con el que se arma la reserva) y el panel del administrador no se ven afectados por el corte.

Errores que encontró esta prueba y se corrigieron:

* **El service worker nunca se registraba.** `main.tsx` importaba `virtual:pwa-register` sin llamar a `registerSW()`, así que la app no abría si se recargaba sin internet (`ERR_INTERNET_DISCONNECTED`). Mientras la pestaña seguía abierta funcionaba, por eso las pruebas manuales de la 3.1 no lo detectaban.
* **Etiquetas sin asociar.** Faltaban etiquetas asociadas en el formulario de ingreso manual. Además, en el resumen de cobros cada total pasó a ser un grupo con nombre ("Efectivo", "Mercado Pago", "Total") para que un lector de pantalla lea el monto junto a su título.
* **Login por app.** Desde la 23.1 cada app tiene su propio login (`/login`, `/acceso/login`, `/admin/login`): las pruebas entran por el login de cada actor.

### 3.4.1. Corte a mitad de respuesta con Playwright (Issue 32.4)

La prueba `frontend/pwa-acceso/e2e/offline-corte-respuesta.spec.ts` corre con el mismo comando que la 3.3 (`npm run test:e2e`). Simula el caso más traicionero de un sistema offline-first: el servidor guardó el lote, pero **la tablet nunca recibió la respuesta**, así que cree que no se envió nada y lo manda de nuevo.

Cómo lo simula: el navegador del guardia intercepta `bulk-sync`. La primera vez hace el pedido de verdad con `route.fetch()` (el servidor procesa y confirma) y después descarta la respuesta con `route.abort('connectionreset')`. El segundo envío, que la app hace sola a los 5 s por su política de reintentos, pasa sin tocar.

Qué comprueba:

1. Sin conexión el guardia escanea un QR y registra un ingreso en efectivo, y la pantalla de sincronización muestra 2 ingresos pendientes.
2. Vuelve la red y el primer envío se corta: el servidor respondió `procesados: 2` pero la tablet sigue con 2 pendientes, y el panel ya muestra la ocupación nueva (el servidor sí los guardó).
3. La app reintenta sola con **los mismos jti** y el servidor responde que ya los tenía: `procesados: 0`, `conflictos: 0`, sin errores, con los dos jti confirmados.
4. La cola queda en 0 y, después de recargar, el panel **no cuenta nada dos veces**: la ocupación sube una sola vez y el efectivo suma el monto una sola vez.

Decisiones:

* **Se navega con la barra inferior y no con `goto`.** Una recarga cancelaría el reintento agendado (un `setTimeout` en memoria), y la prueba esperaría para siempre.
* **Sin esperas fijas.** El segundo envío se espera con `waitForResponse`, armado antes de reconectar.
* Esta prueba no completa el DNI en el registro manual: sin reserva el formulario ya no lo pide (solo si el titular es socio).

### 3.5. Cancelación de reservas con Playwright (Issue 24.3)

La prueba `frontend/pwa-acceso/e2e/cancellation.spec.ts` corre con el mismo comando (`npm run test:e2e`). La base de pruebas incluye un socio con la membresía al día.

**Bloque 1: plazo de cancelación.** Cada prueba fija el plazo en 3 días y el 50 % por la API del panel y prepara por API una reserva pagada a nombre del socio. Como esas reservas son de hoy, están dentro del plazo de arrepentimiento (25.1), que vale hasta el día anterior al ingreso:

* **Ingreso mañana.** Último día del arrepentimiento. Por las reglas del camping ya estaría fuera de plazo, pero rige el arrepentimiento: el diálogo dice "Estás dentro del plazo de arrepentimiento: se te devuelve el total." y "100 % de lo que pagaste", el socio cancela, ve el mensaje con la devolución y la reserva pasa a Canceladas.
* **Ingreso hoy.** El arrepentimiento ya no rige y por el plazo de 3 días está vencido: el diálogo muestra exactamente "Lo sentimos, las reservas solo se pueden cancelar hasta 3 días antes del ingreso." y no ofrece confirmar. Además, la prueba comprueba que el backend también rechaza la cancelación directa (422 con el mismo mensaje).

El porcentaje del camping fuera del arrepentimiento (reservas hechas hace más de 10 días) se prueba en `backend/tests/test_cancelacion_reservas.py`: por API no se puede crear una reserva con fecha de hace días.

**Bloque 2: el QR cancelado se rechaza en la puerta sin internet.**

1. Con plazo 0, el socio cancela desde la web una reserva de hoy.
2. El guardia abre la app. La prueba comprueba que el servidor le mandó esa reserva en la lista de canceladas.
3. El guardia pierde internet y escanea el QR. Aparece "Reserva Cancelada / Acceso Revocado" (con ícono y en rojo) y la capacidad disponible no cambia.
4. Al volver internet no se envía ningún ingreso y la ocupación del panel no cambia.

Socio, guardia y administrador usan contextos de navegador separados: cada uno tiene su propia sesión y su propio almacenamiento.

Decisiones:

* **Sin manipular el reloj.** El plazo lo calcula el backend con la fecha de Argentina, así que cambiar el reloj del navegador (`page.clock`) no cambia el resultado. Se fija el plazo y se crean reservas con fechas relativas a hoy, justo en el límite del arrepentimiento (día anterior al ingreso y mismo día).
* **Reserva de hoy en el Bloque 2.** Así el QR solo puede rechazarse por estar cancelado, y el mensaje que se comprueba es distinto del de "QR inválido".
* **Cada tarjeta de Mis reservas tiene nombre accesible** ("Reserva" más los primeros 8 caracteres del id), para encontrar la reserva correcta aunque el socio tenga varias.

Pendientes detectados (no se modificaron porque están fuera del alcance):

* La lista de canceladas solo se descarga al abrir la app o al volver la conexión. Si el guardia tiene la app abierta desde antes de la cancelación y pierde la red sin recargar, el QR cancelado se acepta.
* La PWA no revisa la fecha de ingreso del QR (`dat`), solo el vencimiento: el QR de una reserva futura se acepta hoy.

### 3.5.1. Botón de arrepentimiento con Playwright (Issue 25.3)

La prueba `frontend/pwa-acceso/e2e/arrepentimiento.spec.ts` corre con el mismo comando. Prepara por API dos reservas pagadas del mismo email (con ingreso en 3 y en 5 días, así están dentro del plazo de arrepentimiento) y después, como visitante y sin iniciar sesión:

* Entra desde el enlace "Botón de arrepentimiento" del pie, escribe el email y ve "Si hay reservas con ese email, te enviamos un correo con un enlace para cada una."
* Lee el correo en el Resend falso y comprueba que trae un enlace distinto por reserva.
* Abre el enlace de una de las reservas, ve las condiciones (100 % por arrepentimiento) y confirma: aparece "Reserva cancelada" con el código de gestión.
* Comprueba por API que el enlace de la otra reserva todavía permite cancelarla, y que volver a abrir el enlace usado muestra "La reserva ya está cancelada."

`crearReservaPagada` acepta la opción `email` para repetir el mismo email en varias reservas; por eso `esperarQrDelCorreo` busca el correo con el QR por el id de la reserva.

### 3.6. Accesibilidad automática con axe y jsx-a11y (Issue 27.1)

El objetivo es que las tres apps cumplan WCAG 2.2 nivel AA (cumplir la 2.2 implica cumplir la 2.0 y la 2.1, que es la que toma la Ley 26.653). Hay dos revisiones automáticas que se complementan:

| Revisión | Qué mira | Cuándo corre |
|---|---|---|
| `eslint-plugin-jsx-a11y` | El código de los componentes: etiquetas sin asociar, imágenes sin `alt`, clics en elementos que no son botones, roles ARIA inválidos | En cada PR (CI) y a mano con `npm run lint:a11y` |
| `@axe-core/playwright` | La pantalla ya dibujada en el navegador: contraste, nombres accesibles, estructura de títulos, idioma | Con las pruebas E2E (`npm run test:e2e`) |

#### Lint de accesibilidad

Desde `frontend/pwa-acceso`:

```bash
npm run lint:a11y
```

Revisa `src/**/*.tsx` (sin los tests) con las reglas recomendadas de jsx-a11y. Los componentes de shadcn/ui (`Button`, `Input`, `Label`, `Textarea`) se revisan como el elemento HTML que dibujan. Las reglas están en `eslint.a11y.config.js` y `eslint.config.js` también las incluye, así que `npm run lint` las corre junto con el resto.

En el CI corre solo `lint:a11y` porque el lint completo todavía tiene errores de formato de Prettier que no son parte de esta issue.

#### Pruebas con axe

La prueba `frontend/pwa-acceso/e2e/accesibilidad.spec.ts` corre con el mismo comando que las demás (`npm run test:e2e`). Para correr solo esta:

```bash
npx playwright test accesibilidad
```

Abre cada pantalla como lo haría una persona (con el login que corresponda), comprueba el título de la pestaña y corre axe con las reglas de WCAG 2.0, 2.1 y 2.2 A y AA:

* Web de reservas: Home, Reservas, Mis reservas y botón de arrepentimiento.
* Panel: inicio, Gestión de reservas e Historial de ingresos.
* PWA del guardia: escáner e historial.

La prueba falla si axe encuentra problemas **graves o críticos**. Los moderados y leves no la hacen fallar, pero aparecen como anotaciones en el informe. El detalle completo de cada pantalla queda adjunto en el informe HTML (`npm run test:e2e:informe`, archivo `axe-problemas.json`).

Una pantalla que todavía no está integrada se marca con `pendiente` y Playwright la muestra como salteada; al integrarla se borra esa línea.

Desde la 27.2 la prueba también revisa Disponibilidad, Reservas con los errores a la vista, Iniciar sesión, Mi perfil, Beneficios, Acerca de y Contacto. Además, tiene tres pruebas de teclado de la web de reservas:

* El primer Tab muestra "Saltar al contenido" y Enter lleva el foco al contenido.
* Al enviar la reserva con errores, el foco va al primer campo con error y el campo tiene su error como descripción accesible.
* El diálogo de cancelación se abre con Enter, Tab no saca el foco del diálogo y Esc lo cierra devolviendo el foco al botón "Cancelar".

Desde la 27.3 también revisa las secciones del panel (Socios, Egresos, Descuentos, Tipos de reserva, Configuración, Alertas, el formulario de socios con errores y el login del panel; desde la 30.5, también Historial de incidentes) y suma tres pruebas de teclado del panel:

* "Saltar al contenido" deja atrás el menú lateral.
* "Ver detalle" abre la reserva en una ventana con el foco adentro, y Esc la cierra devolviendo el foco al botón.
* "Editar" en un socio lleva el foco al primer campo y "Cancelar" lo devuelve al botón de la fila.

Desde la 27.4 también revisa la PWA del guardia: el escáner abierto, el escáner con un resultado a la vista, Registro manual, Estado de sincronización y el login del guardia. Suma tres pruebas de teclado de la PWA:

* "Escanear QR" con Enter lleva el foco a la indicación; con Tab se llega al campo del token, y al validar el resultado se anuncia y el foco vuelve a "Escanear QR".
* La barra inferior se usa con el teclado: lleva el foco a la pantalla elegida y la marca con `aria-current`.
* Las cinco opciones de la barra inferior miden al menos 24 × 24 px (WCAG 2.5.8).

Lo que se cumple en cada app y las diferencias que quedan con WCAG 2.2 AA están en `docs/accesibilidad.md`.

#### Títulos de la pestaña

Cada pantalla tiene su propio título (WCAG 2.4.2), por ejemplo "Mis reservas | Qamp", "Escáner | Qamp Acceso" o "Gestión de reservas | Qamp Panel". Se arman en un solo lugar, `src/lib/titulos.ts`, y los aplica `TituloDePagina` desde `App.tsx`. Los del panel salen de `pages/admin/routes.tsx`, así que una pantalla nueva del panel ya tiene título. Para una pantalla nueva de la web o de la PWA, se agrega su ruta en `titulos.ts`.

#### Errores habituales

* `ERESOLVE unable to resolve dependency tree` al instalar: `eslint-plugin-jsx-a11y` todavía no declara compatibilidad con ESLint 10, aunque funciona. El `overrides` de `package.json` lo resuelve; si aparece, revisar que siga ahí.
* `A form label must be associated with a control`: el `Label` necesita `htmlFor` con el `id` del campo.
* La prueba de axe falla con `color-contrast`: el color de texto no llega a 4,5:1 sobre su fondo (3:1 en textos grandes). Se corrige en la paleta común de la 24.5.

### 3.7. Pruebas de carga con Locust (Issue 32.4)

Los scripts están en `backend/load_tests/`. Miden el backend con tres escenarios y, al terminar cada corrida, verifican la integridad de la base. Los umbrales son los de la sección 1.3.3.5 de la tesis y los resultados se vuelcan en [`resultados_carga.md`](./resultados_carga.md).

| Escenario | Archivo | Qué simula |
|---|---|---|
| **A: pico normal** | `escenario_a.py` | 4 tablets (1 a 5 ítems cada 30 s y 25 ítems tras un corte de 1 h, con 5 % de QR repetidos entre tablets) y 50 clientes web (4 cotizaciones por reserva, pausas de 3 a 8 s). 2 min de subida y 15 min estables. |
| **B: ráfaga post-corte** | `escenario_b.py` | 10 tablets que reconectan dentro del mismo segundo y mandan 200 ítems cada una (20 % de jti compartidos y 1 jti que mandan las 10 a la vez), con 50 clientes web en paralelo. 3 ráfagas. |
| **B2: corte a mitad de petición** | `escenario_b2.py` | Igual que B pero sin web y con los 2 primeros envíos de cada tablet cortados a los 0,2 s (el servidor los procesa, la tablet no se entera). Reintenta a los 5, 15 y 45 s hasta vaciar la cola. |

La cola de cada tablet imita a `syncService.ts`: manda el lote, saca lo que el servidor confirmó y reintenta lo que falta con la misma política y el mismo tiempo máximo de 15 s.

#### Preparación (una sola vez por máquina)

1. Instalá Locust en el entorno del backend: `pipenv install --dev locust` desde `backend/` (actualiza `Pipfile` y `Pipfile.lock`, que hay que commitear).
2. Tené la base de datos de Docker encendida (`docker compose up -d` en `backend/`).

#### Antes de cada corrida (desde la carpeta `backend`)

Cada corrida parte de una base vacía, para que las mediciones no se mezclen. La prueba usa una base propia que **termina en `_carga`** y se niega a correr contra cualquier otra: escribe miles de filas.

```bash
# Terminal 1: base nueva y backend con 1 proceso y el pool por defecto (5 + 10)
export PIPENV_DONT_LOAD_ENV=1   # sin esto pipenv pisa DATABASE_URL con la del .env
export DATABASE_URL="postgresql://USUARIO:CLAVE@localhost:PUERTO/camping_carga"   # usuario, clave y puerto del backend/.env
pipenv run python load_tests/preparar_base_carga.py
pipenv run uvicorn main:app --port 8000 2>&1 | tee carga_uvicorn.log
```

En PowerShell: `$env:PIPENV_DONT_LOAD_ENV="1"`, `$env:DATABASE_URL="..."` y `... 2>&1 | Tee-Object carga_uvicorn.log`.

#### Un comando por escenario (Terminal 2, misma carpeta)

```bash
export PIPENV_DONT_LOAD_ENV=1
export DATABASE_URL="postgresql://USUARIO:CLAVE@localhost:PUERTO/camping_carga"   # la misma
export CARGA_LOG_BACKEND=carga_uvicorn.log   # para contar los timeouts del pool en el log del backend

# A: 17 minutos
pipenv run locust -f load_tests/escenario_a.py --headless --host http://127.0.0.1:8000 --stop-timeout 90 --csv load_tests/resultados/A
# B: termina sola (unos minutos)
pipenv run locust -f load_tests/escenario_b.py --headless --host http://127.0.0.1:8000 -u 60 -r 60 --stop-timeout 90 --csv load_tests/resultados/B
# B2: termina sola
pipenv run locust -f load_tests/escenario_b2.py --headless --host http://127.0.0.1:8000 -u 10 -r 10 --stop-timeout 90 --csv load_tests/resultados/B2
```

Entre un escenario y otro hay que volver a correr `preparar_base_carga.py` y reiniciar el backend en la terminal 1.

**Modo rápido (humo).** Para comprobar que el entorno anda sin esperar 17 minutos: `--run-time 1m` en el escenario A (la subida se acorta en proporción). Los escenarios B y B2 ya son cortos, pero se pueden achicar con `CARGA_RAFAGAS=1` y `CARGA_PAUSA_RAFAGAS_S=5`.

#### Verificación al terminar

Cada corrida espera a que el servidor termine de procesar lo que las tablets abandonaron (hasta `CARGA_ESPERA_CIERRE_S`, 300 s por defecto) y recién entonces comprueba:

* los percentiles 95 y 99 contra los umbrales de cada escenario, el porcentaje de errores 5xx y los 4xx no buscados;
* que `SELECT jti, COUNT(*) FROM ingresos_fisicos GROUP BY jti HAVING COUNT(*) > 1` no devuelva filas y que haya una fila por cada jti distinto enviado;
* que la ocupación de `GET /api/v1/ocupacion` sea igual a la suma de personas de los jti distintos enviados;
* que haya un conflicto por cada envío de otra tablet (con cortes alcanza con "al menos", porque el servidor procesa también los reintentos) y que ningún reintento de la misma tablet quede como clon;
* que las colas queden vacías en 3 reintentos como máximo y que no haya timeouts del pool.

Imprime un resumen con `OK` o `MAL` por indicador, guarda el detalle en `load_tests/resultados/<escenario>-<fecha>.json` y termina con código 1 si algo falló (esa carpeta no se commitea).

#### Variables de entorno

| Variable | Para qué | Valor por defecto |
|---|---|---|
| `CARGA_LOG_BACKEND` | Archivo con el log del backend, para contar los errores de pool agotado | no se mide |
| `CARGA_RESERVAS` | Reservas de prueba que se crean para las tablets | según el escenario |
| `CARGA_COMPARTIDOS` | Ítems compartidos por lote de 200 (0 = ninguno). Sirve para separar el costo de la concurrencia del costo de los clones | 40 |
| `CARGA_CORTES` | Envíos de cada tablet que se cortan en B2 | 2 |
| `CARGA_RAFAGAS` | Ráfagas por tablet en B2 | 1 |
| `CARGA_PAUSA_RAFAGAS_S` | Pausa entre ráfagas en B | 20 |
| `CARGA_TIMEOUT_BULK_SYNC_S`, `CARGA_TIMEOUT_CORTE_S`, `CARGA_RETRASOS_S` | Tiempo máximo del envío, tiempo del corte y reintentos (15 s, 0,2 s y 5,15,45) | los de la PWA |
| `CARGA_ESPERA_CIERRE_S` | Cuánto espera al servidor antes de verificar | 300 |

#### Decisiones de diseño

* **Locust y no k6:** está escrito en Python, como el backend, y reutiliza los modelos, el token HS256 y los datos de prueba. Las ráfagas sincronizadas se arman con `gevent.event.Event`.
* **`HttpUser` (requests) y no `FastHttpUser`:** el escenario B2 necesita un tiempo máximo distinto en cada pedido (0,2 s en los cortes y 15 s en los demás) y solo `requests` lo permite por pedido.
* **Un solo proceso de Locust:** las tablets comparten en memoria lo que enviaron para poder verificarlo al final. Locust no corre con `--master` ni `--worker` en estos escenarios.
* **Se mide la línea base sin tocar el pool.** El backend corre como en producción (un proceso uvicorn, pool de SQLAlchemy por defecto: 5 conexiones y 10 de desborde, 30 s de espera) y sin tope de ítems por lote. Recién con esa medición se decide si hace falta cambiar `pool_size`, `max_overflow` o `pool_pre_ping`, y se vuelve a medir.
* **Entorno local y fijo:** PostgreSQL 16 en Docker. Render Free y Neon Free se suspenden tras inactividad y comparten CPU: medirían la plataforma y no el sistema. Ahí solo se hace una corrida corta de humo, informada aparte.
* **El generador de carga comparte máquina con el backend y la base.** Cerrá otras aplicaciones durante la medición y anotá la máquina (CPU y memoria) en `resultados_carga.md`.

#### Errores habituales

* **Todo tarda ~2 s (y falla el escenario A):** en Windows `localhost` resuelve primero a IPv6 y suma ~2 s a cada conexión nueva. Usá siempre `--host http://127.0.0.1:8000`. Con `localhost` el escenario A dio p95 de 2100 ms; con `127.0.0.1`, 21 ms.
* **El log del backend queda en UTF-16:** `Tee-Object` de Windows PowerShell 5.1 lo guarda así. El script lo detecta (BOM) y cuenta bien los timeouts del pool; no hace falta convertirlo.
* **"La base '…' no termina en _carga":** `DATABASE_URL` no apunta a la base de carga. Con `pipenv run` falta `PIPENV_DONT_LOAD_ENV=1`.
* **"Se acabaron las reservas de prueba":** subí `CARGA_RESERVAS`.
* **`ModuleNotFoundError: locust`:** falta `pipenv install --dev locust`.
* **Todo da 404:** el backend no está en el puerto de `--host` (el 8000 por defecto).

## 4. Entorno de Integración Continua (CI/CD)

El sistema valida ambas bases de código antes de cualquier integración en la rama principal (`main` o `dev`) utilizando GitHub Actions (`.github/workflows/test.yml`).

### 4.1. Configuración de la Pipeline

* El flujo consta de dos *jobs* paralelos (`backend-tests` y `frontend-tests`), eliminando la necesidad de archivos separados.

* **Job Backend:** Levanta un servicio auxiliar de PostgreSQL 15 con credenciales de prueba e inicializa un chequeo de salud continuo (`pg_isready`). Instala Pipenv y ejecuta el script de generación de claves ES256 antes de correr `pytest`. Define variables de entorno ficticias para todos los pasos (`AUTH_SECRET_KEY`, `ARREPENTIMIENTO_SECRET_KEY`, y valores de prueba de Mercado Pago y Resend): ambos servicios están mockeados en los tests, así que nunca se hacen pagos ni se envían correos reales. Un test que intente salir a la red no deja el job colgado (`timeout-minutes: 15`).

* **Job Frontend:** Emplea Node.js 20.19.0, instala dependencias estructuradas (`npm ci`), corre el lint de accesibilidad (`npm run lint:a11y`), compila la validación estricta de TypeScript (`npm run build`) y ejecuta toda la suite de `vitest` en memoria usando `fake-indexeddb` sin requerir base de datos externa.


### 4.2. Umbrales de Cobertura y Bugs Detectados

* El pipeline backend exige explícitamente una cobertura mínima de código del 80% configurada mediante `pytest-cov` en los archivos `Pipfile` y `pyproject.toml`.

* Existen exclusiones justificadas de cobertura para archivos de migración Alembic, scripts de *seeding* (como `seed.py` o `seed_qr.py`) y los propios archivos de test.

* Durante el desarrollo de la cobertura de la sincronización masiva se expusieron y repararon bugs genuinos de producción. Destaca la detección de la falta de orden FIFO real en la consulta IndexedDB original (corregido aplicando un `.sort()` explícito de `fecha_escaneo`) y un error de tipo crítico en el modelo de auditoría `conflictos.py` (corregido cambiando la tipificación a `UUID` e integrando el modelo con la base declarativa de SQLAlchemy). Tras añadir los tests y soluciones, la cobertura final de la arquitectura API backend alcanzó el 91.11%.