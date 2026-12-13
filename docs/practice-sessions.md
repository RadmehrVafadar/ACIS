# Practice sessions

The local CLI runs a single-user assessment server on loopback and gives each attempt a Linux workbench and its own data in Docker.
The hosted studio uses the same interview controls after Google sign-in. [Hosted practice](hosted-practice.md)

## Starting

Run `npm run doctor` to check the Docker engine and Compose.
On Linux, install the `acl` package when the controller's UID differs from the workbench UID 1000.
On Windows the launcher also checks the per-user Docker Desktop installation when the current shell has a stale PATH.
Start Docker Desktop if the engine is unavailable.
The default address is `http://127.0.0.1:4177`.
Set `ACIS_PORT` on the host to choose a different port.

| Command | Result |
| --- | --- |
| `npm run mock` | Open the exercise library. |
| `npm run mock -- --library` | Browse problems and reopen saved attempts. |
| `npm run mock -- --problem blog-node --seed 0` | Reproduce the documented Node.js publishing scenario. |
| `npm run mock -- --problem blog-django --seed 1 --no-open` | Prepare another Django variant and print its local URL. |

**Start challenge** opens the same exercise and starter variant for everyone using the same catalog that day.
The challenge changes at midnight UTC and uses the replay seed `daily-YYYY-MM-DD`.
Choosing a card in **Practice library** cycles through that pack's variants instead.
Search by exercise, topic or stack, or use **All stacks** to narrow the list.
If the hosted studio is asleep, you can sign in and browse before choosing an exercise or opening **Recent attempts** to start the server.
The workspace preparation screen opens in a separate Studio window.
Google may ask you to sign in again after a longer pause.
If you open a bookmark, need to sign in again, or the browser blocks the window, choose **Open Studio** when it becomes available.

When all workspaces are busy, select **Read brief** or any exercise card to read the question.
The visible library checks for openings every ten seconds.
Choose **Prepare workspace** when one becomes available.
Reading a brief does not reserve a spot or start the clock.
To request a particular starter, pass `--problem` and `--seed` to the launcher.
Select **Resume** to reopen the most recent active interview, or choose a specific session from **Recent attempts**.
The same seed in the same pack version recreates the same starting code with fresh application data.
The dashboard shows the seed alongside the stack and duration.
Opening or preparing an attempt leaves the timer at its full allocation.
In the hosted studio, each learner can have one unfinished attempt across the library.
Select **Begin** by the time on the dashboard, 15 minutes after the workspace first becomes ready.
If that time passes, the studio releases the workspace and keeps the ungraded attempt in **Recent attempts**.

## During the interview

**Begin** starts the server-owned deadline.
Closing a tab, restarting the launcher, and resetting the project keep that deadline.
Another tab can take over after the previous editing lease expires.
Taking over disconnects the previous editor and retains the files and running application.

The workbench opens the question, README preview, and AI Assistant.
Ask the **AI coach** for a hint in the **AI Assistant** pane.

![Interview with Question on the left, the live editor in the center and the AI coach on the right](images/workbench.png)

Drag **Preview** onto the **AI Assistant** tab to keep the editor visible while switching between the app and chat.
All six tabs can move between the three panes or change order within a pane.
Drop onto the highlighted insertion line to place a tab precisely.
An empty pane collapses and reappears as a drop target when you drag.
The **Move tab** button at the end of each tab strip offers the same destinations and ordering controls by keyboard or touch.

Drag a divider to resize its two neighboring panes, or focus it and use the Left and Right arrow keys.
The pane menu also lets you maximize a pane, restore it, or **Reset layout**.
ACIS remembers tab positions and pane widths across interviews in this browser.
Each interview opens with Editor selected in its saved pane.
Below 720 pixels wide, use the **Workspace view** switcher to open any of the six views.
Widening the window restores the desktop arrangement.

Use the editor's Explorer, search, Source Control, splits, and Terminal as you would in VS Code.
Open the command palette with Ctrl+Shift+P and use Quick Open with Ctrl+P.
Django terminals open in `/workspace` with the exercise's Python environment on `PATH`.
In Post Creation, run `python -m pytest backend/blog/tests/test_posts.py -k response --pdb` to inspect the failing response.
In Django packs, **Run and Debug** can launch a debugging session on internal port 8082.

**Run** starts or restarts the real application.
Run, Run Tests, and Startup output select their tab in whichever pane holds it.
**Run** selects **Blog 8000** by default, where you can sign in and exercise the application.
You can select **API 8080** during startup, and the selected port opens as soon as the application is ready.
If a hosted preview fails to open, choose **Reload preview** to retry from the studio.
The preview offers navigation, reload, device presets, and custom dimensions.
In the 375px **Mobile** preset, the blog keeps **My Posts**, **Write**, and **Logout** together in the top bar.

**Run Tests** saves the editor and grades a snapshot with the pack's declared test command.
The results show assertion details and the terminal output.
For a failed pytest assertion, expand the case, copy its debugger command, and run it from `/workspace` in the integrated terminal.
At the `(Pdb)` prompt, inspect a local value with a command such as `p response.content`, then enter `q` to quit.
Changes after a run mark its result stale.
**Stop All Tests** cancels the running grader.
Tests use separate data from the live preview.

The Help menu can reseed live data or reset the entire project.
A project reset archives the previous workspace and restores the faulty starter.
The editor marks the active protected file in the status bar and opens it read-only.
The terminal and the editor's writable override can still change the workspace.
If a protected file differs from the practice starter, grading stops before any tests run.
In **Tests**, copy the restore command for each changed file and run it from `/workspace`, then run the tests again.
Each command restores that file's staged and working copies from the initial practice commit and preserves your other application edits.

## Submission and storage

**Save & Proceed** opens the dashboard and lets you resume while time remains.
To end an attempt without grading, choose **Stop attempt** on the dashboard or **Stop** beside its title in **Recent attempts**, then confirm.
A stopped attempt releases its Docker workspace and keeps your saved changes and conversations available from the library.
**Submit Test** or expiry freezes the workspace, grades that snapshot, and opens review.
If the deadline passes while Docker is offline, ACIS retains the saved files and can finish grading after Docker returns.
If the launcher is force-killed while Docker keeps running, ACIS captures the saved files when the launcher restarts.
Review includes the submitted diff, test evidence, elapsed time, instructor debrief, and chat history.
The visible test count is the practice score.

Attempt state, saved source, archives, and review data live under the ignored `.acis` directory.
Each workbench mounts its own candidate workspace and dependencies.
Instructor files and host AI credentials stay outside the container.
Submitting an attempt releases its containers and database volumes while retaining the local review.
Use Ctrl+C in the launcher terminal to stop serving the app.
Run the library command again to return to your attempts.

## Reference

The workbench opens directly into one AI-assisted repository exercise.
The Django version adapts the documented publishing issue to Django REST Framework and PostgreSQL.
The Node version reconstructs the original Express/MongoDB stack.
The room-booking, parcel-scan, and invoice exercises cover separate Django debugging scenarios.
