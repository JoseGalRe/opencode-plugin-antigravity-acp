# The terms behind the plugin's rules

Why the rules in AGENTS.md's "Terms of service" section are what they are. Revisit this file, and those rules, when
Google answers on its forum (<https://discuss.ai.google.dev/c/antigravity/64>) or the terms change.

## As of 2026-12-12

The terms (<https://antigravity.google/terms/>, updated 2026-11-30) permit in §6 running the unmodified harness through
its supported interfaces: an ACP interface, calling it as a tool or subagent, headless use, and configuring it through
"custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt extensions", which covers the tools
bridge and the text the plugin appends to `agy`'s system prompt.

They forbid using its OAuth tokens in third-party software, modifying or bypassing the runtime or repurposing it as a
raw model proxy (an inference backend for an external agent loop), and sharing entitlements. Section 6 says a
violation may suspend Antigravity access, with an appeal path, without affecting the broader Google account.

OpenCode's provider interface is an adapter here. New user input starts an ACP turn. An OpenCode tool result
resumes the waiting turn; it is not a new inference request. `agy` owns the conversation and decides what to do
next. See [the FAQ](https://antigravity.google/docs/faq/) and [the distinction between delegation and a model
gateway](https://discuss.ai.google.dev/t/208315). By default the plugin accepts interactive turns only.
With `allowSubagents` enabled, an OpenCode child session can hand a task to `agy` through ACP. The child
uses the same turn handling as an interactive session. Background generation remains disabled.

**Optional recovery (2026-12-22).** The [404 recovery option](../README.md#recovering-from-a-404) authorizes
one literal `continue` within a user-initiated request. [ACP session resume](https://agentclientprotocol.com/protocol/v1/session-setup#resuming-sessions)
restores the conversation; `continue` starts a new ACP turn, as [observed with Helium](verified-facts.md#turns-usage-and-compaction).
`agy` decides how to proceed and retains control of all tool calls. This is our interpretation of §6 and the FAQ;
neither explicitly approves this recovery mechanism. Keep it off by default, never replay the original request
after it ran, and leave OpenCode's general retries disabled.

**Tool preference.** Neither §6 nor the FAQ sets a priority between built-in tools and an MCP server. We interpret
an advisory preference for suitable editor tools through the advertised prompt extension as supported customization,
not approval of this specific implementation. `agy` chooses whether and how to call them, may use its own tools,
and receives results in the original ACP turn. The client must not substitute a different tool for a denied call,
replay it elsewhere, export credentials or take over planning. MCP permissions and a native tool's permissions
are distinct. Only enable tools you trust with the selected data and operations.

§8 binds a user who picks a third-party model to that model's terms (Anthropic's commercial terms for Claude).

The Gemini-only default rests on a [forum reply](https://discuss.ai.google.dev/t/197131/3) (2026-11-02) that
reserved other models for Google's own surfaces. The [current ACP guide](https://antigravity.google/docs/ide/extensions/acp/)
says every ACP client receives the models available to the account. The catalog describes technical availability;
it does not explicitly resolve the earlier guidance for personal subscriptions.

In a [2026-12-08 support reply](https://discuss.ai.google.dev/t/210892/2) about a different OpenCode plugin,
support confirmed ACP, MCP, custom agents, hooks and `systemPrompt.append` as supported mechanisms. It could
neither attribute that user's suspension to a specific cause nor approve a particular integration.

Google's Antigravity team (2026-12-01) sums up the rules for external tools: do not modify the harness, use ACP or
`agy -p`, do not use internal APIs, do not pool accounts.
