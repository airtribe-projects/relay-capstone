#!/usr/bin/env bash
# Monitoring for the hosted trial's VPS (REQ-800, D-3330). Run from the repository root:
#   bash deploy/hosted-trial/vps/monitor/monitor.sh up       start or update it
#   bash deploy/hosted-trial/vps/monitor/monitor.sh status   services, memory, scrape targets
#   bash deploy/hosted-trial/vps/monitor/monitor.sh logs     follow its own logs
#   bash deploy/hosted-trial/vps/monitor/monitor.sh down     stop it; the data volumes stay
# The Grafana login lives in one file outside the repository, made on the first run and kept
# after: RELAY_MONITOR_ENV, default ~/.config/relay-trial/monitor.env (mode 600).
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

compose() {
  docker compose -p "$PROJECT" -f "$COMPOSE_FILE_PATH" --env-file "$ENV_FILE" "$@"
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
    url=$(sed -n 's/^RELAY_MONITOR_URL=//p' "$ENV_FILE" | tail -n 1)
    [[ "$url" =~ ^https?://[^/]+/grafana/$ ]] ||
      die "set RELAY_MONITOR_URL in $ENV_FILE to the trial's address with /grafana/, such as https://trial.example.com/grafana/"
    # A running stack already holds its share, so only a first start is checked.
    if [ -z "$(compose ps -q 2>/dev/null)" ] && [ -r /proc/meminfo ]; then
      avail=$(available_mb)
      [ "$avail" -ge "$MIN_AVAILABLE_MB" ] ||
        die "only ${avail} MB available, under ${MIN_AVAILABLE_MB} MB; not starting (RELAY_MONITOR_MIN_AVAILABLE_MB overrides)"
    fi
    compose pull --quiet
    compose up -d --wait --remove-orphans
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
  *) die "usage: monitor.sh up|status|logs|down" ;;
esac
