from collections import defaultdict
from datetime import datetime, timezone
from typing import Dict, List, Optional, Sequence
from uuid import UUID

from sqlalchemy.orm import Session

from models.conflictos import ConflictosSincronizacion
from models.ingreso_fisico import IngresoFisico
from schemas.alerta_clonacion import IntentoIngresoOut

# Un intento sin hora (dato muy viejo) va al final de la lista
_SIN_HORA = datetime.max.replace(tzinfo=timezone.utc)


def _con_zona(valor: Optional[datetime]) -> datetime:
    if valor is None:
        return _SIN_HORA
    return valor if valor.tzinfo is not None else valor.replace(tzinfo=timezone.utc)


def intentos_por_reserva(db: Session, reserva_ids: Sequence[UUID]) -> Dict[UUID, List[IntentoIngresoOut]]:
    """
    Escaneos de cada reserva: el ingreso aceptado y los intentos rechazados por QR clonado.

    La hora de cada uno es la del escaneo en la PWA (`fecha_hora_ingreso` en los aceptados y
    `fecha_registro` en los conflictos, donde se guarda `fecha_escaneo`), no la de sincronización.
    Quedan ordenados por esa hora: un clon escaneado antes que el ingreso aceptado aparece primero,
    porque el aceptado es el primero que llegó al servidor y no necesariamente el primero en escanearse.
    En un empate, el aceptado va antes. Incluye todos los intentos guardados de la reserva, también
    los de incidentes que ya se resolvieron (el historial se conserva).
    """
    if not reserva_ids:
        return {}

    ingresos = db.query(IngresoFisico).filter(IngresoFisico.reserva_id.in_(reserva_ids)).all()
    conflictos = db.query(ConflictosSincronizacion).filter(
        ConflictosSincronizacion.reserva_id.in_(reserva_ids)
    ).all()

    # (hora, 0 si fue aceptado y 1 si fue rechazado, intento): la tupla se usa solo para ordenar
    juntos: Dict[UUID, List[tuple]] = defaultdict(list)
    for ingreso in ingresos:
        juntos[ingreso.reserva_id].append((
            _con_zona(ingreso.fecha_hora_ingreso), 0,
            IntentoIngresoOut(
                tipo="aceptado", fecha_escaneo=ingreso.fecha_hora_ingreso, dispositivo_id=ingreso.dispositivo_id,
            ),
        ))
    for conflicto in conflictos:
        juntos[conflicto.reserva_id].append((
            _con_zona(conflicto.fecha_registro), 1,
            IntentoIngresoOut(
                tipo="rechazado", fecha_escaneo=conflicto.fecha_registro, dispositivo_id=conflicto.dispositivo_id,
            ),
        ))

    return {
        reserva_id: [intento for _, _, intento in sorted(lista, key=lambda t: (t[0], t[1]))]
        for reserva_id, lista in juntos.items()
    }
