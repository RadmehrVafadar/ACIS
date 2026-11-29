#!/bin/sh
# Dedicated IPv4 GCE studio VM, using Docker's iptables backend.
set -eu
ensure_rule() {
    chain=$1
    shift
    iptables -w -C "$chain" "$@" 2>/dev/null || iptables -w -I "$chain" 1 "$@"
}
for bridge in 'br+' docker0; do
    # The GCE metadata address also serves the VM's DNS resolver.
    for protocol in tcp udp; do
        ensure_rule DOCKER-USER -i "$bridge" -d 169.254.0.0/16 -p "$protocol" ! --dport 53 -j REJECT
    done
    ensure_rule INPUT -i "$bridge" -m conntrack --ctstate NEW -j REJECT
done
