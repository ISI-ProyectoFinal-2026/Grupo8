from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    PROJECT_NAME: str = "API Sistema de Accesos - Grupo 8"
    DATABASE_URL: str

    # "development" (default) | "production". En producción se deshabilitan
    # los endpoints auxiliares de desarrollo (ej: GET /usuarios/prueba).
    ENVIRONMENT: str = "development"
    # Nivel mínimo de los registros: DEBUG, INFO, WARNING, ERROR o CRITICAL
    LOG_LEVEL: str = "INFO"
    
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

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

settings = Settings()