#!/bin/bash
# Runs once, when the database is first created: gives the auth server its own
# login and schema. It cannot read the app's tables.
set -e
psql -v ON_ERROR_STOP=1 -v password="$AUTH_DB_PASSWORD" --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
create role supabase_auth_admin noinherit login password :'password';
create schema auth authorization supabase_auth_admin;
alter role supabase_auth_admin set search_path = 'auth';
SQL
