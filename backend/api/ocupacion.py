from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from core.database import get_db
from core.dependencies import require_role
from models.user import RoleEnum
from schemas.ocupacion import OcupacionOut
from services.ocupacion_service import obtener_ocupacion

# El administrador la ve en el panel y el guardia (Seguridad) la usa para que su celular tome la
# ocupación real después de sincronizar (30.2). Los clientes no pueden consultarla
router = APIRouter(
    prefix="/api/v1/ocupacion",
    tags=["Ocupación"],
    dependencies=[Depends(require_role(RoleEnum.ADMIN, RoleEnum.SEGURIDAD))],
)


@router.get("", response_model=OcupacionOut)
def consultar_ocupacion(db: Session = Depends(get_db)) -> OcupacionOut:
    """
    Personas dentro del camping (ingresos aceptados menos egresos), capacidad máxima y buffer offline.

    Los ingresos que el guardia registra sin conexión recién se cuentan cuando la PWA los
    sincroniza, así que el valor puede ir atrasado hasta entonces.
    """
    ocupacion = obtener_ocupacion(db)
    return OcupacionOut(
        ocupacion_actual=ocupacion.ocupacion_actual,
        capacidad_maxima=ocupacion.capacidad_maxima,
        buffer_offline=ocupacion.buffer_offline,
    )