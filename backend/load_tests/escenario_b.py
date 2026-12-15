"""
Escenario B: ráfaga posterior a un corte (Issue 32.4, sección 1.3.3.5).

- 10 tablets que recuperan la conexión dentro del mismo segundo (gevent.event.Event) y mandan
  200 ítems cada una (2.000 por ráfaga). El 20 % de los jti se comparte entre tablets y un jti lo
  manda cada una de las 10 a la vez.
- 50 clientes web en paralelo, con 4 cotizaciones por reserva.
- 3 ráfagas seguidas. La corrida termina sola cuando las tablets vacían sus colas.

Corrida completa (desde la carpeta backend, con el backend ya levantado):

    locust -f load_tests/escenario_b.py --headless --host http://127.0.0.1:8000 -u 60 -r 60 --stop-timeout 90

Con --run-time 1m se corta antes de las 3 ráfagas (solo para comprobar que el script anda).
"""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from locust import between, task  # noqa: E402

from common import ClienteWebBase, DispositivoRafagaBase, instalar, reservas_necesarias  # noqa: E402


RAFAGAS = int(os.getenv("CARGA_RAFAGAS", "3"))


class DispositivoRafaga(DispositivoRafagaBase):
    fixed_count = DispositivoRafagaBase.DISPOSITIVOS
    RAFAGAS = RAFAGAS
    CORTES = 0

    @task
    def ejecutar(self) -> None:
        self.rafagas()


class ClienteWeb(ClienteWebBase):
    fixed_count = 50
    wait_time = between(3, 8)
    tasks = [ClienteWebBase.Flujo]


instalar("B", reservas_por_defecto=reservas_necesarias(RAFAGAS))
