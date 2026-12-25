#!/bin/sh
# The nginx image runs this before nginx starts. Behind a TLS proxy every visitor reaches nginx from the
# proxy's address, and the limits per address (sign-in, sign-up) would be shared by everybody.
# VETMIND_TRUSTED_PROXY names the one proxy whose X-Forwarded-For is believed; empty = none:
#   gateway      a proxy on the Docker host itself (its requests come from the network's gateway)
#   10.0.0.5     a proxy on another machine
# Only the last entry counts (nginx's default, real_ip_recursive off): the proxy wrote it, the visitor the rest.
set -eu
conf="${TRUSTED_PROXY_CONF:-/etc/nginx/conf.d/00-trusted-proxy.conf}"
proxy="${VETMIND_TRUSTED_PROXY:-}"
rm -f "$conf"
[ -n "$proxy" ] || exit 0
if [ "$proxy" = gateway ]; then
    proxy="$(ip -4 route | awk '/^default/ { print $3; exit }')"
fi
# One address, never a range or a name: whoever is trusted can choose the address the limits see.
refuse() {
    echo "VETMIND_TRUSTED_PROXY must be \"gateway\" or one IPv4 address" >&2
    exit 1
}
case "$proxy" in *[!0-9.]* | 0.0.0.0) refuse ;; esac
printf '%s\n' "$proxy" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$' || refuse
printf 'set_real_ip_from %s;\nreal_ip_header X-Forwarded-For;\n' "$proxy" > "$conf"
echo "requests from $proxy: the client address is taken from X-Forwarded-For"
