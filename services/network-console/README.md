# Network Console

Local dashboard for remote-access orientation. `src/server.ts` defines the bind
rules and environment variables. `test/local-network.test.ts` checks the Host
allowlist and the website probe.

## Security

The dashboard has no application-level authentication. Binding to the Tailscale
address plus tailnet ACLs is the access boundary. The page shows the hostname,
Tailscale addresses, listening ports, and process names and PIDs. Use
`BIND_HOST=0.0.0.0` only when LAN exposure is intentional. Do not start, stop, or
change the installed system service while you develop or verify.

## Systemd

`ops/install-systemd.sh` generates and installs a machine-local systemd unit that runs the service on port 80 with only `CAP_NET_BIND_SERVICE` added for low-port binding. It is a local VM service, not a Railway deployment.

Install and enable it at VM boot:

```bash
ops/install-systemd.sh
```

The unit requires `tailscaled.service`, starts after network readiness, and retries every 5 seconds if Tailscale is not ready when the VM boots.

The checked-in `.service` files are public-safe examples. Use the install scripts so the real unit is generated with the current repo path, user, and pnpm executable on the VM.

Without sudo, install the user service:

```bash
ops/install-user-service.sh
```

This starts the dashboard on the Tailscale address at `http://<tailscale-domain>/`. For guaranteed VM boot before any login session, prefer the system service above.

The user service also binds port 80. It requires the service user to have host-level permission for low-port binding.

### Unit rename migration

Before installing the renamed unit on a host that still runs
`tailscale-port-dashboard.service`, stop and disable that old unit so it cannot
compete for port 80:

```bash
sudo systemctl disable --now tailscale-port-dashboard.service
ops/install-systemd.sh
```

For a user-level installation, use the corresponding
`tailscale-port-dashboard.user.service` and `ops/install-user-service.sh`
commands. The network endpoint remains the same; only the local unit identity
changes. Roll back by stopping the new `network-console` unit and re-enabling
the previous unit from the prior checkout.
