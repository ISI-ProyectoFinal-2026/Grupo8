from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Dict, List, Optional, Sequence
from uuid import UUID

from sqlalchemy.orm import Session

from models.conflictos import ConflictosSincronizacion
from models.ingreso_fisico import IngresoFisico, TipoIngresoEnum
from models.resolucion_alerta import DecisionAlertaEnum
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
    # Un intento admitido ya figura como ingreso (el que se creó al admitirlo): no se lista dos veces
    conflictos = db.query(ConflictosSincronizacion).filter(
        ConflictosSincronizacion.reserva_id.in_(reserva_ids),
        ConflictosSincronizacion.ingreso_creado_id.is_(None),
    ).all()

    # (hora, 0 si fue aceptado y 1 si fue rechazado, intento): la tupla se usa solo para ordenar
    juntos: Dict[UUID, List[tuple]] = defaultdict(list)
    for ingreso in ingresos:
        juntos[ingreso.reserva_id].append((
            _con_zona(ingreso.fecha_hora_ingreso), 0,
            IntentoIngresoOut(
                id=ingreso.id, tipo="aceptado", fecha_escaneo=ingreso.fecha_hora_ingreso,
                dispositivo_id=ingreso.dispositivo_id, personas=ingreso.personas, admitido=ingreso.admitido,
            ),
        ))
    for conflicto in conflictos:
        juntos[conflicto.reserva_id].append((
            _con_zona(conflicto.fecha_registro), 1,
            IntentoIngresoOut(
                id=conflicto.id, tipo="rechazado", fecha_escaneo=conflicto.fecha_registro,
                dispositivo_id=conflicto.dispositivo_id, personas=_personas_de_conflicto(conflicto),
                admitido=conflicto.admitido,
            ),
        ))

    return {
        reserva_id: [intento for _, _, intento in sorted(lista, key=lambda t: (t[0], t[1]))]
        for reserva_id, lista in juntos.items()
    }


class IntentoInvalidoError(Exception):
    """El intento elegido para admitir no pertenece al incidente de la reserva."""


@dataclass(frozen=True)
class ResultadoDecision:
    intento_admitido_id: Optional[UUID]
    personas_admitidas: int


def _personas_de_conflicto(conflicto: ConflictosSincronizacion) -> int:
    # Los conflictos anteriores a 30.4 no guardaron la cantidad: se admiten como 1 persona
    return conflicto.cantidad_personas if conflicto.cantidad_personas is not None else 1


def aplicar_decision(
    db: Session, reserva_id: UUID, decision: DecisionAlertaEnum, intento_id: Optional[UUID]
) -> ResultadoDecision:
    """
    Aplica lo que decidió el administrador sobre los escaneos del incidente (30.4).

    Los candidatos son los ingresos de la reserva que hoy cuentan (admitido=True) y los intentos
    rechazados sin decidir (admitido NULL). Los intentos de incidentes anteriores ya tienen su decisión
    y no se vuelven a tocar.
      - AMBOS: cada intento rechazado pasa a ser un ingreso real; el ingreso que ya estaba sigue.
      - UNO: solo el elegido cuenta. Si es un intento rechazado se crea su ingreso; los demás
        quedan sin admitir.
      - NINGUNO: nadie suma. Los ingresos se conservan con admitido=False y los intentos quedan
        rechazados, para no perder el rastro de lo que se escaneó.
    Un intento admitido se guarda como ingreso nuevo sin jti: el jti del QR ya lo tiene el ingreso original.
    No hace commit: lo hace quien la llama junto con la auditoría.
    """
    ingresos = (
        db.query(IngresoFisico)
        .filter(IngresoFisico.reserva_id == reserva_id, IngresoFisico.admitido.is_(True))
        .all()
    )
    pendientes = (
        db.query(ConflictosSincronizacion)
        .filter(ConflictosSincronizacion.reserva_id == reserva_id, ConflictosSincronizacion.admitido.is_(None))
        .all()
    )

    if decision == DecisionAlertaEnum.UNO:
        ids_validos = {i.id for i in ingresos} | {c.id for c in pendientes}
        if intento_id not in ids_validos:
            raise IntentoInvalidoError("El ingreso elegido no pertenece a este incidente.")

    def _admitir(conflicto: ConflictosSincronizacion) -> IngresoFisico:
        ingreso = IngresoFisico(
            reserva_id=reserva_id,
            jti=None,
            dispositivo_id=conflicto.dispositivo_id,
            fecha_hora_ingreso=conflicto.fecha_registro,
            tipo_ingreso=TipoIngresoEnum.WEB,
            cantidad_personas=_personas_de_conflicto(conflicto),
            sincronizado_offline=True,
            admitido=True,
        )
        db.add(ingreso)
        db.flush()
        conflicto.admitido = True
        conflicto.ingreso_creado_id = ingreso.id
        return ingreso

    personas_admitidas = 0
    for ingreso in ingresos:
        admitir = decision == DecisionAlertaEnum.AMBOS or (
            decision == DecisionAlertaEnum.UNO and ingreso.id == intento_id
        )
        ingreso.admitido = admitir
        if admitir:
            personas_admitidas += ingreso.personas
    for conflicto in pendientes:
        admitir = decision == DecisionAlertaEnum.AMBOS or (
            decision == DecisionAlertaEnum.UNO and conflicto.id == intento_id
        )
        if admitir:
            personas_admitidas += _admitir(conflicto).personas
        else:
            conflicto.admitido = False

    return ResultadoDecision(
        intento_admitido_id=intento_id if decision == DecisionAlertaEnum.UNO else None,
        personas_admitidas=personas_admitidas,
    )
