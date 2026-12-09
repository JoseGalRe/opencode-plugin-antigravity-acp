# The terms behind the plugin's rules

Why the rules in AGENTS.md's "Terms of service" section are what they are. Revisit this file, and those rules, when
Google answers on its forum (<https://discuss.ai.google.dev/c/antigravity/64>) or the terms change.

## As of 2026-12-05

The terms (<https://antigravity.google/terms/>, updated 2026-11-30) permit in §6 running the unmodified harness through
its supported interfaces: an ACP interface, calling it as a tool or subagent, headless use, and configuring it through
"custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt extensions", which covers the tools
bridge and the text the plugin appends to `agy`'s system prompt.

They forbid using its OAuth tokens in third-party software, modifying or bypassing the runtime or repurposing it as a
raw model proxy (an inference backend for an external agent loop), and sharing entitlements. A violation suspends
Antigravity access only.

§8 binds a user who picks a third-party model to that model's terms (Anthropic's commercial terms for Claude).

The Gemini-only default rests on Google's forum reply (thread 197131, 2026-11-02), which called an ACP client with the
plan's Gemini models compliant and reserved other models for Google's own surfaces. The new terms neither repeat nor
withdraw it, and the thread's question about OpenCode stays unanswered.

Google's Antigravity team (2026-12-01) sums up the rules for external tools: do not modify the harness, use ACP or
`agy -p`, do not use internal APIs, do not pool accounts.
