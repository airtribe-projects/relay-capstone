#!/usr/bin/env bash
# Monitoring for the hosted trial's VPS (REQ-800, D-3330). Run from the repository root:
#   bash deploy/hosted-trial/vps/monitor/monitor.sh up       start or update it
#   bash deploy/hosted-trial/vps/monitor/monitor.sh status   services, memory, scrape targets
#   bash deploy/hosted-trial/vps/monitor/monitor.sh logs     follow its own logs
#   bash deploy/hosted-trial/vps/monitor/monitor.sh down     stop it; the data volumes stay
#   bash deploy/hosted-trial/vps/monitor/monitor.sh auth-code   the latest Authelia one-time code
#   bash deploy/hosted-trial/vps/monitor/monitor.sh test-alert  send a test alert through Alertmanager
# The logins live in one file outside the repository, made on the first run and kept after:
# RELAY_MONITOR_ENV, default ~/.config/relay-trial/monitor.env (mode 600). Authelia's users file
# sits beside it (authelia-users.yml), holding only the password's argon2id hash.
set -euo pipefail

PROJECT=relay-monitor
COMPOSE_FILE_PATH=deploy/hosted-trial/vps/monitor/compose.yaml
ENV_FILE=${RELAY_MONITOR_ENV:-${HOME:?set HOME or RELAY_MONITOR_ENV}/.config/relay-trial/monitor.env}
# Below this much available memory on the host, up refuses: the other sites come first.
MIN_AVAILABLE_MB=${RELAY_MONITOR_MIN_AVAILABLE_MB:-900}

die() {
  echo "monitor.sh: $*" >&2
  exit 1
}

[ -f "$COMPOSE_FILE_PATH" ] || die "run it from the repository root"
command -v docker >/dev/null || die "docker is not installed"
case "$ENV_FILE" in /*) ;; *) die "RELAY_MONITOR_ENV must be an absolute path, outside the repository" ;; esac

AUTH_USERS=${RELAY_MONITOR_AUTH_USERS:-$(dirname "$ENV_FILE")/authelia-users.yml}
# The multi stack's env file, whose mail sender Alertmanager borrows unless monitor.env names one.
MAIL_ENV=${RELAY_MONITOR_MAIL_ENV:-$(dirname "$ENV_FILE")/multi.env}
ROLE_SQL=deploy/hosted-trial/vps/monitor/monitor-role.sql
PROBES=${RELAY_MONITOR_PROBES:-$(dirname "$ENV_FILE")/probe-targets.json}
AUTHELIA_IMAGE=$(sed -n 's/^ *image: \(authelia\/authelia:[^ ]*\)$/\1/p' "$COMPOSE_FILE_PATH")

setting() {
  [ -f "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1
}

mail_setting() {
  [ -f "$MAIL_ENV" ] && sed -n "s/^$1=//p" "$MAIL_ENV" | tail -n 1
}

unquote() {
  local v=$1
  case "$v" in \"*\") v=${v#\"} v=${v%\"} ;; \'*\') v=${v#\'} v=${v%\'} ;; esac
  printf '%s' "$v"
}

# Alertmanager's sender, into SMTP_HOST, SMTP_USER, SMTP_FROM, SMTP_PASSWORD, SMTP_TLS and SMTP_IMPLICIT_TLS. When
# monitor.env names ALERT_SMTP_SMARTHOST, all of it comes from monitor.env; otherwise all of it
# comes from the multi stack's RELAY_SMTP_URL (smtp[s]://[user@]host[:port], read the way the
# worker reads it), RELAY_EMAIL_CHANNEL_CREDENTIAL, RELAY_EMAIL_FROM and RELAY_SMTP_REQUIRE_TLS.
# Never a mix, so one host's key can't go to another. Multi's values are handed over at start,
# not copied, so a rotated key needs no second edit.
mail_sender() {
  SMTP_HOST=$(unquote "$(setting ALERT_SMTP_SMARTHOST || true)")
  if [ -n "$SMTP_HOST" ]; then
    SMTP_USER=$(unquote "$(setting ALERT_SMTP_USERNAME || true)")
    SMTP_FROM=$(unquote "$(setting ALERT_EMAIL_FROM || true)")
    SMTP_PASSWORD=$(unquote "$(setting ALERT_SMTP_PASSWORD || true)")
    SMTP_TLS=$(unquote "$(setting ALERT_SMTP_REQUIRE_TLS || true)")
    SMTP_IMPLICIT_TLS=false
  else
    local url scheme
    url=$(unquote "$(mail_setting RELAY_SMTP_URL || true)")
    scheme=${url%%://*}
    url=${url#*://}
    SMTP_USER=""
    case "$url" in *@*) SMTP_USER=${url%%@*} url=${url#*@} ;; esac
    # postmaster%40mg.example.com -> postmaster@mg.example.com
    SMTP_USER=$(printf '%b' "${SMTP_USER//%/\\x}")
    SMTP_HOST=${url%%[/?]*}
    case "$SMTP_HOST" in
      '' | *:*) ;;
      *) [ "$scheme" = smtps ] && SMTP_HOST=$SMTP_HOST:465 || SMTP_HOST=$SMTP_HOST:587 ;;
    esac
    SMTP_FROM=$(unquote "$(mail_setting RELAY_EMAIL_FROM || true)")
    SMTP_PASSWORD=$(unquote "$(mail_setting RELAY_EMAIL_CHANNEL_CREDENTIAL || true)")
    SMTP_TLS=$(unquote "$(mail_setting RELAY_SMTP_REQUIRE_TLS || true)")
    # Alertmanager guesses TLS-first only on 465, so smtps on another port must say so.
    [ "$scheme" = smtps ] && SMTP_IMPLICIT_TLS=true || SMTP_IMPLICIT_TLS=false
  fi
  # "Relay <apps@example.com>" -> apps@example.com
  case "$SMTP_FROM" in *'<'*'>'*) SMTP_FROM=${SMTP_FROM##*<} SMTP_FROM=${SMTP_FROM%%>*} ;; esac
  SMTP_TLS=${SMTP_TLS:-true}
}

# The public addresses blackbox_exporter checks (D-3334): the landing page, the console, the api's
# readiness and Authelia's portal, all on RELAY_MONITOR_URL's origin. Written over the old file
# rather than replaced, so Prometheus's bind mount keeps seeing it.
write_probes() {
  local origin=$1
  printf '[{"targets":["%s/","%s/console/","%s/ready","%s/authelia/api/health"]}]\n' \
    "$origin" "$origin" "$origin" "$origin" >"$PROBES"
  chmod 644 "$PROBES"
}

# The same checks alertmanager-start.sh makes, here so a bad value stops `up` with the reason
# instead of a container that restarts with it in its log.
check_mail() {
  local to
  to=$(unquote "$(setting ALERT_EMAIL_TO || true)")
  [ -n "$to" ] || return 0
  mail_sender
  [ -n "$SMTP_HOST" ] && [ -n "$SMTP_FROM" ] ||
    die "ALERT_EMAIL_TO is set, but there's no sender: set ALERT_SMTP_SMARTHOST and ALERT_EMAIL_FROM in $ENV_FILE, or RELAY_SMTP_URL and RELAY_EMAIL_FROM in $MAIL_ENV"
  [[ "$to" =~ ^[A-Za-z0-9@.:_+,-]+$ ]] || die "ALERT_EMAIL_TO takes addresses separated by commas, with no spaces"
  [[ "$SMTP_FROM" =~ ^[A-Za-z0-9@.:_+-]+$ ]] || die "the sender address ($SMTP_FROM) has a character Alertmanager's config can't take"
  [[ "$SMTP_HOST" =~ ^[A-Za-z0-9.-]+:[0-9]+$ ]] || die "the mail host should be host:port, not $SMTP_HOST"
  [[ "$SMTP_USER" =~ ^[A-Za-z0-9@.:_+-]*$ ]] || die "the mail user name has a character Alertmanager's config can't take"
  [[ "$SMTP_TLS" =~ ^(true|false)$ ]] || die "the mail sender's REQUIRE_TLS should be true or false"
}

compose() {
  # The public origin and host come from RELAY_MONITOR_URL: Prometheus and Alertmanager build
  # their links from the first, and Authelia's cookie and portal address from the second.
  local url origin
  url=$(setting RELAY_MONITOR_URL || true)
  origin=${url%/grafana/}
  mail_sender
  RELAY_MONITOR_ORIGIN=$origin RELAY_MONITOR_DOMAIN=${origin#*://} RELAY_MONITOR_AUTH_USERS=$AUTH_USERS \
    RELAY_MONITOR_PROBES=$PROBES \
    ALERT_EMAIL_TO=$(unquote "$(setting ALERT_EMAIL_TO || true)") \
    ALERT_SMTP_SMARTHOST=$SMTP_HOST ALERT_SMTP_USERNAME=$SMTP_USER ALERT_EMAIL_FROM=$SMTP_FROM \
    ALERT_SMTP_PASSWORD=$SMTP_PASSWORD ALERT_SMTP_REQUIRE_TLS=$SMTP_TLS ALERT_SMTP_IMPLICIT_TLS=$SMTP_IMPLICIT_TLS \
    docker compose -p "$PROJECT" -f "$COMPOSE_FILE_PATH" --env-file "$ENV_FILE" "$@"
}

# relay_monitor on each stack's database, for postgres_exporter: created if missing, its password
# set from monitor.env on every up (monitor-role.sql). The password goes over psql's stdin, never
# on a command line. A stack that isn't running is skipped; its exporter shows as down.
db_roles() {
  local password browse container
  password=$(setting RELAY_MONITOR_DB_PASSWORD)
  browse=$(setting RELAY_MONITOR_BROWSE_PASSWORD)
  [[ "$password" =~ ^[0-9a-f]{48}$ ]] || die "RELAY_MONITOR_DB_PASSWORD in $ENV_FILE should be 48 hex characters"
  [[ "$browse" =~ ^[0-9a-f]{48}$ ]] || die "RELAY_MONITOR_BROWSE_PASSWORD in $ENV_FILE should be 48 hex characters"
  local stack
  SKIPPED=()
  for stack in trial multi; do
    if [ "$stack" = trial ]; then container=${RELAY_MONITOR_TRIAL_DB_CONTAINER:-relay-trial-postgres-1}; else container=${RELAY_MONITOR_MULTI_DB_CONTAINER:-relay-multi-postgres-1}; fi
    if [ -z "$(docker ps -q --filter "name=^${container}$")" ]; then
      # pgweb exits when it can't log in, which would fail `up --wait`; it starts with the next up.
      SKIPPED+=(--scale "pgweb-$stack=0")
      echo "monitor.sh: $container isn't running; its database exporter will show as down until you run monitor.sh up after starting it" >&2
      continue
    fi
    { printf '\\set pw %s\n\\set browse_pw %s\n' "$password" "$browse"; cat "$ROLE_SQL"; } |
      docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U relay -d relay >/dev/null ||
      die "couldn't set up relay_monitor and relay_browse on $container"
  done
}

make_env() {
  [ -f "$ENV_FILE" ] && return 0
  command -v openssl >/dev/null || die "openssl is needed to make the Grafana password"
  local password
  password=$(openssl rand -hex 24) || die "openssl couldn't make the Grafana password"
  [ ${#password} -eq 48 ] || die "openssl made a short Grafana password"
  (umask 077 && mkdir -p "$(dirname "$ENV_FILE")")
  local tmp="$ENV_FILE.tmp.$$"
  trap 'rm -f "$tmp"' EXIT
  (
    umask 077
    cat >"$tmp" <<ENV
# The VPS monitoring's settings, made by monitor.sh. The Grafana login is only here.
GRAFANA_ADMIN_USER=admin
# Grafana keeps no database between ups, so a new value here takes effect on the next up.
GRAFANA_ADMIN_PASSWORD=$password
# Grafana's public address, path included, such as https://trial.example.com/grafana/; the
# trial's edge sends /grafana/ to it once the trial's env file has RELAY_VPS_MONITOR=on.
# up refuses to start until it is set.
RELAY_MONITOR_URL=
# A loopback port too, for an SSH tunnel when the edge route is off.
RELAY_MONITOR_PORT=13000
# The two Relay stacks' Docker networks, which Prometheus joins to scrape them.
RELAY_MONITOR_TRIAL_NETWORK=relay-trial_default
RELAY_MONITOR_MULTI_NETWORK=relay-multi_default
ENV
  )
  mv "$tmp" "$ENV_FILE"
  trap - EXIT
  echo "Made $ENV_FILE (mode 600)."
}

# Appends a line, after a newline if an editor left the file without one at the end.
append_setting() {
  [ -s "$ENV_FILE" ] && [ -n "$(tail -c 1 "$ENV_FILE")" ] && printf '\n' >>"$ENV_FILE"
  printf '%s=%s\n' "$1" "$2" >>"$ENV_FILE"
}

# Settings added after an env file was first made are appended to it, so an older file keeps
# working: Authelia's three secrets and its user name.
add_missing() {
  local key value
  for key in AUTHELIA_SESSION_SECRET AUTHELIA_STORAGE_ENCRYPTION_KEY AUTHELIA_JWT_SECRET; do
    [ -n "$(setting "$key")" ] && continue
    value=$(openssl rand -hex 32) || die "openssl couldn't make $key"
    [ ${#value} -eq 64 ] || die "openssl made a short $key"
    append_setting "$key" "$value"
  done
  for key in RELAY_MONITOR_DB_PASSWORD RELAY_MONITOR_BROWSE_PASSWORD RELAY_MONITOR_PGWEB_PASSWORD; do
    [ -n "$(setting "$key")" ] && continue
    value=$(openssl rand -hex 24) || die "openssl couldn't make $key"
    [ ${#value} -eq 48 ] || die "openssl made a short $key"
    append_setting "$key" "$value"
  done
  # Where alerts are mailed; empty keeps them in Alertmanager's UI.
  grep -q '^ALERT_EMAIL_TO=' "$ENV_FILE" || append_setting ALERT_EMAIL_TO ''
  # Not a guessable name, so nobody can aim failed sign-ins at it.
  if [ -z "$(setting AUTHELIA_USER)" ]; then
    value=$(openssl rand -hex 4) || die "openssl couldn't make AUTHELIA_USER"
    append_setting AUTHELIA_USER "ops-$value"
  fi
}

# Authelia's one user, with a random password kept in the env file and only its hash in the users
# file. Deleting the file makes a new password on the next up. Sets USERS_MADE when it writes one,
# since a running Authelia keeps reading the file it started with.
USERS_MADE=
make_users() {
  [ -f "$AUTH_USERS" ] && return 0
  [ -n "$AUTHELIA_IMAGE" ] || die "couldn't find Authelia's image in $COMPOSE_FILE_PATH"
  local out password digest user domain
  # 32 MiB per check instead of the default 64, so a burst of sign-ins fits Authelia's cap.
  out=$(docker run --rm --network none "$AUTHELIA_IMAGE" authelia crypto hash generate argon2 \
    --memory 32768 --iterations 4 --parallelism 2 --random --random.length 32) ||
    die "Authelia couldn't hash a new password"
  password=$(printf '%s\n' "$out" | sed -n 's/^Random Password: //p')
  digest=$(printf '%s\n' "$out" | sed -n 's/^Digest: //p')
  [ ${#password} -eq 32 ] && [[ "$digest" == '$argon2id$'* ]] || die "Authelia's hash output wasn't understood"
  user=$(setting AUTHELIA_USER)
  domain=$(setting RELAY_MONITOR_URL)
  domain=${domain#*://}
  domain=${domain%%/*}
  local tmp="$AUTH_USERS.tmp.$$"
  trap 'rm -f "$tmp"' EXIT
  # Readable by the container's user, so the folder around it must be the owner's alone.
  if [ -n "$(find "$(dirname "$AUTH_USERS")" -maxdepth 0 -perm /077 2>/dev/null)" ]; then
    echo "monitor.sh: $(dirname "$AUTH_USERS") is open to others; run: chmod 700 $(dirname "$AUTH_USERS")" >&2
  fi
  (
    umask 022
    printf 'users:\n  %s:\n    displayname: "Ops"\n    email: "ops@%s"\n    password: "%s"\n' \
      "$user" "${domain:-localhost}" "$digest" >"$tmp"
  )
  mv "$tmp" "$AUTH_USERS"
  trap - EXIT
  sed -i '/^AUTHELIA_PASSWORD=/d' "$ENV_FILE"
  append_setting AUTHELIA_PASSWORD "$password"
  USERS_MADE=1
  echo "Made $AUTH_USERS; the Authelia login is AUTHELIA_USER and AUTHELIA_PASSWORD in $ENV_FILE."
}

available_mb() {
  awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo
}

case "${1:-}" in
  up)
    make_env
    if [ -n "$(find "$ENV_FILE" -perm /077 2>/dev/null)" ]; then
      echo "monitor.sh: $ENV_FILE is readable by others; run: chmod 600 $ENV_FILE" >&2
    fi
    # Grafana builds its links from this, so a missing one would send people to the wrong place.
    url=$(setting RELAY_MONITOR_URL)
    # https and no port: Authelia sets its cookie on this host and refuses a plain-http portal.
    [[ "$url" =~ ^https://[A-Za-z0-9.-]+/grafana/$ ]] ||
      die "set RELAY_MONITOR_URL in $ENV_FILE to the trial's https address with /grafana/ and no port, such as https://trial.example.com/grafana/"
    add_missing
    check_mail
    write_probes "${url%/grafana/}"
    make_users
    db_roles
    # A running stack already holds its share, so only a first start is checked.
    if [ -z "$(compose ps -q 2>/dev/null)" ] && [ -r /proc/meminfo ]; then
      avail=$(available_mb)
      [ "$avail" -ge "$MIN_AVAILABLE_MB" ] ||
        die "only ${avail} MB available, under ${MIN_AVAILABLE_MB} MB; not starting (RELAY_MONITOR_MIN_AVAILABLE_MB overrides)"
    fi
    compose pull --quiet
    compose up -d --wait --remove-orphans "${SKIPPED[@]}"
    [ -z "$USERS_MADE" ] || compose up -d --wait --force-recreate authelia
    echo "Monitoring is up; Grafana on 127.0.0.1:$(grep -E '^RELAY_MONITOR_PORT=' "$ENV_FILE" | cut -d= -f2 || echo 13000)."
    ;;
  status)
    compose ps
    # Only this project's containers: with none named, docker stats lists the whole host.
    ids=$(compose ps -q)
    if [ -n "$ids" ]; then
      # shellcheck disable=SC2086
      docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}' $ids
    fi
    # Each scrape target and whether its last scrape worked.
    compose exec -T prometheus wget -qO- 'http://127.0.0.1:9090/api/v1/targets?state=active' |
      grep -oE '"scrapeUrl":"[^"]*"|"health":"[a-z]*"' | paste - - || true
    ;;
  logs) compose logs -f --tail 100 ;;
  down) compose down ;;
  # Registering a TOTP device asks for a one-time code, which Authelia writes to a file instead of
  # mailing it.
  auth-code) compose exec -T authelia tail -n 30 /data/notification.txt ;;
  # An alert that resolves itself in five minutes, to see a mail arrive.
  test-alert)
    compose exec -T alertmanager amtool alert add --alertmanager.url=http://127.0.0.1:9093 \
      alertname=MonitoringTestAlert severity=ticket stack=monitor \
      --annotation=summary="A test alert from monitor.sh; nothing is wrong." \
      --end="$(date -u -d '+5 minutes' +%Y-%m-%dT%H:%M:%SZ)"
    echo "Sent; it's mailed after Alertmanager's group wait (about 30 s) if ALERT_EMAIL_TO is set."
    ;;
  *) die "usage: monitor.sh up|status|logs|down|auth-code|test-alert" ;;
esac
