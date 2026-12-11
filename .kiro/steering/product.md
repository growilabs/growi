# Product Overview

GROWI is a team collaboration wiki platform using Markdown, designed to help teams document, share, and organize knowledge effectively.

## Core Capabilities

1. **Hierarchical Wiki Pages**: Tree-structured page organization with path-based navigation (`/path/to/page`)
2. **Markdown-First Editing**: Rich Markdown support with extensions (drawio, lsx, math) and Yjs-based real-time collaborative editing
3. **AI Assistance**: An in-app AI chat built on Mastra that searches and reads the wiki for the user, and save-path suggestion for new pages. The admin configures several providers at once (OpenAI, Anthropic, Google, Azure OpenAI) and picks the allowed models; users choose among them in the chat. Disabled by default, and a default install makes no outbound calls for it
4. **Authentication Integrations**: Multiple auth methods (LDAP, SAML, OAuth, Passkey) for enterprise environments
5. **Discussion on Pages**: Page-bottom comment threads, inline comments anchored to a selected text range in the rendered page, and Slack-style emoji reactions on comments
6. **Plugin System**: Extensible architecture via `@growi/pluginkit` for custom remark plugins and functionality
7. **Audit & Compliance**: Activity logging, audit log search (Elasticsearch-backed), and bulk export for compliance needs
8. **Multi-Service Architecture**: Modular services (PDF export, Slack integration) deployed independently
9. **Observability**: OpenTelemetry integration for monitoring and tracing
10. **GROWI Vault**: Git-backed materialization of wiki pages into per-ACL namespace repositories — provides PAT-authenticated read access for external consumers (LLM ingestion, mirroring) without exposing the live MongoDB store. Resilient bootstrap + automatic drift detection ensure the git tree stays trustworthy ([growi-vault-resilience](../specs/growi-vault-resilience/) completed 2026-05-21)
11. **Change Proposal (AI-assisted multi-page writes)**: A unit that groups edits, creations, and moves across several pages so AI (and later Vault pushes or MCP) can propose them, auto-apply or approve per page, and revert them as a whole. Disabled by default and controlled by the admin; viewers see only the operations on pages they can view

## Target Use Cases

- **Team Documentation**: Technical documentation, meeting notes, project wikis
- **Knowledge Management**: Searchable, organized information repository
- **Enterprise Deployment**: Self-hosted wiki with SSO/LDAP integration
- **Developer Teams**: Markdown-native, Git-friendly documentation workflow

## Value Proposition

- **Open Source**: MIT licensed, self-hostable, community-driven
- **Markdown Native**: First-class Markdown support with powerful extensions
- **Hierarchical Organization**: Intuitive path-based page structure (unlike flat wikis)
- **Enterprise Ready**: Authentication integrations, access control, scalability
- **Extensible**: Plugin system for customization without forking

## Deployment Models

- **Self-Hosted**: Docker, Kubernetes, or bare metal deployment
- **Microservices**: Optional services (pdf-converter, slackbot-proxy) for enhanced functionality

---
_Updated: 2026-12-04. Rewrote the AI capability (the OpenAI-only assistants with vector stores were removed in favor of the multi-vendor Mastra chat) and added Discussion on Pages (inline comments and comment reactions shipped). Prior: 2026-11-16. Added the Change Proposal capability (disabled by default). Prior: 2026-05-21. Added GROWI Vault capability (git-backed materialization with resilient bootstrap + drift detection)._
_Focus on patterns and purpose, not exhaustive feature lists_
