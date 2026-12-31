# Prisms for AI assistants (MCP)

Prisms has a [Model Context Protocol](https://modelcontextprotocol.io) endpoint,
so Claude Code, Claude Desktop or any other MCP client can read your plan and work
in it: capture and schedule tasks, run the clock, write in the journal, set up a
roadmap, go over the week.

It is part of the API (`/api/mcp`). There is nothing else to install or run.

## Connect

1. In Prisms, open **Settings › AI assistants**, name the connection, choose
   **Read and change** or **Read only**, and press **Create**.
2. Copy what it shows for your assistant. The token is shown once.

**Claude Code**: run the copied command, which looks like this.

```bash
claude mcp add --transport http --scope user prisms http://localhost:5173/api/mcp --header "Authorization: Bearer prisms_mcp_…"
```

**Claude Desktop** starts local programs rather than taking an address, so it goes
through a small bridge, [`scripts/prisms-mcp.mjs`](../scripts/prisms-mcp.mjs)
(Node 20 or later, no other dependencies). In **Settings › Developer › Edit
Config**, add this with your own path, then restart Claude:

```json
{
  "mcpServers": {
    "prisms": {
      "command": "node",
      "args": ["C:/path/to/prisms/scripts/prisms-mcp.mjs"],
      "env": {
        "PRISMS_URL": "http://localhost:5173/api/mcp",
        "PRISMS_TOKEN": "prisms_mcp_…"
      }
    }
  }
}
```

**Anything else** that takes a Streamable HTTP address: give it the address and the
header `Authorization: Bearer prisms_mcp_…`.

Connectors added on claude.ai or in the Claude phone apps do not work yet: they
need an address on the public internet and an OAuth sign-in, and Prisms has only
tokens.

## Good to know

- **What a token can do.** It opens one account. *Read only* gets the 25 tools that
  look things up; *Read and change* gets all 69. Neither can sign in to the app,
  make another token, export or import a backup, or reach another account.
- **Revoking** is immediate: Settings › AI assistants. Changing your password signs out
  devices, not assistants: if somebody else knew it, look at the list.
- **Your data goes to the assistant.** What a tool returns is sent to the company
  that runs it, journal notes included, if it reads them.
- **Changes are ordinary changes.** They go through the same checks as the apps' and
  show up on your devices at once. `get_changes` lists them, with the name of the
  connection that made each.
- **Undo.** Items of the plan (`delete_item`) can be restored for 30 days. Other
  records (`delete_record`: a session, a habit, a note…) cannot. Assistants are told
  this, and most ask you before running a tool marked destructive.

## Tools

| Area | Look | Change |
| --- | --- | --- |
| The day | `get_today` `search` `get_item` `get_changes` | |
| Tasks | `list_tasks` `list_templates` | `create_tasks` `update_tasks` `complete_tasks` `capture` `assign_captures` `edit_steps` `link_items` `save_template` |
| Agenda | `get_agenda` `find_free_time` `list_agenda_plans` | `schedule_blocks` `update_block` `suggest_schedule` `answer_suggestions` `save_agenda_plan` |
| Time | `get_time_log` | `clock_in` `clock_out` `log_time` `edit_session` `log_break` |
| Plan | `get_plan` `list_projects` `get_roadmap` `list_deleted` | `save_vision` `save_roadmap` `save_project` `save_task_group` `edit_outcomes` `edit_milestones` `edit_decision` `arrange_roadmap` `move_item` `delete_item` `restore_item` |
| Habits | `list_habits` `get_habit_history` | `save_habit` `check_habit` |
| Journal | `get_journal` | `write_journal` |
| What first | `get_decision_board` | `save_decision_board` `save_criterion` `set_scores` |
| Rules | `list_rules` | `save_automation` `save_blocker` |
| Sprints and tags | `list_sprints` `list_tags` | `save_sprint` `save_tag` `tag_block` |
| Review, analytics | `list_reviews` `get_analytics` | `close_reviews` |
| Settings | `get_settings` | `update_settings` |
| The rest | `describe_commands` | `delete_record` `run_commands` |

`run_commands` sends raw commands from the catalog, for the little that has no tool
of its own.

Two things that surprise people:

- **Logged and clocked time.** Totals count a session by its focus, and share time
  between timers that ran side by side, as the app does. Where that differs from the
  time on the clock, the tools give both (`logged_hours` and `clocked_hours`).
- **A habit counts from its first day**, the day it is made unless `save_habit` is
  given an earlier one (`started`). Days before it cannot be checked off.

There are also four **prompts** (`plan_my_day`, `weekly_review`, `clear_inbox`,
`break_down_project`) and **resources** to attach: `prisms://guide`,
`prisms://today`, `prisms://item/{id}` and `prisms://journal/{day}`.

Left to the app: putting a saved Agenda plan to use, and backup and restore.

## How it is built

Everything is in [`apps/server/src/mcp`](../apps/server/src/mcp).

- `world.ts` reads the account in one consistent snapshot per call and derives
  statuses, progress and the rest with the same `@prisms/core` functions the apps use.
- `writer.ts` sends named commands through the ordinary dispatcher, so ownership,
  invariants, automations and the command log apply as they do to a phone. It stamps
  each one after the last write to the rows it names, so a change made knowingly is
  not lost to a device whose clock runs ahead. A refusal is told to the assistant and
  kept out of your Review inbox.
- `tools/` holds the tools, `guide.ts` what assistants are told, and `tokens.ts` the
  connections. Only a token's SHA-256 is stored (`mcp_tokens`, never synced or exported).

Limits: 240 calls a minute per connection, and the usual number of changes a minute
per kind (`COMMAND_RATE_LIMIT`), counted apart from the apps' own. On your own computer, in
development, both are far higher (`docs/DEVELOPING.md`).

To add a tool, write it in `tools/` with `defineTool` and list the commands it sends.
The tests fail when a command in the catalog has no tool, or a tool is missing from
the table above.
