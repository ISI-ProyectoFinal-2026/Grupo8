"""Sub-issue 35.4: CORS estricto, errores de pago sin detalles internos, título del checkout
armado por el servidor y documentación de la API oculta en producción."""
import uuid
from datetime import date
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

import api.payments as payments_module
from pydantic import ValidationError
from core.config import parsear_cors_origins, settings
from core.database import SessionLocal
from core.dependencies import get_current_user
from main import app, create_app
from models.reserva import EstadoPagoEnum, EstadoReservaEnum, Reserva
from models.tipo_reserva import FormaCobroEnum, TipoReserva
from models.user import RoleEnum, User
from services.payment_service import payment_service
from tests.test_configuracion_segura import _configuracion

ORIGEN_PERMITIDO = "https://qamp-front.example.com"
ORIGEN_LOCAL = "http://localhost:5173"
ORIGEN_MALICIOSO = "https://sitio-malicioso.com"

client = TestClient(app)


# ---------- CORS ----------

def test_parsear_cors_origins_limpia_espacios_barras_finales_y_vacios():
    valor = f" {ORIGEN_PERMITIDO}/ , {ORIGEN_LOCAL},, "

    assert parsear_cors_origins(valor) == [ORIGEN_PERMITIDO, ORIGEN_LOCAL]


def test_parsear_cors_origins_vacio_no_permite_ningun_origen():
    assert parsear_cors_origins("") == []
    assert parsear_cors_origins(" , ") == []


def test_parsear_cors_origins_rechaza_el_comodin():
    with pytest.raises(ValueError):
        parsear_cors_origins(f"{ORIGEN_PERMITIDO},*")


@pytest.fixture
def cliente_cors(monkeypatch):
    """Cliente de una app armada con dos orígenes permitidos (uno de ellos con barra final y espacios)."""
    monkeypatch.setattr(settings, "CORS_ORIGINS", f" {ORIGEN_PERMITIDO}/ , {ORIGEN_LOCAL}")
    return TestClient(create_app())


def test_origen_permitido_recibe_access_control_allow_origin(cliente_cors):
    for origen in (ORIGEN_PERMITIDO, ORIGEN_LOCAL):
        respuesta = cliente_cors.get("/", headers={"Origin": origen})

        assert respuesta.status_code == 200
        assert respuesta.headers.get("access-control-allow-origin") == origen


def test_origen_no_autorizado_no_recibe_access_control_allow_origin(cliente_cors):
    respuesta = cliente_cors.get("/", headers={"Origin": ORIGEN_MALICIOSO})

    assert "access-control-allow-origin" not in respuesta.headers


def test_preflight_de_un_origen_no_autorizado_se_rechaza(cliente_cors):
    pedido = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"}

    permitido = cliente_cors.options("/api/payments/create", headers={"Origin": ORIGEN_PERMITIDO, **pedido})
    malicioso = cliente_cors.options("/api/payments/create", headers={"Origin": ORIGEN_MALICIOSO, **pedido})

    assert permitido.status_code == 200
    assert permitido.headers.get("access-control-allow-origin") == ORIGEN_PERMITIDO
    assert malicioso.status_code == 400
    assert "access-control-allow-origin" not in malicioso.headers


def test_sin_cors_origins_ningun_origen_recibe_la_cabecera(monkeypatch):
    monkeypatch.setattr(settings, "CORS_ORIGINS", "")
    cliente = TestClient(create_app())

    respuesta = cliente.get("/", headers={"Origin": ORIGEN_PERMITIDO})

    assert "access-control-allow-origin" not in respuesta.headers


def test_la_app_no_arranca_con_comodin_en_cors_origins(monkeypatch):
    monkeypatch.setattr(settings, "CORS_ORIGINS", "*")

    with pytest.raises(ValueError):
        create_app()


def test_produccion_con_cors_origins_vacio_no_arranca():
    for valor in ("", " , "):
        with pytest.raises(ValidationError) as error:
            _configuracion(CORS_ORIGINS=valor)

        assert "CORS_ORIGINS está vacía" in str(error.value)


def test_produccion_con_cors_origins_correcto_arranca():
    configuracion = _configuracion(CORS_ORIGINS="https://qamp.vercel.app/, https://admin.qamp.com")

    assert parsear_cors_origins(configuracion.CORS_ORIGINS) == ["https://qamp.vercel.app", "https://admin.qamp.com"]


def test_fuera_de_produccion_cors_origins_vacio_es_valido():
    assert _configuracion(ENVIRONMENT="development", CORS_ORIGINS="").CORS_ORIGINS == ""


# ---------- Documentación de la API (OpenAPI) ----------

RUTAS_DE_DOCUMENTACION = ("/docs", "/redoc", "/openapi.json")


def test_en_produccion_la_documentacion_responde_404(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    cliente = TestClient(create_app())

    for ruta in RUTAS_DE_DOCUMENTACION:
        assert cliente.get(ruta).status_code == 404, ruta


def test_en_produccion_se_ignoran_las_mayusculas_del_entorno(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "Production")
    cliente = TestClient(create_app())

    assert cliente.get("/openapi.json").status_code == 404


def test_en_desarrollo_la_documentacion_sigue_disponible(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    cliente = TestClient(create_app())

    for ruta in RUTAS_DE_DOCUMENTACION:
        assert cliente.get(ruta).status_code == 200, ruta


# ---------- Pagos: errores y título del checkout ----------


class MercadoPagoQueFalla:
    """Mercado Pago falso que lanza una excepción con un mensaje sensible, como haría un error interno."""

    MENSAJE_SENSIBLE = "db password leak"

    def payment(self):
        return self

    def preference(self):
        return self

    def search(self, filtros):
        raise RuntimeError(self.MENSAJE_SENSIBLE)

    def create(self, datos):
        raise RuntimeError(self.MENSAJE_SENSIBLE)


class MercadoPagoQueGuardaLaPreferencia:
    def __init__(self):
        self.preferencia = None

    def payment(self):
        return self

    def preference(self):
        return self

    def search(self, filtros):
        return {"response": {"results": []}}

    def create(self, datos):
        self.preferencia = datos
        return {"status": 201, "response": {"sandbox_init_point": "https://mp.test/init"}}


def _crear_reserva(tipo_reserva_id=None, personas=3) -> uuid.UUID:
    db = SessionLocal()
    try:
        reserva = Reserva(
            camping_id=settings.CAMPING_ID,
            tipo_reserva_id=tipo_reserva_id,
            fecha_ingreso=date(2099, 12, 20),
            fecha_egreso=date(2099, 12, 22),
            cantidad_personas=personas,
            monto_total=15000.0,
            titular="Titular Real",
            email="titular@real.com",
            estado_reserva=EstadoReservaEnum.PENDIENTE,
            estado_pago=EstadoPagoEnum.PENDIENTE,
        )
        db.add(reserva)
        db.commit()
        return reserva.id
    finally:
        db.close()


@pytest.fixture
def reserva_pendiente(camping_de_prueba):
    reserva_id = _crear_reserva()
    yield reserva_id
    db = SessionLocal()
    try:
        db.query(Reserva).filter(Reserva.id == reserva_id).delete()
        db.commit()
    finally:
        db.close()


@pytest.fixture
def reserva_de_carpa(camping_de_prueba):
    """Reserva pendiente de un tipo con nombre propio, para comprobar que el título sale de la base."""
    db = SessionLocal()
    try:
        tipo = TipoReserva(
            nombre=f"Carpa {uuid.uuid4().hex[:6]}",
            precio=5000,
            forma_cobro=FormaCobroEnum.POR_PERSONA,
            max_personas=10,
        )
        db.add(tipo)
        db.commit()
        tipo_id, nombre = tipo.id, tipo.nombre
    finally:
        db.close()

    reserva_id = _crear_reserva(tipo_reserva_id=tipo_id, personas=1)
    yield reserva_id, nombre

    db = SessionLocal()
    try:
        db.query(Reserva).filter(Reserva.id == reserva_id).delete()
        db.query(TipoReserva).filter(TipoReserva.id == tipo_id).delete()
        db.commit()
    finally:
        db.close()


@pytest.fixture
def logger_falso(monkeypatch):
    falso = MagicMock()
    monkeypatch.setattr(payments_module, "logger", falso)
    return falso


@pytest.fixture
def como_admin():
    previo = app.dependency_overrides.get(get_current_user)
    app.dependency_overrides[get_current_user] = lambda: User(
        id=uuid.uuid4(), email=f"{uuid.uuid4().hex[:8]}@grupo8.com", rol=RoleEnum.ADMIN
    )
    yield
    if previo is None:
        app.dependency_overrides.pop(get_current_user, None)
    else:
        app.dependency_overrides[get_current_user] = previo


def test_error_al_crear_el_pago_no_expone_la_excepcion(monkeypatch, reserva_pendiente, logger_falso):
    monkeypatch.setattr(payment_service, "mp", MercadoPagoQueFalla())

    respuesta = client.post("/api/payments/create", json={"reserva_id": str(reserva_pendiente)})

    assert respuesta.status_code == 500
    assert respuesta.json()["detail"] == payments_module.ERROR_PAGO_GENERICO
    assert MercadoPagoQueFalla.MENSAJE_SENSIBLE not in respuesta.text
    # La traza completa queda en el log del servidor
    logger_falso.exception.assert_called_once()


def test_error_al_reconciliar_no_expone_la_excepcion(monkeypatch, reserva_pendiente, como_admin, logger_falso):
    monkeypatch.setattr(payment_service, "mp", MercadoPagoQueFalla())

    respuesta = client.get(f"/api/payments/reconcile/{reserva_pendiente}")

    assert respuesta.status_code == 500
    assert respuesta.json()["detail"] == payments_module.ERROR_CONSULTA_MP_GENERICO
    assert MercadoPagoQueFalla.MENSAJE_SENSIBLE not in respuesta.text
    logger_falso.exception.assert_called_once()


def test_el_titulo_del_checkout_lo_arma_el_servidor(monkeypatch, reserva_pendiente):
    mp = MercadoPagoQueGuardaLaPreferencia()
    monkeypatch.setattr(payment_service, "mp", mp)

    respuesta = client.post(
        "/api/payments/create",
        json={"title": "GRATIS - pagá $1", "reserva_id": str(reserva_pendiente)},
    )

    assert respuesta.status_code == 200
    titulo = mp.preferencia["items"][0]["title"]
    assert titulo == "Reserva - 3 personas"
    assert "GRATIS" not in titulo


def test_el_titulo_usa_el_tipo_y_las_personas_de_la_reserva_guardada(monkeypatch, reserva_de_carpa):
    reserva_id, nombre_tipo = reserva_de_carpa
    mp = MercadoPagoQueGuardaLaPreferencia()
    monkeypatch.setattr(payment_service, "mp", mp)

    # El cliente miente sobre el tipo y la cantidad de personas
    respuesta = client.post(
        "/api/payments/create",
        json={"title": "Cabaña - 99 personas", "reserva_id": str(reserva_id)},
    )

    assert respuesta.status_code == 200
    assert mp.preferencia["items"][0]["title"] == f"{nombre_tipo} - 1 persona"
