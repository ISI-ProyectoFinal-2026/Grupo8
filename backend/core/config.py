import ipaddress
import sys
from urllib.parse import urlparse

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ENTORNOS_VALIDOS = ("development", "production", "test")

# Con ENVIRONMENT=production las claves de firma tienen que tener al menos este largo
LARGO_MINIMO_CLAVE = 32

# Claves de ejemplo de backend/.env.example. Son públicas (están en el repositorio), así que en
# producción no sirven como secreto aunque tengan el largo suficiente. No son claves reales.
# Si se cambian en .env.example hay que cambiarlas acá: un test lo verifica
CLAVES_DE_EJEMPLO = frozenset(
    {
        "clave_super_secreta_de_desarrollo_qamp_2026!",
        "clave_de_desarrollo_arrepentimiento_qamp_2026",
    }
)


def _es_direccion_local(url: str) -> bool:
    """True si la dirección apunta a esta misma máquina (localhost, 127.x.x.x, ::1, 0.0.0.0)."""
    valor = url.strip()
    if "//" not in valor:
        # Sin esquema ("localhost:8000"), urlparse tomaría "localhost" como esquema y no como host
        valor = "//" + valor
    try:
        host = (urlparse(valor).hostname or "").lower().rstrip(".")
    except ValueError:
        return False
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_loopback or ip.is_unspecified


def parsear_cors_origins(valor: str) -> list[str]:
    """Convierte CORS_ORIGINS (orígenes separados por coma) en una lista limpia.

    Saca los espacios y la barra final de cada origen (el navegador manda el Origin sin barra, así que
    "https://qamp.app/" nunca coincidiría) y descarta los vacíos. Un "*" se rechaza: con credenciales
    habilitadas dejaría que cualquier sitio le pegue a la API.
    """
    origenes = [o.strip().rstrip("/") for o in valor.split(",")]
    origenes = [o for o in origenes if o]
    if "*" in origenes:
        raise ValueError("CORS_ORIGINS no admite '*': listá los orígenes permitidos uno por uno.")
    return origenes


class Settings(BaseSettings):
    PROJECT_NAME: str = "API Sistema de Accesos - Grupo 8"
    DATABASE_URL: str

    # "development" (default) | "production" | "test". En producción se deshabilitan los endpoints
    # auxiliares de desarrollo (ej: GET /usuarios/prueba), los scripts de seed y reseteo se niegan a
    # correr y el backend no arranca con una configuración insegura (ver validar_produccion)
    ENVIRONMENT: str = "development"
    # Nivel mínimo de los registros: DEBUG, INFO, WARNING, ERROR o CRITICAL
    LOG_LEVEL: str = "INFO"

    # --- CORS (Issue 35.4) ---
    # Orígenes del frontend que pueden llamar a la API, separados por coma (ej: https://qamp.vercel.app,http://localhost:5173).
    # Vacío = ningún origen: el navegador bloquea las llamadas desde otras webs. No admite "*"
    CORS_ORIGINS: str = ""
    
    # --- Autenticación Web (Login) ---
    AUTH_SECRET_KEY: str
    # Duración de la sesión: socios y admin en minutos; el guardia en horas (trabaja offline)
    AUTH_TOKEN_EXPIRE_MINUTES: int = 60
    GUARD_TOKEN_EXPIRE_HOURS: int = 168

    # --- Límite de intentos (Issue 35.1) ---
    # Se aplica al login, a GET /socios/validar/{dni} y a POST /arrepentimiento/solicitud. Al superarlo la API
    # responde 429. Solo para las pruebas E2E se puede poner en false; en producción se ignora (siempre activo)
    LIMITES_INTENTOS_ACTIVOS: bool = True
    # Login: intentos fallidos por IP y por DNI o email dentro de la ventana (segundos). Uno correcto borra los del DNI o email
    LOGIN_MAX_FALLOS_POR_IP: int = 20
    LOGIN_MAX_FALLOS_POR_IDENTIFICADOR: int = 5
    LOGIN_VENTANA_SEGUNDOS: int = 900
    # Validación pública de DNI de socios: consultas por IP dentro de la ventana
    VALIDAR_SOCIO_MAX_POR_IP: int = 60
    VALIDAR_SOCIO_VENTANA_SEGUNDOS: int = 600
    # Solicitud de enlaces de arrepentimiento: por IP y por email (cada pedido manda un correo)
    ARREPENTIMIENTO_MAX_POR_IP: int = 5
    ARREPENTIMIENTO_VENTANA_IP_SEGUNDOS: int = 600
    ARREPENTIMIENTO_MAX_POR_EMAIL: int = 3
    ARREPENTIMIENTO_VENTANA_EMAIL_SEGUNDOS: int = 3600

    # --- Criptografía QRs Offline ---
    JWT_PRIVATE_KEY: str
    VITE_PUBLIC_KEY: str
    
    # --- Reglas de Negocio del Camping ---
    # Id del camping al que se asocian las reservas (tiene que existir en configuracion_camping)
    CAMPING_ID: str = "CAMP-MENDOZA-01"
    # Cupo, buffer y máximo por reserva se editan desde el panel y se guardan en configuracion_camping.
    # Estos valores solo se usan para crear esa fila la primera vez (migración, seeds y tests).
    CAMPING_TOTAL_CAPACITY: int = 50
    # Porcentaje del cupo que no se vende online y queda para los ingresos en la puerta.
    # El documento del proyecto pide vender hasta el 80 % por la web
    CAMPING_PORCENTAJE_BUFFER_OFFLINE: int = 20
    MAX_PERSONAS_POR_RESERVA: int = 10
    MAX_NOCHES_POR_RESERVA: int = 10
    # Plazo para pagar una reserva PENDIENTE: al vencer libera el cupo, se cancela y el link de pago deja de funcionar
    RESERVA_PENDIENTE_TTL_MINUTES: int = 10
    # Reglas de cancelación: valores iniciales, después se editan desde el panel (Configuración).
    # Se puede cancelar hasta N días antes del ingreso (0 = hasta el mismo día) y se devuelve ese porcentaje
    CAMPING_DIAS_CANCELACION: int = 1
    CAMPING_PORCENTAJE_DEVOLUCION: int = 100
    # Derecho de arrepentimiento (art. 34 Ley 24.240): días corridos desde que se hizo la reserva en los que
    # se puede cancelar con devolución total, hasta el día anterior al ingreso, sin importar las reglas del camping
    ARREPENTIMIENTO_DIAS: int = 10
    # Firma de los enlaces del botón de arrepentimiento (uno por reserva, llegan por correo) y su vencimiento
    ARREPENTIMIENTO_SECRET_KEY: str
    ARREPENTIMIENTO_TOKEN_MINUTOS: int = 60

    # --- Tarifas ---
    PRECIO_BASE_POR_PERSONA: float = 5000.0
    PORCENTAJE_DESCUENTO_SOCIO: float = 0.20

    # --- Integraciones Cloud ---
    MERCADOPAGO_ACCESS_TOKEN: str 
    MERCADOPAGO_PUBLIC_KEY: str
    # Clave secreta de los webhooks (Tus integraciones > Webhooks). Sin ella se rechazan todos los avisos.
    MERCADOPAGO_WEBHOOK_SECRET: str = ""
    # Web a la que Mercado Pago devuelve al cliente después de pagar (back_urls)
    FRONTEND_URL: str = "http://localhost:5173"
    # Dirección pública del backend, donde Mercado Pago envía los avisos de pago.
    # Con localhost no se envía notification_url: Mercado Pago no acepta direcciones locales.
    BACKEND_PUBLIC_URL: str = "http://localhost:8000"
    # Solo para las pruebas E2E: dirección del Mercado Pago falso que levanta Playwright.
    # Vacía (lo normal) usa la API real. En producción se ignora siempre
    MERCADOPAGO_API_URL: str = ""
    RESEND_API_KEY: str

    # --- Formulario de Contacto (Issue 31.5) ---
    # Correo del camping que recibe los mensajes. Siempre sale de acá, nunca de lo que manda el frontend.
    # Vacío = el formulario responde 503 y no envía nada
    CONTACTO_EMAIL_DESTINO: str = ""
    # Remitente de esos correos. onboarding@resend.dev solo entrega a la cuenta dueña de Resend:
    # en producción tiene que ser una dirección de un dominio verificado en Resend
    CONTACTO_EMAIL_REMITENTE: str = "Qamp Contacto <onboarding@resend.dev>"
    # True detrás de un proxy (Render): la IP del visitante se toma del último valor de X-Forwarded-For.
    # En local, False: se usa la IP de la conexión. También la usan los límites de intentos (35.1):
    # sin esto, detrás de un proxy todos los visitantes compartirían el mismo límite
    CONTACTO_IP_DESDE_PROXY: bool = False

    # hide_input_in_errors: si la validación falla, el error no imprime los valores recibidos
    # (en los registros de Render quedarían las claves y los tokens)
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    @field_validator("ENVIRONMENT", mode="before")
    @classmethod
    def validar_entorno(cls, valor):
        # Se normaliza ("Production " -> "production"), igual que ya hacía el resto del código con .lower()
        if isinstance(valor, str):
            valor = valor.strip().lower()
        if valor not in ENTORNOS_VALIDOS:
            raise ValueError(f"ENVIRONMENT tiene que ser uno de: {', '.join(ENTORNOS_VALIDOS)}.")
        return valor

    @model_validator(mode="after")
    def validar_produccion(self):
        """Con ENVIRONMENT=production el backend no arranca si la configuración es insegura.
        Informa todos los problemas juntos y nombra la variable, nunca su valor."""
        if self.ENVIRONMENT != "production":
            return self

        problemas: list[str] = []
        claves = {
            "AUTH_SECRET_KEY": self.AUTH_SECRET_KEY.strip(),
            "ARREPENTIMIENTO_SECRET_KEY": self.ARREPENTIMIENTO_SECRET_KEY.strip(),
        }
        for nombre, clave in claves.items():
            if len(clave) < LARGO_MINIMO_CLAVE:
                problemas.append(f"{nombre} tiene menos de {LARGO_MINIMO_CLAVE} caracteres.")
            if clave in CLAVES_DE_EJEMPLO:
                problemas.append(f"{nombre} es igual a la clave de ejemplo de .env.example.")
        if claves["AUTH_SECRET_KEY"] == claves["ARREPENTIMIENTO_SECRET_KEY"]:
            problemas.append("AUTH_SECRET_KEY y ARREPENTIMIENTO_SECRET_KEY no pueden ser iguales.")

        if not self.MERCADOPAGO_WEBHOOK_SECRET.strip():
            problemas.append("MERCADOPAGO_WEBHOOK_SECRET está vacía: sin ella se rechazan todos los avisos de pago.")

        if not parsear_cors_origins(self.CORS_ORIGINS):
            problemas.append("CORS_ORIGINS está vacía: ninguna web podría usar la API desde el navegador.")

        for nombre in ("FRONTEND_URL", "BACKEND_PUBLIC_URL"):
            if _es_direccion_local(getattr(self, nombre)):
                problemas.append(f"{nombre} apunta a localhost: tiene que ser la dirección publicada.")

        if problemas:
            detalle = "\n".join(f"  - {problema}" for problema in problemas)
            raise ValueError(
                "Configuración insegura con ENVIRONMENT=production, el backend no arranca. "
                f"Corregí estas variables de entorno:\n{detalle}"
            )
        return self

settings = Settings()


def exigir_entorno_no_productivo(nombre_script: str) -> None:
    """Corta el script si ENVIRONMENT=production. Se llama antes de abrir cualquier conexión a la base."""
    if settings.ENVIRONMENT.lower() == "production":
        sys.exit(
            f"ERROR: {nombre_script} no se puede ejecutar con ENVIRONMENT=production "
            "(puede modificar o borrar datos). No se tocó la base de datos."
        )