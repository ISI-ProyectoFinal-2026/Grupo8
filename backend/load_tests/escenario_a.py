"""
Escenario A: pico normal de ingreso (Issue 32.4, sección 1.3.3.5).

- 4 tablets de portería. Cada una manda un lote de 1 a 5 ítems cada 30 s y, una vez, 25 ítems
  acumulados tras un corte de 1 h. El 5 % de los ítems son el QR de otra tablet (clon).
- 50 clientes web con 4 cotizaciones por cada reserva y pausas de 3 a 8 s.
- 2 minutos de subida y 15 minutos estables (17 en total).

Corrida completa (desde la carpeta backend, con el backend ya levantado):

    locust -f load_tests/escenario_a.py --headless --host http://127.0.0.1:8000 --stop-timeout 90

Corrida rápida de humo (la subida se acorta en proporción):

    locust -f load_tests/escenario_a.py --headless --host http://127.0.0.1:8000 --run-time 1m --stop-timeout 90
"""
import math
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import gevent  # noqa: E402
from locust import LoadTestShape, between, constant, task  # noqa: E402

from common import (  # noqa: E402
    ClienteWebBase,
    DispositivoBase,
    instalar,
    item_copiado,
    item_nuevo,
    sincronizar_cola,
)

TABLETS = 4
CLIENTES_WEB = 50
DURACION_COMPLETA_S = 17 * 60
RAMPA_COMPLETA_S = 2 * 60
PROPORCION_CLONES = 0.05
LOTE_TRAS_CORTE = 25

# QR ya enviados por una tablet: otra tablet puede volver a presentarlos (clon). Se usa una sola vez cada uno
ORIGINALES: list = []


class DispositivoPorteria(DispositivoBase):
    fixed_count = TABLETS
    wait_time = constant(30)

    def on_start(self) -> None:
        super().on_start()
        self.atendio_el_corte = False
        # Las tablets no arrancan todas en el mismo instante
        gevent.sleep(random.uniform(0, 5))

    def _un_item(self) -> dict:
        ajenos = [i for i, o in enumerate(ORIGINALES) if o["dispositivo_id"] != self.dispositivo_id]
        if ajenos and random.random() < PROPORCION_CLONES:
            return item_copiado(ORIGINALES.pop(random.choice(ajenos)), self.dispositivo_id)
        return item_nuevo(self.dispositivo_id)

    @task
    def sincronizar(self) -> None:
        if not self.atendio_el_corte:
            cantidad, self.atendio_el_corte = LOTE_TRAS_CORTE, True
        else:
            cantidad = random.randint(1, 5)
        items = [self._un_item() for _ in range(cantidad)]
        sincronizar_cola(self, items)
        ORIGINALES.extend(i for i in items if i["dispositivo_id"] == self.dispositivo_id)


class ClienteWeb(ClienteWebBase):
    fixed_count = CLIENTES_WEB
    wait_time = between(3, 8)
    tasks = [ClienteWebBase.Flujo]


class PicoNormal(LoadTestShape):
    """Las tablets arrancan de entrada y los clientes web suben durante la rampa."""

    def tick(self):
        pedido = getattr(self.runner.environment.parsed_options, "run_time", None)
        total = pedido or DURACION_COMPLETA_S
        rampa = RAMPA_COMPLETA_S if total >= DURACION_COMPLETA_S else max(5.0, total * 0.12)
        transcurrido = self.get_run_time()
        if transcurrido >= total:
            return None
        todos = TABLETS + CLIENTES_WEB
        usuarios = todos if transcurrido >= rampa else max(TABLETS, math.ceil(todos * transcurrido / rampa))
        return usuarios, max(1.0, todos / rampa)


instalar("A", reservas_por_defecto=2000)
