# Backend roadmap

This is a proposal, not a list of shipped features. The next three milestones share one goal: let a second team operate XINGYU and verify its behavior without help from the original developer.

## 1. A reproducible first deployment

**Problem.** A new operator must understand several database roles and two similarly named migration commands before connecting the first client.

- Exercise an empty installation and an upgrade from a previous release in isolated CI.
- Make the doctor report distinguish database reachability, missing extensions, role mismatch, unapplied SQL and inaccessible blob storage.
- Provide an export and restore drill that compares document versions, attachments and permissions.

**Exit criterion.** A clean host can start an instance, connect a client, write and retrieve a document, then restore it into a second instance with the same visibility rules.

## 2. Stable contracts for third-party clients

**Problem.** Integrators need a predictable way to discover capabilities and handle version changes.

- Compare the live OpenAPI specification, MCP tool schemas and event payloads against versioned contracts.
- Publish short Python and TypeScript examples for scoped search, optimistic document updates and resumable event streams.
- Return stable machine-readable error codes alongside English messages. Document retry behavior for each write.

**Exit criterion.** A client built against the previous release can perform those workflows against the next release, or a compatibility report identifies every required change.

## 3. Reliable unattended collaboration

**Problem.** A disconnected relay or repeated delivery can leave work ambiguous.

- Test duplicate claims, expired leases, lost acknowledgments and interrupted handoffs under controlled failures.
- Correlate a task with its dispatch attempts, approvals, document changes and final evidence.
- Measure retrieval quality separately for English, Chinese and mixed-language queries. Include denied-access examples and citation accuracy.

**Exit criterion.** Replaying a delivery causes no duplicate completed action. Operators can explain any task transition and verify that no restricted document appeared in search results.
