# Avisos al celular: cómo se instalan en Supabase

Una sola vez. Unos 15 minutos. Todo se hace en el panel de Supabase del proyecto, salvo el paso 2.

## 1. La parte de la base

Supabase → **SQL Editor** → pegar `base/09_avisos.sql` entero → **Run**. Se puede correr de nuevo sin problema.

## 2. Las dos claves de las notificaciones

En esta PC, en una terminal abierta en la carpeta del proyecto:

```
node herramientas/claves_avisos.mjs
```

Muestra dos claves: `VAPID_PUBLICA` y `VAPID_PRIVADA`. No se guardan en ningún archivo. La privada no se le pasa a
nadie, tampoco a Claude.

## 3. Cargarlas en Supabase

Supabase → **Edge Functions** → **Secrets** → **Add new secret**, dos veces:

- Nombre `VAPID_PUBLICA`, valor: la pública del paso 2.
- Nombre `VAPID_PRIVADA`, valor: la privada del paso 2.

## 4. La función que manda los avisos

Supabase → **Edge Functions** → **Deploy a new function** → **Via Editor**:

- Nombre: `avisar` (exacto, en minúsculas).
- Borrar el ejemplo y pegar `base/avisos/index.ts` entero → **Deploy function**.
- En la función, **Details** (o **Settings**) → apagar **Verify JWT** (o «Enforce JWT verification») → guardar.
  La función no recibe datos de afuera: sólo manda lo que la base dejó en la cola.

## 5. Comprobar

Abrir en el navegador: `https://foflhmvhyourtsdwhajy.supabase.co/functions/v1/avisar?publica=1`
Tiene que mostrar `{"publica":"B…"}` (la clave pública). Si dice `null`, faltan los secretos del paso 3.

## 6. En cada celular

Abrir la app → arriba, **Activar avisos** → permitir notificaciones → **Probar aviso**.
En iPhone: primero agregar la app a la pantalla de inicio (Compartir → «Agregar a inicio») y abrirla desde el ícono.

## Si algo falla

- Supabase → Edge Functions → `avisar` → **Logs**: errores al mandar.
- En el SQL Editor: `select id, nivel, titulo, enviado_en, enviados, fallidos from avisos order by id desc limit 10;`
- Si se cambian las claves del paso 2, cada celular tiene que volver a tocar «Activar avisos».
