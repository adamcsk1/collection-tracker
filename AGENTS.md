# Collection Tracker

OpenCode should use `.opencode/project-instructions.md` and `.opencode/review-instructions.md` as the source of truth for project rules and review rules.

For every REST API change, follow the [REST API and MCP parity rule](.opencode/project-instructions.md#rest-api-and-mcp-parity).

The GitHub Copilot files in `.github/` are bridge files only. They point Copilot at the `.opencode/` source-of-truth files and should not contain duplicated long-form rules.

Use OpenCode's built-in Build agent for implementation and Plan for planning. Both load the shared project and review instructions.

Project-specific subagents live in `.opencode/agents/`:

- `architect` - planning, architecture, and workspace boundary decisions
- `code-reviewer` - read-only change review
- `testing` - Vitest and Playwright guidance
- `i18n-a11y` - internationalisation and accessibility work
- `commit` - conventional commit preparation

Always read relevant source files before editing. Prefer small, direct changes that match existing patterns.
