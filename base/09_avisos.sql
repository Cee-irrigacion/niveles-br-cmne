-- =====================================================================
-- Niveles en bocas de registro · Avisos al celular (notificaciones), etapa 1. 05/12/2026.
--
-- Qué hace
--   · Cada celular que toca «Activar avisos» en la app queda anotado (avisos_suscripciones), atado a su clave.
--     No se guardan teléfonos ni nombres: sólo la dirección que da el navegador para mandarle notificaciones.
--   · Cuando entra una ronda o una novedad, la base calcula el nivel del evento y, si cambió, deja un aviso en la
--     cola (avisos). Enseguida llama a la función «avisar» de Supabase (Edge Function), que manda la notificación.
--   · Niveles (cortes SUPUESTOS, los decide César; los mismos de la app):
--       alerta   = una boca a 30 cm o menos del crítico, o el agua sube 30 cm o más en una hora;
--       crítico  = una boca en el crítico o más arriba;
--       desborde = «está desbordando» en una ronda o la novedad «Desborde en la calle».
--     Se avisa cuando el nivel SUBE (alerta → crítico → desborde) y una vez cuando todo vuelve a normal.
--     Si baja de crítico a alerta no se avisa, pero si después vuelve a crítico, sí.
--     Planes A y B (empieza / termina): aviso informativo a todos.
--     Primera ronda de un evento con todo normal: sólo a las claves de DIRCAS (admin).
--   · Rondas con hora de hace más de 3 h (cargas atrasadas o pegadas del grupo) no generan avisos.
--
-- Cómo se usa: Supabase → SQL Editor → pegar este archivo entero → Run. Se puede correr de nuevo.
-- Después hay que crear la función «avisar» y sus dos claves (ver base/avisos/LEEME.md).
-- =====================================================================

-- pg_net: para que la base pueda llamar a la función «avisar». En Supabase viene disponible; si no está, los
-- avisos quedan en la cola y salen la próxima vez que alguien llame a la función.
do $$ begin
  create extension if not exists pg_net;
exception when others then raise notice 'pg_net no está disponible: los avisos quedan en la cola (%).', sqlerrm;
end $$;

create table if not exists avisos_ajustes (
  clave text primary key,
  valor text not null
);
insert into avisos_ajustes (clave, valor) values
  ('url_funcion', 'https://foflhmvhyourtsdwhajy.supabase.co/functions/v1/avisar'),
  ('alerta_m', '0.30'),          -- SUPUESTO, igual que CONFIG.ATENCION_M de la app
  ('sube_m_h', '0.30'),          -- SUPUESTO: el 01/12 subió ~75 cm en 50 min
  ('atraso_max_h', '3')
on conflict (clave) do nothing;

create table if not exists avisos_suscripciones (
  id         bigint generated always as identity primary key,
  clave_id   smallint not null references claves (id),
  endpoint   text not null unique check (endpoint like 'https://%' and char_length(endpoint) between 20 and 1000),
  p256dh     text not null check (char_length(p256dh) between 20 and 200),
  auth       text not null check (char_length(auth) between 8 and 100),
  creada_en  timestamptz not null default now(),
  usada_en   timestamptz,
  activa     boolean not null default true,
  error      text
);

create table if not exists avisos (
  id         bigint generated always as identity primary key,
  evento_id  integer references eventos (id),
  nivel      text not null check (nivel in ('inicio', 'normal', 'atencion', 'critico', 'desborde', 'plan', 'prueba')),
  gravedad   smallint not null default 0,          -- 1 normal, 2 alerta, 3 crítico, 4 desborde (0: planes y pruebas)
  enviar     boolean not null default true,        -- false: cambio de nivel que se registra pero no se avisa
  titulo     text not null,
  texto      text not null,
  para       text[] not null,                      -- tipos de clave que lo reciben
  solo_suscripcion bigint references avisos_suscripciones (id),
  urgente    boolean not null default false,
  creado_en  timestamptz not null default now(),
  enviado_en timestamptz,
  enviados   integer,
  fallidos   integer
);
create index if not exists avisos_evento on avisos (evento_id, id);
create index if not exists avisos_pendientes on avisos (id) where enviado_en is null;

alter table avisos_ajustes       enable row level security;
alter table avisos_suscripciones enable row level security;
alter table avisos               enable row level security;
revoke all on avisos_ajustes, avisos_suscripciones, avisos from anon, authenticated;

-- ---------------------------------------------------------------------
-- Internas
-- ---------------------------------------------------------------------
create or replace function _aviso_ajuste(p text) returns text
language sql stable security definer set search_path = public as $$
  select valor from avisos_ajustes where clave = p
$$;

-- «1,25 m» / «20 cm»
create or replace function _cm(p numeric) returns text language sql immutable as $$
  select round(p * 100)::int || ' cm'
$$;

-- « Ronda de las 18:15.» o, si llegó a la base más de 15 min después (08/12/2026), « Ronda de las 18:15, cargada a las 19:10.»
create or replace function _avisos_hora(p_medida timestamptz, p_llego timestamptz) returns text
language sql stable as $$
  select ' Ronda de las ' || to_char(p_medida at time zone 'America/Argentina/Mendoza', 'HH24:MI')
      || case when p_llego - p_medida > interval '15 minutes'
              then ', cargada a las ' || to_char(p_llego at time zone 'America/Argentina/Mendoza', 'HH24:MI') else '' end || '.'
$$;

-- Llama a la función «avisar» (si la base tiene pg_net). No espera la respuesta.
create or replace function _avisos_despachar() returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from avisos where enviado_en is null)
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    execute 'select net.http_post(url := $1, body := ''{}''::jsonb, headers := ''{"Content-Type": "application/json"}''::jsonb)'
      using _aviso_ajuste('url_funcion');
  end if;
exception when others then
  raise warning 'No se pudo llamar a la función de avisos: %', sqlerrm;   -- nunca frena una carga
end $$;

-- Calcula el nivel del evento con la última medición de cada boca monitoreada y, si cambió, deja el aviso.
create or replace function _avisos_evaluar(p_evento integer) returns void
language plpgsql security definer set search_path = public as $$
declare
  alerta numeric := coalesce(_aviso_ajuste('alerta_m')::numeric, 0.30);
  sube   numeric := coalesce(_aviso_ajuste('sube_m_h')::numeric, 0.30);
  g integer := 1;
  g_prev integer;
  r record;
  partes text[] := '{}';
  peores text[] := '{}';
  t_ult timestamptz;
  t_rec timestamptz;
  hay boolean := false;
  previo boolean;
  plan_a boolean := false; plan_b boolean := false;
  titulo text; texto text; nivel text; enviar boolean;
begin
  for r in
    with ult as (
      select distinct on (m.br) m.br, m.medido_en, m.recibido_en, m.distancia_m d, m.desbordando des, b.nivel_critico_m crit, b.plan
        from mediciones m join bocas b on b.br = m.br
       where m.evento_id = p_evento and not m.anulada and b.monitoreada
       order by m.br, m.medido_en desc, m.id desc)
    select u.*, (u.d - u.crit) margen,
           (select (p.distancia_m - u.d) / (extract(epoch from u.medido_en - p.medido_en) / 3600)
              from mediciones p
             where p.br = u.br and p.evento_id = p_evento and not p.anulada
               and p.medido_en between u.medido_en - interval '2 hours' and u.medido_en - interval '15 minutes'
             order by p.medido_en desc limit 1) vel
      from ult u order by u.br
  loop
    hay := true;
    t_ult := greatest(t_ult, r.medido_en);
    t_rec := greatest(t_rec, r.recibido_en);
    if r.des or r.d <= 0 then
      g := greatest(g, 4); peores := peores || ('BR ' || r.br || ' desborda');
    elsif r.margen <= 0 then
      g := greatest(g, 3);
      peores := peores || ('BR ' || r.br || case when r.margen < 0 then ' pasó el crítico por ' || _cm(-r.margen) else ' en el crítico' end);
      if r.plan = 'A' then plan_a := true; else plan_b := true; end if;
    elsif r.margen <= alerta or coalesce(r.vel, 0) >= sube then
      g := greatest(g, 2);
      peores := peores || ('BR ' || r.br || ' a ' || _cm(r.margen) || ' del crítico'
                           || case when coalesce(r.vel, 0) >= sube then ', sube ' || _cm(r.vel) || '/h' else '' end);
    else
      partes := partes || ('BR ' || r.br || ' a ' || _cm(r.margen));
    end if;
  end loop;
  if not hay then return; end if;

  select a.gravedad into g_prev from avisos a
   where a.evento_id = p_evento and a.nivel in ('inicio', 'normal', 'atencion', 'critico', 'desborde')
   order by a.id desc limit 1;
  previo := g_prev is not null;
  if previo and g = g_prev then return; end if;

  if g >= 2 then
    nivel := case g when 2 then 'atencion' when 3 then 'critico' else 'desborde' end;
    enviar := not previo or g > g_prev;     -- sube: se avisa; baja (crítico → alerta): sólo se registra
    titulo := case g when 2 then 'Alerta en las bocas' when 3 then 'CRÍTICO en las bocas' else 'DESBORDE' end;
    texto := array_to_string(peores, ' · ') || '.'
          || case when plan_a and g = 3 then ' Activar el Plan A.' else '' end
          || case when plan_b and g = 3 then ' Pedir el Plan B.' else '' end
          || _avisos_hora(t_ult, t_rec);
    insert into avisos (evento_id, nivel, gravedad, enviar, titulo, texto, para, urgente)
    values (p_evento, nivel, g, enviar, titulo, texto, array['admin', 'visor', 'carga'], g >= 3);
  elsif not previo then
    insert into avisos (evento_id, nivel, gravedad, titulo, texto, para)
    values (p_evento, 'inicio', 1, 'Primera ronda del evento',
            'Todo normal: ' || array_to_string(partes, ' · ') || '.' || _avisos_hora(t_ult, t_rec), array['admin']);
  else
    insert into avisos (evento_id, nivel, gravedad, titulo, texto, para)
    values (p_evento, 'normal', 1, 'Volvió a la normalidad',
            'Todas las bocas lejos del crítico.' || _avisos_hora(t_ult, t_rec), array['admin', 'visor', 'carga']);
  end if;
end $$;

-- Disparador de las rondas: app_cargar_ronda guarda boca por boca, así que se evalúa recién al confirmar la carga
-- (disparador diferido), cuando ya están todas las bocas de la ronda, y una sola vez por evento.
create or replace function _avisos_tras_ronda() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.evento_id is null or new.origen <> 'manual' or new.anulada
     or new.medido_en < now() - make_interval(hours => coalesce(_aviso_ajuste('atraso_max_h')::int, 3))
     or coalesce(current_setting('avisos.evaluado_' || new.evento_id, true), '') = 'si' then
    return null;
  end if;
  perform set_config('avisos.evaluado_' || new.evento_id, 'si', true);   -- sólo en esta transacción
  perform _avisos_evaluar(new.evento_id);
  perform _avisos_despachar();
  return null;
exception when others then
  raise warning 'Avisos: %', sqlerrm;   -- un problema con los avisos nunca impide guardar una ronda
  return null;
end $$;

drop trigger if exists avisos_ronda on mediciones;
create constraint trigger avisos_ronda after insert on mediciones
  deferrable initially deferred for each row execute function _avisos_tras_ronda();

create or replace function _avisos_tras_novedad() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  hora text := to_char(new.ocurrido_en at time zone 'America/Argentina/Mendoza', 'HH24:MI');
  titulo text;
  g_prev integer;
begin
  if new.origen <> 'manual' or new.ocurrido_en < now() - make_interval(hours => coalesce(_aviso_ajuste('atraso_max_h')::int, 3)) then
    return null;
  end if;
  titulo := case new.tipo
    when 'a_inicio' then 'Empezó el Plan A' when 'a_fin' then 'Terminó el Plan A'
    when 'b_encendido' then 'Empezó el Plan B' when 'b_apagado' then 'Terminó el Plan B' end;
  if titulo is not null then
    insert into avisos (evento_id, nivel, titulo, texto, para)
    values (new.evento_id, 'plan', titulo,
            case new.tipo when 'a_inicio' then 'Derivación del Ramo 12 al predio Oltra' when 'a_fin' then 'Se cortó la derivación'
                          when 'b_encendido' then 'Motobomba encendida' else 'Motobomba apagada' end
            || ' a las ' || hora || '.', array['admin', 'visor', 'carga']);
  elsif new.tipo = 'desborde' then
    select gravedad into g_prev from avisos
     where evento_id = new.evento_id and nivel in ('inicio', 'normal', 'atencion', 'critico', 'desborde') order by id desc limit 1;
    insert into avisos (evento_id, nivel, gravedad, enviar, titulo, texto, para, urgente)
    values (new.evento_id, 'desborde', 4, coalesce(g_prev, 0) < 4, 'DESBORDE',
            'Agua saliendo por una tapa' || coalesce(' en la BR ' || new.br, '') || coalesce(': ' || left(new.texto, 120), '')
            || '. Cargado a las ' || hora || '.', array['admin', 'visor', 'carga'], true);
  end if;
  perform _avisos_despachar();
  return null;
exception when others then
  raise warning 'Avisos: %', sqlerrm;
  return null;
end $$;

drop trigger if exists avisos_novedad on novedades;
create trigger avisos_novedad after insert on novedades
  for each row execute function _avisos_tras_novedad();

-- ---------------------------------------------------------------------
-- Para la app
-- ---------------------------------------------------------------------
-- Anota (o renueva) este celular para recibir avisos. p_sub es lo que da el navegador:
--   {"endpoint": "https://...", "keys": {"p256dh": "...", "auth": "..."}}
create or replace function app_avisos_suscribir(p_clave text, p_sub jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare k claves; v bigint;
begin
  k := _clave(p_clave, array['carga', 'visor', 'admin']);
  if (select count(*) from avisos_suscripciones where clave_id = k.id and activa) >= 300 then
    raise exception 'Demasiados celulares con esta clave. Avisá a DIRCAS.';
  end if;
  insert into avisos_suscripciones (clave_id, endpoint, p256dh, auth)
  values (k.id, p_sub ->> 'endpoint', p_sub -> 'keys' ->> 'p256dh', p_sub -> 'keys' ->> 'auth')
  on conflict (endpoint) do update set clave_id = excluded.clave_id, p256dh = excluded.p256dh, auth = excluded.auth,
                                      activa = true, error = null
  returning id into v;
  return jsonb_build_object('activa', true, 'id', v, 'tipo', k.tipo);
end $$;

create or replace function app_avisos_baja(p_clave text, p_endpoint text)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare k claves;
begin
  k := _clave(p_clave, array['carga', 'visor', 'admin']);
  update avisos_suscripciones set activa = false where endpoint = p_endpoint;
  return jsonb_build_object('activa', false);
end $$;

-- Aviso de prueba sólo a este celular (uno por minuto).
create or replace function app_avisos_prueba(p_clave text, p_endpoint text)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare k claves; s avisos_suscripciones;
begin
  k := _clave(p_clave, array['carga', 'visor', 'admin']);
  select * into s from avisos_suscripciones where endpoint = p_endpoint and activa;
  if s.id is null then raise exception 'Este celular no tiene los avisos activados.'; end if;
  if exists (select 1 from avisos where solo_suscripcion = s.id and creado_en > now() - interval '1 minute') then
    raise exception 'Esperá un minuto antes de pedir otra prueba.';
  end if;
  insert into avisos (nivel, titulo, texto, para, solo_suscripcion)
  values ('prueba', 'Aviso de prueba', 'Los avisos de las bocas de registro llegan a este celular.', array[k.tipo], s.id);
  perform _avisos_despachar();
  return jsonb_build_object('pedida', true);
end $$;

-- ---------------------------------------------------------------------
-- Para la función «avisar» (sólo service_role, nunca desde internet)
-- ---------------------------------------------------------------------
-- Toma los avisos pendientes (de la última hora) y los marca como tomados, para que dos llamadas no manden lo mismo.
create or replace function avisos_tomar()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare res jsonb;
begin
  with tomados as (
    update avisos set enviado_en = now()
     where id in (select id from avisos where enviado_en is null order by id for update skip locked limit 20)
     returning *)
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'nivel', t.nivel, 'titulo', t.titulo, 'texto', t.texto, 'urgente', t.urgente,
           'destinos', case when not t.enviar or t.creado_en < now() - interval '1 hour' then '[]'::jsonb else coalesce((
             select jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
               from avisos_suscripciones s join claves k on k.id = s.clave_id
              where s.activa and k.activa and k.tipo = any (t.para)
                and (t.solo_suscripcion is null or s.id = t.solo_suscripcion)), '[]'::jsonb) end)
           order by t.id), '[]'::jsonb)
    into res from tomados t;
  return res;
end $$;

-- Resultado del envío: cuántos salieron y qué celulares ya no existen (se dan de baja).
create or replace function avisos_resultado(p_aviso bigint, p_enviados integer, p_fallidos integer, p_bajas bigint[], p_error text default null)
returns void
language plpgsql security definer set search_path = public as $$
begin
  update avisos set enviados = p_enviados, fallidos = p_fallidos where id = p_aviso;
  update avisos_suscripciones set activa = false, error = coalesce(p_error, 'El navegador dio de baja la suscripción.')
   where id = any (coalesce(p_bajas, '{}'));
end $$;

-- ---------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------
revoke execute on function _aviso_ajuste(text), _cm(numeric), _avisos_hora(timestamptz, timestamptz), _avisos_despachar(), _avisos_evaluar(integer),
  _avisos_tras_ronda(), _avisos_tras_novedad(), avisos_tomar(), avisos_resultado(bigint, integer, integer, bigint[], text)
  from public, anon, authenticated;
revoke execute on function app_avisos_suscribir(text, jsonb), app_avisos_baja(text, text), app_avisos_prueba(text, text)
  from public, anon, authenticated;
grant execute on function app_avisos_suscribir(text, jsonb), app_avisos_baja(text, text), app_avisos_prueba(text, text)
  to anon, authenticated;
do $$ begin
  grant execute on function avisos_tomar(), avisos_resultado(bigint, integer, integer, bigint[], text) to service_role;
exception when undefined_object then null;   -- fuera de Supabase no existe service_role
end $$;
