import logging
import uuid
from datetime import datetime, timezone
from datetime import date
from typing import List, Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from core.database import get_db
from core.dependencies import get_current_user, require_role
from models.reserva import EstadoReservaEnum, Reserva
from models.resolucion_alerta import DecisionAlertaEnum, ResolucionAlerta
from models.user import RoleEnum, User
from schemas.alerta_clonacion import (
    AlertaClonacionOut, IncidentesPaginados, ResolucionAlertaOut, ResolverAlertaIn,
)
from services.alerta_clonacion_service import (
    IntentoInvalidoError, aplicar_decision, intentos_por_reserva, listar_incidentes,
)

logger = logging.getLogger(__name__)

# Todo el router es solo para el administrador
router = APIRouter(
    prefix="/api/v1/admin/alertas",
    tags=["Alertas de clonación"],
    dependencies=[Depends(require_role(RoleEnum.ADMIN))],
)


@router.get("", response_model=List[AlertaClonacionOut])
def listar_alertas_clonacion(db: Session = Depends(get_db)) -> List[AlertaClonacionOut]:
    reservas = (
        db.query(Reserva)
        .filter(Reserva.estado_reserva == EstadoReservaEnum.ALERTA_CLONACION)
        .order_by(Reserva.fecha_alerta_clonacion.desc().nulls_last())
        .all()
    )
    # Una sola consulta para todas las reservas: cada incidente trae sus escaneos con hora y dispositivo
    intentos = intentos_por_reserva(db, [r.id for r in reservas])
    return [
        AlertaClonacionOut(
            reserva_id=r.id,
            titular=r.titular,
            fecha_ingreso=r.fecha_ingreso,
            fecha_alerta_clonacion=r.fecha_alerta_clonacion,
            intentos=intentos.get(r.id, []),
        )
        for r in reservas
    ]


@router.get("/historial", response_model=IncidentesPaginados)
def historial_de_incidentes(
    estado: Optional[Literal["pendiente", "resuelto"]] = Query(None, description="Sin valor: todos"),
    desde: Optional[date] = Query(None, description="Primer día de detección, AAAA-MM-DD (incluido)"),
    hasta: Optional[date] = Query(None, description="Último día de detección, AAAA-MM-DD (incluido)"),
    skip: int = Query(0, ge=0, description="Cantidad de incidentes a omitir (paginación)"),
    limit: int = Query(20, ge=1, le=100, description="Cantidad de incidentes por página"),
    db: Session = Depends(get_db),
) -> IncidentesPaginados:
    """
    Todos los incidentes de QR duplicado, pendientes y resueltos, del más nuevo al más viejo (30.5).
    Los días son de Buenos Aires y se filtran por la fecha de detección.
    """
    if desde is not None and hasta is not None and desde > hasta:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="La fecha 'desde' no puede ser posterior a 'hasta'.",
        )
    return listar_incidentes(db, estado, desde, hasta, skip, limit)


@router.post("/{reserva_id}/resolver", response_model=ResolucionAlertaOut)
def resolver_alerta_clonacion(
    reserva_id: UUID,
    payload: ResolverAlertaIn,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> ResolucionAlertaOut:
    # Se bloquea la reserva: si dos administradores resuelven a la vez, el segundo espera
    # y encuentra que ya no está en alerta
    reserva = db.query(Reserva).filter(Reserva.id == reserva_id).with_for_update().first()
    if reserva is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Reserva no encontrada.")
    if not reserva.en_alerta:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="La reserva no está en alerta de clonación (puede que otro administrador ya la haya resuelto).",
        )

    # Se toman los datos del administrador antes del commit, que expira los objetos de la sesión
    admin_id = current_user.id
    admin_nombre = current_user.nombre
    fecha_resolucion = datetime.now(timezone.utc)
    fecha_deteccion = reserva.fecha_alerta_clonacion

    estado_restaurado = reserva.resolver_alerta_clonacion()
    resolucion_id = uuid.uuid4()
    db.add(ResolucionAlerta(
        id=resolucion_id,
        reserva_id=reserva.id,
        resuelto_por_id=admin_id,
        fecha_deteccion=fecha_deteccion,
        fecha_resolucion=fecha_resolucion,
        estado_restaurado=estado_restaurado,
        nota=payload.nota,
        decision=payload.decision,
        intento_admitido_id=payload.intento_id if payload.decision == DecisionAlertaEnum.UNO else None,
    ))
    db.flush()  # los intentos se vinculan a esta fila: tiene que existir antes

    # Se decide qué ingresos cuentan en la misma transacción: si el intento elegido no es válido se deshace todo
    try:
        resultado = aplicar_decision(db, reserva.id, payload.decision, payload.intento_id, resolucion_id)
    except IntentoInvalidoError as exc:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))

    # El estado y la auditoría se guardan juntos: o quedan los dos o ninguno
    try:
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("No se pudo resolver la alerta de la reserva %s", reserva_id)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="No se pudo resolver el incidente. Intentá de nuevo.",
        )

    return ResolucionAlertaOut(
        reserva_id=reserva_id,
        estado_restaurado=estado_restaurado,
        resuelto_por_id=admin_id,
        resuelto_por_nombre=admin_nombre,
        fecha_resolucion=fecha_resolucion,
        decision=payload.decision,
        intento_admitido_id=resultado.intento_admitido_id,
        personas_admitidas=resultado.personas_admitidas,
    )