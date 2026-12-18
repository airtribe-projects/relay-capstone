#!/bin/sh
# Starts the VPS monitoring's Alertmanager (REQ-800, D-3333): fills alertmanager.yml's
# placeholders from the env into a config under /tmp, and puts the SMTP password in a file of its
# own there, so the password is never in a config Alertmanager prints or reloads from disk.
set -eu

out=/tmp/alertmanager
mkdir -p "$out"
umask 077

# Only plain address and host characters reach sed, so a value can't break out of the template.
check() {
  case "$2" in
    *[!A-Za-z0-9@.:_+-]*) echo "alertmanager-start: $1 has a character it can't use" >&2; exit 1 ;;
  esac
}

if [ -n "${ALERT_EMAIL_TO:-}" ]; then
  [ -n "${ALERT_SMTP_SMARTHOST:-}" ] && [ -n "${ALERT_EMAIL_FROM:-}" ] || {
    echo "alertmanager-start: ALERT_EMAIL_TO is set, so ALERT_SMTP_SMARTHOST and ALERT_EMAIL_FROM must be too" >&2
    exit 1
  }
  # Several recipients are separated by commas.
  check ALERT_EMAIL_TO "$(printf '%s' "$ALERT_EMAIL_TO" | tr , .)"
  check ALERT_EMAIL_FROM "$ALERT_EMAIL_FROM"
  check ALERT_SMTP_SMARTHOST "$ALERT_SMTP_SMARTHOST"
  check ALERT_SMTP_USERNAME "${ALERT_SMTP_USERNAME:-}"
  case "${ALERT_SMTP_REQUIRE_TLS:-true}" in true | false) ;; *) echo "alertmanager-start: ALERT_SMTP_REQUIRE_TLS is true or false" >&2; exit 1 ;; esac
  # No password means a sender that takes mail without logging in, such as a local mail sink.
  auth='/^ *smtp_auth_/d'
  if [ -n "${ALERT_SMTP_PASSWORD:-}" ]; then
    printf '%s' "$ALERT_SMTP_PASSWORD" >"$out/smtp-password"
    auth='s/^\( *smtp_auth_\)/\1/'
  fi
  implicit='/^ *smtp_force_implicit_tls/d'
  [ "${ALERT_SMTP_IMPLICIT_TLS:-false}" = true ] && implicit='s/^\( *smtp_force_implicit_tls\)/\1/'
  sed -e "$auth" -e "$implicit" -e "s|@@ALERT_EMAIL_TO@@|$ALERT_EMAIL_TO|g" \
    -e "s|@@ALERT_EMAIL_FROM@@|$ALERT_EMAIL_FROM|g" \
    -e "s|@@ALERT_SMTP_SMARTHOST@@|$ALERT_SMTP_SMARTHOST|g" \
    -e "s|@@ALERT_SMTP_USERNAME@@|${ALERT_SMTP_USERNAME:-}|g" \
    -e "s|@@ALERT_SMTP_REQUIRE_TLS@@|${ALERT_SMTP_REQUIRE_TLS:-true}|g" \
    /etc/alertmanager/alertmanager.yml >"$out/alertmanager.yml"
  echo "alertmanager-start: alerts are mailed to $ALERT_EMAIL_TO"
else
  sed -e '/# email-start/,/# email-end/d' /etc/alertmanager/alertmanager.yml >"$out/alertmanager.yml"
  echo "alertmanager-start: ALERT_EMAIL_TO is empty, so alerts show in the UI only"
fi
unset ALERT_SMTP_PASSWORD

exec /bin/alertmanager --config.file="$out/alertmanager.yml" "$@"
