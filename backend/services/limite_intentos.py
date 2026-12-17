"""Límite de intentos de los endpoints públicos (Issue 35.1): login, validación de DNI y arrepentimiento.

Igual que el límite del formulario de Contacto, vive en la memoria del proceso: no hay tabla ni dependencia
nueva. Sirve mientras el backend corra en un solo proceso (hoy, un `uvicorn` en Render). Se reinicia con cada
reinicio del servicio y no se comparte entre procesos: con más de uno, cada uno contaría por su lado y el
límite real sería el de uno multiplicado por la cantidad de procesos.
"""
import threading
import time
from collections import deque
from typing import Callable, Deque, Dict, Iterable, Tuple

from fastapi import HTTPException, Request, status

from core.config import settings

# Cuántas claves (IP, DNI, email) se recuerdan como máximo antes de descartar las que ya no cuentan
_MAX_CLAVES_RECORDADAS = 5000
# Las claves vienen de lo que escribe el visitante: se recortan para que no ocupen memoria de más
_LARGO_MAXIMO_CLAVE = 120


def limites_activos() -> bool:
    """
    LIMITES_INTENTOS_ACTIVOS=false apaga los límites solo para las pruebas E2E, que inician sesión muchas
    veces desde la misma IP. En producción se ignora: los límites siempre están activos.
    """
    return settings.LIMITES_INTENTOS_ACTIVOS or settings.ENVIRONMENT.lower() == "production"


def normalizar_clave(texto: str) -> str:
    """Sin espacios alrededor, en minúsculas y recortada: "Ana@Correo.com " y "ana@correo.com" cuentan igual."""
    return texto.strip().lower()[:_LARGO_MAXIMO_CLAVE]


def mensaje_de_espera(segundos: int) -> str:
    minutos = max(1, -(-segundos // 60))
    unidad = "minuto" if minutos == 1 else "minutos"
    return f"Hiciste demasiados intentos en poco tiempo. Probá de nuevo en {minutos} {unidad}."


def demasiados_intentos(espera: int) -> HTTPException:
    """El 429 que se devuelve al superar un límite, con los segundos que faltan en Retry-After."""
    return HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail=mensaje_de_espera(espera),
        headers={"Retry-After": str(espera)},
    )


def ip_del_cliente(request: Request) -> str:
    """Con proxy (Render) la conexión llega desde el proxy: la IP real es el último valor de X-Forwarded-For,
    el que agregó el proxy. Los anteriores los puede escribir el propio visitante.
    Usa la misma variable que Contacto (CONTACTO_IP_DESDE_PROXY): si ya está en true en producción, no hay
    nada más que configurar."""
    if settings.CONTACTO_IP_DESDE_PROXY:
        reenviadas = request.headers.get("x-forwarded-for", "")
        ultima = reenviadas.split(",")[-1].strip()
        if ultima:
            return ultima
    return request.client.host if request.client else "desconocida"


class LimiteDeIntentos:
    """Ventana deslizante: a lo sumo `maximo` intentos por clave en `ventana` segundos."""

    def __init__(
        self,
        maximo: int,
        ventana: int,
        reloj: Callable[[], float] = time.monotonic,
        activo: Callable[[], bool] = limites_activos,
    ):
        self._maximo, self._ventana = maximo, ventana
        self._reloj = reloj
        self._activo = activo
        self._por_clave: Dict[str, Deque[float]] = {}
        self._candado = threading.Lock()

    @staticmethod
    def _descartar_vencidos(intentos: Deque[float], ahora: float, ventana: int) -> None:
        while intentos and ahora - intentos[0] >= ventana:
            intentos.popleft()

    def _segundos_de_espera(self, intentos: Deque[float], ahora: float) -> int:
        """Segundos hasta que se libere un lugar; 0 si todavía hay."""
        if len(intentos) < self._maximo:
            return 0
        return max(1, int(self._ventana - (ahora - intentos[0])) + 1)

    def espera(self, clave: str) -> int:
        """Segundos que faltan para poder intentar de nuevo con esta clave (0 si se puede). No anota nada."""
        if not self._activo():
            return 0
        with self._candado:
            intentos = self._por_clave.get(clave)
            if intentos is None:
                return 0
            ahora = self._reloj()
            self._descartar_vencidos(intentos, ahora, self._ventana)
            return self._segundos_de_espera(intentos, ahora)

    def registrar(self, clave: str) -> None:
        """Anota un intento de esta clave."""
        if not self._activo():
            return
        with self._candado:
            ahora = self._reloj()
            intentos = self._por_clave.setdefault(clave, deque())
            self._descartar_vencidos(intentos, ahora, self._ventana)
            intentos.append(ahora)
            if len(self._por_clave) > _MAX_CLAVES_RECORDADAS:
                self._olvidar_vencidas(ahora)

    def intentar(self, clave: str) -> int:
        """Anota un intento. Devuelve 0 si se puede, o los segundos que faltan para poder intentar otro."""
        if not self._activo():
            return 0
        with self._candado:
            ahora = self._reloj()
            intentos = self._por_clave.setdefault(clave, deque())
            self._descartar_vencidos(intentos, ahora, self._ventana)
            espera = self._segundos_de_espera(intentos, ahora)
            if espera:
                return espera
            intentos.append(ahora)
            if len(self._por_clave) > _MAX_CLAVES_RECORDADAS:
                self._olvidar_vencidas(ahora)
            return 0

    def olvidar(self, clave: str) -> None:
        """Borra los intentos de una clave (por ejemplo, después de un login correcto)."""
        with self._candado:
            self._por_clave.pop(clave, None)

    def _olvidar_vencidas(self, ahora: float) -> None:
        for clave in list(self._por_clave):
            intentos = self._por_clave[clave]
            self._descartar_vencidos(intentos, ahora, self._ventana)
            if not intentos:
                del self._por_clave[clave]

    def reiniciar(self) -> None:
        with self._candado:
            self._por_clave.clear()


def intentar_varios(pares: Iterable[Tuple[LimiteDeIntentos, str]]) -> int:
    """
    Anota un intento en cada límite, pero solo si ninguno está lleno: si uno bloquea, no se anota en
    ninguno. Devuelve 0 si se puede, o los segundos de espera del límite que más tarda en liberarse.
    """
    pares = list(pares)
    espera = max((limite.espera(clave) for limite, clave in pares), default=0)
    if espera:
        return espera
    for limite, clave in pares:
        limite.registrar(clave)
    return 0


# --- Los límites de cada endpoint. Los números salen del .env (core/config.py) ---

# Login: solo cuentan los intentos fallidos. Uno correcto borra los de ese DNI o email
limite_login_ip = LimiteDeIntentos(settings.LOGIN_MAX_FALLOS_POR_IP, settings.LOGIN_VENTANA_SEGUNDOS)
limite_login_identificador = LimiteDeIntentos(
    settings.LOGIN_MAX_FALLOS_POR_IDENTIFICADOR, settings.LOGIN_VENTANA_SEGUNDOS
)

# GET /socios/validar/{dni}: cada consulta cuenta, sea o no un socio
limite_validar_socio = LimiteDeIntentos(settings.VALIDAR_SOCIO_MAX_POR_IP, settings.VALIDAR_SOCIO_VENTANA_SEGUNDOS)

# POST /arrepentimiento/solicitud: por IP y por email, así no se puede llenar de correos a una persona
limite_arrepentimiento_ip = LimiteDeIntentos(
    settings.ARREPENTIMIENTO_MAX_POR_IP, settings.ARREPENTIMIENTO_VENTANA_IP_SEGUNDOS
)
limite_arrepentimiento_email = LimiteDeIntentos(
    settings.ARREPENTIMIENTO_MAX_POR_EMAIL, settings.ARREPENTIMIENTO_VENTANA_EMAIL_SEGUNDOS
)

_TODOS = (
    limite_login_ip,
    limite_login_identificador,
    limite_validar_socio,
    limite_arrepentimiento_ip,
    limite_arrepentimiento_email,
)


def reiniciar_todos() -> None:
    """Borra todos los intentos anotados. Lo usan los tests para que no se arrastren de uno a otro."""
    for limite in _TODOS:
        limite.reiniciar()
