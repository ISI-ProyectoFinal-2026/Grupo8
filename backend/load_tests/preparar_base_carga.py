"""
Deja lista la base de datos de las pruebas de carga (Issue 32.4) antes de levantar el backend.

1. Crea la base si no existe.
2. La vacía por completo y aplica todas las migraciones (así cada corrida parte de cero y las
   mediciones de una no ensucian a la siguiente).
3. Crea el camping, un usuario guardia (SEGURIDAD) y sube la capacidad para que el cupo no frene
   a los 50 clientes web: lo que se mide es el tiempo de respuesta, no cuándo se llena el camping.

Por seguridad solo trabaja sobre una base cuyo nombre termine en "_carga": nunca puede borrar la
base de desarrollo por error. Desde la carpeta backend:

    DATABASE_URL=postgresql://usuario:clave@localhost:5435/camping_carga python load_tests/preparar_base_carga.py
"""
import logging
import sys
from pathlib import Path

# Permite importar core, models y services del backend corriendo el script desde cualquier carpeta
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from sqlalchemy import create_engine, text  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402

from core.config import settings  # noqa: E402
from core.logger import configurar_logging  # noqa: E402

logger = logging.getLogger(__name__)

EMAIL_GUARDIA = "guardia-carga@example.com"
CAPACIDAD_PARA_LA_PRUEBA = 1_000_000


def crear_base_si_no_existe(url) -> None:
    # CREATE DATABASE no se puede ejecutar dentro de una transacción
    motor = create_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with motor.connect() as conexion:
        existe = conexion.execute(
            text("SELECT 1 FROM pg_database WHERE datname = :nombre"), {"nombre": url.database}
        ).scalar()
        if not existe:
            conexion.execute(text(f'CREATE DATABASE "{url.database}"'))
            logger.info(f"Base {url.database} creada.")
    motor.dispose()


def vaciar_y_migrar(url) -> None:
    motor = create_engine(url)
    with motor.begin() as conexion:
        conexion.execute(text("DROP SCHEMA public CASCADE"))
        conexion.execute(text("CREATE SCHEMA public"))
    motor.dispose()
    backend = Path(__file__).resolve().parents[1]
    command.upgrade(Config(str(backend / "alembic.ini")), "head")
    # Alembic aplica su propio formato de logging al migrar: se vuelve al de los scripts
    configurar_logging(formato="script")


def crear_datos_base() -> None:
    # Se importan acá: la sesión tiene que abrirse después de migrar
    from core.database import SessionLocal
    from models.user import RoleEnum, User
    from services.auth_service import hash_password
    from services.camping_service import obtener_o_crear_camping

    db = SessionLocal()
    try:
        camping = obtener_o_crear_camping(db)
        camping.capacidad_total = CAPACIDAD_PARA_LA_PRUEBA
        db.add(User(
            email=EMAIL_GUARDIA,
            # La prueba firma su propio token; esta clave no se usa para iniciar sesión
            password_hash=hash_password("no-se-usa-en-la-prueba-de-carga"),
            nombre="Guardia Carga",
            dni="90000100",
            rol=RoleEnum.SEGURIDAD,
        ))
        db.commit()
    finally:
        db.close()


def main() -> None:
    url = make_url(settings.DATABASE_URL)
    if not url.database or not url.database.endswith("_carga"):
        sys.exit(f"La base '{url.database}' no termina en _carga: no se toca para no borrar datos reales.")

    crear_base_si_no_existe(url)
    vaciar_y_migrar(url)
    crear_datos_base()
    logger.info(f"Base {url.database} lista para las pruebas de carga.")


if __name__ == "__main__":
    configurar_logging(formato="script")
    main()
