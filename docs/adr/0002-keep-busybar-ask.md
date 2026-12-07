# ADR 0002: Keep busybar_ask for questions that can wait; approvals stay with OpenClaw

Status: accepted (2026-12-07).

## Context

`busybar_ask` leaves a question with 2 to 4 choices in the debrief. The user answers it on
the Bar at their next break, and the answer returns to the asking session as a system
event. A review asked whether OpenClaw's built-ins should replace it, as durable outbound
delivery and plugin state replaced the plugin's own send queue and state file.

OpenClaw has two built-ins for asking the user (read in the OpenClaw docs shipped with
2026.11.4, `docs/tools/ask-user.md` and `docs/plugins/hooks/tool-policy.md`):

- `ask_user` pauses the agent's turn until the user answers: 900 seconds by default, at
  most 3600. It is available only in the main session. Answers come from the Control UI,
  the TUI or a chat channel. A BUSY Bar app is none of these, so it cannot answer one.
- Plugin approvals (`before_tool_call` with `requireApproval`) ask the user to allow or
  deny one tool call, on the same surfaces.

A question that waits for a focus block to end can wait longer than an hour, comes from
any session, and must not hold a turn open. Neither built-in covers that.

The security review also found that an answer on the Bar could be read by an agent as
consent to a risky action. Anyone in the room can press the Bar's buttons, and its
listener speaks plain HTTP.

## Decision

- Keep `busybar_ask` for questions that can wait until the next break.
- An answer is information, never an approval. The system event says so, and names
  commands, deploys, payments, deletions and messages to other people as things it does
  not approve. The tool description and the skill say the same.
- A decision the agent needs now goes through `ask_user`. A risky action goes through
  OpenClaw's own approval. The plugin uses that approval itself for `busybar_pair` and
  `busybar_rules add`.
- At most 20 open questions in all, and 3 from one session, so one agent cannot fill the
  debrief.

## Consequences

- No second approval route exists beside OpenClaw's. Risky actions keep the gate the user
  already set.
- The Bar stays a place to read and answer at a break, as designed.
- If OpenClaw later lets a plugin act as an answer surface for `ask_user`, this record
  should be weighed again: the Bar could then answer the built-in directly.
