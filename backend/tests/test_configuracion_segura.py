"""Configuración segura en producción (Issue 35.2).

- ENVIRONMENT solo acepta development, production o test.
- Con ENVIRONMENT=production el backend no arranca si las claves son débiles o de ejemplo, si el secreto
  del webhook está vacío o si las direcciones públicas apuntan a localhost.
- En development y test no cambia nada.
- reset_db.py y los seeds se niegan a correr en producción sin tocar la base.

Las pruebas de la configuración crean Settings a mano (sin leer el .env), así no dependen del
entorno de quien las corre. Los scripts se prueban con la base reemplazada por un doble.
"""
import importlib
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from pydantic import ValidationError

from core.config import (
    CLAVES_DE_EJEMPLO,
    LARGO_MINIMO_CLAVE,
    Settings,
    exigir_entorno_no_productivo,
    settings,
)

ENV_EJEMPLO = Path(__file__).resolve().parents[1] / ".env.example"

CLAVE_AUTH = "auth-" + "a" * 40
CLAVE_ARREPENTIMIENTO = "arrepentimiento-" + "b" * 40


def _configuracion(**cambios) -> Settings:
    """Una configuración de producción válida; cada test cambia solo lo que quiere probar."""
    valores = {
        "ENVIRONMENT": "production",
        "DATABASE_URL": "postgresql://usuario:clave@localhost:5432/prueba",
        "JWT_PRIVATE_KEY": "clave-privada-de-prueba",
        "VITE_PUBLIC_KEY": "clave-publica-de-prueba",
        "AUTH_SECRET_KEY": CLAVE_AUTH,
        "ARREPENTIMIENTO_SECRET_KEY": CLAVE_ARREPENTIMIENTO,
        "MERCADOPAGO_ACCESS_TOKEN": "token-de-prueba",
        "MERCADOPAGO_PUBLIC_KEY": "clave-publica-mp-de-prueba",
        "MERCADOPAGO_WEBHOOK_SECRET": "secreto-del-webhook",
        "RESEND_API_KEY": "resend-de-prueba",
        "FRONTEND_URL": "https://qamp.vercel.app",
        "BACKEND_PUBLIC_URL": "https://qamp-api.onrender.com",
        "CORS_ORIGINS": "https://qamp.vercel.app",
    }
    valores.update(cambios)
    # _env_file=None: no se lee el .env de quien corre el test
    return Settings(_env_file=None, **valores)


def _error_de(**cambios) -> str:
    """Mensaje del error al arrancar con esa configuración (el test falla si arranca)."""
    with pytest.raises(ValidationError) as error:
        _configuracion(**cambios)
    return str(error.value)


def _valor_de_env_ejemplo(nombre: str) -> str:
    for linea in ENV_EJEMPLO.read_text(encoding="utf-8").splitlines():
        if linea.startswith(f"{nombre}="):
            return linea.split("=", 1)[1].strip().strip('"')
    raise AssertionError(f"{nombre} no está en .env.example")


# ---------- ENVIRONMENT ----------

@pytest.mark.parametrize("entorno", ["development", "production", "test"])
def test_environment_acepta_los_tres_valores_validos(entorno):
    assert _configuracion(ENVIRONMENT=entorno).ENVIRONMENT == entorno


def test_environment_se_normaliza_a_minusculas_y_sin_espacios():
    assert _configuracion(ENVIRONMENT=" Production ").ENVIRONMENT == "production"


@pytest.mark.parametrize("entorno", ["staging", "prod", "", "   "])
def test_environment_con_otro_valor_no_arranca(entorno):
    mensaje = _error_de(ENVIRONMENT=entorno)

    assert "ENVIRONMENT" in mensaje
    assert "development, production, test" in mensaje


def test_environment_por_defecto_es_development(monkeypatch):
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    valores = {
        "DATABASE_URL": "postgresql://usuario:clave@localhost:5432/prueba",
        "JWT_PRIVATE_KEY": "x",
        "VITE_PUBLIC_KEY": "x",
        "AUTH_SECRET_KEY": "x",
        "ARREPENTIMIENTO_SECRET_KEY": "y",
        "MERCADOPAGO_ACCESS_TOKEN": "x",
        "MERCADOPAGO_PUBLIC_KEY": "x",
        "RESEND_API_KEY": "x",
    }

    assert Settings(_env_file=None, **valores).ENVIRONMENT == "development"


# ---------- Producción: configuración válida ----------

def test_produccion_con_configuracion_correcta_arranca():
    config = _configuracion()

    assert config.ENVIRONMENT == "production"


def test_clave_de_exactamente_32_caracteres_es_valida():
    config = _configuracion(AUTH_SECRET_KEY="a" * LARGO_MINIMO_CLAVE, ARREPENTIMIENTO_SECRET_KEY="b" * LARGO_MINIMO_CLAVE)

    assert len(config.AUTH_SECRET_KEY) == LARGO_MINIMO_CLAVE


# ---------- Producción: claves ----------

@pytest.mark.parametrize("variable", ["AUTH_SECRET_KEY", "ARREPENTIMIENTO_SECRET_KEY"])
def test_clave_de_menos_de_32_caracteres_no_arranca(variable):
    mensaje = _error_de(**{variable: "c" * (LARGO_MINIMO_CLAVE - 1)})

    assert f"{variable} tiene menos de {LARGO_MINIMO_CLAVE} caracteres" in mensaje


def test_los_espacios_no_cuentan_para_el_largo_de_la_clave():
    mensaje = _error_de(AUTH_SECRET_KEY="  " + "c" * 10 + "  " + " " * 30)

    assert "AUTH_SECRET_KEY tiene menos de" in mensaje


@pytest.mark.parametrize("variable", ["AUTH_SECRET_KEY", "ARREPENTIMIENTO_SECRET_KEY"])
def test_clave_igual_a_la_del_env_example_no_arranca(variable):
    ejemplo = _valor_de_env_ejemplo(variable)
    # La del ejemplo supera el largo mínimo: el rechazo tiene que ser por ser la del ejemplo
    assert len(ejemplo) >= LARGO_MINIMO_CLAVE

    mensaje = _error_de(**{variable: ejemplo})

    assert f"{variable} es igual a la clave de ejemplo" in mensaje


def test_una_clave_puede_ser_la_de_ejemplo_de_la_otra_variable_y_tambien_se_rechaza():
    mensaje = _error_de(AUTH_SECRET_KEY=_valor_de_env_ejemplo("ARREPENTIMIENTO_SECRET_KEY"))

    assert "AUTH_SECRET_KEY es igual a la clave de ejemplo" in mensaje


def test_las_claves_de_ejemplo_del_codigo_coinciden_con_el_env_example():
    """Si alguien cambia las claves de .env.example, este test avisa que hay que actualizar CLAVES_DE_EJEMPLO."""
    assert _valor_de_env_ejemplo("AUTH_SECRET_KEY") in CLAVES_DE_EJEMPLO
    assert _valor_de_env_ejemplo("ARREPENTIMIENTO_SECRET_KEY") in CLAVES_DE_EJEMPLO


def test_claves_iguales_entre_si_no_arrancan():
    mensaje = _error_de(AUTH_SECRET_KEY=CLAVE_AUTH, ARREPENTIMIENTO_SECRET_KEY=CLAVE_AUTH)

    assert "no pueden ser iguales" in mensaje


# ---------- Producción: webhook de Mercado Pago ----------

@pytest.mark.parametrize("valor", ["", "   "])
def test_webhook_secret_vacio_no_arranca(valor):
    mensaje = _error_de(MERCADOPAGO_WEBHOOK_SECRET=valor)

    assert "MERCADOPAGO_WEBHOOK_SECRET está vacía" in mensaje


# ---------- Producción: direcciones públicas ----------

DIRECCIONES_LOCALES = [
    "http://localhost:5173",
    "http://LOCALHOST",
    "localhost:8000",
    "http://127.0.0.1:8000",
    "http://127.0.1.1",
    "http://[::1]:8000",
    "http://0.0.0.0:8000",
    "http://qamp.localhost:5173",
]


@pytest.mark.parametrize("variable", ["FRONTEND_URL", "BACKEND_PUBLIC_URL"])
@pytest.mark.parametrize("direccion", DIRECCIONES_LOCALES)
def test_direccion_publica_que_apunta_a_localhost_no_arranca(variable, direccion):
    mensaje = _error_de(**{variable: direccion})

    assert f"{variable} apunta a localhost" in mensaje


@pytest.mark.parametrize(
    "direccion",
    ["https://qamp.vercel.app", "https://localhost-no.example.com", "https://mi-localhost.com", "http://203.0.113.10:8000"],
)
def test_direcciones_publicas_reales_se_aceptan(direccion):
    config = _configuracion(FRONTEND_URL=direccion, BACKEND_PUBLIC_URL=direccion)

    assert config.FRONTEND_URL == direccion


# ---------- Producción: mensaje del error ----------

def test_el_error_informa_todos_los_problemas_juntos():
    mensaje = _error_de(
        AUTH_SECRET_KEY="corta",
        MERCADOPAGO_WEBHOOK_SECRET="",
        FRONTEND_URL="http://localhost:5173",
    )

    assert "ENVIRONMENT=production" in mensaje
    assert "AUTH_SECRET_KEY tiene menos de" in mensaje
    assert "MERCADOPAGO_WEBHOOK_SECRET está vacía" in mensaje
    assert "FRONTEND_URL apunta a localhost" in mensaje


def test_el_error_no_muestra_los_valores_de_las_claves():
    """El error termina en los registros de Render: no puede incluir claves ni tokens."""
    mensaje = _error_de(
        AUTH_SECRET_KEY="clave-corta-secreta-1234",
        MERCADOPAGO_ACCESS_TOKEN="token-mp-que-no-debe-aparecer",
        JWT_PRIVATE_KEY="privada-que-no-debe-aparecer",
    )

    assert "clave-corta-secreta-1234" not in mensaje
    assert "token-mp-que-no-debe-aparecer" not in mensaje
    assert "privada-que-no-debe-aparecer" not in mensaje


# ---------- Desarrollo y test: nada cambia ----------

@pytest.mark.parametrize("entorno", ["development", "test"])
def test_fuera_de_produccion_se_aceptan_claves_debiles_y_direcciones_locales(entorno):
    config = _configuracion(
        ENVIRONMENT=entorno,
        AUTH_SECRET_KEY="corta",
        ARREPENTIMIENTO_SECRET_KEY="corta",
        MERCADOPAGO_WEBHOOK_SECRET="",
        FRONTEND_URL="http://localhost:5173",
        BACKEND_PUBLIC_URL="http://localhost:8000",
    )

    assert config.ENVIRONMENT == entorno


def test_fuera_de_produccion_se_aceptan_las_claves_del_env_example():
    config = _configuracion(
        ENVIRONMENT="development",
        AUTH_SECRET_KEY=_valor_de_env_ejemplo("AUTH_SECRET_KEY"),
        ARREPENTIMIENTO_SECRET_KEY=_valor_de_env_ejemplo("ARREPENTIMIENTO_SECRET_KEY"),
    )

    assert config.AUTH_SECRET_KEY in CLAVES_DE_EJEMPLO


# ---------- Scripts de reseteo y seed ----------

def test_la_guarda_no_corta_el_script_fuera_de_produccion(monkeypatch):
    for entorno in ("development", "test"):
        monkeypatch.setattr(settings, "ENVIRONMENT", entorno)
        assert exigir_entorno_no_productivo("seed.py") is None


def test_la_guarda_corta_el_script_en_produccion_con_un_mensaje_claro(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")

    with pytest.raises(SystemExit) as salida:
        exigir_entorno_no_productivo("seed.py")

    assert "seed.py" in str(salida.value)
    assert "ENVIRONMENT=production" in str(salida.value)
    assert "No se tocó la base de datos" in str(salida.value)


def test_la_guarda_no_distingue_mayusculas(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "Production")

    with pytest.raises(SystemExit):
        exigir_entorno_no_productivo("seed.py")


def test_reset_db_se_niega_en_produccion_y_no_toca_la_base(monkeypatch):
    reset_db = importlib.import_module("reset_db")
    motor = MagicMock()
    monkeypatch.setattr(reset_db, "engine", motor)
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")

    with pytest.raises(SystemExit):
        reset_db.resetear_base()

    motor.connect.assert_not_called()


@pytest.mark.parametrize(
    "modulo, funcion",
    [("seed", "run_seed"), ("seed_qr", "run_seed_con_qrs")],
)
def test_seed_y_seed_qr_se_niegan_en_produccion_y_no_tocan_la_base(monkeypatch, modulo, funcion):
    script = importlib.import_module(modulo)
    sesion = MagicMock()
    monkeypatch.setattr(script, "db", sesion)
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")

    with pytest.raises(SystemExit) as salida:
        getattr(script, funcion)()

    assert f"{modulo}.py" in str(salida.value)
    assert sesion.mock_calls == []


def test_seed_usuario_prueba_se_niega_en_produccion_y_no_abre_sesion(monkeypatch):
    script = importlib.import_module("seed_usuario_prueba")
    abrir_sesion = MagicMock()
    monkeypatch.setattr(script, "SessionLocal", abrir_sesion)
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")

    with pytest.raises(SystemExit):
        script.run()

    abrir_sesion.assert_not_called()
