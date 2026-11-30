from datetime import date
from typing import Iterable, List, Optional, Protocol

from sqlalchemy.orm import Session

from models.reserva import CondicionPersonaEnum
from models.user import User
from schemas.reserva import hoy_argentina
from schemas.socio import MotivoSocio, SocioPadron, SocioValidacion


def membresia_vigente(usuario: User, hoy: Optional[date] = None) -> bool:
    """
    Regla única de vigencia: es socio, no está dado de baja y su membresía vence hoy
    o después (fecha de Argentina). El día del vencimiento todavía es válido. estado_cuota no se usa.
    """
    if not usuario.activo or not usuario.is_socio or usuario.membresia_vence is None:
        return False
    return usuario.membresia_vence >= (hoy or hoy_argentina())


def validar_socio(db: Session, dni: str, hoy: Optional[date] = None) -> SocioValidacion:
    """
    Valida un DNI contra la base. Es el servicio que usan GET /socios/validar/{dni}
    y las reservas (Issue 14). Con `hoy` se juzga el vencimiento a esa fecha, no a la de hoy
    (29.5: un ingreso cargado sin conexión se revisa al día en que ocurrió).
    """
    usuario = db.query(User).filter(User.dni == dni.strip()).first()
    if usuario is None:
        return SocioValidacion(valido=False, motivo="NO_EXISTE")
    # Un socio dado de baja se informa igual que alguien que no es socio:
    # el endpoint es público y no hace falta contar por qué dejó de serlo
    if not usuario.is_socio or not usuario.activo:
        return SocioValidacion(valido=False, motivo="NO_ES_SOCIO")
    if not membresia_vigente(usuario, hoy or hoy_argentina()):
        return SocioValidacion(valido=False, motivo="CUOTA_VENCIDA")
    return SocioValidacion(valido=True, nombre=usuario.nombre, condicion=CondicionPersonaEnum.socio)


class PersonaConCondicion(Protocol):
    condicion: CondicionPersonaEnum
    dni: Optional[str]


class SocioNoValidoError(Exception):
    """Una persona de la reserva figura como socio, pero su DNI no valida como tal."""

    def __init__(self, dni: str, motivo: MotivoSocio):
        self.dni = dni
        self.motivo = motivo
        if motivo == "CUOTA_VENCIDA":
            mensaje = f"El socio con DNI {dni} tiene la membresía vencida."
        else:
            mensaje = f"El DNI {dni} no corresponde a un socio."
        super().__init__(mensaje)


def verificar_dni_socio(db: Session, dni: str) -> None:
    """
    Comprueba que el DNI sea de un socio con la membresía vigente y sin baja, con la misma regla
    que GET /socios/validar/{dni}. Lanza SocioNoValidoError si no valida.
    """
    resultado = validar_socio(db, dni)
    if not resultado.valido:
        raise SocioNoValidoError(dni, resultado.motivo or "NO_EXISTE")


def verificar_personas_socias(db: Session, personas: Iterable[PersonaConCondicion]) -> None:
    """
    El descuento de socio no se confía al formulario: cada persona marcada como socio
    se valida con la misma regla que GET /socios/validar/{dni}, así respeta el vencimiento y la baja.
    Lanza SocioNoValidoError con la primera que no valide.
    """
    for persona in personas:
        if persona.condicion != CondicionPersonaEnum.socio:
            continue
        # El schema de la reserva ya exige el DNI a los socios
        verificar_dni_socio(db, persona.dni or "")


_MOTIVO_EN_PALABRAS = {
    "NO_EXISTE": "no figura como socio",
    "NO_ES_SOCIO": "no es socio o fue dado de baja",
    "CUOTA_VENCIDA": "cuota vencida",
}


def revisar_socios_de_ingreso(db: Session, dnis: Iterable[str], fecha: date) -> Optional[str]:
    """
    Revisa los DNI que el guardia marcó como socios en un ingreso manual (29.5), con la misma regla
    que GET /socios/validar/{dni} pero a la fecha en que ocurrió el ingreso. Devuelve None si todos
    validan, o un texto con los que no ("DNI 123: cuota vencida"). Nunca rechaza el ingreso: solo lo señala.
    """
    problemas: List[str] = []
    vistos = set()
    for dni in dnis:
        dni = dni.strip()
        if not dni or dni in vistos:
            continue
        vistos.add(dni)
        resultado = validar_socio(db, dni, fecha)
        if not resultado.valido:
            problemas.append(f"DNI {dni}: {_MOTIVO_EN_PALABRAS[resultado.motivo or 'NO_EXISTE']}")
    return "; ".join(problemas) or None


def padron_de_socios(db: Session) -> List[SocioPadron]:
    """
    Socios activos (con o sin fecha de vencimiento), para la copia del dispositivo del guardia (29.5).
    Incluye a los de cuota ya vencida: así el dispositivo distingue "cuota vencida" de "no figura".
    """
    filas = (
        db.query(User.dni, User.membresia_vence)
        .filter(
            User.is_socio.is_(True),
            User.activo.is_(True),
            User.dni.isnot(None),
        )
        .order_by(User.dni)
        .all()
    )
    return [SocioPadron(dni=dni, membresia_vence=vence) for dni, vence in filas]
