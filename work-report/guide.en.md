# Making a Work Report

How to show the progress of the work bots are handling as a dashboard-style HTML report. It is used for requests sent by the “Work report” and “Report on all work” buttons in OrcaBoard. If the request says something different from this document, follow the request. The Korean version is `guide.md`.

Each time OrcaBoard starts, it sets `guide.md`, `guide.en.md`, `template.html`, `report.mjs`, `en.mjs` and `report` (`report.cmd` on Windows) in this folder to its own version. Edits are overwritten, so don't change these files, and don't keep data or reports in this folder.

## The tool

You don't need to install Python or Node. Wherever this document says `report`, use the line for your shell.

- macOS and Linux: `~/.orca/hossam-orcaboard/work-report/report`
- Windows PowerShell: `& "$HOME\.orca\hossam-orcaboard\work-report\report.cmd"`
- Windows Git Bash: `~/.orca/hossam-orcaboard/work-report/report.cmd`

## Steps

1. Collecting: `report collect --lang en -o <temporary folder>/data.json`. For one bot's work only, add `--bot <bot id or name>`. If the request also asks for work finished today in the tables, add `--today`. A computer that doesn't answer within 20 seconds is left out and listed under the risks in the report automatically.
2. Checking the facts: look at the output and `data.json`, and fix the points below. `asked` and `said` are the last request and the last answer, and don't appear in the report.
   - “Work to check for being really done”: Orca also reports chats and workers as done when they answered that they are blocked or stopped with a question. If the last answer says it is blocked, change `status` to `Blocked`. If it is waiting for an answer or a decision, change it to `Waiting for an answer`. Leave it if that is already resolved.
   - Work that is `Blocked` or `Waiting for an answer`: write the reason in one line in `note`. The report isn't made while it is empty.
   - Fix the name (`name`), repository (`repo`) and owner (`owner`) if they are wrong. The repository of chat work is unknown, so it appears as “No project”.
   - Remove work outside the scope of the request (such as work of bots that weren't asked about) from `jobs`. Also remove chats that aren't work, such as greetings or confirmations.
   - Don't remove finished work from `jobs` just because it doesn't appear in the tables. While `showDone` is off, the tool leaves it out of the tables by itself and only counts it as “Done today”. Removing it lowers that number, even to 0.
   - The tool leaves out the chat that is making this report. If that chat was doing other work, add an entry to `jobs` with `name`, `owner`, `repo`, `status` and `note`.
3. Risks and decisions: in `risks`, add one line for each piece of work that is blocked or may be late, as “project · work: reason”. In `decisions`, add one line for each thing waiting for the user's decision, as “project · work: what to decide”.
4. Making and showing: run `report build <temporary folder>/data.json` with `--open` or `--chat`, as explained in “Showing the report”. Delete `data.json` afterwards.

If the collected data isn't enough, read the worker list (`orca bot work list`), the workspace list (`orca worktree ps`) or a bot's chats (`orca bot chats --bot <name>`) yourself. A report can be made even without items (Orca Items).

## Facts only

- No progress percentages or expected end times. Orca's data has no basis for them.
- “Needs checking” for anything you couldn't confirm. Never make something up or write 0.
- Four statuses: `Running`, `Blocked` (waiting for a permission, or stopped by a failure), `Waiting for an answer`, `Done`
- No passwords, tokens, account ids, email addresses or paths of personal folders. The tool only removes email addresses and home folder paths.

## Parts of the report

The tool draws them in this order. `template.html` sets the look.

1. A header with the time of the data, and four number tiles: running work, blocked work, work waiting for a decision (the number of lines in `decisions`) and work done today (since midnight on the computer that makes the report, counted even if it isn't in the tables)
2. Work by bot: a bar for each bot with its blocked, waiting, running and done today counts. Only bots with work appear. “Waiting for an answer” counts work, so it can differ from the number of decisions
3. Time in the current status: a bar from `since` to the time of the data for each piece of work in the tables. `since` is when the current status began, not when the work started. For finished work it is when the work ended. The axis is compressed to the right, so bar lengths don't show how many times longer something took. Work with an unknown time has no bar and says “time needs checking”
4. A table for each repository: work, owner, status, elapsed time and reason. Work without a repository goes last under “No project”
5. Risks and open decisions
6. AI usage: a bar with the used share of each limit for the accounts registered in Orca on the computer that makes the report. Accounts are called “current account”, “other account 1” and so on, never by email address. “Not available” without a bar if it can't be read

The numbers in the tiles, tables and bars are all counted from `jobs`. Don't edit numbers or bars in the finished HTML. If something is wrong, fix `data.json` and make the report again.

## Showing the report

- If you are on the computer where the button was pressed, open the report with `--open`. It opens in a new Orca browser tab in this chat's workspace. If the tab can't be opened, the tool prints why and uses the system browser. Don't open it in another browser yourself.
- If you are on a different computer, use the way the user already set up for showing reports on that computer, if there is one. Otherwise use `--open --chat` (this never opens the system browser on your computer) and put the printed `::orca-visual{…}` line in your answer as it is. The user opens this chat in Orca on their own computer.
- Never create a new remote connection, open a port, or upload the report to an outside service, a public address or a shared folder in order to show it.
- If neither a tab nor a window can be opened, run `report show <report.html> --chat` with the printed file. If that fails too, tell the user why and where the report file is.
- In every case, also write a one-line summary (running, blocked, waiting for a decision, done today) and the reasons for blocked work in the chat.

Reports are created under a new name each time in `orcaboard-work-report/` in the operating system's temporary folder, and disappear when the operating system cleans up temporary files. If the user wants to keep one, copy the same file they saw to the place they want. Don't make it again with newer numbers.

If the report can't be made, don't end silently. Write in the chat why it couldn't be made, along with the progress you confirmed yourself. Never download the tool or this document from the internet as a replacement.
