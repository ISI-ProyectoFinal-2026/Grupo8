# Guía de Usuario - Qamp

Esta guía explica cómo utilizar la plataforma Qamp desde tres perspectivas: el cliente (visitante/socio) que realiza la reserva, el personal de seguridad (guardia) que gestiona el control de accesos en la entrada del predio y el administrador que sigue la operación desde el panel.

## 1. Portal Web (Clientes y Socios)

### 1.1. Búsqueda de reserva

El usuario puede ingresar a la plataforma y utilizar el buscador para armar su reserva.
Para iniciar, se ingresan la fecha deseada, la cantidad de personas y el tipo de reserva. Los tipos y sus precios los define el administrador: cada uno indica si se cobra por persona (por ejemplo, Carpa) o por noche (por ejemplo, Cabaña), y cuántas personas admite como máximo.
También se indica la cantidad de noches. En los tipos por persona se puede poner 0 para pasar el día; los tipos que se cobran por noche piden al menos una.
Debajo del formulario, la lista de disponibilidad muestra los lugares libres del día elegido y de los 6 días siguientes. Un día que ya no tiene lugar dice "Completo" y no se puede elegir; al tocar un día de la lista, queda como fecha de ingreso. Cuando se indican las noches, un mensaje dice cuántos lugares quedan para toda la estadía (por ejemplo, "Para tu estadía del … al … quedan N lugares") y avisa si las personas indicadas son más de las que quedan. Si la consulta falla, la web lo avisa ("No pudimos consultar la disponibilidad. Podés continuar: el cupo se confirma al reservar.") y ofrece "Reintentar".
La pantalla siguiente muestra un resumen con el tipo, el precio y, en la cabaña, el total estimado (precio × noches). El cupo se vuelve a controlar al reservar: si en ese momento ya no hay lugar, el sistema lo avisa.

### 1.2. Proceso de Reserva y Pago

Una vez confirmada la disponibilidad, el cliente avanza al formulario de reservas.
El sistema genera dinámicamente los campos para ingresar los datos (nombre, edad y condición) de cada persona según la cantidad de visitantes declarada.
Si el tipo elegido se cobra por noche (por ejemplo, una cabaña), solo se piden el nombre del titular, la cantidad de personas y, si se quiere, el DNI del titular. El total es el precio de la unidad multiplicado por las noches. Si el titular es socio con la cuota al día, se le aplica el descuento de socio sobre ese total: con la sesión iniciada el DNI ya aparece cargado, y sin sesión se puede escribir y el sistema lo verifica. Si el DNI no corresponde a un socio, o su membresía está vencida, la web lo avisa y no se puede seguir con ese DNI (se puede borrar para reservar sin descuento). Si no quedan unidades libres en alguna de las noches elegidas, la reserva no se puede hacer.
Si el tipo se cobra por persona (por ejemplo, una carpa), cada persona paga el precio del tipo por cada noche de la estadía: el total es precio × personas × noches. Si se viene por el día (0 noches) se cobra una sola jornada. Los descuentos de cada persona se calculan sobre lo que le corresponde por todas las noches, y a cada persona se le aplica un solo descuento, el mayor que le corresponda.
Si un visitante se identifica como "Socio", el campo de "DNI" se vuelve obligatorio y el sistema verifica que corresponda a un socio con la cuota al día; si no es así, no se puede continuar con la reserva.
Si quien reserva es un socio con la sesión iniciada, sus datos ya aparecen cargados.
El correo electrónico se escribe dos veces para evitar errores, ya que es la dirección a la que llega el código QR.
El panel lateral muestra el subtotal, los descuentos (por ejemplo, el de socios o por edad) y el total, calculados por el sistema cada vez que cambian los datos de las personas.
El pago se procesa de forma segura a través de la integración con Mercado Pago.
Después de tocar "Pagar", la reserva queda guardada y hay 10 minutos para pagarla: la pantalla muestra la cuenta regresiva y el botón "Ir a pagar". Si el tiempo se termina, la reserva vence, los lugares quedan libres y se puede empezar de nuevo. El pago en efectivo (Pago Fácil, Rapipago) no está disponible, porque se acredita días después.
Si Mercado Pago rechaza el pago, "Intentar nuevamente" vuelve a la pantalla de pago con el tiempo que queda.
Finalizado el proceso, el usuario será redirigido a una vista específica (éxito, rechazo o pendiente) para conocer el resultado visual de su transacción. Si el pago se aprueba, Mercado Pago vuelve solo a la web, en hasta 40 segundos; también se puede tocar "Volver al sitio".

### 1.3. Autogestión y Panel de Usuario

Los clientes pueden iniciar sesión en el portal utilizando su DNI o correo electrónico; al ingresar van directamente a "Mis Reservas". Este inicio de sesión es solo para clientes y socios: los guardias y los administradores tienen el suyo, en su propia app (ver secciones 2.2 y 3). En los tres inicios de sesión (clientes, guardias y administradores) el campo de contraseña tiene un botón con forma de ojo: tocarlo, o usar Enter o Espacio con el teclado, muestra la contraseña para revisar que esté bien escrita; volver a tocarlo la oculta.
La web muestra el nombre, los horarios y los datos de contacto del camping. El pie de página incluye el enlace "Botón de arrepentimiento".
Las secciones "Perfil" y "Mis Reservas" son exclusivas para socios. Se puede reservar sin iniciar sesión, pero esas reservas no aparecen en ningún listado personal.
Dentro del apartado "Perfil", los socios pueden visualizar el estado de su membresía: "Membresía vigente" (con la fecha hasta la que está al día) o "Membresía vencida". Un socio con la cuota vencida igualmente puede iniciar sesión, para ver su estado.
En la sección "Mis Reservas", el sistema ofrece un historial clasificado en pestañas para reservas "Próximas", "Finalizadas" y "Canceladas".
En las reservas "Próximas", el botón "Descargar QR" baja el mismo código QR de acceso que llegó por correo, por si el cliente no encuentra el mensaje. También se puede descargar apenas se paga, desde la pantalla "¡Reserva Realizada!", con o sin cuenta. Esa pantalla consulta el estado real del pago: muestra "¡Reserva Realizada!" solo cuando la reserva quedó confirmada; mientras Mercado Pago lo confirma, muestra "Estamos confirmando tu pago" y vuelve a consultar sola. El botón "Cancelar" muestra hasta cuándo se puede cancelar y cuánto se devuelve, y pide confirmación ("¿Está seguro que desea cancelar?").
Adicionalmente, existe una pestaña de "Pendientes" con un botón de "Verificar Pago", el cual permite auditar manualmente transacciones que hayan quedado demoradas por intermitencias de red. Si el pago se confirma así, el código QR llega por correo igual que con la confirmación automática.

### 1.3.1. Botón de Arrepentimiento (cancelar sin cuenta)

Cualquier persona puede cancelar una reserva sin iniciar sesión:

1. En el pie de cualquier pantalla de la web, tocar "Botón de arrepentimiento".
2. Escribir el email con el que se hizo la reserva y tocar "Enviar enlace". La pantalla siempre responde "Si hay reservas con ese email, te enviamos un correo con un enlace para cada una."
3. En el correo hay un enlace por cada reserva pagada y próxima. Abrir el de la reserva a cancelar (por defecto vence a la hora; si vence, se pide otro).
4. La pantalla muestra hasta cuándo se puede cancelar y cuánto se devuelve. Tocar "Confirmar cancelación".
5. Se muestra el resultado y un código de gestión, que también llega por correo. Las demás reservas no cambian.

Dentro de los 10 días corridos desde que se hizo la reserva, y hasta el día anterior al ingreso, se devuelve el total. Fuera de ese plazo rigen las condiciones de cancelación del camping. La misma regla vale para los socios que cancelan desde "Mis Reservas". El correo con el QR también trae el enlace al botón de arrepentimiento.

### 1.3.2. Contacto con el camping

Si hay una consulta o algo no funciona (por ejemplo, no llegó el correo con el QR o con los enlaces de arrepentimiento), la sección "Contacto" tiene un formulario con nombre, correo y mensaje. El mensaje debe tener entre 10 y 2000 caracteres. Al enviarlo, la pantalla confirma "¡Mensaje enviado! Te vamos a responder por correo lo antes posible." y ofrece "Enviar otro mensaje". El camping responde al correo que se indicó.

* **Si falla el envío:** el texto escrito se conserva y se muestra el motivo, para poder reintentar sin volver a escribirlo. Hay un límite de envíos por persona: si se supera, la web pide esperar unos minutos.
* **Acceso rápido:** las pantallas del botón de arrepentimiento y del QR después del pago incluyen el aviso "¿No te llegó el mail? Contactanos", que lleva directo a este formulario.
* **Otros datos de contacto:** la sección y el pie de página muestran el correo, la dirección y, si el camping lo tiene cargado, el teléfono (un enlace que llama desde el celular).

## 1.4. Recepción de la Credencial de Acceso

Cuando Mercado Pago aprueba el cobro, el sistema automáticamente marca la reserva como pagada y emite una credencial digital única.
El cliente recibe un correo electrónico de confirmación que incluye los detalles de su compra (nombre, fecha, monto) y el código QR visible directamente en el cuerpo del mensaje.
Este código QR es el que el visitante deberá mostrar desde su celular al llegar al camping.

## 2. Aplicación Móvil (PWA) para Guardias

La PWA de control de accesos está diseñada para funcionar de manera ininterrumpida (*offline-first*), garantizando que las filas avancen incluso si el camping pierde la conexión a internet.

### 2.1. Instalación de la Aplicación

Al ingresar a la URL del sistema desde el navegador del dispositivo, el guardia puede instalar la aplicación tocando el ícono de monitor en la barra de direcciones, o desde el menú del navegador seleccionando "Instalar Sistema de Acceso".
Si la aplicación no refleja los últimos cambios visuales (debido al guardado en caché de los *Service Workers*), se recomienda recargar forzando la limpieza con `Ctrl + F5` o desregistrando el *Service Worker* desde el inspector del navegador.

### 2.2. Preparación del Turno (Modo Online)

Antes de comenzar a operar en la barrera de entrada, el guardia debe iniciar sesión en `/acceso/login` con su usuario estando conectado a internet; al hacerlo, el sistema lo lleva directamente al escáner. Ese inicio de sesión es solo para guardias: con un usuario de otro rol se muestra "Acceso denegado".
La sesión del guardia dura 7 días. Si vence mientras no hay conexión, puede seguir escaneando y registrando ingresos sin problema; al volver la red, el sistema le pedirá iniciar sesión nuevamente y los ingresos pendientes se envían después, sin perderse ninguno.
La sesión queda guardada en el celular: si se cierra la app o se recarga la página, el guardia vuelve a entrar sin escribir su usuario, también sin Internet. Si la sesión venció y no hay conexión, aparece el aviso "Tu sesión venció. Podés seguir escaneando: los ingresos quedan guardados en este dispositivo."; con conexión, la app pide iniciar sesión de nuevo.
En esta carga inicial, la aplicación descargará en la base de datos local del dispositivo la configuración de capacidad máxima, la clave criptográfica para leer los QR y una lista negra con las reservas que fueron canceladas.

Para moverse dentro de la app:

* **Barra inferior:** Historial, Registro manual, Escáner, Sincronización y Cerrar sesión. La opción de la pantalla actual queda resaltada.
* **Barra superior:** el título de la pantalla, el indicador "Online" u "Offline" y cuántos ingresos faltan sincronizar ("Todo sincronizado" cuando no queda ninguno).

Todas las pantallas funcionan sin conexión, también si se recarga la app.

**Cerrar sesión.** Al tocar "Cerrar sesión" aparece una pregunta de confirmación, con "Cancelar" ya seleccionado para que un toque de más no cierre la sesión. Si quedan ingresos sin enviar, el aviso dice cuántos son: no se pierden, quedan guardados en el celular y se envían cuando se vuelve a iniciar sesión con Internet. **Sin conexión no se puede cerrar la sesión**: un cartel amarillo lo explica, porque para volver a entrar hace falta Internet y el guardia quedaría afuera. Hay que esperar a recuperar la señal.

### 2.3. Escaneo y Validación (Modo Offline)

Cuando llega un visitante, debe mostrar el código QR en su pantalla.
El guardia utiliza el escáner de la PWA, el cual se pausa instantáneamente al detectar un código para evitar lecturas repetidas por accidente.
Sin necesidad de consultar al servidor, la aplicación realiza cálculos matemáticos para asegurar que la firma sea auténtica, que la fecha sea la correcta y que el QR no figure en la lista negra ni haya sido escaneado previamente.
Si el código es válido, se aprueba el acceso mostrando una pantalla verde; de lo contrario, se deniega el ingreso.
Un QR solo vale durante la estadía de la reserva, desde el día de ingreso hasta el día de egreso, ambos incluidos, según el día de Buenos Aires. Si el visitante llega antes o después, aparece "Este QR no es válido para hoy" y no se registra el ingreso.

### 2.4. Ingresos Manuales y Control de Aforo

La PWA incluye un tablero con la ocupación del camping y los lugares disponibles.
Desde "Registro manual", en la barra inferior, el guardia registra ingresos espontáneos (personas sin reserva previa) o gestiona contingencias. Al guardar se muestra "Ingreso registrado" con el ID local del ingreso; "Aceptar" vuelve al escáner. Todo funciona sin conexión: el ingreso queda en el celular y se envía cuando vuelve la señal.

**Manual con reserva.** Se elige "Manual con Reserva", se completan el DNI y el nombre del visitante y se pega el código de la reserva (el texto del QR). El código se verifica en el celular, sin Internet. Si es de otro día, está vencido, fue modificado o la reserva está cancelada, se avisa y no se guarda; si la reserva ya ingresó, se muestra "Esta reserva ya ingresó". La cantidad de personas la define la reserva.

**Espontáneo (sin reserva).** Se completan el nombre y los acompañantes y se elige el tipo de reserva y las noches (0 = pasa el día). El monto se calcula solo con los precios guardados en el celular y el guardia lo puede corregir a mano. Si el celular todavía no descargó los tipos de reserva, se avisa y el monto se ingresa a mano. Un tipo por persona cobra precio × personas × noches (pasar el día cuenta como una jornada); una cabaña o casa cobra precio × noches, sin importar cuántas personas sean.

**Monto.** Mientras se escribe, el monto se muestra con puntos de miles (al escribir `100000` se ve `100.000`) y la coma como separador decimal (`12500,75` se ve `12.500,75`), hasta 2 decimales. Se puede corregir un dígito en cualquier lugar sin que el cursor salte al final. El sistema guarda y envía el número sin puntos (`100000.5`).

**Forma de pago.** Se elige "Efectivo" (por defecto) o "Transferencia". El resumen de cobros del panel las muestra por separado.

**Descuentos.** El celular guarda los descuentos activos del panel y los aplica al monto:
* **Por edad:** se indica cuántas personas entran en cada tramo (por ejemplo "Menores de 12"), sin cargar la edad de cada una. Cada tramo no puede tener más personas que las que hay.
* **Por socio:** se marca "El titular es socio" y debajo aparece el campo DNI, que solo acepta números y es obligatorio al marcarlo. Los acompañantes socios se suman con "Agregar socio acompañante": cada uno tiene su fila de DNI y se puede quitar. Quien no es socio no se carga; con muchos acompañantes y ningún socio no aparece ninguna casilla extra. En una cabaña o casa solo se pregunta por el titular y el descuento va sobre el total.
* **No se suman:** cada persona recibe un solo descuento, el más alto. Si un socio es menor y su tramo descuenta más, se lo cuenta en el tramo y no como socio.

**Verificación del socio.** El DNI se compara con una copia del padrón de socios guardada en el celular, que se descarga al abrir la app y cada vez que vuelve la conexión. Puede decir:
* **Socio vigente:** se aplica el descuento.
* **Socio con la cuota vencida:** con la fecha de vencimiento, o sin fecha si nunca se cargó; no se aplica el descuento.
* **No figura en el padrón guardado:** no se aplica el descuento.
* **El celular todavía no descargó el padrón:** no se puede verificar.

En los tres últimos casos el guardia puede marcar "Aplicar el descuento de todas formas". Sin conexión, o con un padrón de más de un día, se avisa que la copia puede estar desactualizada: si el visitante dice ser socio y no figura, se revisa en el listado de socios del panel. Dos personas no pueden cargar el mismo DNI.
El sistema evalúa la capacidad máxima localmente y, si el camping se llena, desactiva automáticamente el botón de escaneo para evitar la sobreventa de lugares.

**Ocupación en el escáner.** El número que se ve en el escáner es la ocupación real del camping, la que tomó el celular en su última sincronización más los ingresos que el guardia fue registrando desde entonces. Sin conexión, esa cuenta puede estar desactualizada (no incluye lo que registraron los otros guardias ni los egresos del panel), así que el escáner **no muestra ningún número**: dice "Sin conexión" y aclara que se puede seguir registrando ingresos. El botón de escaneo sigue funcionando, y el cupo se sigue controlando con la última cuenta guardada. Al volver Internet, la ocupación vuelve a mostrarse sola.

### 2.5. Sincronización Automática

Cada ingreso validado sin internet se guarda de manera segura en el almacenamiento interno del dispositivo móvil.
Tan pronto como el teléfono recupere la señal de internet, la aplicación enviará automáticamente todos los registros pendientes al servidor en un solo paquete de datos.
El guardia puede observar este proceso a través de indicadores visuales en la interfaz que cambian de "Sincronizando" a "Datos Actualizados", sin que esto interrumpa su capacidad para seguir escaneando.

* **Historial:** los últimos 50 ingresos de ese celular, del más nuevo al más viejo, con reserva (o "Ingreso manual"), hora, personas y estado: "Pendiente" o "Sincronizado".
* **Sincronización:** conexión, hora de la última sincronización, pendientes y el botón "Sincronizar ahora". Sin conexión el botón no se puede usar, y la pantalla dice por qué. Con conexión se puede usar siempre: envía lo pendiente y, aunque no haya nada para enviar, vuelve a leer la ocupación real ("Listo: la ocupación está actualizada."). La ocupación real también se toma sola al abrir la app, después de cada envío y al volver Internet.
* **Sesión vencida:** si al sincronizar la sesión ya no es válida, la app vuelve al inicio de sesión con el aviso "Iniciá sesión de nuevo para sincronizar". Los ingresos siguen guardados en el celular y se envían después de entrar.

## 3. Panel de Administración

El administrador accede al panel desde `/admin/login`. Ese inicio de sesión es solo para administradores: con un usuario de otro rol se muestra "Acceso denegado". El menú lateral reúne las secciones de gestión: Inicio, Gestión de reservas, Socios, Descuentos, Historial de ingresos, Egresos, Alertas y Tipos de reserva; Configuración queda al final, encima de "Cerrar sesión".

El panel se puede instalar como una app aparte ("Qamp Admin"): con el panel abierto, desde el ícono de instalación de la barra de direcciones o el menú del navegador. Se abre directamente en el panel, separada de la app del guardia.

### 3.1. Monitor de Ocupación

La pantalla de Inicio muestra cuántas personas hay dentro del camping sobre la capacidad máxima y el porcentaje que representan.
La barra cambia de color según el nivel: verde (ocupación normal, menos del 70 %), amarillo (alta, desde el 70 %) y rojo (crítica, desde el 90 %).
El tramo rayado al final de la barra indica el buffer offline: los lugares que no se venden online y quedan para los ingresos en la puerta.
El monitor se actualiza solo cada 30 segundos. Los ingresos que los guardias registran sin conexión se suman recién cuando sincronizan, por lo que el valor puede ir levemente atrasado. Los ingresos que un administrador decidió no admitir al resolver un QR duplicado (ver sección 3.6) no se cuentan.
Si el panel se queda sin Internet, el monitor muestra "Sin conexión" en lugar de un número: ni el último valor ni un 0, porque no serían la ocupación real. Se vuelve a mostrar solo cuando vuelve la conexión.

Arriba del monitor, un aviso indica si hay incidentes de acceso sin resolver (QR clonados), con un acceso directo a "Alertas".

Al lado del monitor se muestran las **personas esperadas**: cuántas reservas pagadas tienen estadía hoy y todavía no llegaron, y cuántas personas suman. Una reserva deja de contarse en cuanto el guardia escanea su QR. Estas personas no se suman a la ocupación hasta que entran.

### 3.2. Registro de Egresos

Desde la sección "Egresos" el administrador registra cuántas personas salen del camping. El egreso se guarda con la fecha y hora del momento en que se carga.
El sistema no permite registrar la salida de más personas de las que hay dentro, y al confirmar el egreso el monitor se actualiza de inmediato.

### 3.3. Resumen de Cobros

Debajo del monitor, en la pantalla de Inicio, se muestra lo cobrado en la última semana: el total en efectivo y el total por transferencia (ingresos manuales registrados por los guardias, según la forma de pago elegida), el total por Mercado Pago (solo pagos aprobados) y el total general, con el detalle día por día.
Se puede elegir otro período con las fechas "Desde" y "Hasta", de hasta 92 días.

### 3.4. Gestión de Reservas

La sección "Gestión de reservas" muestra todas las reservas, las más nuevas primero, de a 20 por página.

* **Buscar:** por nombre del titular, email o número de reserva, sin importar acentos ni mayúsculas.
* **Filtrar:** por estado de pago, estado de la reserva, fechas de ingreso y socio o visitante. Los filtros se pueden combinar.
* **Ver detalle:** abre una ventana con las personas de la reserva, el tipo de reserva, los pagos de Mercado Pago (con la devolución, si la hubo) y si ya ingresó al camping. Si la reserva tuvo descuento, muestra el importe descontado y el porcentaje ("Descuento"); en las reservas de cabaña hechas por un socio, también su "DNI del titular". En "Mis Reservas", el cliente ve "Descuento: -$…" en cada reserva que lo tuvo.

La pantalla es solo de consulta: desde ahí no se modifica ninguna reserva.

### 3.5. Socios

La sección "Socios" muestra el padrón con el estado de cada socio: Vigente, Vencida o De baja.

* **Buscar:** un solo campo, por DNI (con o sin puntos) o por nombre, sin importar acentos ni mayúsculas. La lista se actualiza sola mientras se escribe. El selector de estado filtra vigentes, vencidos o dados de baja.
* **Nuevo socio:** el administrador carga nombre, DNI, correo, contraseña inicial y la fecha hasta la que la cuota está al día. Si el DNI o el correo ya existen, el sistema avisa y no crea nada. El socio entra con su DNI o su correo y esa contraseña. No hay registro desde la web: las altas se hacen solo desde el panel.
* **Editar:** corrige nombre, DNI o email.
* **Renovar:** propone un año más desde el vencimiento actual, o desde hoy si ya venció. No acepta fechas pasadas.
* **Dar de baja:** pide confirmación. El socio no puede iniciar sesión ni validar como socio, pero sus reservas se conservan. Se deshace con "Reactivar".

### 3.6. Alertas de Clonación

Si dos guardias registraron el mismo QR desde celulares distintos, la reserva queda en alerta y aparece en "Alertas" con el titular y cuándo se detectó. El sistema no expulsa a nadie ni decide solo: avisa y espera que el administrador revise.

Cada incidente lista todos los escaneos de ese QR, ordenados por la hora en que se escanearon (no la de sincronización): si fue el que entró o uno rechazado, a qué hora, desde qué celular (por ejemplo "Dispositivo 9f8e7d6c", o "Dispositivo desconocido" en ingresos viejos) y cuántas personas declaraba. Con eso el administrador puede comparar la hora real de cada escaneo con lo que cuenten los guardias.

Después de revisar el caso, el administrador aprieta "Resolver incidente" y elige una de tres opciones (no viene ninguna marcada de antemano):

* **Admitir todos los ingresos:** los dos escaneos eran válidos (por ejemplo, el titular y un acompañante con el mismo QR). Cada intento rechazado pasa a ser un ingreso y suma a la ocupación.
* **Admitir solo uno:** se elige cuál. Solo ese cuenta en la ocupación; los demás quedan registrados sin contar.
* **No admitir a ninguno:** nadie cuenta. El ingreso que había entrado se conserva en el historial, marcado como no admitido.

Puede dejar una nota (hasta 500 caracteres). La ocupación se recalcula enseguida con las personas admitidas. La reserva vuelve al estado que tenía, o queda confirmada si el pago entró mientras estaba en alerta, y queda registrado quién la resolvió, cuándo y qué decidió. Nunca se borra ningún escaneo. Si otro administrador resolvió el incidente antes, el sistema avisa y actualiza el listado.

### 3.7. Historial de Incidentes

La sección "Historial de incidentes" lista todos los incidentes de QR duplicado, los pendientes y los ya resueltos, de a 20 por página y del más nuevo al más viejo. Cada uno muestra la reserva y el titular, el estado, cuándo se detectó, y los escaneos con su hora, su celular, las personas y el resultado (admitido o no admitido). En los resueltos se ve además quién lo resolvió, cuándo, qué decidió y la nota.

* **Filtrar:** por estado (todos, pendientes o resueltos) y por fecha de detección, con "Desde" y "Hasta" (se puede usar uno solo; los días son de Buenos Aires). "Limpiar filtros" vuelve a mostrar todo.
* Los incidentes resueltos antes de que el sistema guardara la fecha de detección no figuran cuando se filtra por fechas, pero sí sin filtros.
* La pantalla es solo de consulta: para resolver un incidente pendiente se va a "Alertas".

### 3.8. Historial de Ingresos

La sección "Historial de ingresos" lista los ingresos al camping de todos los guardias, los más nuevos primero, de a 20 por página: hora de escaneo (de Buenos Aires), reserva o "Manual", titular, personas, tipo de reserva, monto cobrado, socio o visitante, tipo de ingreso (web o manual) y, en los manuales, la forma de pago. Si el guardia aplicó el descuento de socio a un DNI que al sincronizar no resultó ser de un socio vigente, el ingreso muestra "Socio no válido" con el detalle de cada DNI (por ejemplo "DNI 30123456: cuota vencida"); el ingreso se guarda igual, la etiqueta es para revisarlo. Muestra hoy por defecto; con "Desde" y "Hasta" se elige un día o un período de hasta 92 días.

Cada fila tiene un botón "Ver detalle" que abre una ventana con todos los datos del ingreso: hora, titular, DNI, personas, tipo de cliente y de reserva, monto cobrado, forma de pago (en los manuales), el celular donde se registró y si fue admitido. En los ingresos web, "Ver reserva completa" abre el detalle de la reserva.

* **Titular y DNI:** en un ingreso web son los de la reserva; en uno manual, el nombre y el DNI que cargó el guardia. Si no hay dato (ingresos viejos) se ve "Sin nombre".
* **Monto cobrado:** en un ingreso manual es lo que anotó el guardia. En uno web es lo que Mercado Pago cobró por la reserva (pagos aprobados menos lo devuelto), así que si una reserva tiene varios ingresos, todas sus filas muestran el mismo monto. Sin cobro registrado se ve "—".
* **Tipo de reserva:** los ingresos manuales no tienen reserva, por eso muestran "—".
* **No admitido:** un ingreso que el administrador decidió no admitir al resolver un QR duplicado se conserva en el historial con esa marca, y no cuenta en la ocupación.

Los ingresos que un guardia registró sin conexión aparecen recién cuando su celular se sincroniza. Un intento rechazado por QR clonado no figura mientras el incidente está pendiente (se ve en "Alertas"); si el administrador lo admite, pasa a aparecer como un ingreso más.

### 3.9. Configuración del Camping

En "Configuración", el apartado "Cupo y reservas" define tres valores:

* **Cupo máximo del camping:** cuántas personas pueden estar en el predio.
* **Buffer offline:** el porcentaje del cupo que no se vende por la web y queda para los ingresos que el guardia registra en la puerta, aunque no haya internet. El formulario muestra el valor recomendado y un botón para usarlo.
* **Máximo de personas por reserva:** no puede superar el cupo que se vende online.

Debajo se ve, a medida que se escribe, cuántos lugares se venden online y cuántos quedan para la puerta. Bajar el cupo no modifica las reservas ya hechas: solo se deja de vender hasta que se libere lugar.

El apartado "Cancelaciones" define las condiciones para cancelar una reserva pagada:

* **Cancelar hasta (días antes del ingreso):** por defecto, 1. Con 0 se puede cancelar hasta el mismo día del ingreso.
* **Devolución (%):** la parte de lo pagado que se devuelve por Mercado Pago. Por defecto, 100 %.

Debajo se ve cómo lo va a leer el socio, por ejemplo: "Los socios pueden cancelar hasta 1 día antes del ingreso y se les devuelve el 100 % de lo que pagaron." Los dos apartados se guardan juntos con un solo botón "Guardar". Dentro de los 10 días del plazo de arrepentimiento se devuelve siempre el total, aunque acá se configure otra cosa (ver sección 1.3.1).

### 3.9. Tipos de Reserva

La sección "Tipos de reserva" lista todo lo que se puede reservar desde la web, incluidos los tipos desactivados, con su precio, el máximo de personas y las unidades.

* **Nuevo tipo / Editar:** nombre, forma de cobro ("Por persona" o "Por unidad y por noche"), precio, máximo de personas por reserva y, en los tipos por unidad, la cantidad de unidades por noche (vacío significa sin límite). El nombre no se puede repetir.
* **Desactivar / Activar:** un tipo desactivado deja de ofrecerse en la web, pero las reservas que ya lo usan no cambian. Los tipos no se borran.
* Cambiar el precio de un tipo no modifica las reservas ya hechas: cada una conserva el precio que tenía al reservarse.

### 3.10. Descuentos

La sección "Descuentos" (`/admin/descuentos`) define los descuentos que se aplican en las reservas de la web y en el registro manual de la app del guardia. La tabla muestra el descuento, a quién aplica ("Socios" o un rango de edad), el porcentaje y el estado, con las acciones "Editar" y "Activar" o "Desactivar".

* **Nuevo descuento / Editar:** código (solo minúsculas, números y guion bajo, de 2 a 30 caracteres y comenzando con una letra; después de creado no se puede cambiar), nombre, "Aplica a" ("Socios" o "Rango de edad"), porcentaje de descuento (de 0 a 100, hasta dos decimales) y, en los de rango de edad, edad mínima y máxima. El casillero "Activo" define si se ofrece.
* **Desactivar / Activar:** un descuento desactivado deja de aplicarse, pero no se borra. Los descuentos no se eliminan.
* **Qué pasa con lo ya reservado:** cambiar un descuento no modifica las reservas existentes: cada una conserva el porcentaje que tenía al reservarse.
* **Cómo se combinan:** a cada persona se le aplica un solo descuento, el mayor entre el de socio y el de su rango de edad; no se suman.
* **App del guardia:** los descuentos activos también se descargan al celular del guardia durante la preparación del turno, para el registro manual sin conexión.
