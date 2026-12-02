-- =====================================================================
-- Capas del mapa (calles, Ramo 12, recorridos de los planes).
-- Viven en la base, detrás de la clave, para que el sitio publicado no
-- lleve ningún dato. La app las pide una vez y las guarda en el celular.
-- Se corre después de 01_esquema.sql. No contiene datos.
-- =====================================================================

create table capas (
  nombre         text primary key check (nombre in ('calles', 'planes')),
  datos          jsonb not null,
  fuente         text,
  actualizado_en timestamptz not null default now()
);
alter table capas enable row level security;
revoke all on capas from anon, authenticated;

-- Devuelve {"version": <ms>, "calles": [...], "planes": {...}}.
-- Si la app ya tiene la misma versión (p_version), devuelve sólo {"version": ...}.
create or replace function app_capas(p_clave text, p_version bigint default null)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v bigint;
begin
  perform _clave(p_clave, array['carga', 'visor', 'admin']);
  select (extract(epoch from max(actualizado_en)) * 1000)::bigint into v from capas;
  if v is not null and v = p_version then
    return jsonb_build_object('version', v);
  end if;
  return jsonb_build_object('version', v)
      || coalesce((select jsonb_object_agg(nombre, datos) from capas), '{}'::jsonb);
end $$;

revoke execute on function app_capas(text, bigint) from public, anon, authenticated;
grant execute on function app_capas(text, bigint) to anon, authenticated;
