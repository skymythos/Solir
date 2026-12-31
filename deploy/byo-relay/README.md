# Self-host an iroh relay for Solir

Skip this setup for local projects, coding agents and [SSH workspaces](../../docs/user-guide.md#work-on-another-machine). An iroh relay helps peers reach each other when a direct network path is unavailable. If your team already operates one, ask for its HTTPS base URL and [go straight to the Mac setup](#start-solir-with-a-relay-url).

**Current support.** The macOS app accepts a relay URL at launch and includes it in its native pairing ticket. The desktop settings page has no pairing or relay editor. You can check the server independently, but this build has no end-to-end relay test in the UI. Check that your companion client supports the pairing workflow you need before renting a server.

## Deploy the server

Follow [Run your own relay](https://docs.iroh.computer/iroh-services/relays/self-hosted) on the iroh documentation site. It covers binary and container installation, a sample TLS configuration and a health check. The walkthrough is community-maintained. Match the configuration to the release you install.

1. Point a DNS name such as `relay.example.org` at the server's public IP. Check that the service can bind the addresses in the guide and that clients can reach HTTPS on TCP 443.
2. Install a compatible, patched `iroh-relay` release. For the binary setup, save the guide's **Basic configuration** as `/etc/iroh-relay/config.toml`. Replace the example hostname and certificate contact. Give the service account write access to the certificate directory and preserve it across restarts.
3. Decide who can use the relay **before exposing it**. The upstream default allows everyone. For a private service, review [iroh's access controls](https://github.com/n0-computer/iroh/blob/main/iroh-relay/README.md#access-control) and restrict access to your clients. If you use an endpoint allowlist, recheck it after restarting Solir. The desktop creates a new endpoint identity at launch. Keep credentials out of the URL shared in pairing tickets.
4. Run the binary on the server with the configuration file. Check the startup logs for bind errors and certificate issuance. For ongoing use, run the same command under your service manager.

   ```sh
   iroh-relay --config-path /etc/iroh-relay/config.toml
   ```

The [Compose example](docker-compose.yml) publishes ports and mounts a data directory. It uses a floating image tag and supplies no hostname, TLS configuration or access policy. If you use Docker, pin a release, mount your configuration, point the container at it and match the published ports to the configured listeners.

## Check the service from the Mac

Replace the example hostname everywhere below. Run this from the network where you plan to use the relay.

```sh
curl --fail --show-error --write-out '\nHTTP %{http_code}\n' https://relay.example.org/healthz
```

Look for **HTTP 200** and a JSON body with `"status":"ok"`. A sign-in page or proxy landing page means you reached a different handler. If DNS fails, check the hostname and address records. For a timeout, check the listener and firewall. For a certificate error, check the hostname, certificate directory and issuance logs. Resolve the error before continuing.

## Start Solir with a relay URL

Quit Solir completely. In Terminal, start the installed app with the **base URL**. Leave off `/healthz`.

```sh
SOLIR_IROH_RELAY_URL=https://relay.example.org \
  /Applications/Solir.app/Contents/MacOS/Solir
```

This sets the variable for that launch only. Starting `solird --resident` separately will not configure an existing desktop app. To return to the default, quit this instance and reopen Solir from Applications.

## Check what actually worked

| Observation | What it establishes |
| --- | --- |
| The health check returns 200 | The HTTPS health endpoint is reachable from this network. |
| **Settings → Remote & Devices** shows **Local Direct** | The settings view has no relay URL from the local service. It can display this even when the desktop received the variable. |
| A supported companion exchanges data across networks | The devices can communicate. A direct path may still have carried the traffic. |

To confirm relay use, correlate a test exchange with traffic for the intended peers in the relay's logs or metrics. If you only have a health response or a pairing ticket, the device path remains unverified.

[Return to the desktop manual](../../docs/user-guide.md)
