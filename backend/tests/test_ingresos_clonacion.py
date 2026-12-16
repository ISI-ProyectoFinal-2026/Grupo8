import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from typing import Callable, Dict, Iterator, List, Optional, Tuple

import jwt
import pytest
from fastapi.testclient import TestClient

from core.config import settings
from core.database import Base, SessionLocal, engine
from core.dependencies import get_current_user
from main import app
from models.conflictos import ConflictosSincronizacion
from models.ingreso_fisico import IngresoFisico
from models.reserva import EstadoPagoEnum, EstadoReservaEnum, Reserva
from models.resolucion_alerta import ResolucionAlerta
from models.user import RoleEnum, User
from services.ocupacion_service import personas_dentro
from services.payment_service import payment_service
from datetime import date, datetime, timedelta, timezone
from sqlalchemy import func, inspect
from core.tiempo import ZONA_NEGOCIO, hoy_negocio

Base.metadata.create_all(bind=engine)

client = TestClient(app)

URL_SYNC = "/api/v1/ingresos/bulk-sync"
URL_ALERTAS = "/api/v1/admin/alertas"


@pytest.fixture(autouse=True)
def sin_override_de_autenticacion() -> Iterator[None]:
    """Otros módulos reemplazan get_current_user; acá se usan tokens reales."""
    previo = app.dependency_overrides.pop(get_current_user, None)
    yield
    if previo is not None:
        app.dependency_overrides[get_current_user] = previo


def _token(user_id: uuid.UUID) -> str:
    return jwt.encode({"sub": str(user_id)}, settings.AUTH_SECRET_KEY, algorithm="HS256")


def _headers(token: str) -> Dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def tokens() -> Iterator[Dict[str, str]]:
    """Un usuario por rol, con su token. Se borran al terminar el módulo."""
    db = SessionLocal()
    ids: Dict[str, uuid.UUID] = {}
    try:
        for rol in (RoleEnum.ADMIN, RoleEnum.SEGURIDAD, RoleEnum.CLIENTE):
            usuario = User(
                email=f"alerta_{rol.name.lower()}_{uuid.uuid4()}@grupo8.com",
                password_hash="secreto",
                nombre=f"Usuario {rol.name}",
                dni=str(uuid.uuid4().int)[:8],
                rol=rol,
            )
            db.add(usuario)
            db.commit()
            db.refresh(usuario)
            ids[rol.name] = usuario.id
    finally:
        db.close()

    yield {rol: _token(user_id) for rol, user_id in ids.items()}

    db = SessionLocal()
    try:
        db.query(User).filter(User.id.in_(list(ids.values()))).delete(synchronize_session=False)
        db.commit()
    finally:
        db.close()


@pytest.fixture
def crear_reserva(camping_de_prueba: str) -> Iterator[Callable[..., str]]:
    """Factory: crea usuario + reserva confirmada y pagada, y los borra al terminar el test."""
    creados: List[Tuple[uuid.UUID, uuid.UUID]] = []

    def _crear(
        titular: str = "Titular Prueba",
        ingreso: Optional[date] = None,
        egreso: Optional[date] = None,
    ) -> str:
        # Por defecto la estadía va de ayer a mañana: incluye cualquier escaneo "de hoy", aun uno
        # de hace unas horas que cae en el día anterior de Buenos Aires (28.1 rechaza el resto)
        ingreso = ingreso or hoy_negocio() - timedelta(days=1)
        egreso = egreso or hoy_negocio() + timedelta(days=1)
        db = SessionLocal()
        try:
            usuario = User(
                email=f"clon_{uuid.uuid4()}@grupo8.com",
                password_hash="secreto",
                nombre="Usuario Clonacion",
                dni=str(uuid.uuid4().int)[:8],
            )
            db.add(usuario)
            db.commit()
            db.refresh(usuario)

            reserva = Reserva(
                user_id=usuario.id,
                camping_id=camping_de_prueba,
                fecha_ingreso=ingreso,
                fecha_egreso=egreso,
                cantidad_personas=2,
                monto_total=10000.0,
                titular=titular,
                email=usuario.email,
                estado_reserva=EstadoReservaEnum.CONFIRMADA,
                estado_pago=EstadoPagoEnum.PAGADO,
            )
            db.add(reserva)
            db.commit()
            db.refresh(reserva)
            creados.append((reserva.id, usuario.id))
            return str(reserva.id)
        finally:
            db.close()

    yield _crear

    db = SessionLocal()
    try:
        for reserva_id, usuario_id in creados:
            db.query(ConflictosSincronizacion).filter(
                ConflictosSincronizacion.reserva_id == reserva_id
            ).delete(synchronize_session=False)
            # Las resoluciones de alertas de esta reserva (las crean los tests de la 16.3)
            db.query(ResolucionAlerta).filter(
                ResolucionAlerta.reserva_id == reserva_id
            ).delete(synchronize_session=False)
            # Primero los ingresos: Postgres no deja borrar una reserva que todavía tiene ingresos
            db.query(IngresoFisico).filter(
                IngresoFisico.reserva_id == reserva_id
            ).delete(synchronize_session=False)
            db.query(Reserva).filter(Reserva.id == reserva_id).delete(synchronize_session=False)
            db.query(User).filter(User.id == usuario_id).delete(synchronize_session=False)
        db.commit()
    finally:
        db.close()


def _item_qr(reserva_id: str, jti: Optional[str] = None, dispositivo: str = "dispositivo-A") -> Dict[str, object]:
    return {
        "tipo_ingreso": "QR",
        "jti": jti or str(uuid.uuid4()),
        "reserva_id": reserva_id,
        "fecha_escaneo": datetime.now(timezone.utc).isoformat(),
        "dispositivo_id": dispositivo,
    }


def _sincronizar(tokens: Dict[str, str], items: List[Dict[str, object]]) -> Dict[str, object]:
    response = client.post(URL_SYNC, json={"ingresos": items}, headers=_headers(tokens["SEGURIDAD"]))
    assert response.status_code == 200, response.text
    return response.json()


def _estado_reserva(reserva_id: str) -> Tuple[EstadoReservaEnum, Optional[datetime]]:
    db = SessionLocal()
    try:
        reserva = db.query(Reserva).filter(Reserva.id == uuid.UUID(reserva_id)).one()
        return reserva.estado_reserva, reserva.fecha_alerta_clonacion
    finally:
        db.close()


def _contar_ingresos(jti: str) -> int:
    db = SessionLocal()
    try:
        return db.query(IngresoFisico).filter(IngresoFisico.jti == jti).count()
    finally:
        db.close()


def _conflictos(reserva_id: str) -> List[ConflictosSincronizacion]:
    db = SessionLocal()
    try:
        return db.query(ConflictosSincronizacion).filter(
            ConflictosSincronizacion.reserva_id == uuid.UUID(reserva_id)
        ).all()
    finally:
        db.close()


# ---------- Sincronización ----------

def test_jti_nuevo_se_guarda_sin_alerta(tokens, crear_reserva):
    reserva_id = crear_reserva()
    item = _item_qr(reserva_id)

    data = _sincronizar(tokens, [item])

    assert data["procesados"] == 1
    assert data["conflictos"] == 0
    assert data["sincronizados_jti"] == [item["jti"]]
    assert _contar_ingresos(str(item["jti"])) == 1
    assert _estado_reserva(reserva_id)[0] == EstadoReservaEnum.CONFIRMADA
    assert _conflictos(reserva_id) == []


def test_mismo_jti_desde_otro_dispositivo_es_clonacion(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-A")])

    data = _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-B")])

    assert data["procesados"] == 0
    assert data["conflictos"] == 1
    assert data["sincronizados_jti"] == [jti]  # la PWA lo saca de su cola
    assert data["errores"] == []
    assert _contar_ingresos(jti) == 1  # solo el primero quedó aceptado

    conflictos = _conflictos(reserva_id)
    assert len(conflictos) == 1
    assert conflictos[0].jti_involucrado == jti
    assert conflictos[0].dispositivo_id == "dispositivo-B"

    estado, fecha = _estado_reserva(reserva_id)
    assert estado == EstadoReservaEnum.ALERTA_CLONACION
    assert fecha is not None


def test_reenvio_desde_el_mismo_dispositivo_no_es_alerta(tokens, crear_reserva):
    reserva_id = crear_reserva()
    item = _item_qr(reserva_id, dispositivo="dispositivo-A")
    _sincronizar(tokens, [item])

    data = _sincronizar(tokens, [item])

    assert data["procesados"] == 0
    assert data["conflictos"] == 0
    assert data["sincronizados_jti"] == [item["jti"]]
    assert _contar_ingresos(str(item["jti"])) == 1
    assert _estado_reserva(reserva_id)[0] == EstadoReservaEnum.CONFIRMADA
    assert _conflictos(reserva_id) == []


def test_un_segundo_clon_registra_otro_conflicto_y_conserva_la_fecha(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-A")])
    _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-B")])
    fecha_primera = _estado_reserva(reserva_id)[1]

    _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-C")])

    assert len(_conflictos(reserva_id)) == 2
    assert _estado_reserva(reserva_id)[1] == fecha_primera


def test_lote_mixto_nuevo_clon_e_invalido(tokens, crear_reserva):
    reserva_nueva = crear_reserva()
    reserva_clonada = crear_reserva()
    jti_clon = str(uuid.uuid4())
    _sincronizar(tokens, [_item_qr(reserva_clonada, jti_clon, "dispositivo-A")])

    nuevo = _item_qr(reserva_nueva, dispositivo="dispositivo-B")
    clon = _item_qr(reserva_clonada, jti_clon, "dispositivo-B")
    invalido = {"tipo_ingreso": "QR", "jti": str(uuid.uuid4())}  # faltan campos

    data = _sincronizar(tokens, [nuevo, clon, invalido])

    assert data["procesados"] == 1
    assert data["conflictos"] == 1
    assert data["sincronizados_jti"] == [nuevo["jti"], jti_clon]
    assert len(data["errores"]) == 1
    assert data["errores"][0]["indice"] == 2
    assert _estado_reserva(reserva_nueva)[0] == EstadoReservaEnum.CONFIRMADA
    assert _estado_reserva(reserva_clonada)[0] == EstadoReservaEnum.ALERTA_CLONACION


def test_sincronizaciones_concurrentes_aceptan_un_solo_ingreso(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    barrera = threading.Barrier(2)

    def sincronizar(dispositivo: str) -> Dict[str, object]:
        barrera.wait()  # las dos peticiones salen a la vez
        respuesta = TestClient(app).post(
            URL_SYNC,
            json={"ingresos": [_item_qr(reserva_id, jti, dispositivo)]},
            headers=_headers(tokens["SEGURIDAD"]),
        )
        assert respuesta.status_code == 200, respuesta.text
        return respuesta.json()

    with ThreadPoolExecutor(max_workers=2) as pool:
        resultados = list(pool.map(sincronizar, ["dispositivo-A", "dispositivo-B"]))

    assert sum(int(r["procesados"]) for r in resultados) == 1
    assert sum(int(r["conflictos"]) for r in resultados) == 1
    assert _contar_ingresos(jti) == 1
    assert _estado_reserva(reserva_id)[0] == EstadoReservaEnum.ALERTA_CLONACION


@pytest.mark.parametrize("cantidad_lotes", [2, 4])
def test_lotes_con_los_mismos_qr_en_orden_opuesto_no_se_bloquean_entre_si(tokens, crear_reserva, cantidad_lotes):
    """
    Varias tablets sincronizan a la vez los mismos QR, cada una en un orden distinto (las pares de
    la primera a la última, las impares de la última a la primera). Antes se procesaba cada lote en
    el orden en que llegaba y los lotes se esperaban unos a otros: Postgres abortaba uno por deadlock.
    Todos tienen que responder 200 sin errores y cada QR tiene que quedar con un solo ingreso.
    """
    cantidad_qr = 30
    reservas = [crear_reserva() for _ in range(cantidad_qr)]
    jtis = [str(uuid.uuid4()) for _ in range(cantidad_qr)]
    ocupacion_inicial = _ocupacion()

    def armar_lote(numero: int) -> List[Dict[str, object]]:
        lote = [_item_qr(reserva, jti, f"tablet-{numero}") for reserva, jti in zip(reservas, jtis)]
        return lote if numero % 2 == 0 else lote[::-1]

    lotes = [armar_lote(numero) for numero in range(cantidad_lotes)]
    barrera = threading.Barrier(cantidad_lotes)

    def sincronizar(lote: List[Dict[str, object]]) -> Dict[str, object]:
        barrera.wait()  # todos los lotes salen a la vez
        respuesta = TestClient(app).post(
            URL_SYNC, json={"ingresos": lote}, headers=_headers(tokens["SEGURIDAD"])
        )
        assert respuesta.status_code == 200, respuesta.text
        return respuesta.json()

    with ThreadPoolExecutor(max_workers=cantidad_lotes) as pool:
        respuestas = list(pool.map(sincronizar, lotes))

    for lote, respuesta in zip(lotes, respuestas):
        assert respuesta["errores"] == []
        # La PWA saca de su cola cada QR confirmado: la respuesta conserva el orden del lote enviado
        assert respuesta["sincronizados_jti"] == [item["jti"] for item in lote]

    assert sum(int(r["procesados"]) for r in respuestas) == cantidad_qr
    assert sum(int(r["conflictos"]) for r in respuestas) == cantidad_qr * (cantidad_lotes - 1)
    for reserva, jti in zip(reservas, jtis):
        assert _contar_ingresos(jti) == 1
        assert len(_conflictos(reserva)) == cantidad_lotes - 1
        assert _estado_reserva(reserva)[0] == EstadoReservaEnum.ALERTA_CLONACION
    # Los clones no suman: solo cuentan los ingresos que ganaron
    assert _ocupacion() - ocupacion_inicial == cantidad_qr


def test_la_respuesta_conserva_el_orden_original_aunque_los_items_se_procesen_ordenados(tokens, crear_reserva):
    """Los índices de `errores` y el orden de `sincronizados_jti` son los del lote que mandó la PWA."""
    reservas = sorted(crear_reserva() for _ in range(3))
    # Se mandan de mayor a menor: el servidor los procesa al revés de como llegaron
    primero = _item_qr(reservas[2])
    segundo = _item_qr(reservas[1])
    tercero = _item_qr(reservas[0])
    sin_reserva = _item_qr(str(uuid.uuid4()))  # la reserva no existe
    invalido = {"tipo_ingreso": "QR", "jti": str(uuid.uuid4())}  # faltan campos
    repetido = dict(primero)  # el mismo QR y la misma tablet dos veces en el mismo lote

    data = _sincronizar(tokens, [invalido, primero, sin_reserva, segundo, repetido, tercero])

    assert data["sincronizados_jti"] == [primero["jti"], segundo["jti"], primero["jti"], tercero["jti"]]
    assert [error["indice"] for error in data["errores"]] == [0, 2]
    assert data["errores"][0]["jti"] == invalido["jti"]
    assert data["errores"][1]["jti"] == sin_reserva["jti"]
    assert data["procesados"] == 3
    assert data["conflictos"] == 0
    assert _contar_ingresos(str(primero["jti"])) == 1


# ---------- Listado de alertas (permisos y contenido) ----------

def test_listado_sin_token_devuelve_401():
    assert client.get(URL_ALERTAS).status_code == 401


@pytest.mark.parametrize("rol", ["CLIENTE", "SEGURIDAD"])
def test_listado_para_roles_que_no_son_admin_devuelve_403(rol, tokens):
    assert client.get(URL_ALERTAS, headers=_headers(tokens[rol])).status_code == 403


def test_admin_lista_solo_las_reservas_en_alerta(tokens, crear_reserva):
    en_alerta = crear_reserva(titular="Titular Clonado")
    sin_alerta = crear_reserva(titular="Titular Normal")
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_qr(en_alerta, jti, "dispositivo-A")])
    _sincronizar(tokens, [_item_qr(en_alerta, jti, "dispositivo-B")])
    _sincronizar(tokens, [_item_qr(sin_alerta, dispositivo="dispositivo-A")])

    response = client.get(URL_ALERTAS, headers=_headers(tokens["ADMIN"]))

    assert response.status_code == 200
    alertas = {a["reserva_id"]: a for a in response.json()}
    assert en_alerta in alertas
    assert sin_alerta not in alertas
    assert alertas[en_alerta]["titular"] == "Titular Clonado"
    assert alertas[en_alerta]["fecha_alerta_clonacion"] is not None


# ---------- Horario y dispositivo de cada intento (30.3) ----------

def _item_escaneado(reserva_id: str, jti: str, dispositivo: str, hace_minutos: int) -> Dict[str, object]:
    """Un QR escaneado hace `hace_minutos` en una PWA sin internet y sincronizado recién ahora."""
    item = _item_qr(reserva_id, jti, dispositivo)
    item["fecha_escaneo"] = (datetime.now(timezone.utc) - timedelta(minutes=hace_minutos)).isoformat()
    return item


def _alerta_de(tokens: Dict[str, str], reserva_id: str) -> Dict[str, object]:
    response = client.get(URL_ALERTAS, headers=_headers(tokens["ADMIN"]))
    assert response.status_code == 200, response.text
    return {a["reserva_id"]: a for a in response.json()}[reserva_id]


def test_la_alerta_trae_el_ingreso_aceptado_y_el_clon_con_su_hora_real_y_su_dispositivo(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    aceptado = _item_escaneado(reserva_id, jti, "dispositivo-A", hace_minutos=50)
    clon = _item_escaneado(reserva_id, jti, "dispositivo-B", hace_minutos=20)
    _sincronizar(tokens, [aceptado])
    _sincronizar(tokens, [clon])

    intentos = _alerta_de(tokens, reserva_id)["intentos"]

    assert [(i["tipo"], i["dispositivo_id"]) for i in intentos] == [
        ("aceptado", "dispositivo-A"),
        ("rechazado", "dispositivo-B"),
    ]
    # La hora es la del escaneo (hace 50 y 20 minutos), no la de sincronización (ahora)
    horas = [datetime.fromisoformat(i["fecha_escaneo"]) for i in intentos]
    assert horas == [datetime.fromisoformat(str(aceptado["fecha_escaneo"])), datetime.fromisoformat(str(clon["fecha_escaneo"]))]
    assert all(h.utcoffset() is not None for h in horas)
    assert datetime.now(timezone.utc) - horas[1] >= timedelta(minutes=20)


def test_los_intentos_se_ordenan_por_hora_de_escaneo_y_no_por_orden_de_llegada(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    # Llegan al servidor en este orden: A (aceptado), C y B. Pero B se escaneó antes que A
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-A", hace_minutos=30)])
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-C", hace_minutos=10)])
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-B", hace_minutos=35)])

    intentos = _alerta_de(tokens, reserva_id)["intentos"]

    assert [(i["dispositivo_id"], i["tipo"]) for i in intentos] == [
        ("dispositivo-B", "rechazado"),
        ("dispositivo-A", "aceptado"),
        ("dispositivo-C", "rechazado"),
    ]


def test_cada_clon_conserva_su_propia_hora_aunque_lleguen_en_el_mismo_lote(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-A", hace_minutos=40)])
    _sincronizar(tokens, [
        _item_escaneado(reserva_id, jti, "dispositivo-B", hace_minutos=25),
        _item_escaneado(reserva_id, jti, "dispositivo-C", hace_minutos=5),
    ])

    intentos = _alerta_de(tokens, reserva_id)["intentos"]

    assert [i["dispositivo_id"] for i in intentos] == ["dispositivo-A", "dispositivo-B", "dispositivo-C"]
    horas = [datetime.fromisoformat(i["fecha_escaneo"]) for i in intentos]
    assert horas == sorted(horas) and len(set(horas)) == 3


def test_con_la_misma_hora_el_aceptado_va_antes_que_el_rechazado(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    escaneo = (datetime.now(timezone.utc) - timedelta(minutes=15)).isoformat()
    aceptado = _item_qr(reserva_id, jti, "dispositivo-A")
    clon = _item_qr(reserva_id, jti, "dispositivo-B")
    aceptado["fecha_escaneo"] = clon["fecha_escaneo"] = escaneo
    _sincronizar(tokens, [aceptado])
    _sincronizar(tokens, [clon])

    intentos = _alerta_de(tokens, reserva_id)["intentos"]

    assert [i["tipo"] for i in intentos] == ["aceptado", "rechazado"]


def test_un_intento_sin_dispositivo_conocido_no_rompe_el_listado(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-A", hace_minutos=30)])
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-B", hace_minutos=10)])
    db = SessionLocal()
    try:
        # Un ingreso anterior a que se guardara el dispositivo
        db.query(IngresoFisico).filter(IngresoFisico.jti == jti).update({"dispositivo_id": None})
        db.commit()
    finally:
        db.close()

    intentos = _alerta_de(tokens, reserva_id)["intentos"]

    assert intentos[0] == {**intentos[0], "tipo": "aceptado", "dispositivo_id": None}
    assert intentos[1]["dispositivo_id"] == "dispositivo-B"


def test_cada_incidente_trae_solo_los_intentos_de_su_reserva(tokens, crear_reserva):
    una = crear_reserva(titular="Titular Uno")
    otra = crear_reserva(titular="Titular Dos")
    jti_una, jti_otra = str(uuid.uuid4()), str(uuid.uuid4())
    for reserva_id, jti in ((una, jti_una), (otra, jti_otra)):
        _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-A", hace_minutos=30)])
    _sincronizar(tokens, [_item_escaneado(una, jti_una, "dispositivo-B", hace_minutos=20)])
    _sincronizar(tokens, [_item_escaneado(otra, jti_otra, "dispositivo-C", hace_minutos=10)])
    _sincronizar(tokens, [_item_escaneado(otra, jti_otra, "dispositivo-D", hace_minutos=5)])

    response = client.get(URL_ALERTAS, headers=_headers(tokens["ADMIN"]))
    alertas = {a["reserva_id"]: a for a in response.json()}

    assert [i["dispositivo_id"] for i in alertas[una]["intentos"]] == ["dispositivo-A", "dispositivo-B"]
    assert [i["dispositivo_id"] for i in alertas[otra]["intentos"]] == ["dispositivo-A", "dispositivo-C", "dispositivo-D"]


def test_los_intentos_de_un_incidente_resuelto_se_conservan_si_la_reserva_vuelve_a_entrar_en_alerta(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-A", hace_minutos=60)])
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-B", hace_minutos=50)])
    assert _resolver(reserva_id, tokens["ADMIN"]).status_code == 200
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-C", hace_minutos=5)])

    intentos = _alerta_de(tokens, reserva_id)["intentos"]

    assert [i["dispositivo_id"] for i in intentos] == ["dispositivo-A", "dispositivo-B", "dispositivo-C"]


# ---------- Protección de estado ----------

def test_una_reserva_en_alerta_no_cambia_con_el_pago():
    reserva = Reserva(
        estado_reserva=EstadoReservaEnum.ALERTA_CLONACION,
        estado_pago=EstadoPagoEnum.PENDIENTE,
    )

    reserva.marcar_como_pagada()

    assert reserva.estado_pago == EstadoPagoEnum.PAGADO  # la plata se registra
    assert reserva.estado_reserva == EstadoReservaEnum.ALERTA_CLONACION


@pytest.mark.parametrize("nuevo", [EstadoReservaEnum.CANCELADA, EstadoReservaEnum.CONFIRMADA])
def test_una_reserva_en_alerta_no_se_confirma_ni_se_cancela(nuevo):
    reserva = Reserva(estado_reserva=EstadoReservaEnum.ALERTA_CLONACION)

    assert reserva.cambiar_estado_reserva(nuevo) is False
    assert reserva.estado_reserva == EstadoReservaEnum.ALERTA_CLONACION


def test_reconcile_no_pisa_la_alerta(monkeypatch, crear_reserva, como_admin):
    reserva_id = crear_reserva()
    db = SessionLocal()
    try:
        reserva = db.query(Reserva).filter(Reserva.id == uuid.UUID(reserva_id)).one()
        reserva.estado_pago = EstadoPagoEnum.PENDIENTE
        reserva.estado_reserva = EstadoReservaEnum.ALERTA_CLONACION
        db.commit()
    finally:
        db.close()

    class MPFalso:
        def payment(self):
            return self

        def search(self, filtros):
            return {"response": {"results": [{"status": "approved", "id": 123, "transaction_amount": 10000.0}]}}

    monkeypatch.setattr(payment_service, "mp", MPFalso())

    response = client.get(f"/api/payments/reconcile/{reserva_id}")

    assert response.status_code == 200
    db = SessionLocal()
    try:
        reserva = db.query(Reserva).filter(Reserva.id == uuid.UUID(reserva_id)).one()
        assert reserva.estado_pago == EstadoPagoEnum.PAGADO
        assert reserva.estado_reserva == EstadoReservaEnum.ALERTA_CLONACION
    finally:
        db.close()


# ---------- Resolver incidentes (16.3) ----------

def _id_de(token: str) -> uuid.UUID:
    return uuid.UUID(jwt.decode(token, settings.AUTH_SECRET_KEY, algorithms=["HS256"])["sub"])


def _crear_alerta(tokens: Dict[str, str], reserva_id: str, dispositivo_clon: str = "dispositivo-B") -> None:
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-A")])
    _sincronizar(tokens, [_item_qr(reserva_id, jti, dispositivo_clon)])


def _resolver(
    reserva_id: str, token: str, nota: Optional[str] = None,
    decision: str = "ninguno", intento_id: Optional[str] = None,
):
    cuerpo: Dict[str, object] = {"decision": decision, "nota": nota}
    if intento_id is not None:
        cuerpo["intento_id"] = intento_id
    return client.post(f"{URL_ALERTAS}/{reserva_id}/resolver", json=cuerpo, headers=_headers(token))


def _leer_reserva(reserva_id: str) -> Tuple[EstadoReservaEnum, Optional[EstadoReservaEnum], Optional[datetime]]:
    db = SessionLocal()
    try:
        r = db.query(Reserva).filter(Reserva.id == uuid.UUID(reserva_id)).one()
        return r.estado_reserva, r.estado_antes_alerta, r.fecha_alerta_clonacion
    finally:
        db.close()


def _resoluciones(reserva_id: str) -> List[ResolucionAlerta]:
    db = SessionLocal()
    try:
        return db.query(ResolucionAlerta).filter(
            ResolucionAlerta.reserva_id == uuid.UUID(reserva_id)
        ).all()
    finally:
        db.close()


def test_la_alerta_guarda_el_estado_anterior_de_la_reserva(tokens, crear_reserva):
    reserva_id = crear_reserva()

    _crear_alerta(tokens, reserva_id)

    estado, antes, _ = _leer_reserva(reserva_id)
    assert estado == EstadoReservaEnum.ALERTA_CLONACION
    assert antes == EstadoReservaEnum.CONFIRMADA


def test_un_segundo_clon_no_pisa_el_estado_anterior(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-A")])
    _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-B")])

    _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-C")])

    assert _leer_reserva(reserva_id)[1] == EstadoReservaEnum.CONFIRMADA


def test_admin_resuelve_y_la_reserva_vuelve_a_su_estado(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _crear_alerta(tokens, reserva_id)

    response = _resolver(reserva_id, tokens["ADMIN"], "Se verificó en la puerta")

    assert response.status_code == 200, response.text
    data = response.json()
    assert data["reserva_id"] == reserva_id
    assert data["resuelto_por_id"] == str(_id_de(tokens["ADMIN"]))
    assert data["fecha_resolucion"] is not None

    estado, antes, fecha = _leer_reserva(reserva_id)
    assert estado == EstadoReservaEnum.CONFIRMADA
    assert antes is None and fecha is None

    # Ya no aparece en el listado
    listado = client.get(URL_ALERTAS, headers=_headers(tokens["ADMIN"])).json()
    assert reserva_id not in [a["reserva_id"] for a in listado]

    # Y queda registrado quién la resolvió y cuándo
    filas = _resoluciones(reserva_id)
    assert len(filas) == 1
    assert filas[0].resuelto_por_id == _id_de(tokens["ADMIN"])
    assert filas[0].estado_restaurado == EstadoReservaEnum.CONFIRMADA
    assert filas[0].fecha_resolucion is not None
    assert filas[0].fecha_deteccion is not None
    assert filas[0].nota == "Se verificó en la puerta"


def test_resolver_dos_veces_devuelve_409(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _crear_alerta(tokens, reserva_id)
    assert _resolver(reserva_id, tokens["ADMIN"]).status_code == 200

    assert _resolver(reserva_id, tokens["ADMIN"]).status_code == 409
    assert len(_resoluciones(reserva_id)) == 1


def test_resolver_una_reserva_que_no_esta_en_alerta_devuelve_409(tokens, crear_reserva):
    reserva_id = crear_reserva()

    assert _resolver(reserva_id, tokens["ADMIN"]).status_code == 409
    assert _resoluciones(reserva_id) == []


def test_resolver_una_reserva_inexistente_devuelve_404(tokens):
    assert _resolver(str(uuid.uuid4()), tokens["ADMIN"]).status_code == 404


def test_resolver_sin_token_devuelve_401():
    response = client.post(f"{URL_ALERTAS}/{uuid.uuid4()}/resolver", json={})
    assert response.status_code == 401


@pytest.mark.parametrize("rol", ["CLIENTE", "SEGURIDAD"])
def test_resolver_con_roles_que_no_son_admin_devuelve_403_y_no_cambia_nada(rol, tokens, crear_reserva):
    reserva_id = crear_reserva()
    _crear_alerta(tokens, reserva_id)

    assert _resolver(reserva_id, tokens[rol]).status_code == 403

    assert _leer_reserva(reserva_id)[0] == EstadoReservaEnum.ALERTA_CLONACION
    assert _resoluciones(reserva_id) == []


def test_una_reserva_resuelta_puede_volver_a_entrar_en_alerta_y_el_historial_se_conserva(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-A")])
    _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-B")])
    assert _resolver(reserva_id, tokens["ADMIN"]).status_code == 200

    _sincronizar(tokens, [_item_qr(reserva_id, jti, "dispositivo-C")])

    estado, antes, fecha = _leer_reserva(reserva_id)
    assert estado == EstadoReservaEnum.ALERTA_CLONACION
    assert antes == EstadoReservaEnum.CONFIRMADA
    assert fecha is not None  # fecha nueva, la del segundo incidente
    assert _resolver(reserva_id, tokens["ADMIN"]).status_code == 200
    assert len(_resoluciones(reserva_id)) == 2


# ---------- Decidir a quién se admite (30.4) ----------

def _item_con_personas(
    reserva_id: str, jti: str, dispositivo: str, hace_minutos: int, personas: int,
) -> Dict[str, object]:
    item = _item_escaneado(reserva_id, jti, dispositivo, hace_minutos)
    item["cantidad_personas"] = personas
    return item


def _ocupacion() -> int:
    db = SessionLocal()
    try:
        return personas_dentro(db)
    finally:
        db.close()


def _incidente(tokens: Dict[str, str], reserva_id: str, personas_original: int = 2, personas_clon: int = 3):
    """Un ingreso aceptado (2 personas) y un clon (3 personas). Devuelve los ids de cada intento."""
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_con_personas(reserva_id, jti, "dispositivo-A", 60, personas_original)])
    _sincronizar(tokens, [_item_con_personas(reserva_id, jti, "dispositivo-B", 50, personas_clon)])
    intentos = _alerta_de(tokens, reserva_id)["intentos"]
    por_tipo = {i["tipo"]: i for i in intentos}
    return por_tipo["aceptado"], por_tipo["rechazado"]


def _ingresos_de(reserva_id: str) -> List[IngresoFisico]:
    db = SessionLocal()
    try:
        return db.query(IngresoFisico).filter(
            IngresoFisico.reserva_id == uuid.UUID(reserva_id)
        ).order_by(IngresoFisico.fecha_hora_ingreso).all()
    finally:
        db.close()


def test_el_conflicto_guarda_cuantas_personas_declaraba_el_clon(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id, personas_clon=3)

    assert [c.cantidad_personas for c in _conflictos(reserva_id)] == [3]
    assert [c.admitido for c in _conflictos(reserva_id)] == [None]


def test_el_listado_trae_el_id_las_personas_y_si_ya_fue_admitido_cada_intento(tokens, crear_reserva):
    reserva_id = crear_reserva()
    aceptado, rechazado = _incidente(tokens, reserva_id)

    assert uuid.UUID(aceptado["id"]) != uuid.UUID(rechazado["id"])
    assert (aceptado["personas"], aceptado["admitido"]) == (2, True)
    assert (rechazado["personas"], rechazado["admitido"]) == (3, None)


def test_admitir_ambos_suma_las_personas_de_los_dos_ingresos(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)  # el original ya suma 2; el clon (3) todavía no
    antes = _ocupacion()

    response = _resolver(reserva_id, tokens["ADMIN"], decision="ambos")

    assert response.status_code == 200, response.text
    assert response.json()["decision"] == "ambos"
    assert response.json()["personas_admitidas"] == 5
    assert _ocupacion() == antes + 3
    ingresos = _ingresos_de(reserva_id)
    assert [i.personas for i in ingresos] == [2, 3]
    assert all(i.admitido for i in ingresos)
    # El ingreso nuevo conserva la hora y el dispositivo del escaneo clonado y no repite el jti
    assert ingresos[1].dispositivo_id == "dispositivo-B"
    assert ingresos[1].jti is None
    assert _conflictos(reserva_id)[0].admitido is True
    assert _conflictos(reserva_id)[0].ingreso_creado_id == ingresos[1].id


def test_admitir_solo_el_original_deja_la_ocupacion_como_estaba(tokens, crear_reserva):
    reserva_id = crear_reserva()
    aceptado, _ = _incidente(tokens, reserva_id)
    antes = _ocupacion()

    response = _resolver(reserva_id, tokens["ADMIN"], decision="uno", intento_id=aceptado["id"])

    assert response.status_code == 200, response.text
    assert response.json()["intento_admitido_id"] == aceptado["id"]
    assert response.json()["personas_admitidas"] == 2
    assert _ocupacion() == antes
    assert len(_ingresos_de(reserva_id)) == 1
    assert _conflictos(reserva_id)[0].admitido is False


def test_admitir_solo_el_clon_resta_el_original_y_suma_el_clon(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _, rechazado = _incidente(tokens, reserva_id, personas_original=2, personas_clon=3)
    antes = _ocupacion()  # incluye las 2 del original

    response = _resolver(reserva_id, tokens["ADMIN"], decision="uno", intento_id=rechazado["id"])

    assert response.status_code == 200, response.text
    assert response.json()["personas_admitidas"] == 3
    assert _ocupacion() == antes - 2 + 3
    ingresos = _ingresos_de(reserva_id)
    # El original se conserva como registro, pero ya no cuenta
    assert [(i.dispositivo_id, i.admitido) for i in ingresos] == [("dispositivo-A", False), ("dispositivo-B", True)]


def test_admitir_ninguno_resta_el_ingreso_original_y_conserva_el_registro(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id, personas_original=2)
    antes = _ocupacion()

    response = _resolver(reserva_id, tokens["ADMIN"], decision="ninguno")

    assert response.status_code == 200, response.text
    assert response.json()["personas_admitidas"] == 0
    assert _ocupacion() == antes - 2
    ingresos = _ingresos_de(reserva_id)
    assert [i.admitido for i in ingresos] == [False]
    assert _conflictos(reserva_id)[0].admitido is False
    assert _conflictos(reserva_id)[0].ingreso_creado_id is None


def test_la_resolucion_registra_quien_cuando_y_que_decidio(tokens, crear_reserva):
    reserva_id = crear_reserva()
    aceptado, _ = _incidente(tokens, reserva_id)

    _resolver(reserva_id, tokens["ADMIN"], "Mostró el DNI", decision="uno", intento_id=aceptado["id"])

    fila = _resoluciones(reserva_id)[0]
    assert fila.resuelto_por_id == _id_de(tokens["ADMIN"])
    assert fila.fecha_resolucion is not None
    assert fila.decision.name == "UNO"
    assert str(fila.intento_admitido_id) == aceptado["id"]
    assert fila.nota == "Mostró el DNI"


def test_con_ambos_o_ninguno_no_se_guarda_un_intento_elegido(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)

    _resolver(reserva_id, tokens["ADMIN"], decision="ambos")

    fila = _resoluciones(reserva_id)[0]
    assert fila.decision.name == "AMBOS" and fila.intento_admitido_id is None


def test_el_incidente_resuelto_muestra_la_decision_en_cada_intento(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)
    _resolver(reserva_id, tokens["ADMIN"], decision="ambos")
    # Vuelve a entrar en alerta: el listado conserva el historial con lo que se decidió antes
    jti = _ingresos_de(reserva_id)[0].jti
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-C", 1)])

    intentos = _alerta_de(tokens, reserva_id)["intentos"]

    assert [(i["dispositivo_id"], i["tipo"], i["admitido"]) for i in intentos] == [
        ("dispositivo-A", "aceptado", True),
        ("dispositivo-B", "aceptado", True),  # el clon admitido ahora figura como ingreso
        ("dispositivo-C", "rechazado", None),
    ]


def test_un_segundo_incidente_no_vuelve_a_decidir_los_intentos_del_primero(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)
    _resolver(reserva_id, tokens["ADMIN"], decision="ninguno")
    jti = _ingresos_de(reserva_id)[0].jti
    _sincronizar(tokens, [_item_con_personas(reserva_id, jti, "dispositivo-C", 1, 4)])
    antes = _ocupacion()

    # El ingreso del primer incidente ya no cuenta, así que "ambos" solo admite al clon nuevo
    response = _resolver(reserva_id, tokens["ADMIN"], decision="ambos")

    assert response.status_code == 200, response.text
    assert response.json()["personas_admitidas"] == 4
    assert _ocupacion() == antes + 4
    estados = {c.dispositivo_id: c.admitido for c in _conflictos(reserva_id)}
    assert estados == {"dispositivo-B": False, "dispositivo-C": True}


def test_un_conflicto_viejo_sin_cantidad_se_admite_como_una_persona(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)
    db = SessionLocal()
    try:
        db.query(ConflictosSincronizacion).filter(
            ConflictosSincronizacion.reserva_id == uuid.UUID(reserva_id)
        ).update({"cantidad_personas": None})
        db.commit()
    finally:
        db.close()

    response = _resolver(reserva_id, tokens["ADMIN"], decision="ambos")

    assert response.json()["personas_admitidas"] == 3  # 2 del original + 1 del conflicto sin cantidad


def test_elegir_uno_sin_decir_cual_devuelve_422_y_no_cambia_nada(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)
    antes = _ocupacion()

    assert _resolver(reserva_id, tokens["ADMIN"], decision="uno").status_code == 422

    assert _leer_reserva(reserva_id)[0] == EstadoReservaEnum.ALERTA_CLONACION
    assert _resoluciones(reserva_id) == []
    assert _ocupacion() == antes


def test_enviar_un_intento_con_ambos_o_ninguno_devuelve_422(tokens, crear_reserva):
    reserva_id = crear_reserva()
    aceptado, _ = _incidente(tokens, reserva_id)

    for decision in ("ambos", "ninguno"):
        assert _resolver(reserva_id, tokens["ADMIN"], decision=decision, intento_id=aceptado["id"]).status_code == 422
    assert _resoluciones(reserva_id) == []


def test_resolver_sin_decision_devuelve_422(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)

    response = client.post(f"{URL_ALERTAS}/{reserva_id}/resolver", json={}, headers=_headers(tokens["ADMIN"]))

    assert response.status_code == 422
    assert _leer_reserva(reserva_id)[0] == EstadoReservaEnum.ALERTA_CLONACION


def test_elegir_un_intento_de_otra_reserva_devuelve_422_y_no_cambia_nada(tokens, crear_reserva):
    reserva_id = crear_reserva()
    otra_id = crear_reserva()
    _incidente(tokens, reserva_id)
    ajeno, _ = _incidente(tokens, otra_id)
    antes = _ocupacion()

    response = _resolver(reserva_id, tokens["ADMIN"], decision="uno", intento_id=ajeno["id"])

    assert response.status_code == 422
    assert _leer_reserva(reserva_id)[0] == EstadoReservaEnum.ALERTA_CLONACION
    assert [i.admitido for i in _ingresos_de(reserva_id)] == [True]
    assert _ocupacion() == antes


def test_el_reintento_de_un_ingreso_no_admitido_sigue_siendo_reintento(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-A", 60)])
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-B", 50)])
    _resolver(reserva_id, tokens["ADMIN"], decision="ninguno")
    antes = _ocupacion()

    # El guardia A reenvía el mismo QR: no abre otro incidente ni vuelve a sumar
    resultado = _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-A", 60)])

    assert resultado["conflictos"] == 0
    assert _leer_reserva(reserva_id)[0] == EstadoReservaEnum.CONFIRMADA
    assert _ocupacion() == antes


# ---------- Historial de incidentes (30.5) ----------

URL_HISTORIAL = f"{URL_ALERTAS}/historial"


def _historial(tokens: Dict[str, str], **parametros) -> Dict[str, object]:
    response = client.get(URL_HISTORIAL, params=parametros, headers=_headers(tokens["ADMIN"]))
    assert response.status_code == 200, response.text
    return response.json()


def _incidentes_de(tokens: Dict[str, str], reserva_id: str, **parametros) -> List[Dict[str, object]]:
    """Los incidentes de una reserva (la base puede tener otros). Pide una página grande."""
    datos = _historial(tokens, limit=100, **parametros)
    return [i for i in datos["items"] if i["reserva_id"] == reserva_id]


def _mover_deteccion(reserva_id: str, nueva: datetime) -> None:
    """Cambia la fecha de detección (UTC sin zona) del incidente pendiente y de las resoluciones de la reserva."""
    db = SessionLocal()
    try:
        db.query(Reserva).filter(Reserva.id == uuid.UUID(reserva_id)).update({"fecha_alerta_clonacion": nueva})
        db.query(ResolucionAlerta).filter(
            ResolucionAlerta.reserva_id == uuid.UUID(reserva_id)
        ).update({"fecha_deteccion": nueva})
        db.commit()
    finally:
        db.close()


def test_el_historial_sin_token_devuelve_401():
    assert client.get(URL_HISTORIAL).status_code == 401


@pytest.mark.parametrize("rol", ["CLIENTE", "SEGURIDAD"])
def test_el_historial_para_roles_que_no_son_admin_devuelve_403(rol, tokens):
    assert client.get(URL_HISTORIAL, headers=_headers(tokens[rol])).status_code == 403


def test_un_incidente_pendiente_aparece_con_su_fecha_su_reserva_y_sus_intentos(tokens, crear_reserva):
    reserva_id = crear_reserva("Ana Pérez")
    _incidente(tokens, reserva_id)

    (incidente,) = _incidentes_de(tokens, reserva_id)

    assert incidente["estado"] == "pendiente"
    assert incidente["titular"] == "Ana Pérez"
    assert incidente["fecha_deteccion"] is not None
    assert incidente["fecha_resolucion"] is None and incidente["decision"] is None
    assert [(i["tipo"], i["dispositivo_id"], i["personas"]) for i in incidente["intentos"]] == [
        ("aceptado", "dispositivo-A", 2), ("rechazado", "dispositivo-B", 3),
    ]


def test_un_incidente_resuelto_muestra_quien_cuando_y_que_decidio(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)
    _resolver(reserva_id, tokens["ADMIN"], "Mostró el DNI", decision="ambos")

    (incidente,) = _incidentes_de(tokens, reserva_id)

    assert incidente["estado"] == "resuelto"
    assert incidente["decision"] == "ambos"
    assert incidente["nota"] == "Mostró el DNI"
    assert incidente["resuelto_por_nombre"] == "Usuario ADMIN"
    assert incidente["fecha_resolucion"] is not None and incidente["fecha_deteccion"] is not None
    assert incidente["id"] != reserva_id  # el id de un resuelto es el de su resolución
    # Con "ambos", el original y el clon quedaron admitidos
    assert [(i["tipo"], i["admitido"]) for i in incidente["intentos"]] == [("aceptado", True), ("rechazado", True)]


def test_un_incidente_resuelto_con_ninguno_marca_cada_intento_como_no_admitido(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)
    _resolver(reserva_id, tokens["ADMIN"], decision="ninguno")

    (incidente,) = _incidentes_de(tokens, reserva_id)

    assert incidente["decision"] == "ninguno"
    assert [i["admitido"] for i in incidente["intentos"]] == [False, False]


def test_al_resolver_cada_intento_queda_vinculado_a_su_resolucion(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)
    _resolver(reserva_id, tokens["ADMIN"], decision="ninguno")

    assert [c.resolucion_id for c in _conflictos(reserva_id)] == [_resoluciones(reserva_id)[0].id]


def test_el_filtro_por_estado_separa_pendientes_y_resueltos(tokens, crear_reserva):
    resuelta = crear_reserva()
    pendiente = crear_reserva()
    _incidente(tokens, resuelta)
    _resolver(resuelta, tokens["ADMIN"], decision="ninguno")
    _incidente(tokens, pendiente)

    def estados(**filtro):
        return {(i["reserva_id"], i["estado"]) for i in _historial(tokens, limit=100, **filtro)["items"]}

    assert {(resuelta, "resuelto"), (pendiente, "pendiente")} <= estados()
    assert (resuelta, "resuelto") in estados(estado="resuelto")
    assert (pendiente, "pendiente") not in estados(estado="resuelto")
    assert (pendiente, "pendiente") in estados(estado="pendiente")
    assert (resuelta, "resuelto") not in estados(estado="pendiente")


def test_un_estado_desconocido_devuelve_422(tokens):
    response = client.get(URL_HISTORIAL, params={"estado": "otro"}, headers=_headers(tokens["ADMIN"]))
    assert response.status_code == 422


def test_cada_incidente_de_una_misma_reserva_trae_solo_sus_intentos(tokens, crear_reserva):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-A", 90)])
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-B", 80)])
    _resolver(reserva_id, tokens["ADMIN"], decision="uno",
              intento_id=_alerta_de(tokens, reserva_id)["intentos"][0]["id"])
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-C", 5)])

    incidentes = _incidentes_de(tokens, reserva_id)

    por_estado = {i["estado"]: i for i in incidentes}
    assert len(incidentes) == 2
    assert [i["dispositivo_id"] for i in por_estado["resuelto"]["intentos"]] == ["dispositivo-A", "dispositivo-B"]
    assert [i["dispositivo_id"] for i in por_estado["pendiente"]["intentos"]] == ["dispositivo-A", "dispositivo-C"]


def test_un_intento_escaneado_antes_de_resolver_pero_sincronizado_despues_va_al_incidente_nuevo(tokens, crear_reserva):
    """Una PWA sin internet escaneó hace 2 horas y recién ahora sincroniza: pertenece al incidente que abre."""
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-A", 180)])
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-B", 170)])
    _resolver(reserva_id, tokens["ADMIN"], decision="ninguno")
    _sincronizar(tokens, [_item_escaneado(reserva_id, jti, "dispositivo-C", 120)])

    por_estado = {i["estado"]: i for i in _incidentes_de(tokens, reserva_id)}

    assert "dispositivo-C" not in [i["dispositivo_id"] for i in por_estado["resuelto"]["intentos"]]
    assert "dispositivo-C" in [i["dispositivo_id"] for i in por_estado["pendiente"]["intentos"]]


def test_el_historial_va_del_incidente_mas_nuevo_al_mas_viejo(tokens, crear_reserva):
    vieja = crear_reserva()
    nueva = crear_reserva()
    _incidente(tokens, vieja)
    _incidente(tokens, nueva)
    _mover_deteccion(vieja, datetime(2026, 1, 10, 12, 0))
    _mover_deteccion(nueva, datetime(2026, 1, 20, 12, 0))

    ids = [i["reserva_id"] for i in _historial(tokens, desde="2026-01-01", hasta="2026-01-31", limit=100)["items"]]

    assert ids.index(nueva) < ids.index(vieja)


def test_el_filtro_de_fechas_usa_el_dia_de_buenos_aires_con_los_dos_extremos_incluidos(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)
    # 02:30 UTC del 2 de enero = 23:30 del 1 de enero en Buenos Aires
    _mover_deteccion(reserva_id, datetime(2026, 1, 2, 2, 30))

    assert _incidentes_de(tokens, reserva_id, desde="2026-01-01", hasta="2026-01-01")
    assert not _incidentes_de(tokens, reserva_id, desde="2026-01-02", hasta="2026-01-02")
    assert _incidentes_de(tokens, reserva_id, desde="2026-01-01")  # solo desde
    assert _incidentes_de(tokens, reserva_id, hasta="2026-01-01")  # solo hasta
    assert not _incidentes_de(tokens, reserva_id, hasta="2025-12-31")


def test_el_filtro_de_fechas_alcanza_tambien_a_los_resueltos(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)
    _resolver(reserva_id, tokens["ADMIN"], decision="ninguno")
    _mover_deteccion(reserva_id, datetime(2026, 3, 5, 15, 0))

    assert _incidentes_de(tokens, reserva_id, estado="resuelto", desde="2026-03-05", hasta="2026-03-05")
    assert not _incidentes_de(tokens, reserva_id, estado="resuelto", desde="2026-03-06", hasta="2026-03-06")


def test_una_resolucion_sin_fecha_de_deteccion_se_lista_sin_filtro_y_queda_fuera_con_fechas(tokens, crear_reserva):
    reserva_id = crear_reserva()
    _incidente(tokens, reserva_id)
    _resolver(reserva_id, tokens["ADMIN"], decision="ninguno")
    db = SessionLocal()
    try:
        db.query(ResolucionAlerta).filter(
            ResolucionAlerta.reserva_id == uuid.UUID(reserva_id)
        ).update({"fecha_deteccion": None})
        db.commit()
    finally:
        db.close()

    (sin_filtro,) = _incidentes_de(tokens, reserva_id)

    assert sin_filtro["fecha_deteccion"] is None
    assert not _incidentes_de(tokens, reserva_id, desde="2020-01-01")


def test_desde_posterior_a_hasta_devuelve_422(tokens):
    response = client.get(
        URL_HISTORIAL, params={"desde": "2026-02-10", "hasta": "2026-02-01"}, headers=_headers(tokens["ADMIN"])
    )
    assert response.status_code == 422


def test_el_historial_se_pagina_y_el_total_no_depende_de_la_pagina(tokens, crear_reserva):
    for _ in range(3):
        _incidente(tokens, crear_reserva())

    primera = _historial(tokens, limit=2, skip=0)
    segunda = _historial(tokens, limit=2, skip=2)

    assert len(primera["items"]) == 2
    assert primera["total"] == segunda["total"] >= 3
    assert not ({i["id"] for i in primera["items"]} & {i["id"] for i in segunda["items"]})


# ---------- Reglas del modelo (sin base de datos) ----------

@pytest.mark.parametrize(
    "antes, pago, esperado",
    [
        (None, EstadoPagoEnum.PAGADO, EstadoReservaEnum.CONFIRMADA),
        (None, EstadoPagoEnum.PENDIENTE, EstadoReservaEnum.PENDIENTE),
        (EstadoReservaEnum.CONFIRMADA, EstadoPagoEnum.PAGADO, EstadoReservaEnum.CONFIRMADA),
        (EstadoReservaEnum.PENDIENTE, EstadoPagoEnum.PENDIENTE, EstadoReservaEnum.PENDIENTE),
        # el pago entró mientras la reserva estaba en alerta
        (EstadoReservaEnum.PENDIENTE, EstadoPagoEnum.PAGADO, EstadoReservaEnum.CONFIRMADA),
    ],
)
def test_resolver_restaura_el_estado_segun_lo_guardado_y_el_pago(antes, pago, esperado):
    reserva = Reserva(
        estado_reserva=EstadoReservaEnum.ALERTA_CLONACION,
        estado_antes_alerta=antes,
        estado_pago=pago,
    )

    assert reserva.resolver_alerta_clonacion() == esperado
    assert reserva.estado_reserva == esperado
    assert reserva.estado_antes_alerta is None
    assert reserva.fecha_alerta_clonacion is None


def test_resolver_una_reserva_sin_alerta_levanta_error():
    reserva = Reserva(estado_reserva=EstadoReservaEnum.CONFIRMADA)

    with pytest.raises(ValueError):
        reserva.resolver_alerta_clonacion()


def test_marcar_alerta_dos_veces_conserva_el_primer_estado_guardado():
    reserva = Reserva(estado_reserva=EstadoReservaEnum.CONFIRMADA)

    reserva.marcar_alerta_clonacion()
    reserva.marcar_alerta_clonacion()

    assert reserva.estado_antes_alerta == EstadoReservaEnum.CONFIRMADA
    
# ---------- Hora real del escaneo (16.4) ----------

def _hora_guardada(jti: str) -> datetime:
    db = SessionLocal()
    try:
        return db.query(IngresoFisico.fecha_hora_ingreso).filter(IngresoFisico.jti == jti).scalar()
    finally:
        db.close()


def test_la_columna_de_la_hora_de_ingreso_guarda_zona_horaria():
    # Si falla, falta correr alembic upgrade head
    columnas = inspect(engine).get_columns("ingresos_fisicos")
    columna = next(c for c in columnas if c["name"] == "fecha_hora_ingreso")

    assert columna["type"].timezone is True


def test_un_escaneo_de_hace_3_horas_conserva_su_hora_original(tokens, crear_reserva):
    reserva_id = crear_reserva()
    escaneo = datetime.now(timezone.utc) - timedelta(hours=3)
    item = _item_qr(reserva_id)
    item["fecha_escaneo"] = escaneo.isoformat()

    data = _sincronizar(tokens, [item])  # llega ahora, horas después del escaneo

    assert data["procesados"] == 1
    guardada = _hora_guardada(str(item["jti"]))
    assert guardada.utcoffset() is not None
    assert guardada == escaneo  # la misma hora, no la de llegada
    assert datetime.now(timezone.utc) - guardada >= timedelta(hours=3)


@pytest.mark.parametrize(
    "fecha_enviada",
    [
        "2026-10-25T14:30:00.000Z",       # como lo manda toISOString() del navegador
        "2026-10-25T14:30:00+00:00",
        "2026-10-25T11:30:00-03:00",      # la misma hora, escrita en Buenos Aires
    ],
)
def test_el_mismo_instante_se_guarda_igual_sin_importar_como_llegue(fecha_enviada, tokens, crear_reserva):
    item = _item_qr(crear_reserva(ingreso=date(2026, 10, 25), egreso=date(2026, 10, 25)))
    item["fecha_escaneo"] = fecha_enviada

    _sincronizar(tokens, [item])

    guardada = _hora_guardada(str(item["jti"]))
    assert guardada == datetime(2026, 10, 25, 14, 30, tzinfo=timezone.utc)
    assert guardada.astimezone(ZONA_NEGOCIO).hour == 11


def test_una_fecha_sin_zona_horaria_se_rechaza_y_no_se_guarda(tokens, crear_reserva):
    item = _item_qr(crear_reserva())
    item["fecha_escaneo"] = "2026-10-25T14:30:00"

    data = _sincronizar(tokens, [item])

    assert data["procesados"] == 0
    assert data["sincronizados_jti"] == []
    assert len(data["errores"]) == 1
    assert "zona horaria" in data["errores"][0]["motivo"]
    assert _contar_ingresos(str(item["jti"])) == 0


def test_el_lote_se_procesa_en_el_orden_recibido_y_conserva_cada_hora(tokens, crear_reserva):
    base = datetime.now(timezone.utc) - timedelta(hours=5)
    minutos = (0, 7, 19)  # orden cronológico, como lo manda la cola de la PWA
    items = []
    for m in minutos:
        item = _item_qr(crear_reserva())
        item["fecha_escaneo"] = (base + timedelta(minutes=m)).isoformat()
        items.append(item)

    data = _sincronizar(tokens, items)

    assert data["sincronizados_jti"] == [i["jti"] for i in items]
    horas = [_hora_guardada(str(i["jti"])) for i in items]
    assert horas == [base + timedelta(minutes=m) for m in minutos]
    assert horas == sorted(horas)

# ---------- Carrera exacta del jti con 10 lotes a la vez (32.4) ----------

PETICIONES_SIMULTANEAS = 10
PERSONAS_DEL_INGRESO = 3


def _filas_con_jti_repetido() -> List[Tuple[str, int]]:
    """El control de integridad de la tabla: jti que aparecen más de una vez (debe dar una lista vacía)."""
    db = SessionLocal()
    try:
        filas = db.query(IngresoFisico.jti, func.count()).group_by(IngresoFisico.jti).having(func.count() > 1).all()
        return [(jti, cantidad) for jti, cantidad in filas]
    finally:
        db.close()


def _lanzar_a_la_vez(
    tokens: Dict[str, str], reserva_id: str, jti: str, dispositivos: List[str]
) -> List[Tuple[int, Dict[str, object]]]:
    """
    Manda un lote con el mismo jti por cada dispositivo de la lista, todos en el mismo instante.
    La Barrier hace que ningún hilo salga hasta que los 10 estén listos, así la carrera es real
    y no depende de la suerte de quién arranca primero. Devuelve (estado HTTP, cuerpo) de cada uno.
    """
    barrera = threading.Barrier(len(dispositivos))

    def enviar(dispositivo: str) -> Tuple[int, Dict[str, object]]:
        item = _item_qr(reserva_id, jti, dispositivo)
        item["cantidad_personas"] = PERSONAS_DEL_INGRESO
        cliente = TestClient(app)  # un cliente por hilo: no se comparte la conexión
        barrera.wait(timeout=30)
        respuesta = cliente.post(URL_SYNC, json={"ingresos": [item]}, headers=_headers(tokens["SEGURIDAD"]))
        return respuesta.status_code, respuesta.json()

    with ThreadPoolExecutor(max_workers=len(dispositivos)) as pool:
        return list(pool.map(enviar, dispositivos))


@pytest.mark.parametrize(
    "dispositivos_distintos",
    [PETICIONES_SIMULTANEAS, 5, 1],
    ids=["10 dispositivos distintos", "5 dispositivos x2 (repetidos)", "1 dispositivo x10 (todos reintentos)"],
)
def test_diez_lotes_simultaneos_con_el_mismo_jti_dejan_un_solo_ingreso(
    tokens, crear_reserva, dispositivos_distintos
):
    reserva_id = crear_reserva()
    jti = str(uuid.uuid4())
    dispositivos = [f"tablet-{i % dispositivos_distintos}" for i in range(PETICIONES_SIMULTANEAS)]
    ocupacion_antes = _ocupacion()

    resultados = _lanzar_a_la_vez(tokens, reserva_id, jti, dispositivos)

    # Ninguna de las 10 peticiones falla: ni 500 ni errores dentro del lote
    assert [estado for estado, _ in resultados] == [200] * PETICIONES_SIMULTANEAS
    assert all(cuerpo["errores"] == [] for _, cuerpo in resultados)
    # Las 10 reciben el jti como sincronizado, así que la tablet puede sacarlo de su cola
    assert all(cuerpo["sincronizados_jti"] == [jti] for _, cuerpo in resultados)

    # Exactamente una fila, sin duplicados en toda la tabla
    ingresos = _ingresos_de(reserva_id)
    assert len(ingresos) == 1
    assert _contar_ingresos(jti) == 1
    assert _filas_con_jti_repetido() == []
    ganador = ingresos[0].dispositivo_id
    assert ganador in dispositivos

    # Una sola petición lo procesó; las del dispositivo ganador son reintentos y las de los otros, clones
    assert sum(int(cuerpo["procesados"]) for _, cuerpo in resultados) == 1
    clones_esperados = sum(1 for d in dispositivos if d != ganador)
    assert sum(int(cuerpo["conflictos"]) for _, cuerpo in resultados) == clones_esperados

    conflictos = _conflictos(reserva_id)
    assert len(conflictos) == clones_esperados
    assert all(c.jti_involucrado == jti and c.dispositivo_id != ganador for c in conflictos)

    estado, fecha_alerta = _estado_reserva(reserva_id)
    if clones_esperados:
        assert estado == EstadoReservaEnum.ALERTA_CLONACION
        assert fecha_alerta is not None
    else:
        # Sin otro dispositivo no hay clon: solo reintentos de la misma tablet
        assert estado == EstadoReservaEnum.CONFIRMADA
        assert fecha_alerta is None

    # La ocupación suma las personas del ingreso una sola vez
    assert _ocupacion() - ocupacion_antes == PERSONAS_DEL_INGRESO
