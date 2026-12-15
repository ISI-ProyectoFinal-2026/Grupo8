"""
Escenario B2: corte a mitad de petición bajo carga (Issue 32.4, sección 1.3.3.5).

10 tablets mandan lotes de 200 ítems (con los mismos jti compartidos que el escenario B) y el
cliente se da por vencido a los 0,2 s: el servidor sigue y guarda el lote, pero la tablet nunca
recibe la respuesta. La tablet reintenta a los 5, 15 y 45 s (máximo 3 reintentos) hasta vaciar la cola.

Por defecto se cortan los 2 primeros envíos de cada tablet (CARGA_CORTES=2) y el tercero ya espera
la respuesta con el tiempo máximo de la PWA, así que la cola tiene que vaciarse en 2 reintentos.
La corrida termina sola cuando todas las tablets terminaron.

    locust -f load_tests/escenario_b2.py --headless --host http://127.0.0.1:8000 -u 10 -r 10 --stop-timeout 90
"""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from locust import task  # noqa: E402

from common import DispositivoRafagaBase, instalar, reservas_necesarias  # noqa: E402

RAFAGAS = int(os.getenv("CARGA_RAFAGAS", "1"))


class DispositivoCortado(DispositivoRafagaBase):
    fixed_count = DispositivoRafagaBase.DISPOSITIVOS
    RAFAGAS = RAFAGAS
    CORTES = int(os.getenv("CARGA_CORTES", "2"))

    @task
    def ejecutar(self) -> None:
        self.rafagas()


instalar("B2", reservas_por_defecto=reservas_necesarias(RAFAGAS))
