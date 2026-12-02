# Market Cevil

Catálogo de productos e-commerce con integración de pedidos por WhatsApp, evolucionando de una app de una sola tienda a una plataforma SaaS multi-tenant vendida a distintos comercios.

## Language

**Store**:
Un negocio cliente de la plataforma, con su propio catálogo, pedidos y configuración. Es el "tenant" del sistema — cada Store es dueña de sus propios datos y accede mediante un subdominio (y opcionalmente un dominio propio).
_Avoid_: Tenant (usar Store como término de dominio; "tenant" es aceptable solo al hablar de infraestructura/aislamiento de datos), cliente (ambiguo con "cliente" = comprador final del catálogo).

**Feature flag**:
Un interruptor que activa o desactiva una capacidad para una Store puntual — eje puramente comercial (¿el Store pagó por esto?), independiente del eje de Dominio (ver abajo). Una flag puede gatear una página entera (`stock`, `ranking`, `pos`, `dashboard`, `informes`) o solo una porción de funcionalidad dentro de una página que ya es siempre-encendida (`clientes`/`pagos` dentro de la página de Orders; `costos` para el costo y el margen en los formularios y paneles). Catálogo, productos, pedidos/WhatsApp y ventas quedan siempre encendidos — son el núcleo, no son flageables. Existen para vender suscripciones por módulo: un Store paga solo por las capacidades que necesita. Por eso cada flag tiene que ser mutuamente independiente de las demás y de las capacidades siempre-encendidas — apagar una nunca puede romper ni degradar otra (ver [ADR-0012](./docs/adr/0012-feature-flags-mutual-independence.md); dónde viven técnicamente en [ADR-0007](./docs/adr/0007-feature-flags-db-column.md)).
`combos` conceptualmente nunca fue flag — es una capacidad de composición del catálogo, igual que Producto Surtido (que tampoco lo fue). Se retiró como flag en código en #117 (ver [ADR-0013](./docs/adr/0013-service-layer-domain-boundaries.md)): siempre-encendida, parte del dominio Products.
_Avoid_: Instance config (nombre legado de un intento previo sin terminar, pensado para instalación dedicada por cliente — no aplica a este deployment compartido, ver "Deployment model" abajo). Confundir con Dominio — una flag no define ni implica un límite de dominio ni de superficie de UI, son tres ejes independientes.

**Dominio** (bounded context):
Quién es dueño de una porción de lógica de negocio y sus invariantes — eje de arquitectura, independiente de Feature flag (comercial) y de superficie de UI (¿tiene página propia?). Los límites de dominio de la capa de servicios están registrados en [ADR-0013](./docs/adr/0013-service-layer-domain-boundaries.md).
_Avoid_: Usar "feature" o "módulo" como sinónimo de Dominio — un Dominio puede no tener flag propia (Producto Surtido) o estar anidado dentro de otro (Combos dentro de Products).

**Informes**:
Página de admin (`/admin/informes`) que agrupa dos capacidades bajo una sola feature flag: descarga de reportes en CSV (ventas, catálogo de productos) y recálculo de recomendaciones de productos (afinidad). No están separadas porque no tienen ruta ni UI propia — si alguna vez se separan, ahí sí ameritan flags independientes.
_Avoid_: Reportes (término usado en algunos issues pero no en el código ni la UI shippeada — canonizar como "Informes").

**Store slug**:
Identificador único de una Store en la URL (ej. `market-del-cevil`). Es el primer segmento del path (`/market-del-cevil/...`) — hoy no hay subdominios propios, así que el slug reemplaza esa función. No puede ser un nombre reservado del sitio (`api`, `stores`, `admin`, etc.).

**Platform**:
El producto en sí, llamado **chaskyapp** (chasky, del quechua *chaski*, el mensajero por relevos; más *app*), distinto de cualquier Store individual. Vive en la raíz `/` como landing de marketing; `/stores` lista las Stores y `/admin` queda reservada para el Platform admin (ver [ADR-0015](docs/adr/0015-site-level-routes-reserved.md)).

**Demo Store**:
Una Store de muestra, propiedad de la Platform y no de un cliente, con productos reales y precios de ejemplo, que la landing de chaskyapp ofrece para que un prospecto pruebe el flujo completo de pedido (armar el carrito y mandar el mensaje de WhatsApp) sin tocar el catálogo de ningún negocio real. Es una Store común en todo lo demás (mismo catálogo, mismos pedidos), pero no cuenta como negocio que usa la plataforma: no aparece entre las Stores reales ni sus pedidos valen como métrica de la Platform.
_Avoid_: Tienda demo, store de prueba, Store de ejemplo (canonizar como Demo Store). No confundir con la base de test (la base local en Docker donde corren los tests — eso es infraestructura, no una Store).

**Store admin**:
Un usuario con permiso para administrar una Store puntual (pedidos, stock, catálogo, etc. de esa Store solamente). Membresía explícita por Store, no un rol global.
_Avoid_: Admin a secas (ambiguo entre Store admin y Platform admin).

**Platform admin**:
El dueño de la plataforma (rol `super_admin`), con acceso a todas las Stores. No es un Store admin de ninguna Store en particular.

**Cuenta**:
El registro de una persona en chaskyapp. Es de la plataforma, no de una Store: quien se registra desde el catálogo de una Store queda registrado en todas, y puede comprar en cualquiera con la misma Cuenta. Es una ventaja buscada de la plataforma, base para futuras capacidades de fidelización (descuentos, beneficios), aunque hoy no habilita nada más que identificar al comprador.
_Avoid_: Cuenta "de la Store", registro por Store (no existe: una sola Cuenta sirve en todas).

**Comprador registrado**:
Quien confirma un pedido desde el catálogo con la sesión de su Cuenta iniciada. El pedido queda asociado a esa Cuenta y guarda una foto de su nombre y email del momento de la compra, lo que da la trazabilidad de sus compras. Cada pedido pertenece a una sola Store, pero un mismo Comprador registrado puede tener pedidos en varias Stores; cada Store admin ve solo los de su Store. Un pedido confirmado sin sesión es de un comprador anónimo y queda así para siempre: la asociación no se agrega después. Un pedido cargado por el Store admin desde el POS no tiene Comprador registrado.
Se registra siempre, pero solo lo ve una Store con el módulo `clientes`: sin el módulo, la Store ve sus pedidos pero no quién los hizo, y al contratarlo ve también los pedidos anteriores. Si la Cuenta se elimina, el pedido deja de estar asociado a ella pero conserva la foto de nombre y email, como respaldo de la operación ante reclamos.
_Avoid_: Cliente (ese término es la etiqueta de barrio/lote que asigna el Store admin, ver **Cliente**), usuario a secas (ambiguo con Store admin y Platform admin).

**Cliente**:
La etiqueta que el Store admin le asigna a mano a un pedido para saber a quién se le entregó: un lote de un barrio (barrio + manzana/lote) o "otros" con una nota libre. Pertenece al módulo `clientes`. No requiere que la persona tenga Cuenta, y es independiente del Comprador registrado: un pedido puede tener los dos, uno solo o ninguno, sin relación automática entre ellos.
_Avoid_: Usar "cliente" para la Store (ver **Store**) o para el Comprador registrado.

**Producto**:
Lo que el catálogo ofrece, definido estrictamente por su identidad: nombre, imagen, categoría, subcategoría, tipo de venta (unidad, 100gr o kg) y si está activo. Todo lo demás que hoy se carga junto con él no es parte del Producto sino un atributo de otra capacidad: el Precio (núcleo siempre encendido), el Costo (módulo `costos`), el stock (módulo `stock`) y la composición de Combos y Productos Surtidos. Una Store sin un módulo no ve ni carga los atributos de ese módulo al crear o importar productos.
_Avoid_: Usar "producto" para referirse al conjunto de todos sus datos de gestión (precio + costo + stock); eso mezcla tres capacidades con dueños distintos.

**Precio**:
Lo que el comprador paga por una unidad de venta de un Producto, expresado según su tipo de venta. Es la base del catálogo (es lo que permite al comprador ver cuánto suma su carrito), por eso es núcleo siempre encendido y no se puede apagar. Hoy lo fija el Store admin a mano; todo el sistema lo lee por un único punto, de modo que más adelante pueda calcularse por fórmula (porcentaje sobre costo, utilidad deseada, ajustes por categoría) sin cambiar a quienes lo consumen.
_Avoid_: Precio de venta (redundante: el Precio es siempre el de venta), precio de compra (eso es el Costo).

**Costo**:
Lo que le cuesta al negocio adquirir o producir una unidad de venta de un Producto. Pertenece al módulo `costos`: sin Costo no hay margen. Un Costo faltante significa "sin costo registrado", nunca "costo cero". Al encender el módulo en una Store con historia, el margen rige hacia adelante: los pedidos anteriores sin Costo registrado quedan como "sin costo", no como margen total.
_Avoid_: Precio de compra (es lo mismo, pero "Costo" es el término canónico), valorizar un pedido viejo con el costo actual.

**Importación masiva**:
La carga de muchos Productos a la vez desde una planilla que sube el Store admin. Solo crea Productos nuevos; no actualiza los existentes. Valida la planilla antes de crear nada, muestra una vista previa con cada fila como válida, con advertencia o con error, y crea solo las filas válidas que el usuario confirma. Los nombres que ya existen en la Store se marcan como posible duplicado y se omiten por defecto; las categorías o subcategorías que no existen se listan para confirmar antes de crearse. Es parte del catálogo, por lo tanto siempre encendida.
_Avoid_: Carga masiva, bulk upload, importación de Excel (el archivo puede venir de cualquier planilla).

**Plantilla de importación**:
La planilla vacía que el Store admin descarga para completar una Importación masiva. Sus columnas dependen de los módulos que la Store tiene encendidos: siempre trae las del Producto y el Precio, y suma el Costo o el stock inicial solo si la Store tiene esos módulos. Quedan fuera Combos, Productos Surtidos y el máximo de stock.
_Avoid_: Formato de importación, plantilla de productos (ambiguo: no es una plantilla de producto sino de la carga).

**Variedad**:
Una opción elegible entre las que se puede componer un Producto Surtido (ej. sabor de helado "Chocolate", tipo de masa "Bombón de dulce de leche"). Es una etiqueta administrable, sin precio ni stock propio — no es una fila de `products`.
_Avoid_: Sabor (válido solo como ejemplo dentro del dominio helados, no como término canónico — el modelo tiene que servir también para masas y futuros casos), variante, opción (a secas).

**Familia** (de Productos Surtidos):
Un grupo de Productos Surtidos definido por el admin de la Store que comparte una misma lista de Variedades (ej. la Familia "Helado" agrupa los productos "Helado 1/4kg", "Helado 1/2kg" y "Helado 1kg"; la Familia "Masas" agrupa "Masas 1/2kg" y "Masas 2kg"). Solo pueden pertenecer a una Familia productos que sean Producto Surtido. Deshabilitar una Variedad la saca de elección para toda la Familia a la que pertenece. Una Variedad pertenece a una sola Familia.
_Avoid_: Familia de Variedades (la Familia agrupa Productos Surtidos; las Variedades son un atributo compartido de esa agrupación, no lo que se agrupa).

**Producto Surtido**:
Un producto normal de `products` que, en vez de venderse tal cual, se arma eligiendo un número de Variedades de su Familia entre un mínimo y un máximo, ambos configurables por producto, sin que el precio cambie según qué Variedades se elijan. Distinto de un Combo: un Combo es una composición fija de otros productos con cantidad fija por componente; un Producto Surtido es una composición que elige el comprador al momento del pedido, entre opciones que son etiquetas, no productos.
_Avoid_: Combo (concepto ya usado en el código para composición fija — ver `is_combo`/`combo_components`, no confundir).

**Carrito**:
Estado del pedido mientras el comprador todavía lo está armando, previo a confirmarlo — vive solo en el cliente (`cartStore.ts`, Zustand), no toca la base de datos ni afecta el stock disponible para otros compradores.

**Descuento de stock**:
La resta real y permanente de `product_stock`, con lock, que ocurre en el momento en que el comprador confirma el pedido (`reserve_order_stock()`, llamado desde `create_order()`) — simultáneo a que se abra WhatsApp con el mensaje. No es un hold temporal ni tiene expiración automática: solo se revierte con una acción explícita y posterior — cancelar el pedido (`cancel_order()`, devuelve stock vía `return_order_stock()`) o eliminar un pedido todavía pendiente (desde #164, equivale a cancelarlo y borrarlo; eliminar uno confirmado o cancelado no mueve stock) — nunca por el simple paso del tiempo. Hasta el momento de la confirmación, mientras el producto está en el Carrito, el stock sigue disponible para cualquier otro comprador.
_Avoid_: "Reserva"/"reservar" (el nombre de la función SQL `reserve_order_stock` usa ese verbo, pero no es el concepto correcto de dominio — "reserva" implica un hold temporal que puede caducar solo, y acá no existe eso: es un descuento real, permanente hasta cancelación explícita).
Solo ocurre si la Store tiene Control de stock. Decidido en #96 (2026-10-30): el Descuento de stock nunca rechaza, ni al crear el pedido (catálogo o POS) ni cuando el Store admin lo edita; si no alcanza, descuenta igual y el stock queda negativo. Al crear el pedido, el ítem además queda con Faltante (desde #160). La edición del Store admin (desde #161) no cambia el Faltante guardado: es la foto del momento en que se creó el pedido.

**Control de stock**:
La capacidad que una Store contrata con la feature flag `stock`. Sirve para **llevar la cuenta** de lo que el negocio tiene, no para impedir ventas: un pedido se registra siempre, aunque la cuenta diga que no alcanza. Un stock negativo es la señal de que la cuenta no coincide con el estante, y la resuelve el Store admin (ver #156). Sin Control de stock, el stock no existe para ninguna parte del flujo de venta: ni el catálogo ni la confirmación lo miran.
_Avoid_: Control de stock como "bloqueo de ventas" o "validación de stock" — esa fue la semántica anterior a #96 y es justamente la que dejaba pedidos reales sin registrar.

**Disponible**:
La cantidad de un producto que el sistema considera vendible en este momento, con una sola definición compartida por el catálogo y la confirmación del pedido. Para un producto común es su stock; para un Combo es cuántos Combos completos alcanzan con el stock de sus componentes. Un producto sin stock cargado o con stock negativo tiene Disponible 0. Solo existe si la Store tiene Control de stock.
_Avoid_: Stock virtual (forma de calcular el Disponible de un Combo, no un concepto aparte), stock a secas cuando se habla de lo que el comprador puede pedir.

**Faltante**:
La diferencia entre lo que un ítem de un pedido pide y lo Disponible en el momento en que se registra (ej. "pidió 3, había 1"). Queda guardado en el ítem como foto de ese momento, junto con lo que se pidió entonces, y el Store admin lo ve en Pedidos, nunca el comprador. No bloquea nada: el Store admin lo resuelve por WhatsApp y confirma, edita o saca el ítem. Solo existe con Control de stock.
_Avoid_: Error de stock, pedido rechazado (un Faltante nunca rechaza el pedido).

**Sin stock**:
Estado de un producto cuyo Disponible es 0. Es lo que el comprador ve como cartel "Sin Stock" en el catálogo, y la misma condición hace que el producto no muestre precio y quede al final de su subcategoría. Solo existe si la Store tiene Control de stock: sin esa flag ningún producto está Sin stock.
_Avoid_: Agotado, sin existencias (un solo término para el comprador y para el código).

**Más vendido**:
Marca que reciben los productos que están entre los más vendidos de la Store en los últimos 30 días. Dentro de una subcategoría, los Más vendidos se muestran antes que el resto (siempre después de los que no están Sin stock). Es una marca de sí o no, no un puntaje: no hay ranking fino entre productos.
_Avoid_: Scoring, puntaje, popularidad (no existe un puntaje por producto; el `affinity_score` de Recomendaciones mide qué se compra junto y no ordena el catálogo).

## Deployment model

Un único deployment comparte todas las Stores — no hay una instancia/infraestructura separada por cliente. El middleware resuelve la Store activa según el primer segmento del path de la URL (no hay dominio propio todavía, ver [ADR-0003](./docs/adr/0003-path-based-tenant-resolution.md)) e inyecta el slug como header para que los endpoints de API filtren por Store.
