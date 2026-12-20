# Solir BYO-Relay (Self-Hosted Iroh Relay — `INV-13` Zero Cloud Lock-In)

By default, Solir connects desktop and mobile clients directly over local LAN mDNS and `iroh` 1.x QUIC P2P with **zero dependency on any official centralized cloud server**.

If you need cross-network connectivity behind strict corporate NATs, deploy a stateless private `iroh-relay` on your own VPS with one command:

```bash
docker compose up -d
```

Then configure your desktop `solird` daemon to advertise your private relay:

```bash
export SOLIR_IROH_RELAY_URL="https://relay.your-domain.com"
solird --resident
```

All end-to-end traffic is encrypted using Hybrid Post-Quantum E2EE (`X25519 + ML-KEM-1024` + `HKDF-SHA256` + `AES-256-GCM`). The relay forwards opaque ciphertext frames only and can never inspect session payloads.
