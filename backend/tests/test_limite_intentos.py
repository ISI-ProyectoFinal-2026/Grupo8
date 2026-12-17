"""Límite de intentos de los endpoints públicos (Issue 35.1).

- LimiteDeIntentos: la ventana deslizante, con un reloj falso para no esperar de verdad.
- POST /auth/login: bloqueo por IP y por DNI o email, y reinicio con un login correcto.
- GET /socios/validar/{dni}: límite por IP.
- POST /arrepentimiento/solicitud: límite por IP y por email, sin revelar si hay reservas.
"""
import uuid
from typing import List

import pytest
from fastapi.testclient import TestClient
from starlette.requests import Request

from core.config import settings
from core.database import Base, SessionLocal, engine
from core.dependencies import get_current_user
from main import app
from models.user import RoleEnum, User
from services.auth_service import hash_password
from services.limite_intentos import (
    LimiteDeIntentos,
    intentar_varios,
    ip_del_cliente,
    limites_activos,
    mensaje_de_espera,
    normalizar_clave,
)

Base.metadata.create_all(bind=engine)

client = TestClient(app)

PASSWORD = "clave-segura-123"
PASSWORD_ERRONEA = "otra-clave-incorrecta"


class RelojFalso:
    """Un reloj que avanza solo cuando el test lo manda."""

    def __init__(self):
        self.ahora = 1000.0

    def __call__(self) -> float:
        return self.ahora

    def avanzar(self, segundos: float) -> None:
        self.ahora += segundos


@pytest.fixture(autouse=True)
def sin_override_de_autenticacion():
    """Otros módulos reemplazan get_current_user para toda la sesión; acá el login es el real."""
    previo = app.dependency_overrides.pop(get_current_user, None)
    yield
    if previo is not None:
        app.dependency_overrides[get_current_user] = previo


@pytest.fixture
def usuarios():
    """Dos usuarios con contraseña real (admin), para probar que un bloqueo no afecta al otro."""
    db = SessionLocal()
    creados = []
    try:
        for _ in range(2):
            usuario = User(
                email=f"limite_{uuid.uuid4().hex[:8]}@grupo8.com",
                password_hash=hash_password(PASSWORD),
                nombre="Usuario Limite",
                dni=str(uuid.uuid4().int)[:8],
                rol=RoleEnum.ADMIN,
            )
            db.add(usuario)
            db.commit()
            db.refresh(usuario)
            creados.append({"id": usuario.id, "email": usuario.email, "dni": usuario.dni})
    finally:
        db.close()

    yield creados

    db = SessionLocal()
    try:
        db.query(User).filter(User.id.in_([u["id"] for u in creados])).delete(synchronize_session=False)
        db.commit()
    finally:
        db.close()


def _login(identificador: str, password: str = PASSWORD):
    return client.post("/auth/login", json={"identificador": identificador, "password": password})


def _limites_de_login(monkeypatch, por_ip: int = 100, por_identificador: int = 3, ventana: int = 900):
    """Reemplaza los límites del login por unos chicos, para no hacer decenas de pedidos en cada test."""
    ip = LimiteDeIntentos(por_ip, ventana)
    identificador = LimiteDeIntentos(por_identificador, ventana)
    monkeypatch.setattr("api.auth.limite_login_ip", ip)
    monkeypatch.setattr("api.auth.limite_login_identificador", identificador)
    return ip, identificador


# ---------- LimiteDeIntentos ----------

def test_permite_hasta_el_maximo_y_despues_pide_esperar():
    limite = LimiteDeIntentos(maximo=3, ventana=600, reloj=RelojFalso())

    assert [limite.intentar("a") for _ in range(3)] == [0, 0, 0]
    assert limite.intentar("a") > 0


def test_la_espera_es_lo_que_falta_para_que_venza_el_intento_mas_viejo():
    reloj = RelojFalso()
    limite = LimiteDeIntentos(maximo=2, ventana=600, reloj=reloj)
    limite.intentar("a")
    reloj.avanzar(100)
    limite.intentar("a")

    # El más viejo vence a los 600 s de haberse anotado: pasaron 100, faltan 500
    assert 500 <= limite.intentar("a") <= 501


def test_pasada_la_ventana_se_puede_intentar_de_nuevo():
    reloj = RelojFalso()
    limite = LimiteDeIntentos(maximo=1, ventana=600, reloj=reloj)
    limite.intentar("a")
    assert limite.intentar("a") > 0

    reloj.avanzar(600)

    assert limite.intentar("a") == 0


def test_cada_clave_cuenta_por_separado():
    limite = LimiteDeIntentos(maximo=1, ventana=600, reloj=RelojFalso())
    limite.intentar("a")

    assert limite.intentar("a") > 0
    assert limite.intentar("b") == 0


def test_espera_no_anota_y_registrar_si():
    limite = LimiteDeIntentos(maximo=2, ventana=600, reloj=RelojFalso())

    assert limite.espera("a") == 0
    assert limite.espera("a") == 0
    limite.registrar("a")
    limite.registrar("a")

    assert limite.espera("a") > 0


def test_olvidar_borra_los_intentos_de_una_clave():
    limite = LimiteDeIntentos(maximo=1, ventana=600, reloj=RelojFalso())
    limite.registrar("a")
    limite.registrar("b")
    assert limite.espera("a") > 0

    limite.olvidar("a")

    assert limite.espera("a") == 0
    assert limite.espera("b") > 0


def test_reiniciar_borra_todo():
    limite = LimiteDeIntentos(maximo=1, ventana=600, reloj=RelojFalso())
    limite.registrar("a")

    limite.reiniciar()

    assert limite.espera("a") == 0


def test_intentar_varios_no_anota_en_ninguno_si_uno_bloquea():
    reloj = RelojFalso()
    lleno = LimiteDeIntentos(maximo=1, ventana=600, reloj=reloj)
    libre = LimiteDeIntentos(maximo=5, ventana=600, reloj=reloj)
    lleno.registrar("x")

    assert intentar_varios([(libre, "x"), (lleno, "x")]) > 0
    # El que tenía lugar no se gastó
    assert libre.espera("x") == 0
    assert len(libre._por_clave) == 0


def test_intentar_varios_anota_en_todos_si_ninguno_bloquea():
    reloj = RelojFalso()
    uno = LimiteDeIntentos(maximo=1, ventana=600, reloj=reloj)
    otro = LimiteDeIntentos(maximo=1, ventana=600, reloj=reloj)

    assert intentar_varios([(uno, "x"), (otro, "y")]) == 0
    assert uno.espera("x") > 0
    assert otro.espera("y") > 0


def test_con_los_limites_apagados_nada_bloquea():
    limite = LimiteDeIntentos(maximo=1, ventana=600, reloj=RelojFalso(), activo=lambda: False)

    assert [limite.intentar("a") for _ in range(5)] == [0] * 5
    limite.registrar("a")
    limite.registrar("a")
    assert limite.espera("a") == 0


def test_la_variable_para_apagar_los_limites_se_ignora_en_produccion(monkeypatch):
    monkeypatch.setattr(settings, "LIMITES_INTENTOS_ACTIVOS", False)

    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    assert limites_activos() is False

    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    assert limites_activos() is True


def test_las_claves_se_normalizan_y_se_recortan():
    assert normalizar_clave("  Ana@Correo.COM ") == "ana@correo.com"
    assert len(normalizar_clave("a" * 5000)) == 120


def test_el_mensaje_de_espera_habla_en_minutos():
    assert "1 minuto." in mensaje_de_espera(5)
    assert "3 minutos." in mensaje_de_espera(121)


def _pedido(encabezados: List[tuple], cliente=("9.9.9.9", 1234)) -> Request:
    return Request({"type": "http", "headers": encabezados, "client": cliente})


def test_la_ip_sale_de_la_conexion_si_no_hay_proxy(monkeypatch):
    monkeypatch.setattr(settings, "CONTACTO_IP_DESDE_PROXY", False)

    assert ip_del_cliente(_pedido([(b"x-forwarded-for", b"1.1.1.1, 2.2.2.2")])) == "9.9.9.9"


def test_detras_de_un_proxy_la_ip_es_el_ultimo_valor_de_x_forwarded_for(monkeypatch):
    monkeypatch.setattr(settings, "CONTACTO_IP_DESDE_PROXY", True)

    # Los anteriores los puede escribir el propio visitante
    assert ip_del_cliente(_pedido([(b"x-forwarded-for", b"1.1.1.1, 2.2.2.2")])) == "2.2.2.2"
    assert ip_del_cliente(_pedido([])) == "9.9.9.9"


# ---------- POST /auth/login ----------

def test_despues_de_varios_fallos_el_login_responde_429_aunque_la_clave_sea_correcta(monkeypatch, usuarios):
    _limites_de_login(monkeypatch, por_identificador=3)
    email = usuarios[0]["email"]

    for _ in range(3):
        assert _login(email, PASSWORD_ERRONEA).status_code == 401
    bloqueado = _login(email, PASSWORD)

    assert bloqueado.status_code == 429
    assert int(bloqueado.headers["Retry-After"]) > 0
    assert "demasiados intentos" in bloqueado.json()["detail"].lower()


def test_el_login_correcto_antes_del_limite_entra_y_borra_los_fallos(monkeypatch, usuarios):
    _limites_de_login(monkeypatch, por_identificador=3)
    email = usuarios[0]["email"]

    assert _login(email, PASSWORD_ERRONEA).status_code == 401
    assert _login(email, PASSWORD_ERRONEA).status_code == 401
    assert _login(email, PASSWORD).status_code == 200
    # Los dos fallos de antes ya no cuentan: otros dos no bloquean
    assert _login(email, PASSWORD_ERRONEA).status_code == 401
    assert _login(email, PASSWORD_ERRONEA).status_code == 401
    assert _login(email, PASSWORD).status_code == 200


def test_el_bloqueo_de_un_identificador_no_afecta_a_otro(monkeypatch, usuarios):
    _limites_de_login(monkeypatch, por_identificador=2)

    for _ in range(2):
        _login(usuarios[0]["email"], PASSWORD_ERRONEA)
    assert _login(usuarios[0]["email"]).status_code == 429

    assert _login(usuarios[1]["email"]).status_code == 200


def test_el_mismo_usuario_cuenta_igual_con_dni_o_con_el_email_en_mayusculas(monkeypatch, usuarios):
    _limites_de_login(monkeypatch, por_identificador=2)
    email = usuarios[0]["email"]

    _login(email, PASSWORD_ERRONEA)
    _login(f"  {email.upper()}  ", PASSWORD_ERRONEA)

    assert _login(email).status_code == 429


def test_un_dni_que_no_existe_tambien_se_bloquea_y_no_se_distingue(monkeypatch):
    _limites_de_login(monkeypatch, por_identificador=2)

    primero = _login("00000001", PASSWORD_ERRONEA)
    _login("00000001", PASSWORD_ERRONEA)
    bloqueado = _login("00000001", PASSWORD_ERRONEA)

    assert primero.status_code == 401
    assert bloqueado.status_code == 429


def test_los_fallos_desde_una_misma_ip_bloquean_aunque_cambie_el_identificador(monkeypatch, usuarios):
    _limites_de_login(monkeypatch, por_ip=3, por_identificador=100)

    for numero in range(3):
        assert _login(f"1111111{numero}", PASSWORD_ERRONEA).status_code == 401
    desde_la_misma_ip = _login(usuarios[1]["email"], PASSWORD)

    assert desde_la_misma_ip.status_code == 429


def test_un_login_correcto_no_cuenta_para_el_limite_por_ip(monkeypatch, usuarios):
    _limites_de_login(monkeypatch, por_ip=2, por_identificador=100)

    for _ in range(5):
        assert _login(usuarios[0]["email"]).status_code == 200


def test_con_los_limites_apagados_el_login_no_bloquea(monkeypatch, usuarios):
    _limites_de_login(monkeypatch, por_ip=2, por_identificador=2)
    monkeypatch.setattr(settings, "LIMITES_INTENTOS_ACTIVOS", False)
    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    email = usuarios[0]["email"]

    for _ in range(5):
        assert _login(email, PASSWORD_ERRONEA).status_code == 401
    assert _login(email, PASSWORD).status_code == 200


# ---------- GET /socios/validar/{dni} ----------

def test_la_validacion_de_dni_responde_429_al_superar_el_limite_por_ip(monkeypatch):
    monkeypatch.setattr("api.socios.limite_validar_socio", LimiteDeIntentos(3, 600))

    for numero in range(3):
        assert client.get(f"/socios/validar/9999999{numero}").status_code == 200
    bloqueado = client.get("/socios/validar/99999999")

    assert bloqueado.status_code == 429
    assert int(bloqueado.headers["Retry-After"]) > 0


def test_la_validacion_de_dni_cuenta_cada_consulta_sea_o_no_un_socio(monkeypatch):
    monkeypatch.setattr("api.socios.limite_validar_socio", LimiteDeIntentos(2, 600))

    client.get("/socios/validar/11111111")
    client.get("/socios/validar/11111111")

    assert client.get("/socios/validar/11111111").status_code == 429


# ---------- POST /arrepentimiento/solicitud ----------

def _solicitar(email: str):
    return client.post("/arrepentimiento/solicitud", json={"email": email})


def test_la_solicitud_de_enlaces_responde_429_al_superar_el_limite_por_ip(monkeypatch):
    monkeypatch.setattr("api.arrepentimiento.limite_arrepentimiento_ip", LimiteDeIntentos(2, 600))

    assert _solicitar("uno@ejemplo.com").status_code == 202
    assert _solicitar("dos@ejemplo.com").status_code == 202
    bloqueado = _solicitar("tres@ejemplo.com")

    assert bloqueado.status_code == 429
    assert int(bloqueado.headers["Retry-After"]) > 0


def test_la_solicitud_de_enlaces_responde_429_al_superar_el_limite_por_email(monkeypatch):
    monkeypatch.setattr("api.arrepentimiento.limite_arrepentimiento_email", LimiteDeIntentos(2, 3600))

    assert _solicitar("victima@ejemplo.com").status_code == 202
    assert _solicitar("  VICTIMA@ejemplo.com ").status_code == 202

    assert _solicitar("victima@ejemplo.com").status_code == 429
    # Otro email no se ve afectado
    assert _solicitar("otra@ejemplo.com").status_code == 202


def test_el_limite_de_arrepentimiento_cuenta_aunque_el_email_no_tenga_reservas(monkeypatch):
    monkeypatch.setattr("api.arrepentimiento.limite_arrepentimiento_email", LimiteDeIntentos(1, 3600))
    email = f"{uuid.uuid4().hex}@ejemplo.com"

    # Sin reservas responde 202 igual que con ellas, y el segundo pedido también se bloquea:
    # el 429 no permite averiguar si ese email tiene reservas
    assert _solicitar(email).status_code == 202
    assert _solicitar(email).status_code == 429
