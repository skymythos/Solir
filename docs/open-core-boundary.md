# Open-core boundary

Solir runs locally with a user-controlled daemon, agent profiles, session history, sandboxed execution and optional connections to external services. See the [architecture](architecture.md) and [relay guide](../deploy/byo-relay/README.md).

| Capability | Local Solir | Managed enterprise scope |
| --- | --- | --- |
| Execution and recovery | A user-operated host and local persisted history | Managed clusters, failover and unattended operation |
| Identity and credentials | Host credential storage and paired devices | Organization identity, offboarding and centrally administered policies |
| Controls | Project grants, local approvals and audit records | Organization-wide roles, retention, reporting and budget controls |
| Knowledge | Local project memory, artifacts and agent profiles | Shared repositories with enterprise authorization |

This table describes the product boundary. Enterprise deployment features depend on the service a team operates.

## Profile export

`slr agent list` lists profiles. `slr agent export <id>` prints one profile as JSON. Review its instructions and other user-authored fields before sharing. The export is scoped to the profile. Session history, host credentials and workspace files remain on the host.
