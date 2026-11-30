"""Socios en el registro manual (29.5): padrón para el guardia y revisión al sincronizar."""
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Iterator, Optional

import pytest
from fastapi.testclient import TestClient

from core.database import Base, SessionLocal, engine
from core.tiempo import hoy_negocio
from main import app
from models.ingreso_fisico import IngresoFisico
from models.user import User

Base.metadata.create_all(bind=engine)

client = TestClient(app)

URL_SYNC = "/api/v1/ingresos/bulk-sync"
URL_PADRON = "/socios/padron"

pytestmark = pytest.mark.usefixtures("como_guardia")


@pytest.fixture
def crear_socio() -> Iterator:
    """Devuelve una función que crea usuarios con DNI único; al terminar borra ellos y sus ingresos de prueba."""
    db = SessionLocal()
    creados = []
    jtis = []

    def _crear(vence: Optional[date], is_socio: bool = True, activo: bool = True) -> User:
        usuario = User(
            email=f"socio_manual_{uuid.uuid4()}@grupo8.com",
            password_hash="secreto",
            nombre="Socio de Prueba",
            dni=str(uuid.uuid4().int)[:8],
            is_socio=is_socio,
            membresia_vence=vence,
            activo=activo,
        )
        db.add(usuario)
        db.commit()
        db.refresh(usuario)
        creados.append(usuario.id)
        return usuario

    _crear.jtis = jtis
    yield _crear

    db.query(IngresoFisico).filter(IngresoFisico.jti.in_(jtis)).delete(synchronize_session=False)
    db.query(User).filter(User.id.in_(creados)).delete(synchronize_session=False)
    db.commit()
    db.close()


def _manual(crear_socio, dnis_socios=None, **cambios) -> dict:
    item = {
        "tipo_ingreso": "MANUAL",
        "jti": f"manual-{uuid.uuid4()}",
        "dispositivo_id": "dispositivo-test",
        "fecha_escaneo": datetime.now(timezone.utc).isoformat(),
        "cantidad_personas": 2,
        "monto_cobrado": 4000,
        "nombre": "Visitante",
        "dni": "30123456",
    }
    if dnis_socios is not None:
        item["dnis_socios"] = dnis_socios
    item.update(cambios)
    crear_socio.jtis.append(item["jti"])
    return item


def _señalado(jti: str) -> Optional[str]:
    db = SessionLocal()
    try:
        return db.query(IngresoFisico).filter(IngresoFisico.jti == jti).one().socio_no_valido
    finally:
        db.close()


# ---------- Padrón para el dispositivo ----------

def test_el_padron_trae_dni_y_vencimiento_de_los_socios_activos(crear_socio):
    vigente = crear_socio(hoy_negocio() + timedelta(days=30))
    vencido = crear_socio(hoy_negocio() - timedelta(days=5))

    response = client.get(URL_PADRON)

    assert response.status_code == 200
    padron = {fila["dni"]: fila["membresia_vence"] for fila in response.json()}
    assert padron[vigente.dni] == vigente.membresia_vence.isoformat()
    # La cuota vencida también va: así el dispositivo distingue "cuota vencida" de "no figura"
    assert padron[vencido.dni] == vencido.membresia_vence.isoformat()


def test_el_padron_incluye_al_socio_sin_vencimiento_cargado(crear_socio):
    # Sin fecha, el servidor lo juzga como cuota vencida: el dispositivo tiene que saberlo
    sin_fecha = crear_socio(None)

    padron = {fila["dni"]: fila["membresia_vence"] for fila in client.get(URL_PADRON).json()}

    assert sin_fecha.dni in padron
    assert padron[sin_fecha.dni] is None


def test_el_padron_deja_afuera_a_los_de_baja_y_a_los_que_no_son_socios(crear_socio):
    de_baja = crear_socio(hoy_negocio() + timedelta(days=30), activo=False)
    no_socio = crear_socio(None, is_socio=False)

    dnis = {fila["dni"] for fila in client.get(URL_PADRON).json()}

    assert de_baja.dni not in dnis
    assert no_socio.dni not in dnis


def test_el_padron_solo_expone_dni_y_vencimiento(crear_socio):
    crear_socio(hoy_negocio() + timedelta(days=30))

    fila = client.get(URL_PADRON).json()[0]

    assert set(fila) == {"dni", "membresia_vence"}


# ---------- Revisión al sincronizar ----------

def test_un_socio_vigente_no_se_señala(crear_socio):
    socio = crear_socio(hoy_negocio() + timedelta(days=30))
    item = _manual(crear_socio, [socio.dni])

    response = client.post(URL_SYNC, json={"ingresos": [item]})

    assert response.json()["procesados"] == 1
    assert _señalado(item["jti"]) is None


def test_un_socio_con_la_cuota_vencida_se_señala_y_el_ingreso_se_guarda(crear_socio):
    socio = crear_socio(hoy_negocio() - timedelta(days=1))
    item = _manual(crear_socio, [socio.dni])

    response = client.post(URL_SYNC, json={"ingresos": [item]})

    assert response.json()["procesados"] == 1
    assert response.json()["errores"] == []
    assert _señalado(item["jti"]) == f"DNI {socio.dni}: cuota vencida"


def test_un_dni_que_no_existe_se_señala(crear_socio):
    item = _manual(crear_socio, ["99999991"])

    client.post(URL_SYNC, json={"ingresos": [item]})

    assert _señalado(item["jti"]) == "DNI 99999991: no figura como socio"


def test_un_socio_de_baja_se_señala(crear_socio):
    de_baja = crear_socio(hoy_negocio() + timedelta(days=30), activo=False)
    item = _manual(crear_socio, [de_baja.dni])

    client.post(URL_SYNC, json={"ingresos": [item]})

    assert _señalado(item["jti"]) == f"DNI {de_baja.dni}: no es socio o fue dado de baja"


def test_un_socio_invalido_no_frena_al_resto_del_lote(crear_socio):
    vencido = crear_socio(hoy_negocio() - timedelta(days=1))
    señalado = _manual(crear_socio, [vencido.dni])
    normal = _manual(crear_socio)

    response = client.post(URL_SYNC, json={"ingresos": [señalado, normal]})

    assert response.json()["procesados"] == 2
    assert set(response.json()["sincronizados_jti"]) == {señalado["jti"], normal["jti"]}
    assert _señalado(normal["jti"]) is None


def test_si_hay_varios_problemas_se_listan_todos_y_sin_repetir(crear_socio):
    vencido = crear_socio(hoy_negocio() - timedelta(days=1))
    item = _manual(crear_socio, [vencido.dni, "99999992", vencido.dni])

    client.post(URL_SYNC, json={"ingresos": [item]})

    assert _señalado(item["jti"]) == (
        f"DNI {vencido.dni}: cuota vencida; DNI 99999992: no figura como socio"
    )


def test_la_cuota_se_juzga_el_dia_del_ingreso_y_no_el_de_la_sincronizacion(crear_socio):
    # Venció ayer, pero el ingreso se hizo sin conexión hace tres días: ese día estaba al día
    socio = crear_socio(hoy_negocio() - timedelta(days=1))
    hace_tres_dias = (datetime.now(timezone.utc) - timedelta(days=3)).isoformat()
    item = _manual(crear_socio, [socio.dni], fecha_escaneo=hace_tres_dias)

    client.post(URL_SYNC, json={"ingresos": [item]})

    assert _señalado(item["jti"]) is None


def test_un_ingreso_sin_socios_marcados_no_se_señala(crear_socio):
    # Los ingresos de una PWA anterior no traen dnis_socios
    item = _manual(crear_socio)
    assert "dnis_socios" not in item

    response = client.post(URL_SYNC, json={"ingresos": [item]})

    assert response.json()["procesados"] == 1
    assert _señalado(item["jti"]) is None


def test_el_ingreso_manual_sin_dni_del_titular_se_guarda(crear_socio):
    item = _manual(crear_socio, dni="")

    response = client.post(URL_SYNC, json={"ingresos": [item]})

    assert response.json()["procesados"] == 1
    db = SessionLocal()
    try:
        assert db.query(IngresoFisico).filter(IngresoFisico.jti == item["jti"]).one().dni is None
    finally:
        db.close()


def test_si_dos_dni_no_validan_quedan_señalados_los_dos(crear_socio):
    item = _manual(crear_socio, ["39999991", "39999992"])

    client.post(URL_SYNC, json={"ingresos": [item]})

    detalle = _señalado(item["jti"])
    assert "39999991" in detalle and "39999992" in detalle
