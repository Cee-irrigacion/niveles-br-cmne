-- =====================================================================
-- Niveles en bocas de registro · Colectora Máxima Noreste
-- Esquema de la base (Supabase / PostgreSQL). Fase 2.
--
-- Cómo se usa: en Supabase, «SQL Editor» → pegar este archivo entero → Run.
-- Se corre una sola vez, con el proyecto vacío. No contiene datos.
--
-- Idea general
--   · Nadie lee ni escribe las tablas directamente desde internet.
--     La app sólo puede llamar a las funciones app_* (abajo), y cada una
--     pide una clave: «carga» (cuadrillas de AySAM), «visor» (quien mira)
--     o «admin» (DIRCAS).
--   · Se guarda la medida tal como la leyó el técnico: distancia de la tapa
--     al agua, en metros. Margen, estado y velocidad los calcula la app.
--   · Nada se borra. Una carga equivocada se ANULA, con quién y por qué.
--   · Las horas se guardan en UTC (timestamptz) y la app las muestra en
--     hora de Mendoza.
-- =====================================================================

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------

-- Bocas de registro. La numeración BR es la de AySAM; el MSLINK es el
-- identificador del catastro. Sólo las «monitoreadas» se cargan en la app.
create table bocas (
  br                smallint primary key,
  mslink            integer unique,
  lon               double precision not null,
  lat               double precision not null,
  progresiva_m      numeric(8,1),
  progresiva_fuente text,
  profundidad_m     numeric(5,2) check (profundidad_m > 0),
  cota_terreno_m    numeric(7,2),
  nivel_critico_m   numeric(4,2) check (nivel_critico_m >= 0),
  plan              char(1) check (plan in ('A', 'B')),
  ubicacion         text,
  monitoreada       boolean not null default false,
  actualizado_en    timestamptz not null default now(),
  check (not monitoreada or (nivel_critico_m is not null and profundidad_m is not null and plan is not null))
);

-- Claves de acceso. Se guarda sólo el hash: la clave en claro se ve una
-- única vez, cuando se crea con crear_clave().
create table claves (
  id              smallint generated always as identity primary key,
  tipo            text not null check (tipo in ('carga', 'visor', 'admin')),
  etiqueta        text not null check (char_length(etiqueta) between 2 and 80),
  hash            text not null,
  activa          boolean not null default true,
  creada_en       timestamptz not null default now(),
  dada_de_baja_en timestamptz
);

-- Eventos (una tormenta, una contingencia). Puede haber uno solo abierto.
create table eventos (
  id          integer generated always as identity primary key,
  nombre      text not null,
  inicio      timestamptz not null,
  fin         timestamptz,
  descripcion text,
  check (fin is null or fin >= inicio)
);
create unique index eventos_uno_abierto on eventos ((true)) where fin is null;

create table mediciones (
  id              bigint generated always as identity primary key,
  cliente_id      uuid not null unique,          -- lo genera el celular: si reintenta, no se duplica
  br              smallint not null references bocas (br),
  medido_en       timestamptz not null,          -- hora que puso el técnico
  recibido_en     timestamptz not null default now(),  -- hora en que llegó a la base
  distancia_m     numeric(5,2) not null check (distancia_m >= 0 and distancia_m <= 30),
  desbordando     boolean not null default false,
  observacion     text check (char_length(observacion) <= 300),
  foto            text,                          -- reservado para la fase de fotos
  origen          text not null default 'manual' check (origen in ('manual', 'sensor', 'historico')),
  cargado_por     text not null check (char_length(cargado_por) between 2 and 80),
  clave_id        smallint references claves (id),
  ronda           uuid,                          -- agrupa las BR cargadas juntas
  gps_lat         double precision,
  gps_lon         double precision,
  gps_precision_m real,
  evento_id       integer references eventos (id),
  anulada         boolean not null default false,
  anulada_en      timestamptz,
  anulada_por     text,
  anulada_motivo  text,
  check (not anulada or (anulada_motivo is not null and anulada_por is not null))
);
create index mediciones_br_hora on mediciones (br, medido_en desc);
create index mediciones_hora on mediciones (medido_en);
create index mediciones_clave_recibido on mediciones (clave_id, recibido_en);

create table novedades (
  id              bigint generated always as identity primary key,
  cliente_id      uuid not null unique,
  tipo            text not null check (tipo in (
                    'a_inicio', 'a_fin',
                    'b_pedido', 'b_autorizado', 'b_rechazado', 'b_encendido', 'b_caudal', 'b_apagado',
                    'desborde', 'aviso')),
  ocurrido_en     timestamptz not null,
  recibido_en     timestamptz not null default now(),
  br              smallint references bocas (br),
  caudal_ls       numeric(6,1) check (caudal_ls >= 0),
  rpm             integer check (rpm >= 0),
  volumen_m3      numeric(10,1) check (volumen_m3 >= 0),
  texto           text check (char_length(texto) <= 500),
  origen          text not null default 'manual' check (origen in ('manual', 'historico')),
  cargado_por     text not null check (char_length(cargado_por) between 2 and 80),
  clave_id        smallint references claves (id),
  evento_id       integer references eventos (id),
  anulada         boolean not null default false,
  anulada_en      timestamptz,
  anulada_por     text,
  anulada_motivo  text,
  check (not anulada or (anulada_motivo is not null and anulada_por is not null))
);
create index novedades_hora on novedades (ocurrido_en);
create index novedades_clave_recibido on novedades (clave_id, recibido_en);

-- ---------------------------------------------------------------------
-- Nada se borra ni se reescribe: sólo se puede anular.
-- (Para limpiar pruebas a mano: set app.permitir_borrar = 'si'; en la misma sesión.)
-- ---------------------------------------------------------------------
create or replace function _sin_borrar() returns trigger
language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('app.permitir_borrar', true), '') = 'si' then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    raise exception 'No se borran registros: se anulan (función app_anular).';
  end if;
  -- En una actualización sólo pueden cambiar los campos de anulación, y sólo de no anulada a anulada.
  if (to_jsonb(new) - array['anulada', 'anulada_en', 'anulada_por', 'anulada_motivo'])
     is distinct from (to_jsonb(old) - array['anulada', 'anulada_en', 'anulada_por', 'anulada_motivo'])
     or old.anulada then
    raise exception 'Un registro cargado no se modifica: se anula y se carga de nuevo.';
  end if;
  return new;
end $$;

create trigger mediciones_sin_borrar before update or delete on mediciones
  for each row execute function _sin_borrar();
create trigger novedades_sin_borrar before update or delete on novedades
  for each row execute function _sin_borrar();

-- ---------------------------------------------------------------------
-- Nadie entra a las tablas desde la API: permisos por fila activados y
-- sin políticas, y además sin permisos para los roles públicos.
-- ---------------------------------------------------------------------
alter table bocas      enable row level security;
alter table claves     enable row level security;
alter table eventos    enable row level security;
alter table mediciones enable row level security;
alter table novedades  enable row level security;
revoke all on bocas, claves, eventos, mediciones, novedades from anon, authenticated;

-- ---------------------------------------------------------------------
-- Funciones internas
-- ---------------------------------------------------------------------

-- Devuelve la clave que coincide (id y tipo) o corta con «Clave incorrecta».
create or replace function _clave(p_clave text, p_tipos text[])
returns claves
language plpgsql stable security definer set search_path = public, extensions as $$
declare k claves;
begin
  if p_clave is null or char_length(p_clave) < 8 or char_length(p_clave) > 40 then
    raise exception 'Clave incorrecta.' using errcode = '28000';
  end if;
  for k in select * from claves where activa and tipo = any (p_tipos) loop
    -- Se acepta con o sin guiones, con espacios y en minúsculas.
    if crypt(upper(regexp_replace(p_clave, '[\s-]', '', 'g')), k.hash) = k.hash then
      return k;
    end if;
  end loop;
  raise exception 'Clave incorrecta.' using errcode = '28000';
end $$;

-- El evento abierto; si no hay, abre uno nuevo (una carga siempre pertenece a un evento).
create or replace function _evento_abierto(p_desde timestamptz)
returns integer
language plpgsql security definer set search_path = public as $$
declare v integer;
begin
  select id into v from eventos where fin is null;
  if v is null then
    insert into eventos (nombre, inicio, descripcion)
    values ('Evento desde el ' || to_char(p_desde at time zone 'America/Argentina/Mendoza', 'DD/MM/YYYY HH24:MI'),
            p_desde, 'Abierto automáticamente con la primera carga.')
    returning id into v;
  end if;
  return v;
end $$;

create or replace function _texto(p jsonb, k text, largo integer) returns text
language sql immutable as $$
  select nullif(left(trim(p ->> k), largo), '')
$$;

-- Límite de envíos por clave, para que una clave filtrada no llene la base.
create or replace function _limite(p_clave_id smallint)
returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if (select count(*) from mediciones where clave_id = p_clave_id and recibido_en > now() - interval '10 minutes')
   + (select count(*) from novedades  where clave_id = p_clave_id and recibido_en > now() - interval '10 minutes') > 120 then
    raise exception 'Demasiadas cargas seguidas con esta clave. Esperá unos minutos o avisá a DIRCAS.';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Funciones que usa la app (las únicas abiertas a internet)
-- ---------------------------------------------------------------------

-- Latido: no devuelve datos. Sirve para que el plan gratuito no pause el proyecto.
create or replace function app_latido()
returns timestamptz
language sql stable security definer set search_path = public as $$ select now() $$;

-- Comprueba una clave y dice para qué sirve (la app la pide una vez y la recuerda).
create or replace function app_entrar(p_clave text)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare k claves;
begin
  k := _clave(p_clave, array['carga', 'visor', 'admin']);
  return jsonb_build_object('tipo', k.tipo, 'etiqueta', k.etiqueta);
end $$;

-- Todo lo que la app necesita para dibujar, con los mismos nombres de campo
-- que usa src/logica.js (t en milisegundos desde 1970, d en metros).
create or replace function app_datos(p_clave text, p_desde timestamptz default null)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  k claves;
  ev eventos;
  desde timestamptz;
  ms constant text := 'epoch';
begin
  k := _clave(p_clave, array['carga', 'visor', 'admin']);
  select * into ev from eventos order by (fin is null) desc, inicio desc limit 1;
  -- Por defecto: desde el inicio del último evento o las últimas 48 h. Nunca más de 60 días.
  desde := greatest(coalesce(p_desde, least(ev.inicio, now() - interval '48 hours'), now() - interval '48 hours'),
                    now() - interval '60 days');
  return jsonb_build_object(
    'servidor', (extract(epoch from now()) * 1000)::bigint,
    'desde',    (extract(epoch from desde) * 1000)::bigint,
    'acceso',   k.tipo,
    'evento', case when ev.id is null then null else jsonb_build_object(
                'id', ev.id, 'nombre', ev.nombre,
                'inicio', (extract(epoch from ev.inicio) * 1000)::bigint,
                'fin', (extract(epoch from ev.fin) * 1000)::bigint) end,
    'bocas', coalesce((select jsonb_agg(jsonb_build_object(
                'br', br, 'mslink', mslink, 'lon', lon, 'lat', lat,
                'prog', progresiva_m, 'progFuente', progresiva_fuente,
                'prof', profundidad_m, 'cota', cota_terreno_m, 'crit', nivel_critico_m,
                'plan', plan, 'ubic', ubicacion, 'mon', monitoreada) order by br)
              from bocas), '[]'::jsonb),
    'mediciones', coalesce((select jsonb_agg(jsonb_build_object(
                'id', id, 't', (extract(epoch from medido_en) * 1000)::bigint, 'br', br,
                'd', distancia_m, 'des', desbordando, 'obs', coalesce(observacion, ''),
                'por', cargado_por, 'origen', origen, 'ronda', ronda,
                'anulada', anulada, 'motivo', anulada_motivo) order by medido_en, br)
              from mediciones where medido_en >= desde), '[]'::jsonb),
    'novedades', coalesce((select jsonb_agg(jsonb_build_object(
                'id', id, 't', (extract(epoch from ocurrido_en) * 1000)::bigint, 'tipo', tipo,
                'br', br, 'caudal', caudal_ls, 'rpm', rpm, 'vol', volumen_m3,
                'txt', coalesce(texto, ''), 'por', cargado_por, 'origen', origen,
                'anulada', anulada, 'motivo', anulada_motivo) order by ocurrido_en)
              from novedades where ocurrido_en >= desde), '[]'::jsonb)
  );
end $$;

-- Carga una ronda: varias BR medidas a la misma hora.
--   p_items: [{"cliente_id": "uuid", "br": 8, "d": 0.85, "des": false, "obs": "..."}, ...]
--   p_gps (opcional): {"lat": -32.89, "lon": -68.68, "precision": 12}
-- Si el celular reintenta el mismo envío, lo repetido se ignora (cliente_id).
create or replace function app_cargar_ronda(p_clave text, p_por text, p_medido_en timestamptz,
                                            p_items jsonb, p_gps jsonb default null)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  k claves;
  it jsonb;
  b bocas;
  d numeric;
  por text := left(trim(p_por), 80);
  ronda uuid := gen_random_uuid();
  ev integer;
  nuevas integer := 0;
  repetidas integer := 0;
  n integer;
begin
  k := _clave(p_clave, array['carga', 'admin']);
  perform _limite(k.id);
  if por is null or char_length(por) < 2 then raise exception 'Falta el nombre de quien carga.'; end if;
  if p_medido_en is null then raise exception 'Falta la hora de la medición.'; end if;
  if p_medido_en > now() + interval '10 minutes' then raise exception 'La hora de la medición está en el futuro.'; end if;
  if p_medido_en < now() - interval '7 days' then raise exception 'La medición tiene más de 7 días: cargala con DIRCAS.'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'No hay mediciones para guardar.';
  end if;
  if jsonb_array_length(p_items) > 40 then raise exception 'Demasiadas bocas en una sola ronda.'; end if;

  ev := _evento_abierto(p_medido_en);
  for it in select * from jsonb_array_elements(p_items) loop
    select * into b from bocas where br = (it ->> 'br')::smallint;
    if b.br is null or not b.monitoreada then
      raise exception 'La BR % no está entre las bocas que se cargan.', it ->> 'br';
    end if;
    d := round((it ->> 'd')::numeric, 2);
    if d is null or d < 0 then raise exception 'BR %: falta la medida o es negativa.', b.br; end if;
    if d > b.profundidad_m then
      raise exception 'BR %: % m es más que la profundidad de la boca (% m). ¿Está en centímetros?',
        b.br, replace(d::text, '.', ','), replace(b.profundidad_m::text, '.', ',');
    end if;
    insert into mediciones (cliente_id, br, medido_en, distancia_m, desbordando, observacion, origen,
                            cargado_por, clave_id, ronda, gps_lat, gps_lon, gps_precision_m, evento_id)
    values ((it ->> 'cliente_id')::uuid, b.br, p_medido_en, d, coalesce((it ->> 'des')::boolean, false),
            _texto(it, 'obs', 300), 'manual', por, k.id, ronda,
            (p_gps ->> 'lat')::double precision, (p_gps ->> 'lon')::double precision,
            (p_gps ->> 'precision')::real, ev)
    on conflict (cliente_id) do nothing;
    get diagnostics n = row_count;
    if n = 1 then nuevas := nuevas + 1; else repetidas := repetidas + 1; end if;
  end loop;
  return jsonb_build_object('guardadas', nuevas, 'repetidas', repetidas, 'evento', ev,
                            'recibido', (extract(epoch from now()) * 1000)::bigint);
end $$;

-- Carga una novedad (planes, desbordes, avisos).
--   p_n: {"cliente_id": "uuid", "tipo": "b_pedido", "t": "2026-12-01T20:15:00-03:00",
--         "br": 33, "caudal": 197, "rpm": 1100, "vol": null, "txt": "..."}
create or replace function app_cargar_novedad(p_clave text, p_por text, p_n jsonb)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  k claves;
  por text := left(trim(p_por), 80);
  t timestamptz := (p_n ->> 't')::timestamptz;
  ev integer;
  n integer;
begin
  k := _clave(p_clave, array['carga', 'admin']);
  perform _limite(k.id);
  if por is null or char_length(por) < 2 then raise exception 'Falta el nombre de quien carga.'; end if;
  if t is null then raise exception 'Falta la hora.'; end if;
  if t > now() + interval '10 minutes' then raise exception 'La hora está en el futuro.'; end if;
  if t < now() - interval '7 days' then raise exception 'La novedad tiene más de 7 días: cargala con DIRCAS.'; end if;
  ev := _evento_abierto(t);
  insert into novedades (cliente_id, tipo, ocurrido_en, br, caudal_ls, rpm, volumen_m3, texto,
                         origen, cargado_por, clave_id, evento_id)
  values ((p_n ->> 'cliente_id')::uuid, p_n ->> 'tipo', t, (p_n ->> 'br')::smallint,
          (p_n ->> 'caudal')::numeric, (p_n ->> 'rpm')::integer, (p_n ->> 'vol')::numeric,
          _texto(p_n, 'txt', 500), 'manual', por, k.id, ev)
  on conflict (cliente_id) do nothing;
  get diagnostics n = row_count;
  return jsonb_build_object('guardada', n = 1, 'evento', ev);
end $$;

-- Anula una carga (nunca se borra). Con clave «admin», cualquiera.
-- Con clave «carga», sólo lo que cargó esa misma persona con esa clave en las últimas 2 horas.
create or replace function app_anular(p_clave text, p_por text, p_que text, p_id bigint, p_motivo text)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  k claves;
  por text := left(trim(p_por), 80);
  motivo text := left(trim(p_motivo), 300);
  n integer;
begin
  k := _clave(p_clave, array['carga', 'admin']);
  if por is null or char_length(por) < 2 then raise exception 'Falta el nombre de quien anula.'; end if;
  if motivo is null or char_length(motivo) < 3 then raise exception 'Falta el motivo.'; end if;
  if p_que = 'medicion' then
    update mediciones set anulada = true, anulada_en = now(), anulada_por = por, anulada_motivo = motivo
     where id = p_id and not anulada
       and (k.tipo = 'admin' or (clave_id = k.id and cargado_por = por and recibido_en > now() - interval '2 hours'));
  elsif p_que = 'novedad' then
    update novedades set anulada = true, anulada_en = now(), anulada_por = por, anulada_motivo = motivo
     where id = p_id and not anulada
       and (k.tipo = 'admin' or (clave_id = k.id and cargado_por = por and recibido_en > now() - interval '2 hours'));
  else
    raise exception 'Hay que indicar «medicion» o «novedad».';
  end if;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'No se pudo anular: no existe, ya estaba anulada o no la cargaste vos en las últimas 2 horas.'; end if;
  return jsonb_build_object('anulada', true);
end $$;

-- ---------------------------------------------------------------------
-- Administración: sólo desde el SQL Editor de Supabase (no están abiertas a internet)
-- ---------------------------------------------------------------------

-- Crea una clave y la muestra UNA sola vez. Ejemplo:
--   select crear_clave('carga', 'Cuadrillas AySAM');
create or replace function crear_clave(p_tipo text, p_etiqueta text)
returns text
language plpgsql security definer set search_path = public, extensions as $$
declare
  letras constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';  -- sin 0/O, 1/I/L
  b bytea := gen_random_bytes(12);
  c text := '';
begin
  for i in 0..11 loop
    c := c || substr(letras, (get_byte(b, i) % 31) + 1, 1);
  end loop;
  insert into claves (tipo, etiqueta, hash) values (p_tipo, p_etiqueta, crypt(c, gen_salt('bf', 8)));
  return substr(c, 1, 4) || '-' || substr(c, 5, 4) || '-' || substr(c, 9, 4);
end $$;

-- Da de baja una clave (deja de servir en el acto). Ejemplo: select baja_clave(3);
create or replace function baja_clave(p_id smallint)
returns void
language sql security definer set search_path = public as $$
  update claves set activa = false, dada_de_baja_en = now() where id = p_id;
$$;

-- Abre y cierra eventos a mano. Ejemplos:
--   select abrir_evento('Tormenta del 15/01/2027');
--   select cerrar_evento();
create or replace function abrir_evento(p_nombre text, p_inicio timestamptz default now())
returns integer
language sql security definer set search_path = public as $$
  insert into eventos (nombre, inicio) values (p_nombre, p_inicio) returning id;
$$;

create or replace function cerrar_evento(p_fin timestamptz default now())
returns void
language sql security definer set search_path = public as $$
  update eventos set fin = p_fin where fin is null;
$$;

-- Planilla con las columnas de la de DIRCAS (para mirar o exportar desde el SQL Editor).
create view planilla with (security_invoker = true) as
select to_char(m.medido_en at time zone 'America/Argentina/Mendoza', 'DD/MM/YYYY') as fecha,
       to_char(m.medido_en at time zone 'America/Argentina/Mendoza', 'HH24:MI')    as hora,
       'BR ' || m.br                                   as boca,
       b.progresiva_m                                  as progresiva_m,
       b.nivel_critico_m                               as nivel_critico_m,
       m.distancia_m                                   as nivel_medido_m,
       m.distancia_m - b.nivel_critico_m               as delta_m,
       b.plan                                          as plan,
       concat_ws(' · ', case when m.desbordando then 'Desbordando' end, m.observacion) as observaciones,
       m.cargado_por, m.origen, e.nombre as evento, m.id
  from mediciones m
  join bocas b using (br)
  left join eventos e on e.id = m.evento_id
 where not m.anulada
 order by m.medido_en, b.progresiva_m;
revoke all on planilla from anon, authenticated;

-- ---------------------------------------------------------------------
-- Permisos de las funciones. Por defecto PostgreSQL deja ejecutar
-- cualquier función a todos: se cierra todo y se abre sólo lo de la app.
-- ---------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function app_latido()                                          to anon, authenticated;
grant execute on function app_entrar(text)                                      to anon, authenticated;
grant execute on function app_datos(text, timestamptz)                          to anon, authenticated;
grant execute on function app_cargar_ronda(text, text, timestamptz, jsonb, jsonb) to anon, authenticated;
grant execute on function app_cargar_novedad(text, text, jsonb)                 to anon, authenticated;
grant execute on function app_anular(text, text, text, bigint, text)            to anon, authenticated;
