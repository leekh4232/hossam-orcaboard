# Hossam OrcaBoard

[한국어](README.md) | English

An Orca plugin that shows every bot's progress, expected finish time and questions waiting for you in one sidebar panel. It covers this computer and the other computers connected to Orca. The Tasks tab doesn't change your work. The AI usage tab shows how much is left on every AI account on your connected computers and lets you change accounts. The bot tabs manage models, instructions, SOUL.md, MEMORY.md, projects, workers and backups.

This is a community plugin made by one person. It is not an official Orca plugin.

- Panel, dashboards, notifications and messages to bots: Korean and English, chosen in the panel's **Settings**
- Name, description and setting titles inside Orca's own Plugins page: Korean only, because Orca has no per-language text for plugin manifests. The [Orca settings](#orca-settings) section below lists what each one means
- [Website](https://hossam.kr/apps/hossam-orcaboard/) and [illustrated manual](https://hossam.kr/apps/hossam-orcaboard/manual.html): Korean only
- Pictures in this document: the Korean screen, filled with made-up tasks
- Version history and older upgrade notes: in the [Korean README](README.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/main-dark.webp">
  <img src="docs/assets/main-light.webp" alt="A task timeline on the left, and the Hossam OrcaBoard panel with several bots' progress and questions on the right">
</picture>

## Installation

Orca 1.4.300 or later is required.

```sh
orca plugin install leekh4232/hossam-orcaboard
```

The plugin runs code, so the first command doesn't install it. It prints the access the plugin needs and an approval command. Read it, then run that command, which ends in `--approve`.

You can also install it from Orca: open **Plugins** in Orca settings, choose to add a plugin from a Git URL, and enter `leekh4232/hossam-orcaboard`.

To open the panel, press the gauge icon named **OrcaBoard** in the right sidebar.

### Language

A new installation uses **Auto**: Korean if Orca or your operating system is in Korean, and English otherwise. To choose one yourself:

1. Press **Settings** at the top of the panel
2. Choose **Auto**, **한국어** or **English** under **Language**, then save
3. Close the panel and open it again

- Scope of the setting: this computer's panel, dashboards, notifications, and the messages it sends to bots, including bots on other computers
- Updates from 0.9.55 or earlier: stay in Korean, whatever language the operating system uses, until you change the setting
- Bot instructions already written to SOUL.md: not rewritten when the language changes. The new language is used the next time you give a bot a different role, and only if `guides.json` has no instructions of its own
- Text you or your bots wrote, such as task titles, teams and `guides.json`: shown as written
- Missing translations: shown in Korean

### Updates

Automatic updates are **off by default**. OrcaBoard tells you when a new version is out. Press **Check for updates** at the top right to install it, or run:

```sh
orca plugin update leekh4232.hossam-orcaboard
```

- Plugin key: depends on how you installed it. `orca plugin list` shows yours
- New access needed: the update isn't installed, and OrcaBoard shows **Needs approval**. You approve it in a terminal
- Failed update: the current version keeps working, and the reason is shown
- Folder installations (`local.` keys): can't update themselves. Press the status next to the version to see the commands for switching to the GitHub installation

## Writing Steps in Items

Progress and expected finish times need a step list in the item's description. Ask your bots, in their instructions, to write and update it like this.

```markdown
Project: bookclub-app
After: 12

## Steps
- [x] Collect requirements (10 min)
- [ ] Build the filter screen (45 min, in progress)
- [ ] Test (1 hr 10 min)
```

- `in progress`: added when the step really starts. Elapsed time runs from that moment to the moment the step becomes `[x]`
- `Project:`: more than one, separated by commas. Without this line, the repository the workers used is shown
- `After:` or `Depends on:`: numbers of the items that must finish first
- Items without steps: still listed, but without progress or a finish time

The Korean format in the Korean README works too, whichever language you choose.

## Tasks

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/panel-dark.webp">
  <img src="docs/assets/panel-light.webp" width="400" alt="The panel from top to bottom: version row, tabs, refresh and filters, summary, questions waiting for you, remaining tasks, finished tasks">
</picture>

From top to bottom:

- Refresh row: the time of the last read, **Refresh**, and the automatic refresh interval (10 seconds by default)
- Filters: one bot or one project. Progress and finish times are recalculated for the filtered tasks
- Summary: overall progress, remaining tasks, expected finish of everything, and the number of questions waiting for you. When there are no open items, only work without an item, it shows the number of running workers and working bots instead of progress and finish time (0.9.58)
- **Server dashboards**: one button per server paired with this Orca. It opens the remaining tasks of that server's bots
- **Waiting for your answer**: work a bot has stopped to ask you about
- **Remaining tasks**: work in progress or not started
- Finished tasks: work finished today or this week, with the time it took. Workers that finished without an item are listed separately below and aren't added to the count (0.9.58). Work a bot finished in a chat without a worker isn't listed, because Orca doesn't say when such work is done

Work without an item appears too, as a **Chat task** when a bot works in a chat, or as a **Worker task** when a bot started a worker.

Worker tasks sit under the card of the bot chat that started them, even when that chat is idle (0.9.60). The line between them shows how many workers there are and their states, such as **Needs checking**, and collapses the group. The chat card isn't added to the task count. Workers whose chat Orca doesn't report, or that weren't started from a bot's chat, stay on their own. Bots don't have to record anything for this.

### Task Cards

- Pressing a card: opens the bot's chat in Orca. For a task on another computer, OrcaBoard tells you which computer to use
- **Dashboard**: opens the task's timeline in an Orca browser tab, or in your default browser if the tab can't be opened (0.9.59). Chat tasks and worker tasks have it too (0.9.58)
- Reply icon: opens a text box in the card. Your text goes to the task's chat with `[Continuing item #N]` in front, so the bot continues that item instead of making a new one. It is delivered right away, even while the bot is working
- **Answered**: for questions you already answered in the chat. The card moves down to **Remaining tasks**. This mark is kept only on this computer and doesn't change the item in Orca
- **End as done** and **End as canceled**: stop the running workers linked to the task, then ask the bot to stop and close the item. You confirm first. Workspaces, branches and uncommitted changes are kept

The bot closes the item, not OrcaBoard. If the bot doesn't, the item stays open and you can close it in Orca.

When one bot hands your request to another, both items are grouped under one main card. This works only when the bots record the message number of the handoff, which the default bot instructions ask them to do.

### Flow View

**Flow view** opens all remaining tasks in an Orca browser tab, ordered from left to right: **Do now** first, then the tasks waiting for them. Press a card to highlight what comes before and after it and to see its steps, workers and questions.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/flow-dark.webp">
  <img src="docs/assets/flow-light.webp" alt="Flow view with nine remaining tasks in four columns, joined by curves">
</picture>

### Timeline

The timeline draws a task's steps, its workers and its questions as a Gantt chart (0.9.59), one row each, with the time spent waiting for you. Click a row to open its records and the worker's report right below it. A worker bar runs from when it was started until it ended, which is not the time actually worked. It marks steps that ran over their estimate and workers that failed. It also shows the tokens used by this computer's Claude workers and an [estimated cost](#limits-of-the-cost-estimate).

### Work Reports

**Report on all work** asks the lead bot for a report on every bot's work. If there isn't exactly one lead bot, you choose who gets the request. **Work report** on a bot card asks that bot about its own work only.

- Maker of the report: the bot that gets the request, using the guide and tool OrcaBoard keeps in `~/.orca/hossam-orcaboard/work-report/`. Nothing else needs to be installed
- Language: the language of the computer that sends the request. An English request points the bot to `guide.en.md`
- Contents: work that is running, blocked, waiting for a decision or finished today, plus risks and AI usage. Email addresses and home folder paths are removed
- Charts (0.9.57): work counts by status for each bot, time in the current status for each piece of work, and the used share of each AI limit. Every bar has its number and status in words
- Reading the time bars: they start when the current status began, not when the work started. The axis is compressed to the right so minutes and days both stay readable, so bar lengths don't show how many times longer something took. Unknown times and usage that can't be read have no bar
- Place: a new Orca browser tab in the workspace of that bot's chat (0.9.62), or your system browser if the tab can't be opened. For a bot on another computer, the bot's chat. The file is made only in the system's temporary folder
- No OrcaBoard on the bot's computer: the bot writes a summary in its chat, using read-only `orca` commands, and says that installing OrcaBoard makes reports possible. Nothing is downloaded
- Result shown by OrcaBoard: whether the request was sent, not whether the report was finished
- Repeated requests: the same request is blocked for 3 minutes

## AI Usage

This tab lists every Claude and Codex account registered in Orca on this computer and on connected computers, including accounts not in use.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/usage-dark.webp">
  <img src="docs/assets/usage-light.webp" width="400" alt="AI usage tab with Claude and Codex accounts, rings for the amount left, and the computers using each account">
</picture>

- Rings: the amount **left** in the 5-hour and weekly limits. Low amounts get a warning label and a thicker outline
- Computers: one row per computer, showing where each account is in use
- **Change**: switches this computer's account. New chats and workers use it, and running ones keep the old account
- **Ask to use this account**: for another computer. Orca can't change it from here, so OrcaBoard asks a bot on that computer to do it
- **Add account**, **Sign in again** and **Delete account**: for this computer's Claude and Codex accounts. Signing in happens in an Orca terminal

**Signing in to a Claude account again removes its registration first.** If you don't finish, the account stays off the list until you add it again. A Codex account stays registered until the new sign-in succeeds.

Usage from another computer appears only if **Share AI usage** is on in that computer's OrcaBoard. It can take about 12 minutes to arrive. Old values are shown with their age.

## Bots

### Org

- Bot cards: role, purpose, model, effort, open items, and whether the bot is busy. A bot with no open items shows its running chats and workers instead (0.9.58)
- Bot page: model, effort, bot instructions, SOUL.md and MEMORY.md. Nothing changes until you save
- Roles: **Lead bot** (one per computer) and **Member**. Choosing one writes a marked section into the bot's SOUL.md. Text outside that section is kept
- **Reapply instructions**: rewrites that section after you edit `guides.json`. You see which bots will change first. The original is saved in `backups/soul/`
- **Org chart**: opens a read-only chart of teams and bots in an Orca browser tab
- Bots on other computers: changes are sent as a request to the bot or to that computer's OrcaBoard. That computer must allow it (see [Orca settings](#orca-settings))
- Failed changes: shown once at the top of the Org tab, including requests that timed out or weren't allowed. Past results aren't listed (0.9.59)

The section markers and section title in SOUL.md are in Korean in both languages, so that computers set to different languages can read each other's bots. Don't translate or edit them.

If you edit `guides.json`, bots are updated automatically, with a notification. You can turn this off in Orca settings.

### Organization Changes by the Lead Bot

The lead bot on this computer can view and change the role, purpose, SOUL.md, model and effort of bots, here and on connected computers, with a terminal command.

```bash
orcaboard-org list                              # every bot and its settings
orcaboard-org show "bot name" --soul            # one bot, with SOUL.md
orcaboard-org preview "bot name" --role member  # shows the change and a plan number
orcaboard-org apply <plan number>               # makes that change
orcaboard-org result [request number]           # result from another computer
```

- Location: `~/.orca/hossam-orcaboard/bin/orcaboard-org`, or `orcaboard-org.cmd` in the same folder on Windows
- `--role`: `member` or `none`. The Lead bot role can't be given or removed with this command
- Plans: valid once, for 10 minutes

**This check has a limit.** OrcaBoard asks Orca whether the command came from an open chat of the lead bot, but chat numbers aren't secret. Another bot or program running under the same user account could imitate one, and could then change bots on any computer that accepts organization changes. If you don't trust every connected computer, keep that setting off.

### Projects and Workers

- Projects: listed as **Active projects** and **Hidden projects** (0.9.59). Press a heading to collapse or expand it. Collapsing clears the selections inside. The panel remembers which sections are collapsed
- Marks before a project name (0.9.59): ⚠️ means the folder wasn't found, 🚫 means it can't be deleted. Hover to see why
- Project buttons: hide, unhide or delete. Deleting only removes the project from Orca. The folder and its files stay
- Workers: running workers, usage per AI, and cleanup of finished workers. Cleanup releases their terminals and doesn't delete files

### Backup and Restore

**Export** saves this computer's bots, automations, projects and OrcaBoard settings as one zip file. Chat history isn't included. **Import** compares a backup with this computer. You choose what happens to each bot: **Merge**, **Overwrite**, **Create a new bot** or **Don't restore**.

- **Secrets in backups:** values that look like tokens or passwords are left out, but this can't catch everything. They are found by their shape and by Korean and English names. Avoid keeping secrets in bot files, and check the preview
- **Backups made by 0.9.47 or earlier:** may contain keys from tool arguments, web addresses and password lines. Check a copy, replace any keys you find, and export again
- **Restore points:** saved before every restore in `~/.orca/hossam-orcaboard/restore-points/`, with secrets included. Don't copy or share that folder

## Settings

### Panel Settings

Press **Settings** at the top of the panel. These are kept only on this computer.

- **Share AI usage**: off in a new installation. When on, this computer's name, its AI accounts (email, organization and workspace names and ids, plan) and usage are written to the plugin log, which connected computers can read. Lines written before you turn it off stay until Orca clears them
- **Language**: Auto, 한국어 or English
- **Week starts on**: Monday or Sunday
- **Folder to watch for new folders**: `~/workspace` if empty
- Org chart: team order, the team at the top, and each bot's team and short introduction
- **Extras for the default bot instructions**: not used if `guides.json` has its own instructions

### Orca Settings

Open **Plugins** in Orca settings and choose Hossam OrcaBoard. Orca shows these titles in Korean.

- 짧은 기간 사용량 경고 기준(%): warning level for short usage limits, such as 5 hours. Default 80
- 주간·월간 사용량 경고 기준(%): warning level for weekly and monthly limits. Default 90
- 계정 전환 경고 기준(%): usage at which changing to an account shows a warning. Default 97
- 동시 워커 경고 기준(개): number of running workers that triggers a warning. Default 0, no limit. It never blocks a worker
- 미사용 판정 시간(시간): hours before a project counts as unused. Default 24
- 미사용 프로젝트 자동 등록 해제: removes unused projects from Orca automatically. Default off
- 새 폴더 자동 등록: adds new folders to Orca automatically. Default off
- 보호 목록: folders that are never hidden or removed, one per line
- 백업 폴더: backup folder
- 자동 내보내기 주기(시간): hours between automatic exports. Default 0, off
- 다른 컴퓨터의 지침 다시 적용 받기: lets connected computers change this computer's bot instructions. Turned off in a new installation
- 다른 컴퓨터의 조직 변경 받기: lets connected computers read and change this computer's bot settings and SOUL.md. Turned off in a new installation
- 지침이 바뀌면 자동 다시 적용: updates bots when `guides.json` changes. Default on
- 자동 업데이트: installs new versions automatically. Default off

## Privacy and Access

OrcaBoard doesn't call any AI itself. It sends only two things to the internet:

- Version check: reads the latest release number from GitHub when Orca starts, when you press **Check for updates**, and every 6 hours if automatic updates are on. Your name, email and computer name aren't sent
- **Send feedback**: posts your title and text, the app version and your operating system version as a **public** GitHub issue. You see all of it before you press **Send**

### What It Reads

- Through Orca's command line: bots, items, workers, repositories, chat lists, accounts and usage, on this computer and connected ones
- Claude Code chat records on this computer: only token counts, model names and ids. The text isn't shown or saved
- For the bot tabs: files in the bots' home folders, automations, the plugin and MCP lists, whether each registered project's folder exists, and Orca's data files (read-only)
- From connected computers: the lines their OrcaBoard writes to the plugin log

### What It Saves

- Plugin storage: filters, settings, marks and the last usage of each account. Emails of connected computers' system default accounts are kept too. Tokens aren't
- Plugin log, in Orca's memory only: bot pictures, organization state, and usage if sharing is on. Connected computers can read it
- SOUL.md text in the plugin log: only when `orcaboard-org` reads or changes a bot on another computer. It can stay there until Orca restarts
- `~/.orca/hossam-orcaboard/`: instructions, restore points, copies of SOUL.md, the work report tool, the chosen language and update output
- GitHub sign-in token for feedback: only in the operating system's credential store

### What It Changes

- Bots' chats: only the replies, end requests, report requests, account requests and SOUL.md requests you send
- Workers: only the ones you stop or clean up
- Accounts: only when you change, add, sign in again or delete
- Bot files, models, projects, automations and backups: only what you choose in the bot tabs, what the lead bot applies, what connected computers request if you allow it, and what the automatic settings above do

### Dashboard Server

Dashboards are served by a small web server on `127.0.0.1`, reachable only from this computer. It starts when you open one and stops 10 seconds after you close it. Each start uses a new access token.

### Trusted Worker

OrcaBoard is a `trusted-worker` plugin. **Its code isn't sandboxed and has the same access as an app you install.** It needs this because Orca has no plugin API for reading bot items. The lists above describe what the plugin does, not limits that Orca enforces. Read the source before you decide to install it.

## Limits of the Cost Estimate

- An estimate at Anthropic's public API prices as checked on 2026-12-26, not your actual bill
- Claude workers on this computer only. Other workers are left out, and the screen says how many and why
- Tokens used by bots in their own chats: not included

## More

- How it works, calculations and code structure: [DEVELOPMENT.md](DEVELOPMENT.md) (Korean)
- Problems and ideas: **Send feedback** in the panel, or [GitHub Issues](https://github.com/leekh4232/hossam-orcaboard/issues)

## License

[MIT](LICENSE)
