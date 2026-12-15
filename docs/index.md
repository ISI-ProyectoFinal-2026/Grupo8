# Qamp - Documentación

Esta documentación está estructurada bajo el modelo *Docs as Code* para acompañar el desarrollo híbrido (B2B2C) de nuestro proyecto, constituído por tres módulos principales: una plataforma de reservas, una aplicación PWA orientada al control de accesos y un dashboard administrativo.

## Índice de Contenidos

### 1. [Guía de Usuario](./user_guide.md)
Manual operativo del software. Cubre:
- El ciclo de vida de una reserva y la emisión del código QR.
- Cómo los guardias deben operar la aplicación móvil (PWA) sin conexión a internet: barra de navegación, registro manual (con y sin reserva, forma de pago, descuentos por edad y por socio) con padrón de socios guardado en el celular, historial del dispositivo y estado de sincronización.
- Navegación del cliente en el buscador (con la elección del tipo de reserva), pasarela de pagos (con el plazo de 10 minutos para pagar) y autogestión de perfil. Disponibilidad exacta por día en la búsqueda, reserva sin cuenta, precio por noche en la carpa, descuento de socio en la cabaña con el DNI del titular y formulario de Contacto con el camping.
- Cancelación desde Mis reservas y "Botón de arrepentimiento" sin cuenta.
- Uso del panel de administración: alertas (con la decisión de a quién se admite), historial de incidentes, monitor de ocupación, personas esperadas, gestión de reservas, historial de ingresos con el detalle de cada uno, egresos, resumen de cobros, configuración del camping y tipos de reserva. Descuentos configurables (socios y por rango de edad).

### 2. [Documentación Técnica](./technical_documentation.md)
Arquitectura y decisiones de diseño interno:
- **Backend:** FastAPI, PostgreSQL, SQLAlchemy y migraciones con Alembic.
- **Frontend:** React, Vite y arquitecturas de interfaz con Shadcn UI; un inicio de sesión por app, rutas por rol, estructura del panel de administración y estilo común de las tres apps.
- **Seguridad Offline:** Criptografía asimétrica (ES256), IndexedDB, Dexie.js y el motor de validación local mediante la *Web Crypto API*; cola de envío separada del historial del dispositivo y su migración sin pérdida de datos.
- **Comunicaciones:** Orquestación asíncrona para la generación de correos electrónicos y códigos QR en memoria RAM (Resend + Jinja2).
- **Sesiones y permisos:** inicio de sesión con DNI o correo, roles, protección de rutas, sesión del guardia sin conexión y alta de socios.
- **Configuración y tipos de reserva:** cupo, buffer offline y máximo por reserva editables desde el panel; tipos que se cobran por persona o por unidad (cabaña), con control de unidades por noche. Cotización única en el backend (`PricingService`), con descuentos configurables desde el panel.
- **Socios y clonación:** baja lógica y regla única de vigencia; detección de QR clonados y resolución de alertas.
- **Ocupación e incidentes (Issue 30):** la PWA no muestra la ocupación sin conexión y toma la real al sincronizar; cada incidente de QR duplicado lista sus escaneos con hora y dispositivo, se resuelve admitiendo a ambos, a uno o a ninguno, y queda en un historial con filtros; el historial de ingresos muestra el detalle de cada fila.
- **Pagos:** registro de cada pago de Mercado Pago, firma de los avisos, control del importe y plazo de pago de 10 minutos con reembolso de los pagos tardíos.
- **Registro manual de la PWA (Issue 29):** con y sin reserva, monto calculado en el dispositivo, forma de pago, descuentos por tramo de edad y por socio, padrón de socios guardado para verificar sin conexión y revisión de los socios al sincronizar.
- **Cancelaciones:** reglas del camping, plazo de arrepentimiento (Ley 24.240 y Disposición 954/2025) y enlaces firmados por correo para cancelar sin cuenta.
- **Cupo y contacto (Issue 31):** consulta pública de disponibilidad por día con la misma regla que valida la reserva, y formulario de Contacto con límite de envíos y aviso desde las pantallas del botón de arrepentimiento y del QR.
- Complementos: [Bootstrap de la PWA y lista negra](./pwa-bootstrap-y-blacklist.md) y [Manejo de zonas horarias](./zonas-horarias.md).

### 3. [Guía de Pruebas (Testing)](./testing_guide.md)
Instrucciones para mantener la calidad del software:
- Ejecución de suites con `pytest` (Backend) y `vitest` (Frontend).
- Pruebas del motor criptográfico y manipulación de JWT.
- Entornos de simulación de caídas de red y configuración de `ngrok` para testing de hardware (cámara) en móviles.
- Pruebas de punta a punta con Playwright en un solo comando (`npm run test:e2e`).
- Pruebas de las Issues 14, 17, 25 y 31 (reservas con personas y descuentos, pagos, botón de arrepentimiento, precios, cupo y contacto).

### 4. [Referencia de la API](./api_reference.md)
Definición estricta de contratos de datos y endpoints:
- Modelos principales (Usuarios, Reservas, Configuraciones).
- Motor de reglas, cálculo dinámico de tarifas y validaciones de cupos.
- Endpoints de sincronización transaccional (`/bootstrap`, `/bulk-sync`) y webhooks financieros (Mercado Pago).
- Endpoints de la PWA del guardia: `GET /api/v1/descuentos` y `GET /socios/padron`, y los campos del ingreso manual de `/bulk-sync` (forma de pago, DNI de socios).
- Endpoints del panel: ocupación, personas esperadas, gestión de reservas, egresos, resumen de cobros, historial de ingresos, configuración del camping, tipos de reserva y descuentos.
- Inicio de sesión (`/auth/login`, `/auth/me`), token de sesión y permisos por rol.
- Socios y membresías (padrón, renovación y baja) y alertas de clonación (listado con escaneos, decisión del administrador e historial de incidentes).
- Cancelación de reservas y botón de arrepentimiento.
- Cotización pública (`POST /reservas/cotizar`), disponibilidad por día (`GET /disponibilidad`) y contacto (`POST /contacto`); modelos de pagos, personas de la reserva y descuentos.

### 5. [Guía de Despliegue (Deployment)](./deployment.md)
Cómo llevar la plataforma a entornos de producción:
- Integración y despliegue continuo (CI/CD) automatizado en GitHub Actions.
- Infraestructura Frontend hospedada en Vercel.
- Infraestructura Backend hospedada en Render y base de datos PostgreSQL en Neon.
- Configuración de Mercado Pago (credenciales de prueba, webhook y retorno automático) y de Resend, y variables del formulario de Contacto (`CONTACTO_*`).
- Checklist y problemas encontrados en la prueba del pago con el sandbox en el entorno publicado.
- Gestión estricta de secretos y variables de entorno (`.env`).

### 6. [Diseño UX/UI](./ux-ui/)
Diseño de la experiencia de usuario del MVP y [estilo común](./ux-ui/estilo.md) vigente (colores, tipografía y contraste).
- Definición de un sistema de diseño consistente y los wireframes para los tres módulos principales.