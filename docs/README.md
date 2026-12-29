# Documentation

This directory contains the maintained project documentation. The root [`README.md`](../README.md) is the entry point; the pages below cover the individual applications, libraries, API surface, delivery assets, and runtime deployment variables.

## Features

- [Year activity, plans, and collection statistics](./statistics.md)

- [User profiles and uploaded avatars](./user-profiles.md)
- [Photo import and independent Ollama vision setup](./photo-import.md)

- [Default collection owners](./default-collection-owners.md)
- [External metadata provider contract](./external-metadata-provider-contract.md)
- [Album/book discovery and planned provider coverage benchmark](./metadata-provider.md#search-and-diagnostics)

## Development

- [Development workflow](./development.md)
- [Keep MCP tools and contract tests in sync with every REST API change](./mcp.md#keeping-mcp-in-sync-with-the-rest-api).
  Run `npm run nx -- run mcp:test` before merging.

## Applications

- [Client](./client.md)
- [Health](./health.md)
- [Login](./login.md)
- [Server](./server.md)
- [Collection search: GET and JSON POST with interchangeable cursors](./server.md#collection-search)
- [Duplicate checks: GET and JSON POST identity lookups](./server.md#duplicate-checks)
- [Tracking deletes and source permissions](./server.md#tags-and-tracking)
- [MCP server: stdio setup, authentication, and tools](./mcp.md) and [write compatibility](./mcp.md#write-compatibility)
- [Metadata provider](./metadata-provider.md)
- [Server API reference](../apps/server/public/server-api.yaml)
- [Development proxy](./dev-proxy.md)
- [Collection E2E (Playwright) and browser installation](./collection-e2e.md)

## Libraries

- [Components](./components.md)
- [Services](./services.md)
- [Shared](./shared.md)
- [Node](./node.md)
- [Public assets](./public-assets.md)

## Delivery

- [Release packaging, rolling snapshots, and publication recovery](./release.md)
- [Docker deployment](./docker.md)
- [Android wrapper, manual updates, and opt-in launch checks](./android.md)

Keep this tree aligned with the workspace whenever responsibilities, build scripts, routes, or runtime requirements change.
