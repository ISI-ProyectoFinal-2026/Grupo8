"""
Piezas compartidas por los escenarios de carga de la Issue 32.4 (secciones 1.3.3.5 de la tesis).

Qué hay acá:
- Los datos de prueba: reservas pagadas listas para escanear, el token HS256 del guardia (se firma
  con la misma AUTH_SECRET_KEY y el mismo formato que usan los tests del backend) y los ítems del lote.
- La cola de una tablet: manda, quita lo que el servidor confirmó y reintenta a los 5, 15 y 45 s,
  igual que syncService.ts de la PWA.
- Los usuarios virtuales: tablets de portería (con y sin ráfaga) y clientes web.
- La verificación de cierre: integridad de la base, ocupación, clones, convergencia de las colas y
  umbrales (SLO) de la sección 1.3.3.5. Deja un resumen en pantalla y un JSON en load_tests/resultados/.

Se corre con UN solo proceso de Locust (sin --master/--worker): los escenarios comparten en memoria
lo que cada tablet envió para poder verificarlo al final.
"""
import itertools
import json
import logging
import os
import random
import sys
import time
import uuid
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

# Permite importar core, models y services del backend corriendo locust desde cualquier carpeta
BACKEND = Path(__file__).resolve().parents[1]
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

import gevent  # noqa: E402
import gevent.event  # noqa: E402
import jwt  # noqa: E402
import requests  # noqa: E402
from locust import HttpUser, SequentialTaskSet, events  # noqa: E402
from locust.exception import StopUser  # noqa: E402
from sqlalchemy import func, text  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402

from core.config import settings  # noqa: E402
from core.database import SessionLocal  # noqa: E402
from core.tiempo import hoy_negocio  # noqa: E402
from models.conflictos import ConflictosSincronizacion  # noqa: E402
from models.ingreso_fisico import IngresoFisico  # noqa: E402
from models.reserva import EstadoPagoEnum, EstadoReservaEnum, Reserva  # noqa: E402
from models.user import RoleEnum, User  # noqa: E402
from services.camping_service import obtener_o_crear_camping  # noqa: E402
from services.ocupacion_service import personas_dentro  # noqa: E402

log = logging.getLogger("carga")

# ---------- Configuración (se puede cambiar con variables de entorno) ----------

URL_BULK_SYNC = "/api/v1/ingresos/bulk-sync"
URL_OCUPACION = "/api/v1/ocupacion"

# Mismo tiempo máximo que la PWA (TIEMPO_MAXIMO_BULK_SYNC_MS en syncService.ts, 32.3)
TIEMPO_MAXIMO_BULK_SYNC_S = float(os.getenv("CARGA_TIMEOUT_BULK_SYNC_S", "15"))
# Corte a mitad de pedido del escenario B2: el cliente se da por vencido a los 0,2 s
TIEMPO_CORTE_S = float(os.getenv("CARGA_TIMEOUT_CORTE_S", "0.2"))
# Política de reintentos de la PWA: 3 reintentos, a los 5, 15 y 45 s
RETRASOS_REINTENTO_S = [float(x) for x in os.getenv("CARGA_RETRASOS_S", "5,15,45").split(",")]
# Personas por QR: promedio de 3, como en el cálculo del pico (Paso 3)
PERSONAS_POR_QR = [2, 3, 3, 4]
# Ítems de un lote tras un corte largo (3 a 4 h de corte en el estrés)
LOTE = 200

NOMBRE_COTIZAR = "POST /reservas/cotizar"
NOMBRE_RESERVAR = "POST /reservas/"
NOMBRE_LOTE_CHICO = "bulk-sync lote<=25"
NOMBRE_LOTE_GRANDE = "bulk-sync lote 200"

# Umbrales de aceptación (percentil 95, percentil 99) en milisegundos, de la sección 1.3.3.5
SLO_MS = {
    "A": {
        NOMBRE_COTIZAR: (500, 1000),
        NOMBRE_RESERVAR: (800, 1500),
        NOMBRE_LOTE_CHICO: (1000, 2000),
    },
    "B": {
        NOMBRE_COTIZAR: (800, 1500),
        NOMBRE_RESERVAR: (1200, 2500),
        NOMBRE_LOTE_GRANDE: (5000, 8000),
    },
    # B2 no tiene umbrales de latencia: solo importa que ningún ingreso se pierda ni se duplique
    "B2": {},
}


# ---------- Registro de lo que enviaron las tablets ----------

class Registro:
    """Todo lo que la verificación final necesita saber. Vive en memoria, en el proceso de Locust."""

    def __init__(self) -> None:
        self.reiniciar()

    def reiniciar(self) -> None:
        # jti -> {"reserva_id", "personas", "dispositivos": set de tablets que lo enviaron}
        self.items: Dict[str, Dict[str, Any]] = {}
        self.cinco_xx: Counter = Counter()
        self.cuatro_xx: Counter = Counter()
        self.errores_de_item: List[Dict[str, Any]] = []
        self.cortes = 0
        self.sin_respuesta = 0
        self.colas: List[Dict[str, Any]] = []
        self.token = ""
        self.base_ocupacion = 0
        self.reservas_libres: List[str] = []
        self.compartidos: Dict[int, List[Dict[str, Any]]] = {}
        self.llegadas: Dict[int, int] = {}
        self.eventos: Dict[int, "gevent.event.Event"] = {}
        self.dispositivos_activos = 0
        self.numero_de_tablet = itertools.count(1)
        self.offset_log = 0

    def tomar_reserva(self) -> str:
        if not self.reservas_libres:
            raise RuntimeError("Se acabaron las reservas de prueba: subí CARGA_RESERVAS.")
        return self.reservas_libres.pop()

    def registrar_envio(self, item: Dict[str, Any]) -> None:
        info = self.items.setdefault(
            item["jti"],
            {"reserva_id": item["reserva_id"], "personas": item["cantidad_personas"], "dispositivos": set()},
        )
        info["dispositivos"].add(item["dispositivo_id"])


REG = Registro()


# ---------- Datos de prueba ----------

def firmar_token(user_id: uuid.UUID) -> str:
    """El mismo token que arman los tests del backend: HS256 con el id del usuario."""
    return jwt.encode({"sub": str(user_id)}, settings.AUTH_SECRET_KEY, algorithm="HS256")


def preparar_datos(cantidad_reservas: int) -> None:
    """Crea las reservas pagadas que van a escanear las tablets y toma la ocupación de partida."""
    url = make_url(settings.DATABASE_URL)
    if not (url.database or "").endswith("_carga") and os.getenv("CARGA_PERMITIR_CUALQUIER_BASE") != "1":
        sys.exit(
            f"La base '{url.database}' no termina en _carga: la prueba escribe miles de filas y no se corre "
            "contra datos reales. Preparala con load_tests/preparar_base_carga.py."
        )

    db = SessionLocal()
    try:
        guardia = db.query(User).filter(User.rol == RoleEnum.SEGURIDAD).first()
        if guardia is None:
            sys.exit("No hay ningún usuario SEGURIDAD: corré load_tests/preparar_base_carga.py.")
        camping = obtener_o_crear_camping(db)
        hoy = hoy_negocio()

        ids = [str(uuid.uuid4()) for _ in range(cantidad_reservas)]
        db.bulk_insert_mappings(Reserva, [
            {
                "id": uuid.UUID(reserva_id),
                "user_id": None,
                "camping_id": camping.camping_id,
                # De ayer a mañana: cualquier escaneo "de ahora" cae dentro de la estadía (28.1)
                "fecha_ingreso": hoy - timedelta(days=1),
                "fecha_egreso": hoy + timedelta(days=1),
                "cantidad_personas": 3,
                "monto_total": 10000.0,
                "titular": "Titular Carga",
                "email": f"reserva-carga-{n}@example.com",
                "estado_reserva": EstadoReservaEnum.CONFIRMADA,
                "estado_pago": EstadoPagoEnum.PAGADO,
            }
            for n, reserva_id in enumerate(ids)
        ])
        db.commit()

        REG.reiniciar()
        REG.token = firmar_token(guardia.id)
        REG.reservas_libres = ids
        REG.base_ocupacion = personas_dentro(db)
    finally:
        db.close()

    ruta_log = os.getenv("CARGA_LOG_BACKEND")
    if ruta_log and Path(ruta_log).exists():
        REG.offset_log = Path(ruta_log).stat().st_size


def _ahora_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def item_nuevo(dispositivo: str, registrar: bool = True) -> Dict[str, Any]:
    """Un ingreso con QR de una reserva que todavía no ingresó, con jti nuevo."""
    item = {
        "tipo_ingreso": "QR",
        "jti": str(uuid.uuid4()),
        "reserva_id": REG.tomar_reserva(),
        "fecha_escaneo": _ahora_iso(),
        "cantidad_personas": random.choice(PERSONAS_POR_QR),
        "dispositivo_id": dispositivo,
    }
    if registrar:
        REG.registrar_envio(item)
    return item


def item_copiado(base: Dict[str, Any], dispositivo: str) -> Dict[str, Any]:
    """El mismo QR (mismo jti) presentado desde otra tablet: el servidor lo trata como clon."""
    item = {**base, "dispositivo_id": dispositivo, "fecha_escaneo": _ahora_iso()}
    REG.registrar_envio(item)
    return item


# ---------- La cola de una tablet ----------

def sincronizar_cola(usuario: "DispositivoBase", items: List[Dict[str, Any]], cortes: int = 0) -> None:
    """
    Imita a syncService.ts: manda el lote, saca de la cola lo que el servidor confirmó en
    sincronizados_jti y reintenta lo que falta a los 5, 15 y 45 s (máximo 3 reintentos).

    cortes: cuántos de los primeros envíos se cortan a los 0,2 s. El servidor igual los procesa;
    la tablet nunca se entera, que es el caso del escenario B2.
    """
    nombre = NOMBRE_LOTE_CHICO if len(items) <= 25 else NOMBRE_LOTE_GRANDE
    pendientes = {i["jti"]: i for i in items}
    intentos_usados = 0

    for intento in range(len(RETRASOS_REINTENTO_S) + 1):
        if intento:
            gevent.sleep(RETRASOS_REINTENTO_S[intento - 1])
        intentos_usados = intento
        corte = intento < cortes
        nombre_pedido = f"{nombre} [corte {TIEMPO_CORTE_S:g} s]".replace(".", ",") if corte else nombre

        with usuario.client.post(
            URL_BULK_SYNC,
            json={"ingresos": list(pendientes.values())},
            headers=usuario.encabezados,
            name=nombre_pedido,
            timeout=TIEMPO_CORTE_S if corte else TIEMPO_MAXIMO_BULK_SYNC_S,
            catch_response=True,
        ) as respuesta:
            if respuesta.status_code == 0:
                # Sin respuesta: es lo buscado en un corte; en un envío normal es una falla
                if corte:
                    REG.cortes += 1
                    respuesta.success()
                else:
                    REG.sin_respuesta += 1
                    respuesta.failure("sin respuesta de bulk-sync")
                continue
            if respuesta.status_code >= 500:
                REG.cinco_xx[nombre_pedido] += 1
                respuesta.failure(f"HTTP {respuesta.status_code}")
                continue
            if respuesta.status_code != 200:
                REG.cuatro_xx[nombre_pedido] += 1
                respuesta.failure(f"HTTP {respuesta.status_code}")
                continue
            datos = respuesta.json()
            respuesta.success()

        for jti in datos.get("sincronizados_jti", []):
            pendientes.pop(jti, None)
        for error in datos.get("errores", []):
            REG.errores_de_item.append({"dispositivo": usuario.dispositivo_id, **error})
        if not pendientes:
            break

    REG.colas.append({
        "dispositivo": usuario.dispositivo_id,
        "items": len(items),
        "reintentos": intentos_usados,
        "vacia": not pendientes,
        "restantes": len(pendientes),
    })


# ---------- Usuarios virtuales ----------

class DispositivoBase(HttpUser):
    """Una tablet de portería con la sesión del guardia. Cada una tiene su dispositivo_id."""

    abstract = True

    def on_start(self) -> None:
        self.dispositivo_id = f"carga-tablet-{next(REG.numero_de_tablet):02d}"
        self.encabezados = {"Authorization": f"Bearer {REG.token}"}


class ClienteWebBase(HttpUser):
    """Un visitante de la web de reservas: 4 cotizaciones por cada reserva, con pausas de 3 a 8 s."""

    abstract = True

    class Flujo(SequentialTaskSet):
        COTIZACIONES_POR_RESERVA = 4

        def on_start(self) -> None:
            self.datos: Optional[Dict[str, Any]] = None
            self.cotizaciones = 0

        def _nueva_reserva(self) -> Dict[str, Any]:
            ingreso = hoy_negocio() + timedelta(days=random.randint(0, 40))
            nombres = ["Ana Carga", "Beto Carga", "Cora Carga", "Dani Carga"]
            personas = [
                {"nombre": nombres[i], "edad": random.randint(5, 70), "condicion": "visitante"}
                for i in range(random.randint(1, 4))
            ]
            return {
                "fecha_ingreso": ingreso.isoformat(),
                "fecha_egreso": (ingreso + timedelta(days=random.randint(0, 3))).isoformat(),
                "personas": personas,
                "email": f"web-carga-{uuid.uuid4()}@example.com",
            }

        def _contar(self, respuesta, nombre: str) -> None:
            if respuesta.status_code >= 500:
                REG.cinco_xx[nombre] += 1
                respuesta.failure(f"HTTP {respuesta.status_code}")
            elif respuesta.status_code >= 400:
                REG.cuatro_xx[nombre] += 1
                respuesta.failure(f"HTTP {respuesta.status_code}: {respuesta.text[:120]}")
            else:
                respuesta.success()

        def cotizar(self) -> None:
            if self.datos is None or self.cotizaciones == 0:
                self.datos = self._nueva_reserva()
            cuerpo = {
                "personas": [{"edad": p["edad"], "condicion": p["condicion"]} for p in self.datos["personas"]],
                "fecha_ingreso": self.datos["fecha_ingreso"],
                "fecha_egreso": self.datos["fecha_egreso"],
            }
            with self.client.post("/reservas/cotizar", json=cuerpo, name=NOMBRE_COTIZAR, catch_response=True) as r:
                self._contar(r, NOMBRE_COTIZAR)
            self.cotizaciones += 1

        def reservar(self) -> None:
            if self.datos is None:
                self.datos = self._nueva_reserva()
            with self.client.post("/reservas/", json=self.datos, name=NOMBRE_RESERVAR, catch_response=True) as r:
                self._contar(r, NOMBRE_RESERVAR)
            self.datos, self.cotizaciones = None, 0

        tasks = [cotizar] * COTIZACIONES_POR_RESERVA + [reservar]


# ---------- Ráfagas sincronizadas (escenarios B y B2) ----------

def esperar_rafaga(numero: int, dispositivos: int) -> None:
    """Todas las tablets esperan acá y salen juntas cuando llegó la última (misma ráfaga, mismo segundo)."""
    evento = REG.eventos.setdefault(numero, gevent.event.Event())
    REG.llegadas[numero] = REG.llegadas.get(numero, 0) + 1
    if REG.llegadas[numero] >= dispositivos:
        evento.set()
    evento.wait(timeout=180)


def armar_lote_de_200(dispositivo: str, numero_rafaga: int, dispositivos: int) -> List[Dict[str, Any]]:
    """
    200 ítems: 160 propios y 40 compartidos con otras tablets (20 %, CARGA_COMPARTIDOS). Uno de los
    compartidos (el "jti de la carrera") lo manda cada una de las tablets; los otros 39 los mandan
    entre 2 y 5. Con CARGA_COMPARTIDOS=0 todos los ítems son propios (sirve para separar el costo
    de la concurrencia del costo de los clones).
    """
    compartidos_por_lote = min(LOTE, int(os.getenv("CARGA_COMPARTIDOS", "40")))
    pool_size = max(compartidos_por_lote, dispositivos * max(compartidos_por_lote - 1, 0) // 3 + 1)
    if compartidos_por_lote and numero_rafaga not in REG.compartidos:
        # Moldes sin registrar: cuentan como enviados recién cuando una tablet los incluye en su lote
        pool = [item_nuevo("molde", registrar=False) for _ in range(pool_size)]
        carrera = item_nuevo("molde", registrar=False)
        REG.compartidos[numero_rafaga] = pool + [carrera]

    propios = [item_nuevo(dispositivo) for _ in range(LOTE - compartidos_por_lote)]
    compartidos: List[Dict[str, Any]] = []
    if compartidos_por_lote:
        moldes = REG.compartidos[numero_rafaga]
        pool, carrera = moldes[:-1], moldes[-1]
        elegidos = random.sample(pool, compartidos_por_lote - 1) + [carrera]
        compartidos = [item_copiado(m, dispositivo) for m in elegidos]
    lote = propios + compartidos
    # Cada tablet los manda en otro orden: así chocan al tomar las mismas reservas
    random.shuffle(lote)
    return lote


class DispositivoRafagaBase(DispositivoBase):
    """Tablet que, tras un corte, manda de golpe los 200 ingresos acumulados. B y B2 la heredan."""

    abstract = True
    DISPOSITIVOS = int(os.getenv("CARGA_DISPOSITIVOS", "10"))
    RAFAGAS = 3
    CORTES = 0
    PAUSA_ENTRE_RAFAGAS_S = float(os.getenv("CARGA_PAUSA_RAFAGAS_S", "20"))
    ESPERA_INICIAL_S = float(os.getenv("CARGA_ESPERA_INICIAL_S", "5"))

    def on_start(self) -> None:
        super().on_start()
        REG.dispositivos_activos += 1

    def terminar(self) -> None:
        REG.dispositivos_activos -= 1
        if REG.dispositivos_activos <= 0:
            # Era la última: se termina la corrida y se hace la verificación de cierre
            gevent.spawn_later(1, self.environment.runner.quit)
        raise StopUser()

    def rafagas(self) -> None:
        # Un poco de tiempo para que ya haya clientes web en la API cuando llega la ráfaga
        gevent.sleep(self.ESPERA_INICIAL_S)
        for numero in range(self.RAFAGAS):
            lote = armar_lote_de_200(self.dispositivo_id, numero, self.DISPOSITIVOS)
            esperar_rafaga(numero, self.DISPOSITIVOS)
            sincronizar_cola(self, lote, cortes=self.CORTES)
            if numero < self.RAFAGAS - 1:
                gevent.sleep(self.PAUSA_ENTRE_RAFAGAS_S)
        self.terminar()


def reservas_necesarias(rafagas: int) -> int:
    """Una reserva por ítem de cada lote, más los moldes compartidos y un margen."""
    return rafagas * (DispositivoRafagaBase.DISPOSITIVOS * LOTE + 150) + 200


# ---------- Verificación de cierre ----------

def _contar_timeouts_del_pool() -> Optional[int]:
    """Busca en el log del backend los errores de pool agotado ocurridos durante la corrida."""
    ruta = os.getenv("CARGA_LOG_BACKEND")
    if not ruta or not Path(ruta).exists():
        return None
    with open(ruta, "rb") as archivo:
        inicio = archivo.read(2)
        # Windows PowerShell guarda con Tee-Object en UTF-16 (empieza con BOM); en Linux y Mac es UTF-8.
        codificacion = "utf-16-le" if inicio in (b"\xff\xfe", b"\xfe\xff") else "utf-8"
        desde = REG.offset_log
        if codificacion == "utf-16-le":
            desde -= desde % 2  # cada carácter ocupa 2 bytes: se arranca siempre en un límite par
        archivo.seek(desde)
        texto = archivo.read().decode(codificacion, errors="replace")
    return texto.count("QueuePool limit of size")


def _esperar_servidor_ocioso(maximo_s: float) -> Dict[str, Any]:
    """
    Cuando una tablet se da por vencida el servidor igual sigue procesando su lote. Antes de mirar la
    base se espera a que no quede ninguna consulta en curso (3 s seguidos sin actividad), porque
    si no se contaría como "perdido" lo que todavía se está guardando.
    """
    inicio = time.time()
    tranquilo_desde: Optional[float] = None
    while time.time() - inicio < maximo_s:
        db = SessionLocal()
        try:
            activas = db.execute(text(
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() "
                "AND pid <> pg_backend_pid() AND state <> 'idle'"
            )).scalar()
        finally:
            db.close()
        if activas == 0:
            tranquilo_desde = tranquilo_desde or time.time()
            if time.time() - tranquilo_desde >= 3:
                return {"ocioso": True, "espera_s": round(time.time() - inicio - 3, 1)}
        else:
            tranquilo_desde = None
        time.sleep(1)
    return {"ocioso": False, "espera_s": round(time.time() - inicio, 1)}


def _verificar_base(environment) -> Dict[str, Any]:
    db = SessionLocal()
    try:
        duplicados = [
            (jti, cantidad)
            for jti, cantidad in db.query(IngresoFisico.jti, func.count())
            .group_by(IngresoFisico.jti).having(func.count() > 1).all()
        ]
        filas = db.query(func.count()).select_from(IngresoFisico).scalar()
        conflictos = db.query(func.count()).select_from(ConflictosSincronizacion).scalar()
        # Un reintento de la misma tablet nunca debe quedar como clon
        mismo_dispositivo = (
            db.query(func.count()).select_from(ConflictosSincronizacion)
            .join(IngresoFisico, IngresoFisico.jti == ConflictosSincronizacion.jti_involucrado)
            .filter(ConflictosSincronizacion.dispositivo_id == IngresoFisico.dispositivo_id)
            .scalar()
        )
    finally:
        db.close()

    ocupacion_servidor: Optional[int] = None
    try:
        respuesta = requests.get(
            f"{environment.host}{URL_OCUPACION}", headers={"Authorization": f"Bearer {REG.token}"}, timeout=30
        )
        if respuesta.status_code == 200:
            ocupacion_servidor = respuesta.json()["ocupacion_actual"]
    except requests.RequestException as error:
        log.warning("No se pudo leer %s: %s", URL_OCUPACION, error)

    return {
        "duplicados": duplicados,
        "filas_ingresos": filas,
        "conflictos": conflictos,
        "conflictos_de_la_misma_tablet": mismo_dispositivo,
        "ocupacion_servidor": ocupacion_servidor,
    }


def _verificar(environment, escenario: str) -> Dict[str, Any]:
    """Arma la lista de comprobaciones. Cada una trae ok = True, False o None (sin datos para juzgar)."""
    checks: List[Dict[str, Any]] = []

    def agregar(indicador: str, valor: Any, umbral: str, ok: Optional[bool]) -> None:
        checks.append({"indicador": indicador, "valor": valor, "umbral": umbral, "ok": ok})

    # Latencias contra los umbrales de la sección 1.3.3.5
    latencias: Dict[str, Dict[str, Any]] = {}
    for (nombre, _metodo), entrada in sorted(environment.stats.entries.items()):
        if entrada.num_requests:
            latencias[nombre] = {
                "pedidos": entrada.num_requests,
                "fallos": entrada.num_failures,
                "p50_ms": entrada.get_response_time_percentile(0.5),
                "p95_ms": entrada.get_response_time_percentile(0.95),
                "p99_ms": entrada.get_response_time_percentile(0.99),
                "max_ms": entrada.max_response_time,
            }
    for nombre, (p95_max, p99_max) in SLO_MS[escenario].items():
        dato = latencias.get(nombre)
        if dato is None:
            agregar(f"{nombre} p95/p99", "sin pedidos", f"≤ {p95_max}/{p99_max} ms", None)
            continue
        ok = dato["p95_ms"] <= p95_max and dato["p99_ms"] <= p99_max
        agregar(f"{nombre} p95/p99", f'{dato["p95_ms"]:.0f}/{dato["p99_ms"]:.0f} ms', f"≤ {p95_max}/{p99_max} ms", ok)

    total_pedidos = environment.stats.total.num_requests
    cinco_xx = sum(REG.cinco_xx.values())
    porcentaje_5xx = (100 * cinco_xx / total_pedidos) if total_pedidos else 0.0
    agregar("Errores HTTP 5xx", f"{cinco_xx} ({porcentaje_5xx:.2f} %)", "0 %", cinco_xx == 0)
    agregar("Errores HTTP 4xx no buscados", sum(REG.cuatro_xx.values()), "0", sum(REG.cuatro_xx.values()) == 0)

    espera = _esperar_servidor_ocioso(float(os.getenv("CARGA_ESPERA_CIERRE_S", "300")))
    agregar("El servidor terminó de procesar antes de verificar",
            f'{"sí" if espera["ocioso"] else "no"} (esperó {espera["espera_s"]:g} s)', "sí", espera["ocioso"])

    base = _verificar_base(environment)
    agregar("jti duplicados en ingresos_fisicos", len(base["duplicados"]), "0", len(base["duplicados"]) == 0)

    unicos = len(REG.items)
    agregar("Filas en ingresos_fisicos = jti únicos enviados", f'{base["filas_ingresos"]} de {unicos}',
            "iguales", base["filas_ingresos"] == unicos)

    esperada = REG.base_ocupacion + sum(info["personas"] for info in REG.items.values())
    observada = base["ocupacion_servidor"]
    agregar("Ocupación de GET /api/v1/ocupacion", f"{observada} (esperada {esperada})", "igual",
            None if observada is None else observada == esperada)

    # Un conflicto por cada envío de otra tablet. Si hubo envíos sin respuesta (cortes a propósito o tiempos
    # agotados), el servidor procesa también los reintentos de las tablets que no ganaron y registra un
    # conflicto por cada uno: ahí alcanza con que no falte ninguno
    minimo = sum(len(info["dispositivos"]) - 1 for info in REG.items.values())
    con_reintentos = bool(REG.cortes or REG.sin_respuesta or cinco_xx or REG.errores_de_item)
    if not con_reintentos:
        agregar("Conflictos (clones) registrados", f'{base["conflictos"]} (esperados {minimo})', "iguales",
                base["conflictos"] == minimo)
    else:
        agregar("Conflictos (clones) registrados", f'{base["conflictos"]} (al menos {minimo}; hubo reintentos)',
                "≥ esperados", base["conflictos"] >= minimo)
    agregar("Reintentos de la misma tablet marcados como clon", base["conflictos_de_la_misma_tablet"], "0",
            base["conflictos_de_la_misma_tablet"] == 0)

    sin_vaciar = [c for c in REG.colas if not c["vacia"]]
    max_reintentos = max((c["reintentos"] for c in REG.colas), default=0)
    agregar("Colas vacías", f"{len(REG.colas) - len(sin_vaciar)} de {len(REG.colas)}", "todas", not sin_vaciar)
    agregar("Reintentos para vaciar la cola (máximo)", max_reintentos, "≤ 3", max_reintentos <= 3)

    timeouts = _contar_timeouts_del_pool()
    agregar("Timeouts del pool de conexiones", "no medido (falta CARGA_LOG_BACKEND)" if timeouts is None else timeouts,
            "0", None if timeouts is None else timeouts == 0)

    return {
        "escenario": escenario,
        "fecha": datetime.now().isoformat(timespec="seconds"),
        "host": environment.host,
        "total_pedidos": total_pedidos,
        "checks": checks,
        "latencias": latencias,
        "cortes_de_cliente": REG.cortes,
        "envios_sin_respuesta": REG.sin_respuesta,
        "espera_de_cierre": espera,
        "errores_de_item": REG.errores_de_item,
        "colas": REG.colas,
        "base": {**base, "duplicados": base["duplicados"][:20]},
        "ok": all(c["ok"] is not False for c in checks),
    }


def _imprimir(resultado: Dict[str, Any]) -> None:
    marcas = {True: "OK ", False: "MAL", None: "-- "}
    print(f"\n===== Verificación de cierre: escenario {resultado['escenario']} =====")
    for c in resultado["checks"]:
        print(f"  [{marcas[c['ok']]}] {c['indicador']}: {c['valor']}   (umbral: {c['umbral']})")
    if resultado["cortes_de_cliente"]:
        print(f"  Envíos cortados a propósito: {resultado['cortes_de_cliente']}")
    if resultado["envios_sin_respuesta"]:
        print(f"  Envíos que agotaron el tiempo máximo sin respuesta: {resultado['envios_sin_respuesta']}")
    if resultado["errores_de_item"]:
        motivos = Counter(e.get("motivo", "?") for e in resultado["errores_de_item"])
        print(f"  Ítems rechazados dentro de un lote 200 (se reintentan): {len(resultado['errores_de_item'])}")
        for motivo, cantidad in motivos.most_common(3):
            print(f"      {cantidad} × {motivo}")
    print(f"  Resultado general: {'APROBADO' if resultado['ok'] else 'NO APROBADO'}\n")


def instalar(escenario: str, reservas_por_defecto: int) -> None:
    """Conecta la preparación de datos al arrancar y la verificación de cierre al terminar."""

    @events.test_start.add_listener
    def _al_empezar(environment, **_kwargs) -> None:
        if getattr(environment.parsed_options, "master", False) or getattr(environment.parsed_options, "worker", False):
            sys.exit("Estos escenarios se corren con un solo proceso de Locust (sin --master ni --worker).")
        preparar_datos(int(os.getenv("CARGA_RESERVAS", reservas_por_defecto)))
        log.info("Escenario %s: %d reservas de prueba creadas.", escenario, len(REG.reservas_libres))

    @events.test_stop.add_listener
    def _al_terminar(environment, **_kwargs) -> None:
        resultado = _verificar(environment, escenario)
        _imprimir(resultado)
        carpeta = Path(__file__).resolve().parent / "resultados"
        carpeta.mkdir(exist_ok=True)
        archivo = carpeta / f"{escenario}-{datetime.now():%Y%m%d-%H%M%S}.json"
        archivo.write_text(json.dumps(resultado, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
        print(f"  Detalle guardado en {archivo}\n")
        environment.process_exit_code = 0 if resultado["ok"] else 1
