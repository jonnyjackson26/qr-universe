#!/bin/sh
# Writes .env with fresh secrets. Usage: ./setup.sh https://qr.example.com
set -eu
cd "$(dirname "$0")"
if [ -e .env ]; then
  echo ".env already exists. Delete it first if you want to start over (your database keeps its old passwords)."
  exit 1
fi
url="${1:-http://localhost:3000}"
url="${url%/}"
case "$url" in
  http://*[!A-Za-z0-9.:/_-]*|https://*[!A-Za-z0-9.:/_-]*) echo "That address has characters it can't have: $url"; exit 1 ;;
  http://?*|https://?*) ;;
  *) echo "Start the address with https://"; exit 1 ;;
esac
secret() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
umask 077
sed \
  -e "s|^PUBLIC_URL=.*|PUBLIC_URL=$url|" \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(secret)|" \
  -e "s|^AUTH_DB_PASSWORD=.*|AUTH_DB_PASSWORD=$(secret)|" \
  -e "s|^AUTH_JWT_SECRET=.*|AUTH_JWT_SECRET=$(secret)|" \
  -e "s|^CRON_SECRET=.*|CRON_SECRET=$(secret)|" \
  .env.example > .env
echo "Wrote .env for $url"
echo "Next: docker compose up -d --build"
