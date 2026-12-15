# Resultados de las pruebas de carga (Issue 32.4, sección 1.3.3.5 de la tesis)

Resultados de las corridas de Locust sobre el backend con la configuración por defecto (línea base). Cómo se ejecuta cada escenario está en la [Guía de Pruebas, sección 3.7](./testing_guide.md). Los umbrales salen de la sección 1.3.3.5 y están escritos en `backend/load_tests/common.py` (`SLO_MS`).

**Resumen.** En el uso normal (escenario A) se cumplen todos los umbrales con mucho margen. En ningún escenario se perdió ni se duplicó un ingreso: la ocupación coincidió siempre con la esperada. Con un pico extremo (10 tablets sincronizando 200 ingresos a la vez) el sistema responde en 6,2 s si no hay QR repetidos entre lotes, pero **no cumple** cuando los lotes comparten QR: los lotes se bloquean entre sí (deadlocks), agotan el pool de conexiones y la web devuelve errores 500. La causa está identificada y se mide la mejora en la Issue 32.5 (sección 5).

## 1. Entorno de la medición

| Dato | Valor |
|---|---|
| Fecha | 14/12/2026 |
| Commit del repositorio | `d78e239` |
| Máquina | Notebook, Intel Core i5-12450H (8 núcleos, 12 hilos), 15,6 GB de RAM, Windows |
| PostgreSQL | 16.14, imagen `postgres:16` en Docker (sobre WSL2), puerto 5432 |
| Procesos de uvicorn | 1 |
| Pool de SQLAlchemy | por defecto: `pool_size` 5, `max_overflow` 10, `pool_timeout` 30 s, sin `pool_pre_ping` |
| Tiempo máximo de `bulk-sync` en la PWA | 15 s |
| Locust | 2.48.0 (Python 3.13.14), un solo proceso (sin `--master` ni `--worker`) |
| Cliente de Locust | `--host http://127.0.0.1:8000` (con `localhost` en Windows cada conexión nueva pierde ~2 s) |
| Generador, backend y base | en la misma máquina |

## 2. Escenario A: pico normal (17 min: 2 de subida y 15 estables)

Comando: `locust -f load_tests/escenario_a.py --headless --host http://127.0.0.1:8000 --stop-timeout 90 --csv load_tests/resultados/A`

4 tablets (1 a 5 ingresos cada 30 s, con un lote inicial de 25 y 5 % de QR repetidos) y 50 clientes web.

| Indicador | Umbral | Resultado | ¿Cumple? |
|---|---|---|---|
| `POST /reservas/cotizar` p95 / p99 | ≤ 500 / 1.000 ms | 21 / 28 ms | Sí |
| `POST /reservas/` p95 / p99 | ≤ 800 / 1.500 ms | 62 / 110 ms (máximo aislado: 1.491 ms) | Sí |
| `bulk-sync` lote ≤ 25, p95 / p99 | ≤ 1.000 / 2.000 ms | 100 / 340 ms | Sí |
| Pedidos totales | (informativo) | 8.866 (7.010 cotizar, 1.726 reservar, 130 sincronizaciones) | |
| Errores HTTP 5xx | 0 % | 0 | Sí |
| Errores HTTP 4xx no buscados | 0 | 0 | Sí |
| jti duplicados en `ingresos_fisicos` | 0 | 0 | Sí |
| Filas en `ingresos_fisicos` = jti distintos enviados | iguales | 464 de 464 | Sí |
| Ocupación de `GET /api/v1/ocupacion` = personas de los jti distintos | iguales | 1.423 = 1.423 | Sí |
| Clones registrados (1 conflicto por cada envío de otra tablet) | iguales | 25 de 25 | Sí |
| Reintentos de la misma tablet marcados como clon | 0 | 0 | Sí |
| Colas vacías en ≤ 3 reintentos | todas | 130 de 130 (0 reintentos) | Sí |
| Timeouts del pool de conexiones | 0 | 0 (*) | Sí |

(*) Esta corrida se hizo con una versión del script que no leía bien el log de PowerShell (UTF-16), así que el contador no era confiable. El 0 es coherente con que no hubo ningún error 5xx: un timeout del pool devuelve un 500.

**Primera medición descartada.** La primera corrida se hizo con `--host http://localhost:8000` y dio p95 de 2.100 ms en todos los endpoints. No era el backend: en Windows `localhost` resuelve primero a IPv6 y cada conexión nueva pierde ~2 s. Con `127.0.0.1` el p95 de cotizar bajó a 21 ms.

## 3. Escenario B: ráfaga posterior a un corte (3 ráfagas de 10 × 200 ítems, 20 % de jti compartidos, con 50 clientes web)

Comando: `locust -f load_tests/escenario_b.py --headless --host http://127.0.0.1:8000 -u 60 -r 60 --stop-timeout 90 --csv load_tests/resultados/B`

| Indicador | Umbral | Resultado | ¿Cumple? |
|---|---|---|---|
| `POST /reservas/cotizar` p95 / p99 | ≤ 800 / 1.500 ms | 62.000 / 74.000 ms | **No** |
| `POST /reservas/` p95 / p99 | ≤ 1.200 / 2.500 ms | 67.000 / 81.000 ms | **No** |
| `bulk-sync` lote de 200, p95 / p99 | ≤ 5.000 / 8.000 ms | 15.010 / 15.010 ms (los 120 envíos agotaron los 15 s) | **No** |
| Errores HTTP 5xx | 0 % | 195 de 939 pedidos (20,8 %): 154 en cotizar y 41 en reservar | **No** |
| Errores HTTP 4xx no buscados | 0 | 0 | Sí |
| jti duplicados en `ingresos_fisicos` | 0 | 0 | Sí |
| Filas en `ingresos_fisicos` = jti distintos enviados | iguales | 5.179 de 5.179 | Sí |
| Ocupación de `GET /api/v1/ocupacion` = personas de los jti distintos | iguales | 15.524 = 15.524 | Sí |
| Clones registrados | iguales (con reintentos: al menos los esperados) | 1.823 (esperados al menos 821) | Sí |
| Reintentos de la misma tablet marcados como clon | 0 | 0 | Sí |
| Colas vacías en ≤ 3 reintentos | todas | 0 de 30 | **No** |
| Timeouts del pool de conexiones (líneas `QueuePool limit` en el log) | 0 | 460 (**) | **No** |
| Deadlocks (líneas `DeadlockDetected` en el log) | (informativo) | 932 | |
| Tiempo que el servidor siguió procesando lo abandonado | (informativo) | 87 s | |

(**) El script informó 0 por el problema de codificación del log descrito en la sección 2; el valor real es el que se contó con `Select-String`. Son líneas del log, no eventos distintos: un mismo error puede ocupar más de una.

## 4. Escenario B2: corte a mitad de petición (10 tablets, 2 envíos cortados a los 0,2 s, 20 % de jti compartidos)

Comando: `locust -f load_tests/escenario_b2.py --headless --host http://127.0.0.1:8000 -u 10 -r 10 --stop-timeout 90 --csv load_tests/resultados/B2`

Este escenario no tiene umbrales de latencia: lo que importa es que ningún ingreso se pierda ni se duplique.

| Indicador | Umbral | Resultado | ¿Cumple? |
|---|---|---|---|
| Envíos cortados a propósito | 20 (10 tablets × 2) | 20 | Sí |
| Errores HTTP 5xx | 0 % | 0 | Sí |
| jti duplicados en `ingresos_fisicos` | 0 | 0 | Sí |
| Filas en `ingresos_fisicos` = jti distintos enviados | iguales | 1.726 de 1.726 | Sí |
| Ocupación de `GET /api/v1/ocupacion` = personas de los jti distintos | iguales | 5.232 = 5.232 | Sí |
| Clones registrados | al menos los esperados | 608 (esperados al menos 274) | Sí |
| Reintentos de la misma tablet marcados como clon | 0 | 0 | Sí |
| Colas vacías en ≤ 3 reintentos | todas | 0 de 10 | **No** |
| Envíos que agotaron los 15 s sin respuesta | (informativo) | 20 | |
| Timeouts del pool de conexiones | 0 | 28 | **No** |
| Deadlocks (líneas `DeadlockDetected` en el log) | (informativo) | 292 | |
| Tiempo que el servidor siguió procesando lo abandonado | (informativo) | 68 s | |

### 4.1. Diagnóstico: B2 sin QR compartidos y sin cortes

Para separar el costo del volumen del costo de los QR repetidos se corrió el mismo escenario con `CARGA_COMPARTIDOS=0` y `CARGA_CORTES=0`: 10 tablets mandan 200 ingresos distintos cada una, a la vez.

Comando: `locust -f load_tests/escenario_b2.py --headless --host http://127.0.0.1:8000 -u 10 -r 10 --stop-timeout 90 --csv load_tests/resultados/B2_sin_compartidos`

| Indicador | Resultado | ¿Cumple? |
|---|---|---|
| Respuesta del lote de 200 (10 envíos) | 6,1 a 6,2 s (con 10 envíos p95 = p99 = máximo) | p99 ≤ 8 s: sí. p95 ≤ 5 s: no |
| Errores HTTP 5xx | 0 | Sí |
| Filas en `ingresos_fisicos` = jti distintos enviados | 2.000 de 2.000 | Sí |
| Ocupación = esperada | 6.002 = 6.002 | Sí |
| Conflictos | 0 (esperados 0) | Sí |
| Colas vacías | 10 de 10, sin reintentos | Sí |
| Timeouts del pool | 0 | Sí |
| Tiempo que el servidor siguió procesando | 0,1 s | Sí |

### 4.2. Comparación con los mismos 2.000 ingresos

| | Sin QR compartidos | Con QR compartidos (B2) |
|---|---|---|
| Respuesta del lote de 200 | 6,2 s | agotó los 15 s las 20 veces |
| Colas vacías | 10 de 10 | 0 de 10 |
| Deadlocks | sin errores | 292 |
| Timeouts del pool | 0 | 28 |
| Servidor siguió procesando | 0,1 s | 68 s |

## 5. Cambios de configuración y nuevas mediciones (Issue 32.5)

La línea base (secciones 2 a 4) se mide con el pool por defecto y sin tope de lote. Se anota qué se cambió, se repite el escenario y se compara. Un cambio por vez.

| # | Cambio | Escenario | p99 antes → después | 5xx antes → después | Timeouts del pool antes → después | Deadlocks antes → después | ¿Cumple ahora? |
|---|---|---|---|---|---|---|---|
| 1 | Procesar los ítems de cada lote en orden por jti (y las reservas por id) | B2 | | | 28 → | 292 → | |
| 1 | (el mismo cambio) | B | 74.000 ms → | 20,8 % → | 460 → | 932 → | |
| 2 | | | | | | | |

## 6. Conclusiones para la sección 1.3.3.5

* **Integridad (jti duplicados, ingresos perdidos, ocupación):** se cumple en los cuatro escenarios, incluso con cortes de red a mitad de petición y con cuatro reenvíos de cada lote. No hubo ningún jti duplicado, ninguna fila perdida y la ocupación coincidió siempre con la esperada. Ningún reintento de la misma tablet se marcó como clon.
* **Rendimiento con uso normal:** el escenario A cumple todos los umbrales con un margen de entre 6 y 24 veces.
* **Rendimiento en el pico extremo sin QR repetidos:** 10 lotes de 200 a la vez responden en 6,2 s, dentro del p99 de 8 s. El p95 de 5 s no se alcanza, aunque con 10 envíos no se pueden distinguir p95 y p99.
* **Rendimiento en el pico extremo con QR repetidos entre lotes:** no cumple. Los lotes que comparten jti se bloquean entre sí (292 deadlocks en B2 y 932 en B), cada lote bloqueado retiene una de las 15 conexiones del pool y la web recibe errores 500 (20,8 % en B). Las tablets no reciben respuesta dentro de los 15 s, aunque el servidor termina de guardar los ingresos 68 a 87 s después.
* **Hallazgos y decisiones:** los deadlocks aparecen sobre todo al insertar en el índice único `uq_ingresos_fisicos_jti` (`while inserting index tuple`) y, en menor medida, al bloquear la reserva (`while locking tuple`). Se plantea procesar los ítems de cada lote en un orden fijo (Issue 32.5), medir, y recién después evaluar el pool y un tope por lote.

### Si un escenario no pasa: qué mirar

* **Separar concurrencia de clones.** `CARGA_COMPARTIDOS=0 CARGA_CORTES=0` en B2 (sección 4.1) manda 10 lotes de 200 sin ningún jti compartido. Si eso cumple y el escenario B no, la demora no viene del volumen sino de los clones.
* **Contar los deadlocks.** `(Select-String -Path carga_uvicorn.log -Pattern "DeadlockDetected").Count`. Un deadlock es aceptable solo si queda como error de ese ítem y la cola converge al reintentar; si termina en un 500, no.
* **Contar los timeouts del pool.** `(Select-String -Path carga_uvicorn.log -Pattern "QueuePool limit").Count`. Cada lote que espera un bloqueo ocupa una conexión; con 15 conexiones en total, unos pocos lotes bloqueados dejan sin conexión a las cotizaciones y reservas de la web.
* **Los envíos que la tablet abandona siguen corriendo en el servidor.** Por eso la verificación espera a que el servidor quede ocioso antes de mirar la base.
* **Guardar el log antes de repetir el ciclo:** `Tee-Object` sobrescribe `carga_uvicorn.log`. Copiarlo (`Copy-Item carga_uvicorn.log load_tests/resultados/B2_uvicorn.log`) antes de reiniciar el backend.

## 7. Corridas preliminares en un entorno virtual de 2 vCPU (no son la medición oficial)

Se hicieron mientras se escribían los scripts, para comprobar que miden y verifican bien. Dan el mismo resultado cualitativo que la medición de las secciones 2 a 4.

| Corrida | Resultado |
|---|---|
| A, modo rápido (`--run-time 1m`) | Aprobado. Cotizar p95/p99 24/76 ms, reservar 23/28 ms, 0 % de 5xx, 0 duplicados, ocupación exacta. |
| Una tablet, un lote de 200 sola | 473 ms. |
| 10 lotes de 200 a la vez, sin jti compartidos ni cortes | Aprobado. Cada lote tardó unos 5,9 s (en la máquina de la sección 1: 6,2 s). Con 6 veces más hilos el tiempo no mejora, lo que apunta a que el límite es el proceso único de uvicorn y no la cantidad de núcleos (hipótesis, sin comprobar). |
| B completo | No aprobado en rendimiento (86 % de los lotes de 200 agotaron los 15 s, 7,7 % de 5xx) y aprobado en integridad. |
| B2 | Integridad perfecta; las colas no se vaciaron dentro de los 3 reintentos. |
