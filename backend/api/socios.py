from typing import List

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from core.database import get_db
from core.dependencies import require_role
from models.user import RoleEnum
from schemas.socio import SocioPadron, SocioValidacion
from services.limite_intentos import demasiados_intentos, ip_del_cliente, limite_validar_socio
from services.socio_service import padron_de_socios, validar_socio

router = APIRouter(prefix="/socios", tags=["Socios"])


@router.get("/validar/{dni}", response_model=SocioValidacion)
def validar_dni_socio(dni: str, request: Request, db: Session = Depends(get_db)):
    """
    Dice si un DNI corresponde a un socio con la cuota al día. Es público: lo usa el formulario
    de reserva antes de que la persona inicie sesión. Solo informa la condición si es válido, nunca el nombre.
    Está limitado por IP (35.1): al superar el límite responde 429, así no se puede recorrer el padrón DNI por DNI.
    """
    espera = limite_validar_socio.intentar(ip_del_cliente(request))
    if espera:
        raise demasiados_intentos(espera)
    return validar_socio(db, dni)


@router.get(
    "/padron",
    response_model=List[SocioPadron],
    # No es público: es la lista de DNI de los socios, solo para el guardia (y el admin)
    dependencies=[Depends(require_role(RoleEnum.SEGURIDAD, RoleEnum.ADMIN))],
)
def padron_para_dispositivo(db: Session = Depends(get_db)):
    """
    Padrón de socios (DNI y vencimiento) que la PWA del guardia guarda para verificar socios
    en el registro manual sin conexión (29.5).
    """
    return padron_de_socios(db)
