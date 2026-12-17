from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from core.database import get_db
from core.dependencies import get_current_user
from models.user import User
from schemas.auth import LoginRequest, LoginResponse, UsuarioSesion
from services.auth_service import autenticar, crear_token, usuario_sesion
from services.limite_intentos import (
    demasiados_intentos,
    ip_del_cliente,
    limite_login_identificador,
    limite_login_ip,
    normalizar_clave,
)

router = APIRouter(prefix="/auth", tags=["Autenticación"])


@router.post("/login", response_model=LoginResponse)
def login(datos: LoginRequest, request: Request, db: Session = Depends(get_db)):
    """
    Inicia sesión con DNI o email y contraseña. No hay registro público.
    Después de varios intentos fallidos desde una misma IP, o contra un mismo DNI o email, responde 429
    (35.1): así no se pueden probar contraseñas sin freno.
    """
    ip = ip_del_cliente(request)
    identificador = normalizar_clave(datos.identificador)

    # Si ya está bloqueado se corta antes de mirar la contraseña: ni siquiera una correcta entra mientras dure,
    # y no se sabe si el DNI o el email existen
    espera = max(limite_login_ip.espera(ip), limite_login_identificador.espera(identificador))
    if espera:
        raise demasiados_intentos(espera)

    usuario = autenticar(db, datos.identificador, datos.password)
    if usuario is None:
        limite_login_ip.registrar(ip)
        limite_login_identificador.registrar(identificador)
        # Mismo mensaje si el usuario no existe o si la contraseña es incorrecta
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Credenciales inválidas",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # Entró bien: los fallos anteriores de ese DNI o email dejan de contar
    limite_login_identificador.olvidar(identificador)
    token, expires_in = crear_token(usuario)
    return LoginResponse(
        access_token=token,
        expires_in=expires_in,
        usuario=usuario_sesion(usuario),
    )


@router.get("/me", response_model=UsuarioSesion)
def obtener_usuario_actual(current_user: User = Depends(get_current_user)):
    """Devuelve los datos de la sesión actual, incluido el estado de la membresía."""
    return usuario_sesion(current_user)
