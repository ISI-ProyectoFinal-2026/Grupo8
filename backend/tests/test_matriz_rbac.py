"""Matriz de permisos 1.3.3.6 (RBAC e IDOR/BOLA) sobre la API, con un token real de cada rol.

Completa las celdas que no tenían prueba:
  - Mis reservas (GET /reservas/mias): ADMIN, SEGURIDAD y CLIENTE reciben 200 y solo ven las suyas.
  - Reserva y cotización (POST /reservas/cotizar y POST /reservas/): permitidas a los tres roles y sin sesión.
  - Regla anti-enumeración: consultar, descargar el QR o cancelar una reserva ajena responde
    exactamente igual que una reserva inexistente (mismo 404 y mismo cuerpo).

Los permisos de las rutas /admin y de bulk-sync están en test_autorizacion.py.
"""
import uuid
from datetime import date, timedelta
from typing import Dict, Optional, Tuple

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

from core.config import settings
from core.database import Base, SessionLocal, engine
from core.dependencies import get_current_user
from main import app
from models.pago import Pago
from models.reserva import EstadoPagoEnum, EstadoReservaEnum, Reserva
from models.user import RoleEnum, User
from schemas.reserva import hoy_argentina
from security.services import SecurityService
from services.payment_service import payment_service

Base.metadata.create_all(bind=engine)

client = TestClient(app)

# Las reservas necesitan el camping cargado (FK)
pytestmark = pytest.mark.usefixtures("camping_de_prueba")

INGRESO = hoy_argentina() + timedelta(days=45)
EGRESO = INGRESO + timedelta(days=1)

FIRMA_PNG = b"\x89PNG\r\n\x1a\n"

PERSONAS = [
    {"nombre": "Ana Pérez", "edad": 34, "condicion": "visitante"},
    {"nombre": "Luis Pérez", "edad": 8, "condicion": "visitante"},
]

ROLES_CON_SESION = [RoleEnum.ADMIN, RoleEnum.SEGURIDAD, RoleEnum.CLIENTE]
# None es el visitante sin sesión
QUIENES_PUEDEN_COTIZAR_Y_RESERVAR = [None, *ROLES_CON_SESION]

# Rutas que buscan la reserva solo entre las del usuario con sesión, sin importar su rol (ni el de ADMIN)
RUTAS_DE_UNA_RESERVA = [
    ("GET", "/reservas/{id}/qr"),
    ("GET", "/reservas/{id}/cancelacion"),
    ("POST", "/reservas/{id}/cancelar"),
]


def _nombre(valor: Optional[RoleEnum]) -> str:
    return "sin_sesion" if valor is None else valor.name


# ---------- Dobles y fixtures ----------

class MercadoPagoProhibido:
    """Si alguna de estas pruebas llega a Mercado Pago, falla: un 404 se responde antes de consultar nada."""

    def __getattr__(self, nombre):
        raise AssertionError(f"No debería consultarse Mercado Pago (se pidió {nombre}).")


@pytest.fixture(autouse=True)
def sin_mercado_pago(monkeypatch):
    monkeypatch.setattr(payment_service, "mp", MercadoPagoProhibido())


@pytest.fixture(scope="module")
def claves_es256():
    """Par de claves efímero, generado en memoria."""
    privada = ec.generate_private_key(ec.SECP256R1())
    return privada.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode()


@pytest.fixture(autouse=True)
def seguridad_con_clave_efimera(monkeypatch, claves_es256):
    monkeypatch.setattr(
        "services.payment_service.SecurityService", lambda: SecurityService(private_key=claves_es256)
    )


@pytest.fixture(autouse=True)
def sin_override_de_autenticacion():
    """Acá se usan tokens reales: se quita el reemplazo de get_current_user mientras corre cada test."""
    previo = app.dependency_overrides.pop(get_current_user, None)
    yield
    if previo is not None:
        app.dependency_overrides[get_current_user] = previo


class Datos:
    """Crea usuarios y reservas y lleva la cuenta de lo creado para borrarlo al terminar."""

    def __init__(self) -> None:
        self.usuarios: list = []
        self.reservas: list = []

    def usuario(self, rol: RoleEnum = RoleEnum.CLIENTE) -> uuid.UUID:
        db = SessionLocal()
        try:
            usuario = User(
                email=f"rbac_{uuid.uuid4()}@grupo8.com",
                password_hash="secreto",
                nombre=f"Usuario {rol.name}",
                dni=str(uuid.uuid4().int)[:8],
                rol=rol,
            )
            db.add(usuario)
            db.commit()
            self.usuarios.append(usuario.id)
            return usuario.id
        finally:
            db.close()

    def reserva(
        self,
        user_id: uuid.UUID,
        estado_pago: EstadoPagoEnum = EstadoPagoEnum.PAGADO,
        estado_reserva: EstadoReservaEnum = EstadoReservaEnum.CONFIRMADA,
    ) -> uuid.UUID:
        """Por defecto pagada y confirmada, el estado en que el QR y la cancelación están disponibles."""
        db = SessionLocal()
        try:
            reserva = Reserva(
                user_id=user_id,
                camping_id=settings.CAMPING_ID,
                # Fechas lejanas: el exp del QR siempre queda en el futuro
                fecha_ingreso=date(2099, 12, 20),
                fecha_egreso=date(2099, 12, 22),
                cantidad_personas=2,
                monto_total=15000.0,
                titular="Titular RBAC",
                email="titular.rbac@grupo8.com",
                estado_pago=estado_pago,
                estado_reserva=estado_reserva,
            )
            db.add(reserva)
            db.commit()
            self.reservas.append(reserva.id)
            return reserva.id
        finally:
            db.close()

    def registrar_reserva_creada_por_la_api(self, reserva_id: str) -> None:
        self.reservas.append(uuid.UUID(reserva_id))

    def sesion(self, rol: Optional[RoleEnum]) -> Tuple[Dict[str, str], Optional[uuid.UUID]]:
        """Cabeceras con el token de un usuario nuevo de ese rol y su id. Sin rol: sin cabeceras."""
        if rol is None:
            return {}, None
        user_id = self.usuario(rol)
        token = jwt.encode({"sub": str(user_id)}, settings.AUTH_SECRET_KEY, algorithm="HS256")
        return {"Authorization": f"Bearer {token}"}, user_id


@pytest.fixture
def datos(configurar_camping):
    # El cupo alto evita depender de las reservas que haya en la base local
    configurar_camping(capacidad_total=100_000)
    creados = Datos()
    yield creados

    db = SessionLocal()
    try:
        db.query(Pago).filter(Pago.reserva_id.in_(creados.reservas)).delete(synchronize_session=False)
        db.query(Reserva).filter(Reserva.id.in_(creados.reservas)).delete(synchronize_session=False)
        db.query(User).filter(User.id.in_(creados.usuarios)).delete(synchronize_session=False)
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


# ---------- Mis reservas: GET /reservas/mias ----------

def test_mis_reservas_sin_sesion_da_401():
    assert client.get("/reservas/mias").status_code == 401


@pytest.mark.parametrize("rol", ROLES_CON_SESION, ids=_nombre)
def test_mis_reservas_da_200_y_solo_muestra_las_propias(rol, datos):
    cabeceras, yo = datos.sesion(rol)
    mia = datos.reserva(yo)
    # La de otro cliente existe en la base, pero no tiene que aparecer en la lista
    datos.reserva(datos.usuario())

    response = client.get("/reservas/mias", headers=cabeceras)

    assert response.status_code == 200
    assert {reserva["id"] for reserva in response.json()} == {str(mia)}


# ---------- Reserva y cotización ----------

@pytest.mark.parametrize("rol", QUIENES_PUEDEN_COTIZAR_Y_RESERVAR, ids=_nombre)
def test_cotizar_esta_permitido_con_cualquier_rol_y_sin_sesion(rol, datos):
    cabeceras, _ = datos.sesion(rol)

    response = client.post(
        "/reservas/cotizar",
        json={
            "fecha_ingreso": INGRESO.isoformat(),
            "fecha_egreso": EGRESO.isoformat(),
            "personas": [{"edad": p["edad"], "condicion": p["condicion"]} for p in PERSONAS],
        },
        headers=cabeceras,
    )

    assert response.status_code == 200, response.text
    assert response.json()["total"] > 0


@pytest.mark.parametrize("rol", QUIENES_PUEDEN_COTIZAR_Y_RESERVAR, ids=_nombre)
def test_reservar_esta_permitido_con_cualquier_rol_y_sin_sesion(rol, datos):
    cabeceras, user_id = datos.sesion(rol)

    response = client.post(
        "/reservas/",
        json={
            "fecha_ingreso": INGRESO.isoformat(),
            "fecha_egreso": EGRESO.isoformat(),
            "personas": PERSONAS,
            "email": f"{uuid.uuid4().hex[:10]}@test.com",
        },
        headers=cabeceras,
    )

    assert response.status_code == 201, response.text
    datos.registrar_reserva_creada_por_la_api(response.json()["id"])
    # Con sesión queda a nombre de quien reservó, sea cual sea su rol; sin sesión, sin dueño
    assert response.json()["user_id"] == (str(user_id) if user_id else None)


# ---------- Anti-enumeración (IDOR/BOLA): ajena = inexistente ----------

@pytest.mark.parametrize("rol", ROLES_CON_SESION, ids=_nombre)
@pytest.mark.parametrize("metodo, ruta", RUTAS_DE_UNA_RESERVA, ids=[ruta for _, ruta in RUTAS_DE_UNA_RESERVA])
def test_una_reserva_ajena_responde_igual_que_una_inexistente(metodo, ruta, rol, datos):
    # Pagada y confirmada: si la ruta mirara el estado antes que el dueño, contestaría otra cosa (403 o 422)
    ajena = datos.reserva(datos.usuario())
    cabeceras, _ = datos.sesion(rol)

    sobre_la_ajena = client.request(metodo, ruta.format(id=ajena), headers=cabeceras)
    sobre_la_inexistente = client.request(metodo, ruta.format(id=uuid.uuid4()), headers=cabeceras)

    assert sobre_la_ajena.status_code == 404
    assert sobre_la_inexistente.status_code == 404
    assert sobre_la_ajena.json() == sobre_la_inexistente.json()
    assert sobre_la_ajena.headers["content-type"] == sobre_la_inexistente.headers["content-type"]
    # Y el intento no tocó nada
    assert _estados(ajena) == (EstadoPagoEnum.PAGADO, EstadoReservaEnum.CONFIRMADA)


@pytest.mark.parametrize("rol", [RoleEnum.CLIENTE, RoleEnum.SEGURIDAD], ids=_nombre)
def test_verificar_el_pago_de_una_reserva_ajena_responde_igual_que_una_inexistente(rol, datos):
    # El administrador sí puede verificar cualquier reserva, por eso no entra en esta prueba
    ajena = datos.reserva(datos.usuario(), EstadoPagoEnum.PENDIENTE, EstadoReservaEnum.PENDIENTE)
    cabeceras, _ = datos.sesion(rol)

    sobre_la_ajena = client.get(f"/api/payments/reconcile/{ajena}", headers=cabeceras)
    sobre_la_inexistente = client.get(f"/api/payments/reconcile/{uuid.uuid4()}", headers=cabeceras)

    assert sobre_la_ajena.status_code == 404
    assert sobre_la_inexistente.status_code == 404
    assert sobre_la_ajena.json() == sobre_la_inexistente.json()
    assert _estados(ajena) == (EstadoPagoEnum.PENDIENTE, EstadoReservaEnum.PENDIENTE)


def test_el_duenio_si_accede_a_su_reserva(datos):
    """Control de las pruebas anteriores: el 404 es por el dueño, no porque las rutas estén rotas."""
    cabeceras, duenio = datos.sesion(RoleEnum.CLIENTE)
    reserva = datos.reserva(duenio)

    condiciones = client.get(f"/reservas/{reserva}/cancelacion", headers=cabeceras)
    qr = client.get(f"/reservas/{reserva}/qr", headers=cabeceras)

    assert condiciones.status_code == 200, condiciones.text
    assert qr.status_code == 200
    assert qr.content.startswith(FIRMA_PNG)
