#!/bin/bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run this script with sudo:"
  echo "sudo bash ./deployment/setup-nginx-security.sh"
  exit 1
fi

timestamp="$(date +%Y%m%d%H%M%S)"
nginx_conf="/etc/nginx/nginx.conf"
security_conf="/etc/nginx/conf.d/security-hardening.conf"
had_security_conf=false

if [[ -f "$security_conf" ]]; then
  cp -a "$security_conf" "${security_conf}.bak.${timestamp}"
  had_security_conf=true
fi

if ! grep -Eq '^[[:space:]]*include[[:space:]]+/etc/nginx/conf\.d/\*\.conf;' "$nginx_conf"; then
  echo "Expected /etc/nginx/conf.d/*.conf to be included from nginx.conf."
  echo "Add it inside the http block, then rerun this script."
  exit 1
fi

nginx_packages=()
for package in nginx nginx-common nginx-core nginx-full nginx-light nginx-extras; do
  if dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null | grep -qx installed; then
    nginx_packages+=("$package")
  fi
done

if [[ "${#nginx_packages[@]}" -eq 0 ]]; then
  echo "Could not identify an installed nginx package to update."
  exit 1
fi

apt-get update
apt-get install -y --only-upgrade "${nginx_packages[@]}"
apt-get install -y libnginx-mod-http-headers-more-filter

install -m 0644 "$(dirname "$0")/nginx-security.conf" "$security_conf"

if ! nginx -t; then
  if [[ "$had_security_conf" == true ]]; then
    cp -a "${security_conf}.bak.${timestamp}" "$security_conf"
  else
    rm -f "$security_conf"
  fi
  echo "nginx configuration validation failed; restored the previous security config."
  exit 1
fi

if ! nginx -T 2>&1 | grep -F "$security_conf" >/dev/null; then
  if [[ "$had_security_conf" == true ]]; then
    cp -a "${security_conf}.bak.${timestamp}" "$security_conf"
  else
    rm -f "$security_conf"
  fi
  echo "nginx did not load $security_conf; refusing to reload."
  exit 1
fi

systemctl reload nginx

nginx -v
apt-cache policy "${nginx_packages[@]}"
echo "Nginx security hardening installed and reloaded."
