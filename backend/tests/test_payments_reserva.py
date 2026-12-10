import uuid
from datetime import date
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import api.payments as payments_module
from core.config import settings
from core.database import Base, SessionLocal, engine
from core.dependencies import get_current_user
from main import app
from models.reserva import Reserva, EstadoPagoEnum, EstadoReservaEnum
from models.user import RoleEnum, User
from services.payment_service import payment_service

Base.metadata.create_all(bind=engine)

client = TestClient(app)

# Las reservas necesitan el camping cargado
pytestmark = pytest.mark.usefixtures("camping_de_prueba")


class MercadoPagoFalso:
    """Reemplaza al SDK para no pegarle a Mercado Pago en los tests."""

    def __init__(self, estado_pago="approved", reserva_id=None, resultados_busqueda=None):
        self.estado_pago = estado_pago
        self.reserva_id = reserva_id
        self.resultados_busqueda = resultados_busqueda or []
        self.preferencia = None
        # Cuántas veces se consultó el pago: una consulta rechazada por permisos no debe llegar a Mercado Pago
        self.consultas = 0

    def payment(self):
        return self

    def preference(self):
        return self

    def get(self, payment_id):
        return {
            "status": 200,
            "response": {
                "status": self.estado_pago,
                "external_reference": self.reserva_id,
                "transaction_amount": 15000.0,
            },
        }

    def search(self, filtros):
        self.consultas += 1
        return {"response": {"results": self.resultados_busqueda}}

    def create(self, datos):
        self.preferencia = datos
        return {"status": 201, "response": {"sandbox_init_point": "https://mp.test/init"}}


class SecurityServiceFalso:
    payloads = []

    def generate_offline_qr_token(self, payload):
        SecurityServiceFalso.payloads.append(payload)
        return "jwt-de-prueba"


class EmailServiceFalso:
    enviados = []

    def enviar_confirmacion_sync(self, destinatario, datos_reserva, jwt_token):  # <-- mismo nombre que usa payments.py
        EmailServiceFalso.enviados.append({
            "destinatario": destinatario,
            "datos_reserva": datos_reserva,
            "jwt_token": jwt_token,
        })


@pytest.fixture
def servicios_falsos(monkeypatch):
    SecurityServiceFalso.payloads = []
    EmailServiceFalso.enviados = []
    monkeypatch.setattr("services.payment_service.SecurityService", SecurityServiceFalso)
    monkeypatch.setattr("services.payment_service.email_service", EmailServiceFalso())


@pytest.fixture
def reserva_pendiente():
    """Reserva pendiente con titular distinto al usuario, para verificar de dónde salen los datos."""
    db = SessionLocal()
    try:
        usuario = User(
            email=f"pago_{uuid.uuid4()}@grupo8.com",
            password_hash="secreto",
            nombre="Usuario Logueado",
            dni=str(uuid.uuid4().int)[:8],
            is_socio=False,
        )
        db.add(usuario)
        db.commit()
        db.refresh(usuario)

        reserva = Reserva(
            user_id=usuario.id,
            camping_id=settings.CAMPING_ID,
            # Fechas lejanas para que el exp del QR siempre quede en el futuro
            fecha_ingreso=date(2099, 12, 20),
            fecha_egreso=date(2099, 12, 22),
            cantidad_personas=3,
            monto_total=15000.0,
            titular="Titular Real",
            email="titular@real.com",
            telefono="2604123456",
            estado_reserva=EstadoReservaEnum.PENDIENTE,
            estado_pago=EstadoPagoEnum.PENDIENTE,
        )
        db.add(reserva)
        db.commit()
        db.refresh(reserva)
        reserva_id = reserva.id
    finally:
        db.close()

    yield reserva_id

    db = SessionLocal()
    try:
        db.query(Reserva).filter(Reserva.id == reserva_id).delete()
        db.commit()
    finally:
        db.close()


def _estados(reserva_id):
    db = SessionLocal()
    try:
        reserva = db.query(Reserva).filter(Reserva.id == reserva_id).first()
        return reserva.estado_pago, reserva.estado_reserva
    finally:
        db.close()


def _llamar_webhook():
    return client.post("/api/payments/webhook", json={"type": "payment", "data": {"id": "123"}})


# ---------- Webhook ----------

def test_webhook_pago_aprobado_confirma_la_reserva_y_manda_el_mail(
    monkeypatch, servicios_falsos, reserva_pendiente
):
    monkeypatch.setattr(payment_service, "mp", MercadoPagoFalso(reserva_id=str(reserva_pendiente)))

    response = _llamar_webhook()

    assert response.status_code == 200
    assert _estados(reserva_pendiente) == (EstadoPagoEnum.PAGADO, EstadoReservaEnum.CONFIRMADA)

    # El mail va al email y al nombre del titular, no al user_id
    assert len(EmailServiceFalso.enviados) == 1
    envio = EmailServiceFalso.enviados[0]
    assert envio["destinatario"] == "titular@real.com"
    assert envio["datos_reserva"]["nombre_cliente"] == "Titular Real"
    assert envio["datos_reserva"]["fecha_ingreso"] == "2099-12-20"
    assert envio["jwt_token"] == "jwt-de-prueba"


def test_webhook_arma_el_payload_del_qr_con_los_datos_de_la_reserva(
    monkeypatch, servicios_falsos, reserva_pendiente
):
    monkeypatch.setattr(payment_service, "mp", MercadoPagoFalso(reserva_id=str(reserva_pendiente)))

    _llamar_webhook()

    assert len(SecurityServiceFalso.payloads) == 1
    payload = SecurityServiceFalso.payloads[0]
    assert payload.reserva_id == str(reserva_pendiente)
    assert payload.camping_id == settings.CAMPING_ID
    assert payload.cantidad_personas == 3
    assert payload.typ == "visitante"
    assert payload.dat == "2099-12-20"
    assert payload.exp > payload.iat


def test_webhook_duplicado_no_reenvia_el_mail(monkeypatch, servicios_falsos, reserva_pendiente):
    monkeypatch.setattr(payment_service, "mp", MercadoPagoFalso(reserva_id=str(reserva_pendiente)))

    _llamar_webhook()
    _llamar_webhook()

    assert len(EmailServiceFalso.enviados) == 1


def test_webhook_pago_rechazado_no_cambia_los_estados(
    monkeypatch, servicios_falsos, reserva_pendiente
):
    monkeypatch.setattr(
        payment_service, "mp",
        MercadoPagoFalso(estado_pago="rejected", reserva_id=str(reserva_pendiente)),
    )

    response = _llamar_webhook()

    assert response.status_code == 200
    assert _estados(reserva_pendiente) == (EstadoPagoEnum.PENDIENTE, EstadoReservaEnum.PENDIENTE)
    assert EmailServiceFalso.enviados == []


# ---------- Crear preferencia ----------

def _crear_preferencia(monkeypatch, reserva_id, frontend_url, backend_url):
    """Crea la preferencia con las direcciones indicadas y devuelve lo que se le mandó a Mercado Pago."""
    monkeypatch.setattr(settings, "FRONTEND_URL", frontend_url)
    monkeypatch.setattr(settings, "BACKEND_PUBLIC_URL", backend_url)
    mp = MercadoPagoFalso()
    monkeypatch.setattr(payment_service, "mp", mp)

    response = client.post(
        "/api/payments/create",
        json={"title": "Entrada General - 3 personas", "reserva_id": str(reserva_id)},
    )

    assert response.status_code == 200
    return mp.preferencia


def test_crear_preferencia_cobra_el_monto_guardado_en_la_reserva(monkeypatch, reserva_pendiente):
    mp = MercadoPagoFalso()
    monkeypatch.setattr(payment_service, "mp", mp)

    response = client.post(
        "/api/payments/create",
        json={"title": "Entrada General - 3 personas", "reserva_id": str(reserva_pendiente)},
    )

    assert response.status_code == 200
    assert response.json()["init_point"] == "https://mp.test/init"
    assert mp.preferencia["items"][0]["unit_price"] == 15000.0
    assert mp.preferencia["external_reference"] == str(reserva_pendiente)


def test_crear_preferencia_usa_las_direcciones_de_la_configuracion(monkeypatch, reserva_pendiente):
    preferencia = _crear_preferencia(
        monkeypatch, reserva_pendiente,
        frontend_url="https://qamp-web.example.com",
        backend_url="https://qamp-api.example.com",
    )

    assert preferencia["back_urls"] == {
        "success": "https://qamp-web.example.com/pago/exito",
        "failure": "https://qamp-web.example.com/pago/rechazado",
        "pending": "https://qamp-web.example.com/pago/pendiente",
    }
    assert preferencia["notification_url"] == "https://qamp-api.example.com/api/payments/webhook"


def test_crear_preferencia_tolera_la_barra_final_en_las_direcciones(monkeypatch, reserva_pendiente):
    preferencia = _crear_preferencia(
        monkeypatch, reserva_pendiente,
        frontend_url="https://qamp-web.example.com/",
        backend_url="https://qamp-api.example.com/",
    )

    assert preferencia["back_urls"]["success"] == "https://qamp-web.example.com/pago/exito"
    assert preferencia["notification_url"] == "https://qamp-api.example.com/api/payments/webhook"


@pytest.mark.parametrize(
    "backend_url",
    ["http://localhost:8000", "http://127.0.0.1:8000", "http://localhost", ""],
)
def test_con_backend_local_no_se_envia_notification_url(monkeypatch, reserva_pendiente, backend_url):
    # Mercado Pago no acepta direcciones locales: el pago se confirma con "Verificar pago"
    preferencia = _crear_preferencia(
        monkeypatch, reserva_pendiente,
        frontend_url="http://localhost:5173",
        backend_url=backend_url,
    )

    assert "notification_url" not in preferencia
    assert preferencia["back_urls"]["success"] == "http://localhost:5173/pago/exito"


def test_con_frontend_publicado_vuelve_solo_a_la_web(monkeypatch, reserva_pendiente):
    preferencia = _crear_preferencia(
        monkeypatch, reserva_pendiente,
        frontend_url="https://qamp-web.example.com",
        backend_url="https://qamp-api.example.com",
    )

    assert preferencia["auto_return"] == "approved"


@pytest.mark.parametrize("frontend_url", ["http://localhost:5173", "http://127.0.0.1:5173", ""])
def test_con_frontend_local_no_se_envia_auto_return(monkeypatch, reserva_pendiente, frontend_url):
    # Mercado Pago rechaza la preferencia si pide auto_return con back_urls locales
    preferencia = _crear_preferencia(
        monkeypatch, reserva_pendiente,
        frontend_url=frontend_url,
        backend_url="https://qamp-api.example.com",
    )

    assert "auto_return" not in preferencia


def test_payments_no_tiene_direcciones_fijas():
    codigo = Path(payments_module.__file__).read_text(encoding="utf-8")

    assert "localhost" not in codigo
    assert "ngrok" not in codigo


def test_crear_preferencia_con_reserva_inexistente_devuelve_404(monkeypatch):
    monkeypatch.setattr(payment_service, "mp", MercadoPagoFalso())

    response = client.post(
        "/api/payments/create",
        json={"title": "Reserva", "reserva_id": str(uuid.uuid4())},
    )

    assert response.status_code == 404


# ---------- Reconciliación manual ----------

def test_reconciliar_pago_aprobado_confirma_la_reserva(monkeypatch, reserva_pendiente, como_admin):
    monkeypatch.setattr(
        payment_service, "mp",
        MercadoPagoFalso(resultados_busqueda=[{"id": 99, "status": "approved", "transaction_amount": 15000.0}]),
    )

    response = client.get(f"/api/payments/reconcile/{reserva_pendiente}")

    assert response.status_code == 200
    assert response.json()["status"] == "reconciliado"
    assert _estados(reserva_pendiente) == (EstadoPagoEnum.PAGADO, EstadoReservaEnum.CONFIRMADA)


# ---------- Reconciliación: quién puede pedirla y qué se revela (32.1) ----------

@pytest.fixture
def sesion_como():
    """Hace que get_current_user devuelva al usuario indicado y restaura el reemplazo previo al terminar."""
    previo = app.dependency_overrides.get(get_current_user)

    def _iniciar(usuario_id, rol=RoleEnum.CLIENTE):
        app.dependency_overrides[get_current_user] = lambda: User(
            id=usuario_id, email=f"{uuid.uuid4().hex[:8]}@grupo8.com", rol=rol
        )

    yield _iniciar
    if previo is None:
        app.dependency_overrides.pop(get_current_user, None)
    else:
        app.dependency_overrides[get_current_user] = previo


def _duenio_de(reserva_id):
    db = SessionLocal()
    try:
        return db.query(Reserva).filter(Reserva.id == reserva_id).first().user_id
    finally:
        db.close()


@pytest.mark.parametrize(
    "reserva_id",
    [
        "no-es-un-uuid",
        "123",
        "00000000-0000-0000-0000-00000000000",  # le falta un carácter
        "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz",
    ],
)
def test_reconciliar_un_id_que_no_es_uuid_devuelve_422_y_no_consulta_a_mercado_pago(
    reserva_id, monkeypatch, como_admin
):
    mp = MercadoPagoFalso()
    monkeypatch.setattr(payment_service, "mp", mp)

    response = client.get(f"/api/payments/reconcile/{reserva_id}")

    assert response.status_code == 422
    assert mp.consultas == 0


def test_reconciliar_una_reserva_ajena_responde_igual_que_una_inexistente(
    monkeypatch, reserva_pendiente, sesion_como
):
    mp = MercadoPagoFalso(resultados_busqueda=[{"id": 99, "status": "approved", "transaction_amount": 15000.0}])
    monkeypatch.setattr(payment_service, "mp", mp)
    sesion_como(uuid.uuid4())  # otro cliente: no es el dueño de reserva_pendiente

    ajena = client.get(f"/api/payments/reconcile/{reserva_pendiente}")
    inexistente = client.get(f"/api/payments/reconcile/{uuid.uuid4()}")

    # Mismo código y mismo cuerpo: desde afuera no se distingue una de otra
    assert ajena.status_code == 404
    assert inexistente.status_code == 404
    assert ajena.json() == inexistente.json()
    # Y la reserva ajena no se tocó, aunque Mercado Pago tuviera un pago aprobado
    assert mp.consultas == 0
    assert _estados(reserva_pendiente) == (EstadoPagoEnum.PENDIENTE, EstadoReservaEnum.PENDIENTE)


def test_el_duenio_puede_reconciliar_su_propia_reserva(monkeypatch, reserva_pendiente, sesion_como):
    monkeypatch.setattr(
        payment_service, "mp",
        MercadoPagoFalso(resultados_busqueda=[{"id": 99, "status": "approved", "transaction_amount": 15000.0}]),
    )
    sesion_como(_duenio_de(reserva_pendiente))

    response = client.get(f"/api/payments/reconcile/{reserva_pendiente}")

    assert response.status_code == 200
    assert response.json()["status"] == "reconciliado"
    assert _estados(reserva_pendiente) == (EstadoPagoEnum.PAGADO, EstadoReservaEnum.CONFIRMADA)


def test_un_admin_puede_reconciliar_la_reserva_de_otro_usuario(monkeypatch, reserva_pendiente, sesion_como):
    monkeypatch.setattr(
        payment_service, "mp",
        MercadoPagoFalso(resultados_busqueda=[{"id": 99, "status": "approved", "transaction_amount": 15000.0}]),
    )
    sesion_como(uuid.uuid4(), RoleEnum.ADMIN)

    response = client.get(f"/api/payments/reconcile/{reserva_pendiente}")

    assert response.status_code == 200
    assert response.json()["status"] == "reconciliado"


def test_un_admin_recibe_404_si_la_reserva_no_existe(monkeypatch, como_admin):
    mp = MercadoPagoFalso()
    monkeypatch.setattr(payment_service, "mp", mp)

    response = client.get(f"/api/payments/reconcile/{uuid.uuid4()}")

    assert response.status_code == 404
    assert mp.consultas == 0
