# Maintenance

The procedures of a running installation, for a developer: updating it, rolling an update back,
restoring a backup, resetting the password and replacing a service.

Egoscope has **one environment, the owner's** (TRV-78). There is no test environment, and a preview
deployment carries no database variables: it never reaches the database, and it never tries a
migration on real data. The first run of a new version on the real data is therefore the update
itself, which is why the backup before an update and the way back are mandatory, not optional.

## Before you need it

- Keep a copy of `BACKUP_ENCRYPTION_KEY` and of `FINGERPRINT_KEY` in a password manager. Vercel
  never shows a variable of the type Secret again once it is saved
  ([Config and Secret environment variables](https://vercel.com/docs/environment-variables/sensitive-environment-variables),
  read on 2026-12-31). Without the first, no backup can be opened; without the second, a restore
  cannot apply again what was withdrawn or deleted since the backup.
- Set the three backup variables, `BACKUP_ENCRYPTION_KEY`, `BACKUP_GITHUB_REPOSITORY` and
  `BACKUP_GITHUB_TOKEN`. The app runs without them, but every update that changes the structure of
  the database stops until they are set.

## Update to a new version

1. Merge the new version into the default branch. Every push to it deploys to production.
2. Read the build log in Vercel. The build runs `bun run vercel-build`, which starts with
   `bun run db:migrate`: this step compares the database with the migrations of the new version and,
   when one is pending, backs the database up, checks the stored file, and only then migrates.
   Nobody migrates by hand.
3. Note which of the two lines below the log holds. It decides how you would
   [roll back](#roll-back-to-the-previous-version).
4. When the deployment is ready, open the status screen and select "Check installation".

The update changed the structure of the database, after a backup whose name you note:

```text
✔ db:migrate: the database was backed up as egoscope-backup-20261116T041500Z-before_update.bin before the migrations.
```

The update did not change it, and no backup was needed:

```text
db:migrate: no backup before the migrations, since no migration was pending.
```

The backup before an update counts among the backups that the app keeps, 8 by default, so later
backups end up deleting it. Roll back, if you must, well before that.

### The build fails

The previous version keeps serving, whatever the cause. What to do depends on how far the step went:

- **The backup failed.** The log says `nothing was migrated`, the cause and its cure, and the
  incident "backup failed" opens. The structure is unchanged, so there is nothing to roll back.
  Correct the cause, most often a missing or refused backup variable, then deploy again.
- **The migration failed.** The log says that `the structure is unchanged`. There is nothing to roll
  back: correct the version, then deploy again.
- **The build failed later**, after the line `the database structure is up to date`. If that log also
  names a backup, the previous version now serves on a structure it does not know. Correct the cause
  and deploy again at once, or follow
  [the rollback after a change of the structure](#the-update-changed-the-structure).

### The backup is stored but not listed

After a migration that succeeded, the log can say that the backup `is stored, but` that its record or
its rotation could not be written. The update stands, and the next rotation adds the file to the list
of the status screen. Until then, take its name from the build log. The file is an asset of the draft
release `backups` of the backup repository, named `egoscope-backup-<YYYYMMDDTHHMMSSZ>-<kind>.bin`
([backup storage](../services/backup-storage.md)); the restore command finds it there by that name.

## Roll back to the previous version

First find out whether the structure changed between the version to go back to and the one deployed.
`<commit>` is the last commit of the default branch that worked:

```sh
git fetch origin main
git diff --name-only <commit> origin/main -- drizzle
```

No output: [no migration ran](#no-migration-ran). Any output:
[the update changed the structure](#the-update-changed-the-structure). The build logs since that
commit say the same thing.

Both cases put the code of that version back with the same commands. The last one prints nothing when
the branch holds exactly that version. Push the branch and open its pull request, but merge it only
where your case below says so:

```sh
git switch -c revert/previous-version origin/main
git revert --no-commit <commit>..HEAD
git commit -m "revert: return to the previous version"
git diff --stat <commit> HEAD
```

### No migration ran

Merge the pull request of the revert. The previous version deploys on the same database, and no
data is lost. Then select "Check installation" on the status screen.

To go back within seconds, use Vercel's Instant Rollback first, on the Production Deployment tile.
On the Hobby plan it reaches the immediately previous deployment only. It serves that deployment
with the variables it was built with, and new pushes no longer go live until you promote a
deployment from the "Manage" button of the same tile: merge the revert, then promote its deployment
([Instant Rollback](https://vercel.com/docs/instant-rollback), read on 2026-12-31).

### The update changed the structure

**What is lost:** everything entered or collected after the backup, that is since the update. Only
the withdrawals and the player deletions made since are applied again.

The previous version must not serve on the changed database. Its deploy step would find no migration
pending and pass, so nothing would warn you. For the same reason, never use Instant Rollback here: it
keeps the address of the changed database. The backup goes into a **new empty database**, with the
code of the previous version, the only one that reads a backup of its structure.

1. Stop the app: in Vercel, Settings, General, "Pause Project". Every request then
   gets an error 503, those of the scheduler included
   ([Managing projects](https://vercel.com/docs/projects/managing-projects#pausing-a-project), read
   on 2026-12-31). Wait five minutes, the longest that a task already started can last.
2. Create a new empty database, as [the database sheet](../services/database.md) describes, and keep
   the current one.
3. Take the code of the previous version, in a clean clone, with its dependencies:

   ```sh
   git switch --detach <commit>
   bun install --frozen-lockfile
   ```

4. [Give the command its variables](#give-the-command-its-variables). `DATABASE_URL` and
   `DATABASE_URL_UNPOOLED` are those of the new database, and `PREVIOUS_DATABASE_URL_UNPOOLED` is the
   direct address of the database you are leaving.
5. Restore the backup that the build log of the update names. If several updates changed the
   structure since `<commit>`, take the backup of the first of them:

   ```sh
   bun --no-env-file --tsconfig-override=tsconfig.commands.json scripts/restore.ts --backup <name>
   ```

6. Read the [summary](#read-the-summary).
7. In Vercel, set `DATABASE_URL` and `DATABASE_URL_UNPOOLED` of the Production environment to the new
   database. A variable takes effect only at the next deployment.
8. Once the checks of the pull request pass, resume the project and merge it at once. Until its
   deployment is ready, the version you are leaving serves the old database, and whatever is entered
   there is lost: do not use the app yet.
9. Log in with the initial password and choose a new one.
10. Select "Check installation" on the status screen.
11. Delete the old database only once that check passes.

## Restore a backup

The restore command loads a backup or a full export into a database whose structure is that of the
code you run it from. A developer runs it by hand, from a clean clone at the deployed version:

- into **the current database**, whose application data it replaces. The account, its password and the
  withdrawal ledger stay;
- into **a new empty database**, whose structure it creates first. The account starts again from
  `INITIAL_PASSWORD`. While the previous database can still be reached, the command copies its
  withdrawal ledger first.

Everything changed after the date of the file is lost, except the withdrawals and the player deletions
that the ledger applies again.

A backup is encrypted. A full export is **not encrypted**: whoever holds the file reads all the data
in it. If you use one, keep it in a private place, outside the repository, and delete it once the
installation check passes.

A restore into the current database cannot be undone. Before you start, download a full export of
its present state from the status screen, so that you can come back from the wrong file.

To restore:

1. Stop the app, as in step 1 of
   [the rollback after a change of the structure](#the-update-changed-the-structure). Whatever it
   writes meanwhile is replaced or lost.
2. Take the code of the deployed version and run `bun install --frozen-lockfile`.
3. [Give the command its variables](#give-the-command-its-variables).
4. Run the command with the path of the file, or with the name of a backup of the backup storage:

   ```sh
   bun --no-env-file --tsconfig-override=tsconfig.commands.json scripts/restore.ts <file>
   bun --no-env-file --tsconfig-override=tsconfig.commands.json scripts/restore.ts --backup <name>
   ```

5. Read the [summary](#read-the-summary).
6. After a restore into the current database, resume the project. After a restore into a new one, set
   `DATABASE_URL` and `DATABASE_URL_UNPOOLED` to it in Vercel, resume the project and deploy again at
   once. Until that deployment is ready, the one before it serves the old database, and whatever is
   entered there is lost: do not use the app yet.
7. Log in, then select "Check installation" on the status screen: the check also rewrites the plan of
   the scheduled tasks.

### Give the command its variables

The command reads its environment only, never a .env file.

| Variable                         | When                                     | Value                                                                                                                                                                         |
| -------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                   | Always                                   | The pooled address of the database to restore into                                                                                                                            |
| `DATABASE_URL_UNPOOLED`          | Always                                   | The direct address of the same database                                                                                                                                       |
| `FINGERPRINT_KEY`                | Always                                   | The value that the installation uses. The command refuses to run without it; under another value, it finds nothing to withdraw or delete again                                |
| `BACKUP_ENCRYPTION_KEY`          | For a backup; a full export has none     | The key that the backup was made with, even if the installation has another one since                                                                                         |
| `INITIAL_PASSWORD`               | For a database without an account        | The same value as in Vercel. If they differ, the value in Vercel becomes the password at the first login. If you cannot read it any more, set a new one there and use it here |
| `PREVIOUS_DATABASE_URL_UNPOOLED` | For a new database, if there is one left | The direct address of the database that the installation leaves                                                                                                               |
| `BACKUP_GITHUB_REPOSITORY`       | With `--backup`                          | The backup repository, as in Vercel                                                                                                                                           |
| `BACKUP_GITHUB_TOKEN`            | With `--backup`                          | The token of the backup repository. Without it, download the file from the draft release in the browser and give its path                                                     |

Never write a value on a command line, which the history of the shell keeps, nor in a file of the
repository. Type or paste each one at a silent prompt, in a shell of its own. Enter these lines one at
a time, and leave out the variables that your case does not need:

```sh
bash
read -rs DATABASE_URL && export DATABASE_URL
read -rs DATABASE_URL_UNPOOLED && export DATABASE_URL_UNPOOLED
read -rs FINGERPRINT_KEY && export FINGERPRINT_KEY
read -rs BACKUP_ENCRYPTION_KEY && export BACKUP_ENCRYPTION_KEY
read -rs INITIAL_PASSWORD && export INITIAL_PASSWORD
read -rs PREVIOUS_DATABASE_URL_UNPOOLED && export PREVIOUS_DATABASE_URL_UNPOOLED
read -rs BACKUP_GITHUB_REPOSITORY && export BACKUP_GITHUB_REPOSITORY
read -rs BACKUP_GITHUB_TOKEN && export BACKUP_GITHUB_TOKEN
```

Run the restore in that shell, then forget the values by leaving it:

```sh
exit
```

### When the command refuses

A refusal restores nothing, exits with 1 and says what to do. Three of them concern versions:

| The command says                                               | What to do                                                                                                                                                 |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The target holds the structure of an earlier version           | Deploy this version first, or run the command from the version deployed                                                                                    |
| The target holds the structure of a later version              | Restore into a new empty database, with `PREVIOUS_DATABASE_URL_UNPOOLED` set to the database you are leaving, or run the command from the version deployed |
| The archive holds the structure of another version of Egoscope | Run the command from the version that made the file, into a new empty database                                                                             |

The command creates the structure of an empty database before it opens the file. So after a refusal
of the file, that database is no longer empty: create another one before you try with another version.

If the command stops because the previous database does not hold the ledger as this version reads it,
check that address. If it is right, leave `PREVIOUS_DATABASE_URL_UNPOOLED` out, and read below what a
restore without a ledger brings back.

### Read the summary

The command prints the summary, and the status screen shows it under "Last restore": the date of the
file, what was loaded, the players deleted again, the events withdrawn again, and the warnings. Read
the one of the **first** restore into a new database: the warning that the ledger could not be
carried over shows there only, never after a second restore into the same database.

- **The consistency check failed.** The restore is kept, the command prints each failed check and
  exits with 1. The data does not match the file: restore another one if you have it.
- **Every session ended**, with the reason `restored`. At its next contact, each device is told "Data
  restored" and erases what it held, drafts typed offline included. The drafts kept on the server are
  erased too.
- **The password.** A database that had an account keeps it and its password. A new one gets
  `INITIAL_PASSWORD`, to replace at the first login.
- **Events to check.** The summary lists the events that may be ones you had withdrawn, when the app
  cannot tell which. Open each one from the status screen, and withdraw it again if it is.

What a restore cannot do:

- It applies again only the withdrawals recorded since the file was made, less one hour, since the
  file already reflects the earlier ones. Within that hour, another event of the same player, type and
  day may be withdrawn by mistake.
- After a second restore, of a file that was itself made after a first one, the list of events to
  check is empty: the older withdrawals are no longer read. Settle the list of the first restore
  before you need a second.
- Without the previous database, a new one has no ledger. Every event withdrawn and every player
  deleted after the date of the file comes back, and you must withdraw or delete them again.

## Reset the password

No email is sent and no data is touched (TRV-63):

1. In Vercel, set `INITIAL_PASSWORD` to a new value, different from the last one and of at least 12
   characters, or the minimum that the parameters set.
2. Deploy again.
3. Open the app. At the first use of the account, the new value becomes its password, every session
   ends and a lockout is lifted. A value that is too short is refused and changes nothing.
4. Log in with that value. The app then asks you to choose another password.

For any other secret, follow the table
[If a secret leaks](../services/accounts-and-keys.md#if-a-secret-leaks).

## Replace a service

In general: stop using the app if the service holds data, since whatever is written after the export is
lost; download the full export from the status screen, create the new service, restore the data into
it, set the new configuration in Vercel and deploy, then select "Check installation". Delete the old
service only once that check passes. The section "Replaceable by" of each sheet names the alternatives
and gives the exact steps, and wins over this summary.

The full export is **not encrypted**, unlike a backup: keep it in a private place, outside the
repository, and delete it once the installation check passes.

**Database** ([steps](../services/database.md#replaceable-by)). Any hosted Postgres that accepts
`sslmode=verify-full`, with no change to the code. The full export is restored into the new database
with the [restore command](#restore-a-backup), while the old one can still be reached.

**Hosting** ([steps](../services/hosting.md#replaceable-by)). Needs code first: an adapter for what the
new host provides in place of `VERCEL_ENV` and `VERCEL_DEPLOYMENT_ID`. The database stays where it is.
Copy the variables, then point the scheduler and the Telegram webhook at the new address.

**Backup storage** ([steps](../services/backup-storage.md#replaceable-by)). Needs code first: an adapter
for the new storage. Then run the backup task by hand from the status screen, and delete the old
backups only once the new storage holds as many as the app keeps.

**Statistics source** ([steps](../services/statistics-source.md#replaceable-by)). Needs code first: an
adapter for the new source. There is nothing to move and no screen for it: every stored statistic
stays, and the season in progress is fetched again whole from the new source, each difference traced
as a correction. The owner then confirms the identity of each player in the new source (CL-TRV-14).

**Scheduler** ([steps](../services/scheduler.md#replaceable-by)). Any scheduler that can call an address
with a secret header, with no change to the code and no data to move. Give it `CRON_SECRET`.

**Detection model** ([steps](../services/detection-model.md#replaceable-by)). The provider sits behind
the app's own interface and holds no data to move. A provider other than the two of the sheet needs an
adapter.

**Notifications** ([steps](../services/telegram.md#replaceable-by)). Telegram itself is not replaced,
only its bot: create a new one, set `TELEGRAM_BOT_TOKEN`, deploy, select "Check installation", which
registers the webhook of the new bot, then link the conversation again.

## Development tools: two behaviors of Stryker

The project works around two behaviors of Stryker 10.1.1, the version that `package.json` pins. Both are
worth reporting upstream, and nothing here depends on a fix:

- With `testFiles` set, the planner gives a mutant of code that runs when a module loads a test
  filter, and activates it at run time, after the module has loaded
  (`mutantActivation: testFilter ? 'runtime' : 'static'`). The mutant survives untested. The
  configuration therefore leaves `testFiles` unset (pull request #337).
- The incremental mode keeps a kill when the only code that changed is outside the mutant and outside
  the lines of its tests, such as a helper above the first test of a file. After such a change, run
  `bun run test:mutation --force` (pull request #339).
