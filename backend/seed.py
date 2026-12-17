import logging

from core.config import exigir_entorno_no_productivo
from core.database import SessionLocal
from core.logger import configurar_logging
from models.user import User, RoleEnum
from models.reserva import Reserva, CondicionPersonaEnum, EstadoPagoEnum, EstadoReservaEnum
from models.ingreso_fisico import IngresoFisico  # noqa: F401 (SQLAlchemy lo necesita registrado para resolver Reserva.ingresos)
from services.camping_service import obtener_o_crear_camping
from services.pricing_service import PersonaPrecio, PricingService
from services.auth_service import hash_password
from services.usuario_prueba_service import PASSWORD_HASH_NO_UTILIZABLE
from schemas.reserva import hoy_argentina
from datetime import datetime, timedelta

logger = logging.getLogger(__name__)
db = SessionLocal()

def run_seed():
    exigir_entorno_no_productivo("seed.py")
    logger.info("--- Iniciando Seeding ---")

    # 1. Limpiar la BD: primero las reservas, que dependen de los usuarios
    db.query(Reserva).delete()
    db.query(User).delete()
    db.commit()
    logger.info("Base de datos limpia.")

    # 2. Crear Admin y Guardia
    # Contraseñas de desarrollo: se guardan hasheadas, nunca en texto plano
    password_base = hash_password("admin123")
    admin = User(email="admin@camping.com", password_hash=password_base, nombre="Admin", dni="111", rol=RoleEnum.ADMIN)
    guardia = User(email="guardia@camping.com", password_hash=password_base, nombre="Guardia", dni="222", rol=RoleEnum.SEGURIDAD)
    db.add_all([admin, guardia])
    db.commit()
    logger.info("Usuarios base creados.")

    # 3. Crear 5 usuarios (2 socios, 3 visitantes)
    # Solo los socios inician sesión en la web de reservas. Los visitantes existen
    # para tener reservas a su nombre, pero no tienen una contraseña utilizable
    usuarios = []
    password_usuarios = hash_password("pass1234")
    for i in range(5):
        es_socio = i < 2
        u = User(
            email=f"user{i}@test.com", 
            password_hash=password_usuarios if es_socio else PASSWORD_HASH_NO_UTILIZABLE, 
            nombre=f"Persona {i}", 
            dni=f"333{i}", 
            is_socio=es_socio,
            # Los socios de prueba tienen la cuota al día por un año
            membresia_vence=hoy_argentina() + timedelta(days=365) if es_socio else None,
        )
        usuarios.append(u)
    db.add_all(usuarios)
    db.commit()

    # 4. Crear reservas (10 pasadas, 5 futuras)
    # Las reservas necesitan que el camping exista en configuracion_camping
    camping = obtener_o_crear_camping(db)
    reservas = []
    for i in range(15):
        fecha = datetime.utcnow() - timedelta(days=10-i) if i < 10 else datetime.utcnow() + timedelta(days=i)
        usuario = usuarios[i % 5]
        condicion = CondicionPersonaEnum.socio if usuario.is_socio else CondicionPersonaEnum.visitante
        r = Reserva(
            user_id=usuario.id, 
            camping_id=camping.camping_id,
            fecha_ingreso=fecha.date(), 
            fecha_egreso=fecha.date(), 
            cantidad_personas=2,
            monto_total=float(PricingService.cotizar(db, [PersonaPrecio(30, condicion)] * 2).total),
            titular=usuario.nombre,
            email=usuario.email,
            telefono="2604000000",
            estado_reserva=EstadoReservaEnum.CONFIRMADA,
            estado_pago=EstadoPagoEnum.PAGADO
        )
        reservas.append(r)
    
    db.add_all(reservas)
    db.commit()
    logger.info("Seeding finalizado con éxito.")

if __name__ == "__main__":
    configurar_logging(formato="script")
    run_seed()