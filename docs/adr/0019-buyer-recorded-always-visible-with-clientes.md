---
status: accepted (2026-12-02; spec #195, tickets #196-#199)
---

# El Comprador registrado se guarda siempre, se ve con `clientes`, y su foto sobrevive a la Cuenta

Todo pedido confirmado desde el catálogo con la sesión de una Cuenta iniciada guarda dos cosas: la Cuenta y una **foto del nombre y el email** que tenía al comprar. Esto se registra **siempre, en toda Store**, sin mirar ninguna feature flag. **Verlo** es parte del módulo `clientes`: una Store con la flag ve en el detalle del pedido quién compró; una Store sin ella ve sus pedidos igual que hoy, pero el servidor ni siquiera le manda la Cuenta ni la foto. Si la Cuenta se elimina, el pedido pierde la asociación (`user_id` pasa a nulo) pero **conserva la foto**, como respaldo de la operación ante reclamos. Los pedidos anteriores a este cambio quedan anónimos para siempre, sin backfill.

Vocabulario en CONTEXT.md: **Cuenta**, **Comprador registrado**, **Cliente**.

## Por qué

- **Registrar siempre, mostrar con la flag.** `clientes` se vende como módulo ([ADR-0012](./0012-feature-flags-mutual-independence.md)), y lo que se cobra es poder *ver* al comprador. Si solo se guardara con la flag encendida, el historial de una Store que contrata el módulo en marzo empezaría de cero, y apagar y volver a prender la flag dejaría agujeros imposibles de recuperar. Guardando siempre, contratar el módulo da el historial completo desde el primer día. Un dato que no se registró no se puede vender después.
- **La foto, no el perfil.** Un reclamo se verifica con el email que la persona puede probar que es suyo. Si el pedido solo apuntara a la Cuenta, borrarla (la política de privacidad promete la eliminación) dejaría al negocio sin forma de saber si el reclamo de un ex-comprador es verdadero. Con la foto, la trazabilidad no depende de que la Cuenta siga existiendo. Mostrar siempre la foto también evita que el Store admin lea perfiles ajenos: no se tocan las policies de `profiles`.
- **La Cuenta es de la plataforma.** Quien se registra en una Store queda registrado en todas. Cada pedido pertenece a una sola Store, y cada Store admin ve solo los suyos. Es una ventaja buscada, base de futuras capacidades de fidelización, aunque hoy no habilita nada más.
- **El servidor decide quién compró.** `create_order()` es `SECURITY DEFINER` y se puede llamar con la anon key directo contra la API de Supabase. Por eso acepta el id de Cuenta solo si coincide con la sesión de la llamada; si no, el pedido queda anónimo y nunca se rechaza. El nombre y el email los toma la base de la Cuenta, no de datos del navegador.
- **El POS no registra comprador.** Aunque lo cargue un Store admin con su sesión, `user_id` significa "quién compró", nunca "quién cargó". Si más adelante hace falta saber qué operador cargó un pedido, va en otro campo.

## Considered Options

- **Guardar solo con `clientes` encendida.** Descartado: historial con agujeros y sin valor retroactivo al contratar el módulo; además obligaría a `create_order()` a mirar una flag que hoy no mira.
- **Solo la Cuenta, sin foto (`ON DELETE SET NULL` a secas).** Descartado: al eliminar la Cuenta el pedido queda anónimo y no hay forma de verificar un reclamo posterior.
- **Conservar el id de la Cuenta eliminada, quitando la FK.** Descartado: ids que no apuntan a nada son deuda, y el email copiado ya permite agrupar los pedidos de esa persona.
- **Foto parcial, solo el email.** Descartado: el nombre es barato y es lo que el Store admin reconoce. Una Cuenta sin nombre guarda solo el email.
- **Leer nombre y email del perfil en cada consulta.** Descartado: cambia con el tiempo, no sobrevive a la eliminación de la Cuenta, y exigiría darle al Store admin lectura sobre perfiles de otras personas.
- **Ocultar con `clientes` apagada solo en la UI.** Descartado: una Store podría ver gratis, inspeccionando la respuesta del servidor, lo que se cobra. Se omite en el servidor, igual que el Costo con `costos`.

## Consequences

- **Difícil de revertir**: los datos guardados en producción no se pueden "des-guardar" sin perder la trazabilidad que justifica el cambio.
- **Privacidad**: eliminar una Cuenta no elimina el nombre y el email guardados en sus pedidos. La política de privacidad lo avisa (#196) y debe estar publicada antes de que el checkout empiece a guardar la foto (#197). Hoy la eliminación de Cuenta se hace a pedido, a mano; si se agrega autoservicio, tiene que mostrar este aviso.
- **Sin backfill**: los pedidos existentes (~6000) quedan anónimos para siempre. Un pedido anónimo no se puede asociar después.
- **Comprador con sesión inválida o vencida**: el pedido se registra como anónimo. Nunca se rechaza por esto.
- **Admin que compra desde el catálogo** queda registrado como cualquier comprador.
- **Idempotencia (#193)**: con la misma clave se devuelve el pedido ya creado, con la Cuenta y la foto de la primera vez.
- **Independiente de Cliente (lote)**: un pedido puede tener Comprador registrado, Cliente, los dos o ninguno. Vincular una Cuenta con un lote queda para más adelante.
- El listado de pedidos hoy trae el Cliente (lote) embebido aunque `clientes` esté apagada; se corrige en #199 con la misma opción de flag.
