import uuid
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from main import app
from core.database import SessionLocal, engine, Base
from core.tiempo import hoy_negocio
from models.user import User
from models.reserva import Reserva, EstadoPagoEnum, EstadoReservaEnum
from services.camping_service import obtener_o_crear_camping
from models.ingreso_fisico import FormaPagoEnum, IngresoFisico, TipoIngresoEnum
from models.conflictos import ConflictosSincronizacion
from decimal import Decimal
from typing import Optional
from sqlalchemy import func
import pytest

# Aseguramos que las tablas existan, siguiendo el mismo patrón que
# tests/test_reservas.py (operación idempotente).
Base.metadata.create_all(bind=engine)

client = TestClient(app)

# bulk-sync exige rol SEGURIDAD; estos tests no prueban la autorización (eso está en test_autorizacion.py)
pytestmark = pytest.mark.usefixtures("como_guardia")


_creados: list[tuple[uuid.UUID, uuid.UUID]] = []  # (reserva_id, usuario_id)
# Los ingresos manuales no tienen reserva: se borran por jti
_jtis_manuales: list[str] = []

@pytest.fixture(autouse=True, scope="module")
def _limpiar_reservas_de_prueba():
    yield
    reservas = [reserva_id for reserva_id, _ in _creados]
    usuarios = [usuario_id for _, usuario_id in _creados]
    db = SessionLocal()
    try:
        db.query(IngresoFisico).filter(IngresoFisico.jti.in_(_jtis_manuales)).delete(synchronize_session=False)
        db.query(IngresoFisico).filter(IngresoFisico.reserva_id.in_(reservas)).delete(synchronize_session=False)
        # conflictos_sincronizacion no tiene FK a reservas, así que no se borra sola con la reserva
        db.query(ConflictosSincronizacion).filter(
            ConflictosSincronizacion.reserva_id.in_(reservas)
        ).delete(synchronize_session=False)
        db.query(Reserva).filter(Reserva.id.in_(reservas)).delete(synchronize_session=False)
        db.query(User).filter(User.id.in_(usuarios)).delete(synchronize_session=False)
        db.commit()
    finally:
        db.close()


def _crear_reserva_de_prueba() -> str:
    """Crea un usuario y una reserva reales en la BD de test, necesarios
    para poder ejercitar el endpoint real de sincronización de ingresos."""
    db = SessionLocal()
    try:
        usuario = User(
            email=f"ingreso_test_{uuid.uuid4()}@grupo8.com",
            password_hash="secreto",
            nombre="Usuario Ingreso Test",
            dni=str(uuid.uuid4().int)[:8],
        )
        db.add(usuario)
        db.commit()
        db.refresh(usuario)

        camping = obtener_o_crear_camping(db)
        # Estos tests escanean ahora: la reserva tiene que incluir el día de hoy (28.1)
        hoy = hoy_negocio()
        reserva = Reserva(
            user_id=usuario.id,
            camping_id=camping.camping_id,
            fecha_ingreso=hoy,
            fecha_egreso=hoy,
            cantidad_personas=2,
            monto_total=10000.0,
            titular=usuario.nombre,
            email=usuario.email,
            estado_reserva=EstadoReservaEnum.CONFIRMADA,
            estado_pago=EstadoPagoEnum.PAGADO,
        )
        db.add(reserva)
        db.commit()
        db.refresh(reserva)
        _creados.append((reserva.id, usuario.id))
        return str(reserva.id)
    finally:
        db.close()


def test_bulk_sync_reserva_inexistente_queda_en_errores():
    payload = {
        "ingresos": [
            {
                "tipo_ingreso": "QR",
                "dispositivo_id": "dispositivo-test",
                "jti": str(uuid.uuid4()),
                "reserva_id": str(uuid.uuid4()),
                "fecha_escaneo": datetime.now(timezone.utc).isoformat(),
            }
        ]
    }

    response = client.post("/api/v1/ingresos/bulk-sync", json=payload)

    assert response.status_code == 200
    data = response.json()
    assert data["procesados"] == 0
    assert data["conflictos"] == 0
    assert data["sincronizados_jti"] == []
    assert len(data["errores"]) == 1
    assert "no encontrada" in data["errores"][0]["motivo"]


def test_bulk_sync_ingreso_nuevo_se_procesa_correctamente():
    reserva_id = _crear_reserva_de_prueba()
    jti = str(uuid.uuid4())

    payload = {
        "ingresos": [
            {
                "tipo_ingreso": "QR",
                "jti": jti,
                "dispositivo_id": "dispositivo-test",
                "reserva_id": reserva_id,
                "fecha_escaneo": datetime.now(timezone.utc).isoformat(),
            }
        ]
    }

    response = client.post("/api/v1/ingresos/bulk-sync", json=payload)

    assert response.status_code == 200
    data = response.json()
    assert data["procesados"] == 1
    assert data["conflictos"] == 0
    assert data["sincronizados_jti"] == [jti]
    assert data["errores"] == []


def test_bulk_sync_ingreso_duplicado_se_marca_como_conflicto():
    reserva_id = _crear_reserva_de_prueba()

    # Simulamos que la reserva ya tiene un ingreso físico registrado,
    # para ejercitar la rama de "Conflicto por Duplicado".
    db = SessionLocal()
    try:
        ingreso_previo = IngresoFisico(
            reserva_id=uuid.UUID(reserva_id),
            fecha_hora_ingreso=datetime.now(timezone.utc),
            tipo_ingreso=TipoIngresoEnum.WEB,
            sincronizado_offline=True,
        )
        db.add(ingreso_previo)
        db.commit()
    finally:
        db.close()

    jti_duplicado = str(uuid.uuid4())
    payload = {
        "ingresos": [
            {
                "tipo_ingreso": "QR",
                "dispositivo_id": "dispositivo-test",
                "jti": jti_duplicado,
                "reserva_id": reserva_id,
                "fecha_escaneo": datetime.now(timezone.utc).isoformat(),
            }
        ]
    }

    response = client.post("/api/v1/ingresos/bulk-sync", json=payload)

    assert response.status_code == 200
    data = response.json()
    assert data["procesados"] == 0
    assert data["conflictos"] == 1
    assert data["sincronizados_jti"] == [jti_duplicado]
    assert data["errores"] == []


def test_bulk_sync_multiples_ingresos_en_un_solo_batch():
    """Ejercita el loop completo del endpoint con más de un elemento."""
    reserva_id_1 = _crear_reserva_de_prueba()
    reserva_id_2 = _crear_reserva_de_prueba()

    payload = {
        "ingresos": [
            {
                "tipo_ingreso": "QR",
                "dispositivo_id": "dispositivo-test",
                "jti": str(uuid.uuid4()),
                "reserva_id": reserva_id_1,
                "fecha_escaneo": datetime.now(timezone.utc).isoformat(),
            },
            {
                "tipo_ingreso": "QR",
                "dispositivo_id": "dispositivo-test",
                "jti": str(uuid.uuid4()),
                "reserva_id": reserva_id_2,
                "fecha_escaneo": datetime.now(timezone.utc).isoformat(),
            },
        ]
    }

    response = client.post("/api/v1/ingresos/bulk-sync", json=payload)

    assert response.status_code == 200
    data = response.json()
    assert data["procesados"] == 2
    assert len(data["sincronizados_jti"]) == 2
    
    
URL_SYNC = "/api/v1/ingresos/bulk-sync"


def _item_qr(reserva_id: str, jti: Optional[str] = None, **cambios) -> dict:
    item = {
        "tipo_ingreso": "QR",
        "jti": jti or str(uuid.uuid4()),
        "dispositivo_id": "dispositivo-test",
        "reserva_id": reserva_id,
        "fecha_escaneo": datetime.now(timezone.utc).isoformat(),
    }
    item.update(cambios)
    return item


def _item_manual(**cambios) -> dict:
    item = {
        "tipo_ingreso": "MANUAL",
        "jti": f"manual-{uuid.uuid4()}",
        "dispositivo_id": "dispositivo-test",
        "fecha_escaneo": datetime.now(timezone.utc).isoformat(),
        "cantidad_personas": 3,
        "monto_cobrado": 4500.50,
        "nombre": "Visitante Efectivo",
        "dni": "30123456",
    }
    item.update(cambios)
    _jtis_manuales.append(item["jti"])
    return item


def test_bulk_sync_lote_mixto_guarda_los_validos_y_reporta_el_invalido():
    reserva_id = _crear_reserva_de_prueba()
    qr = _item_qr(reserva_id)
    manual = _item_manual()
    invalido = _item_manual(jti=f"manual-{uuid.uuid4()}", monto_cobrado=-10, nombre="")

    response = client.post(URL_SYNC, json={"ingresos": [qr, manual, invalido]})

    assert response.status_code == 200
    data = response.json()
    assert data["procesados"] == 2
    assert data["conflictos"] == 0
    assert data["sincronizados_jti"] == [qr["jti"], manual["jti"]]
    assert len(data["errores"]) == 1
    assert data["errores"][0]["indice"] == 2
    assert data["errores"][0]["jti"] == invalido["jti"]

    db = SessionLocal()
    try:
        filas = db.query(IngresoFisico).filter(
            IngresoFisico.jti.in_([qr["jti"], manual["jti"], invalido["jti"]])
        ).all()
        por_jti = {f.jti: f for f in filas}
        assert set(por_jti) == {qr["jti"], manual["jti"]}  # el inválido no se guardó
        assert por_jti[qr["jti"]].tipo_ingreso == TipoIngresoEnum.WEB
        assert por_jti[manual["jti"]].tipo_ingreso == TipoIngresoEnum.ESPONTANEO
        assert por_jti[manual["jti"]].cantidad_personas == 3
        assert por_jti[manual["jti"]].monto_cobrado == Decimal("4500.50")
        assert por_jti[manual["jti"]].dni == "30123456"
    finally:
        db.close()


# ---------- Forma de pago del ingreso manual (29.3) ----------

def _forma_pago_guardada(jti: str):
    db = SessionLocal()
    try:
        return db.query(IngresoFisico).filter(IngresoFisico.jti == jti).one().forma_pago
    finally:
        db.close()


@pytest.mark.parametrize("enviada,esperada", [
    ("EFECTIVO", FormaPagoEnum.EFECTIVO),
    ("TRANSFERENCIA", FormaPagoEnum.TRANSFERENCIA),
])
def test_bulk_sync_guarda_la_forma_de_pago_del_ingreso_manual(enviada, esperada):
    manual = _item_manual(forma_pago=enviada)

    response = client.post(URL_SYNC, json={"ingresos": [manual]})

    assert response.status_code == 200
    assert response.json()["procesados"] == 1
    assert _forma_pago_guardada(manual["jti"]) == esperada


def test_bulk_sync_manual_sin_forma_de_pago_se_guarda_como_efectivo():
    # Los ingresos que ya estaban en la cola de una PWA anterior no traen forma_pago
    manual = _item_manual()
    assert "forma_pago" not in manual

    response = client.post(URL_SYNC, json={"ingresos": [manual]})

    assert response.json()["procesados"] == 1
    assert _forma_pago_guardada(manual["jti"]) == FormaPagoEnum.EFECTIVO


def test_bulk_sync_forma_de_pago_invalida_va_a_errores_sin_frenar_el_lote():
    valido = _item_manual(forma_pago="TRANSFERENCIA")
    invalido = _item_manual(forma_pago="CHEQUE")

    data = client.post(URL_SYNC, json={"ingresos": [valido, invalido]}).json()

    assert data["procesados"] == 1
    assert data["sincronizados_jti"] == [valido["jti"]]
    assert len(data["errores"]) == 1
    assert data["errores"][0]["jti"] == invalido["jti"]
    assert "forma_pago" in data["errores"][0]["motivo"]


def test_bulk_sync_el_ingreso_con_qr_no_guarda_forma_de_pago():
    reserva_id = _crear_reserva_de_prueba()
    qr = _item_qr(reserva_id)

    client.post(URL_SYNC, json={"ingresos": [qr]})

    assert _forma_pago_guardada(qr["jti"]) is None


def test_bulk_sync_reenviar_el_mismo_manual_no_lo_duplica():
    manual = _item_manual()

    primera = client.post(URL_SYNC, json={"ingresos": [manual]}).json()
    segunda = client.post(URL_SYNC, json={"ingresos": [manual]})

    assert primera["procesados"] == 1
    assert segunda.status_code == 200
    data = segunda.json()
    assert data["procesados"] == 0
    assert data["sincronizados_jti"] == [manual["jti"]]  # se confirma para que la PWA lo borre
    assert data["errores"] == []

    db = SessionLocal()
    try:
        assert db.query(IngresoFisico).filter(IngresoFisico.jti == manual["jti"]).count() == 1
    finally:
        db.close()

# ---------- Personas por ingreso con QR ----------

def test_bulk_sync_lote_mixto_guarda_las_personas_de_cada_ingreso():
    reserva_con_cantidad = _crear_reserva_de_prueba()
    reserva_sin_cantidad = _crear_reserva_de_prueba()
    qr = _item_qr(reserva_con_cantidad, cantidad_personas=4)
    # Un ingreso viejo de la cola que no trae la cantidad se sigue aceptando con 1 persona
    qr_viejo = _item_qr(reserva_sin_cantidad)
    manual = _item_manual(cantidad_personas=2)

    response = client.post(URL_SYNC, json={"ingresos": [qr, qr_viejo, manual]})

    assert response.status_code == 200
    data = response.json()
    assert data["procesados"] == 3
    assert data["errores"] == []

    db = SessionLocal()
    try:
        filas = db.query(IngresoFisico).filter(
            IngresoFisico.jti.in_([qr["jti"], qr_viejo["jti"], manual["jti"]])
        ).all()
        por_jti = {f.jti: f for f in filas}
        assert por_jti[qr["jti"]].cantidad_personas == 4
        assert por_jti[qr_viejo["jti"]].cantidad_personas == 1
        assert por_jti[manual["jti"]].cantidad_personas == 2
    finally:
        db.close()


def test_bulk_sync_rechaza_qr_con_cantidad_invalida_sin_frenar_el_lote():
    reserva_id = _crear_reserva_de_prueba()
    invalido = _item_qr(_crear_reserva_de_prueba(), cantidad_personas=0)
    valido = _item_qr(reserva_id, cantidad_personas=3)

    response = client.post(URL_SYNC, json={"ingresos": [invalido, valido]})

    assert response.status_code == 200
    data = response.json()
    assert data["sincronizados_jti"] == [valido["jti"]]
    assert len(data["errores"]) == 1
    assert data["errores"][0]["indice"] == 0


def test_ingreso_viejo_sin_cantidad_se_lee_como_una_persona():
    reserva_id = uuid.UUID(_crear_reserva_de_prueba())

    db = SessionLocal()
    try:
        # Fila como las anteriores a 16.1: sin jti ni cantidad de personas
        viejo = IngresoFisico(
            reserva_id=reserva_id,
            fecha_hora_ingreso=datetime.now(timezone.utc),
            tipo_ingreso=TipoIngresoEnum.WEB,
            sincronizado_offline=True,
        )
        db.add(viejo)
        db.commit()
        db.refresh(viejo)

        assert viejo.cantidad_personas is None
        assert viejo.personas == 1

        total = db.query(func.sum(IngresoFisico.personas)).filter(
            IngresoFisico.reserva_id == reserva_id
        ).scalar()
        assert total == 1
    finally:
        db.close()