import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BridgeError } from "./errors.js";
import { routeKey } from "./routes.js";

export type Db = DatabaseSync;

/**
 * Schema migrations, applied in order. Never edit a shipped migration;
 * add a new one. PRAGMA user_version records how many have run.
 */
export const MIGRATIONS: readonly string[] = [
  `CREATE TABLE agents (
     id            TEXT PRIMARY KEY,
     display_name  TEXT NOT NULL,
     registered_at TEXT NOT NULL,
     last_seen_at  TEXT
   ) STRICT;`,

  // 2: changes from SPEC.md. A change is shown as "c" + seq (e.g. c12).
  // Endpoints and files get their own tables so later features (API
  // contract check, file ownership) can query them directly.
  `CREATE TABLE changes (
     seq            INTEGER PRIMARY KEY AUTOINCREMENT,
     from_agent     TEXT NOT NULL REFERENCES agents (id),
     created_at     TEXT NOT NULL,
     summary        TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 500),
     reason         TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
     git_branch     TEXT NOT NULL,
     git_commit     TEXT,
     git_dirty      INTEGER NOT NULL DEFAULT 0 CHECK (git_dirty IN (0, 1)),
     status         TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'approved', 'rejected', 'superseded')),
     decided_at     TEXT,
     reject_reason  TEXT,
     superseded_by  INTEGER REFERENCES changes (seq)
   ) STRICT;
   CREATE INDEX changes_by_status ON changes (status, seq);

   CREATE TABLE change_endpoints (
     change_seq      INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     position        INTEGER NOT NULL,
     method          TEXT NOT NULL
                     CHECK (method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS')),
     path            TEXT NOT NULL CHECK (substr(path, 1, 1) = '/'),
     request_shape   TEXT CHECK (length(request_shape) <= 2000),
     response_shape  TEXT CHECK (length(response_shape) <= 2000),
     breaking        INTEGER NOT NULL CHECK (breaking IN (0, 1)),
     PRIMARY KEY (change_seq, position)
   ) STRICT;
   CREATE INDEX change_endpoints_by_route ON change_endpoints (method, path);

   CREATE TABLE change_files (
     change_seq  INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     path        TEXT NOT NULL,
     PRIMARY KEY (change_seq, path)
   ) STRICT;

   -- Read state per agent: a row means this agent has handled this change.
   CREATE TABLE acks (
     agent_id    TEXT NOT NULL REFERENCES agents (id),
     change_seq  INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     acked_at    TEXT NOT NULL,
     PRIMARY KEY (agent_id, change_seq)
   ) STRICT;`,

  // 3: less noise. approved_at marks changes that were ever approved (a
  // superseded change may or may not have been). acks.auto_reason is set
  // when changehop, not the agent, marked a change as handled (it was reverted
  // or replaced). Reverts and git-diff warnings are stored per change.
  // git_snapshot is a commit of the publisher's working tree at publish time
  // (`git stash create`), so the next diff starts exactly where this one ended.
  `ALTER TABLE changes ADD COLUMN approved_at TEXT;
   ALTER TABLE changes ADD COLUMN git_snapshot TEXT;
   UPDATE changes SET approved_at = decided_at
     WHERE status = 'approved' OR (status = 'superseded' AND decided_at IS NOT NULL);

   ALTER TABLE acks ADD COLUMN auto_reason TEXT CHECK (auto_reason IN ('reverted', 'replaced'));

   CREATE TABLE change_reverts (
     change_seq   INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     reverts_seq  INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     PRIMARY KEY (change_seq, reverts_seq),
     CHECK (reverts_seq < change_seq)
   ) STRICT;

   CREATE TABLE change_warnings (
     change_seq  INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     position    INTEGER NOT NULL,
     kind        TEXT NOT NULL CHECK (kind IN ('file-unchanged', 'unpublished-route', 'no-diff')),
     message     TEXT NOT NULL,
     PRIMARY KEY (change_seq, position)
   ) STRICT;`,
  // 4: one pending change per endpoint. draft_of links a pending change to
  // the newer pending change it was merged into; approving that one approves
  // its drafts too. dropped_reason marks a change changehop closed by itself
  // because, with its drafts, it ended where the other agents already are.
  `ALTER TABLE changes ADD COLUMN draft_of INTEGER REFERENCES changes (seq);
   ALTER TABLE changes ADD COLUMN dropped_reason TEXT CHECK (dropped_reason IS NULL OR dropped_reason = 'no-net-change');
   CREATE INDEX changes_draft_of ON changes (draft_of);`,
  // 5: requirements (what the developer asked for), recorded and linked to
  // changes by the developer in the dashboard. Agents never read or write these.
  `CREATE TABLE requirements (
     seq         INTEGER PRIMARY KEY AUTOINCREMENT,
     title       TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
     details     TEXT NOT NULL DEFAULT '' CHECK (length(details) <= 2000),
     created_at  TEXT NOT NULL,
     done_at     TEXT
   ) STRICT;

   CREATE TABLE change_requirements (
     change_seq       INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     requirement_seq  INTEGER NOT NULL REFERENCES requirements (seq) ON DELETE CASCADE,
     linked_at        TEXT NOT NULL,
     PRIMARY KEY (change_seq, requirement_seq)
   ) STRICT;`,
  // 6: lane warnings (a change touching another agent's folders). SQLite
  // cannot change a CHECK constraint, so the table is rebuilt; rows are kept.
  `CREATE TABLE change_warnings_v6 (
     change_seq  INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     position    INTEGER NOT NULL,
     kind        TEXT NOT NULL CHECK (kind IN ('file-unchanged', 'unpublished-route', 'no-diff', 'lane-listed', 'lane-git')),
     message     TEXT NOT NULL,
     PRIMARY KEY (change_seq, position)
   ) STRICT;
   INSERT INTO change_warnings_v6 SELECT change_seq, position, kind, message FROM change_warnings;
   DROP TABLE change_warnings;
   ALTER TABLE change_warnings_v6 RENAME TO change_warnings;`,
  // 7: skills. Sources the developer approved, what changehop installed, and
  // the skills an agent says it used for a change.
  `CREATE TABLE skill_sources (
     seq         INTEGER PRIMARY KEY,
     location    TEXT NOT NULL UNIQUE,
     kind        TEXT NOT NULL CHECK (kind IN ('git', 'folder')),
     added_at    TEXT NOT NULL,
     fetched_at  TEXT,
     commit_hash TEXT
   ) STRICT;
   CREATE TABLE skill_installs (
     seq          INTEGER PRIMARY KEY,
     name         TEXT NOT NULL,
     source       TEXT NOT NULL,
     source_rev   TEXT,
     worktree     TEXT NOT NULL,
     folder       TEXT NOT NULL,
     files        TEXT NOT NULL,
     installed_at TEXT NOT NULL
   ) STRICT;
   CREATE TABLE change_skills (
     change_seq INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     skill      TEXT NOT NULL,
     PRIMARY KEY (change_seq, skill)
   ) STRICT;`,
  // 8: endpoint identity ignores how a path parameter is spelled
  // (":id", "{id}", ":userId") and a trailing slash. route_key is
  // routeKey(method, path), filled by changehop (SQLite calls changehop's own
  // function for the rows that already exist).
  `ALTER TABLE change_endpoints ADD COLUMN route_key TEXT;
   UPDATE change_endpoints SET route_key = bridge_route_key(method, path);
   CREATE INDEX change_endpoints_by_key ON change_endpoints (route_key, change_seq);`,
  // 9: what the API looked like in the code at set-up, at each publish and
  // when the person accepts the code as it is, so changes nobody published
  // can be found (Phase 1). `api` is JSON: endpoints with the shapes read
  // from the code, and a hash of every backend file.
  `CREATE TABLE api_snapshots (
     id         INTEGER PRIMARY KEY,
     branch     TEXT NOT NULL,
     git_commit TEXT,
     taken_at   TEXT NOT NULL,
     reason     TEXT NOT NULL CHECK (reason IN ('init', 'publish', 'accept', 'first-look')),
     change_seq INTEGER REFERENCES changes (seq),
     api        TEXT NOT NULL
   ) STRICT;
   CREATE INDEX api_snapshots_by_branch ON api_snapshots (branch, id);`,
  // 10: the optional approval passphrase (Phase 1). Only the public key and
  // the scrypt salt are stored; each approval carries a signature.
  `CREATE TABLE approval_key (
     id         INTEGER PRIMARY KEY CHECK (id = 1),
     public_key TEXT NOT NULL,
     salt       TEXT NOT NULL,
     created_at TEXT NOT NULL
   ) STRICT;
   ALTER TABLE changes ADD COLUMN approval_sig TEXT;`,
  // 11: what each agent's stop hook already asked about (Phase 1), so it
  // asks once for the same set of unpublished changes.
  `CREATE TABLE hook_prompts (
     agent_id    TEXT NOT NULL,
     worktree    TEXT NOT NULL,
     fingerprint TEXT NOT NULL,
     asked_at    TEXT NOT NULL,
     PRIMARY KEY (agent_id, worktree, fingerprint)
   ) STRICT;`,
  // 12: a "not-checked" warning, for a publish check that could not run (Phase 1 audit).
  `CREATE TABLE change_warnings_v12 (
     change_seq  INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     position    INTEGER NOT NULL,
     kind        TEXT NOT NULL CHECK (kind IN ('file-unchanged', 'unpublished-route', 'no-diff', 'lane-listed', 'lane-git', 'not-checked')),
     message     TEXT NOT NULL,
     PRIMARY KEY (change_seq, position)
   ) STRICT;
   INSERT INTO change_warnings_v12 SELECT change_seq, position, kind, message FROM change_warnings;
   DROP TABLE change_warnings;
   ALTER TABLE change_warnings_v12 RENAME TO change_warnings;`,
  // 13: what the person asked each agent, and what each agent did (Phase 2).
  `CREATE TABLE requests (
     seq          INTEGER PRIMARY KEY,
     agent_id     TEXT NOT NULL,
     worktree     TEXT NOT NULL,
     text         TEXT NOT NULL,
     source       TEXT NOT NULL CHECK (source IN ('hook', 'typed')),
     conversation TEXT,
     created_at   TEXT NOT NULL,
     git_tree     TEXT,
     redacted     INTEGER NOT NULL DEFAULT 0 CHECK (redacted IN (0, 1))
   ) STRICT;
   CREATE INDEX requests_by_agent ON requests (agent_id, worktree, seq);
   CREATE TABLE work_reports (
     seq        INTEGER PRIMARY KEY,
     agent_id   TEXT NOT NULL,
     worktree   TEXT NOT NULL,
     created_at TEXT NOT NULL,
     git_tree   TEXT
   ) STRICT;
   CREATE TABLE work_items (
     report_seq  INTEGER NOT NULL REFERENCES work_reports (seq) ON DELETE CASCADE,
     position    INTEGER NOT NULL,
     did         TEXT NOT NULL,
     request_seq INTEGER REFERENCES requests (seq),
     files       TEXT NOT NULL,
     PRIMARY KEY (report_seq, position)
   ) STRICT;
   CREATE TABLE file_edits (
     id          INTEGER PRIMARY KEY,
     agent_id    TEXT NOT NULL,
     worktree    TEXT NOT NULL,
     path        TEXT NOT NULL,
     at          TEXT NOT NULL,
     request_seq INTEGER REFERENCES requests (seq)
   ) STRICT;
   CREATE TABLE settings (
     key   TEXT PRIMARY KEY,
     value TEXT NOT NULL
   ) STRICT;`,
  // 14: handoff and project map (Phase 3): items beyond APIs, the decision
  // log, handoff briefs, and an "unlisted" publish warning.
  `CREATE TABLE change_items (
     change_seq   INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     position     INTEGER NOT NULL,
     kind         TEXT NOT NULL CHECK (kind IN ('schema', 'type', 'dependency', 'env')),
     name         TEXT NOT NULL,
     action       TEXT,
     detail       TEXT,
     file         TEXT,
     version      TEXT,
     renamed_from TEXT,
     why          TEXT,
     breaking     INTEGER NOT NULL DEFAULT 0 CHECK (breaking IN (0, 1)),
     PRIMARY KEY (change_seq, position)
   ) STRICT;
   CREATE TABLE decisions (
     seq        INTEGER PRIMARY KEY,
     change_seq INTEGER REFERENCES changes (seq) ON DELETE CASCADE,
     decision   TEXT NOT NULL,
     why        TEXT,
     files      TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL
   ) STRICT;
   CREATE INDEX decisions_by_change ON decisions (change_seq);
   CREATE TABLE handoffs (
     seq          INTEGER PRIMARY KEY,
     to_agent     TEXT NOT NULL,
     from_agent   TEXT,
     task         TEXT,
     brief        TEXT NOT NULL,
     created_at   TEXT NOT NULL,
     picked_up_at TEXT
   ) STRICT;
   CREATE TABLE change_warnings_v14 (
     change_seq  INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     position    INTEGER NOT NULL,
     kind        TEXT NOT NULL CHECK (kind IN ('file-unchanged', 'unpublished-route', 'no-diff', 'lane-listed', 'lane-git', 'not-checked', 'unlisted')),
     message     TEXT NOT NULL,
     PRIMARY KEY (change_seq, position)
   ) STRICT;
   INSERT INTO change_warnings_v14 SELECT change_seq, position, kind, message FROM change_warnings;
   DROP TABLE change_warnings;
   ALTER TABLE change_warnings_v14 RENAME TO change_warnings;`,
  // 15: approved updates the agents' hooks delivered (Phase 4). Delivery is not acknowledgement.
  `CREATE TABLE deliveries (
     agent_id     TEXT NOT NULL,
     change_seq   INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     delivered_at TEXT NOT NULL,
     PRIMARY KEY (agent_id, change_seq, delivered_at)
   ) STRICT;`,
  // 16: the person's own test, build and type-check commands, and each \`changehop verify\` run (Phase 6).
  `CREATE TABLE project_commands (
     kind         TEXT NOT NULL CHECK (kind IN ('test', 'build', 'typecheck')),
     folder       TEXT NOT NULL,
     command      TEXT NOT NULL,
     timeout_sec  INTEGER NOT NULL,
     confirmed_at TEXT NOT NULL,
     PRIMARY KEY (kind, folder)
   ) STRICT;
   CREATE TABLE verify_runs (
     id          INTEGER PRIMARY KEY,
     worktree    TEXT NOT NULL,
     branch      TEXT NOT NULL,
     git_commit  TEXT,
     tree        TEXT,
     started_at  TEXT NOT NULL,
     finished_at TEXT NOT NULL,
     ok          INTEGER NOT NULL,
     results     TEXT NOT NULL
   ) STRICT;
   CREATE INDEX verify_runs_by_tree ON verify_runs (tree, id);`,
  // 17: agent runs that changehop started on their own branch and worktree (Phase 6 B).
  `CREATE TABLE agent_runs (
     seq           INTEGER PRIMARY KEY,
     change_seq    INTEGER NOT NULL REFERENCES changes (seq),
     agent_id      TEXT NOT NULL,
     mode          TEXT NOT NULL DEFAULT 'manual' CHECK (mode IN ('manual', 'automatic')),
     branch        TEXT NOT NULL,
     worktree      TEXT NOT NULL,
     base_commit   TEXT NOT NULL,
     started_at    TEXT NOT NULL,
     finished_at   TEXT,
     status        TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'timeout')),
     exit_code     INTEGER,
     cost_usd      REAL,
     summary       TEXT,
     verify_run_id INTEGER REFERENCES verify_runs (id),
     verify_exit   INTEGER,
     commit_hash   TEXT,
     commit_note   TEXT,
     cleaned_at    TEXT
   ) STRICT;
   CREATE INDEX agent_runs_by_change ON agent_runs (change_seq, agent_id);`,
  // 18: automatic mode (Phase 6 C): the log of every automatic decision,
  // which changes changehop approved by itself, and each run's process group.
  `CREATE TABLE auto_decisions (
     id          INTEGER PRIMARY KEY,
     at          TEXT NOT NULL,
     change_seq  INTEGER REFERENCES changes (seq),
     run_seq     INTEGER REFERENCES agent_runs (seq),
     agent_id    TEXT,
     action      TEXT NOT NULL CHECK (action IN ('approved', 'asked', 'ran', 'could-not-run', 'stopped', 'undone', 'mode')),
     reason      TEXT NOT NULL,
     detail      TEXT
   ) STRICT;
   CREATE INDEX auto_decisions_by_change ON auto_decisions (change_seq, id);
   ALTER TABLE changes ADD COLUMN auto_approved INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE agent_runs ADD COLUMN pid INTEGER;`,
  // 19: when each hook last ran, for `changehop doctor` (Phase 8). One row per
  // agent, program it belongs to (surface, '' for the agent's main one), event,
  // worktree, and the program that ran it: ran_in is '' when its own program
  // ran it, else the surface of the other agent program that ran it for
  // compatibility (and where it did nothing).
  `CREATE TABLE hook_runs (
     agent_id      TEXT NOT NULL,
     surface       TEXT NOT NULL DEFAULT '',
     event         TEXT NOT NULL,
     worktree      TEXT NOT NULL,
     ran_in        TEXT NOT NULL DEFAULT '',
     last_at       TEXT NOT NULL,
     last_outcome  TEXT NOT NULL CHECK (last_outcome IN ('ok', 'skipped', 'failed')),
     last_note     TEXT,
     runs          INTEGER NOT NULL DEFAULT 1,
     PRIMARY KEY (agent_id, surface, event, worktree, ran_in)
   ) STRICT;`,
  // 20: memory (Phase 9). Each agent session's start and last turn, from the
  // hooks and git; and what the agents noted with save_progress. The text
  // search over memories is created in memory.ts, outside the migrations, so
  // a SQLite built without FTS5 still opens the database.
  `CREATE TABLE sessions (
     agent_id     TEXT NOT NULL,
     session      TEXT NOT NULL,
     worktree     TEXT NOT NULL,
     started_at   TEXT NOT NULL,
     start_head   TEXT,
     start_tree   TEXT,
     last_at      TEXT NOT NULL,
     last_head    TEXT,
     last_tree    TEXT,
     turns        INTEGER NOT NULL DEFAULT 0,
     ended        TEXT CHECK (ended IN ('finished', 'cut', 'cancelled')),
     ended_why    TEXT,
     last_message TEXT,
     PRIMARY KEY (agent_id, session, worktree)
   ) STRICT;
   CREATE INDEX sessions_by_time ON sessions (worktree, last_at);
   CREATE TABLE memories (
     seq        INTEGER PRIMARY KEY,
     kind       TEXT NOT NULL CHECK (kind IN ('goal', 'done', 'next', 'decision', 'failed', 'question')),
     text       TEXT NOT NULL,
     why        TEXT,
     files      TEXT NOT NULL DEFAULT '[]',
     agent_id   TEXT NOT NULL,
     session    TEXT,
     worktree   TEXT NOT NULL,
     goal_seq   INTEGER REFERENCES memories (seq) ON DELETE SET NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     closed_at  TEXT,
     edited     INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1)),
     outdated   TEXT
   ) STRICT;
   CREATE INDEX memories_by_kind ON memories (worktree, kind, seq);`,
  // 21: agents working together (Phase 10).
  // change_targets: decided when a change is approved; no row means it is sent.
  // change_overrules: an approved change (winner) replaced what another agent's
  // changes, up to loser_max_seq, said about one thing (an endpoint's route
  // key, or "type:...", "dependency:...", "env:...", "schema:...").
  // file_claims: the last edit each agent was about to make to a file (path
  // only), until its turn ends. edit_warnings: edits changehop stopped once.
  `CREATE TABLE change_targets (
     change_seq INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     agent_id   TEXT NOT NULL,
     sent       INTEGER NOT NULL CHECK (sent IN (0, 1)),
     why        TEXT NOT NULL,
     PRIMARY KEY (change_seq, agent_id)
   ) STRICT;
   CREATE TABLE change_overrules (
     winner_seq    INTEGER NOT NULL REFERENCES changes (seq) ON DELETE CASCADE,
     loser_agent   TEXT NOT NULL,
     thing         TEXT NOT NULL,
     loser_max_seq INTEGER NOT NULL,
     PRIMARY KEY (winner_seq, loser_agent, thing)
   ) STRICT;
   CREATE TABLE file_claims (
     agent_id    TEXT NOT NULL,
     worktree    TEXT NOT NULL,
     path        TEXT NOT NULL,
     session     TEXT NOT NULL DEFAULT '',
     at          TEXT NOT NULL,
     released_at TEXT,
     PRIMARY KEY (agent_id, worktree, path, session)
   ) STRICT;
   CREATE INDEX file_claims_by_path ON file_claims (path);
   CREATE TABLE edit_warnings (
     id             INTEGER PRIMARY KEY,
     at             TEXT NOT NULL,
     agent_id       TEXT NOT NULL,
     worktree       TEXT NOT NULL,
     path           TEXT NOT NULL,
     other_agent    TEXT NOT NULL,
     other_worktree TEXT NOT NULL
   ) STRICT;`,
  // 22: plain-language visibility (Phase 11). sessions.files: what the session
  // changed (names and line counts), kept because git may delete the snapshots.
  // briefs: the size of each text changehop handed an agent, never the text.
  `ALTER TABLE sessions ADD COLUMN files TEXT;
   CREATE TABLE briefs (
     id       INTEGER PRIMARY KEY,
     at       TEXT NOT NULL,
     agent_id TEXT NOT NULL,
     worktree TEXT NOT NULL,
     session  TEXT,
     kind     TEXT NOT NULL CHECK (kind IN ('session', 'updates', 'project', 'handoff', 'run')),
     chars    INTEGER NOT NULL
   ) STRICT;
   CREATE INDEX briefs_by_agent ON briefs (agent_id, worktree, at);`,
  // 23: product quality (Phase 12). How long each hook took, for `changehop
  // doctor`; and the changehop process a run belongs to, so a run whose
  // changehop was killed does not look as if it were still going.
  `ALTER TABLE hook_runs ADD COLUMN last_ms INTEGER;
   ALTER TABLE hook_runs ADD COLUMN max_ms INTEGER;
   ALTER TABLE agent_runs ADD COLUMN owner_pid INTEGER;`,
  // 24: the Mac app (Phase 13). app_key: the public key the person paired with
  // this project; it counts only while it is also the one kept outside the
  // project (core/appkey.ts). app_notices: notifications handed to the app.
  // decisions: a corrected one points to its replacement, a deleted one that
  // came with a change is hidden; the change keeps the original.
  // AUTOINCREMENT: answered notices are deleted, and the app would take a
  // reused id for one it already showed.
  `CREATE TABLE app_key (
     id         INTEGER PRIMARY KEY CHECK (id = 1),
     public_key TEXT NOT NULL,
     paired_at  TEXT NOT NULL
   ) STRICT;
   CREATE TABLE app_notices (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     at         TEXT NOT NULL,
     title      TEXT NOT NULL,
     body       TEXT NOT NULL,
     change_seq INTEGER
   ) STRICT;
   ALTER TABLE decisions ADD COLUMN replaced_by INTEGER;
   ALTER TABLE decisions ADD COLUMN hidden_at TEXT;`,
  // 25: the run a notice is about, so that a click on it opens the run.
  `ALTER TABLE app_notices ADD COLUMN run_seq INTEGER;`,
  // 26: what the project says about its own past (Phase 17, core/past.ts).
  // key: a fingerprint of the line as it was found, so that reading again
  // neither repeats a line nor brings back a deleted one (whose text is
  // erased). confirmed: the person corrected it or said it is right.
  `CREATE TABLE past_lines (
     seq        INTEGER PRIMARY KEY AUTOINCREMENT,
     key        TEXT NOT NULL UNIQUE,
     kind       TEXT NOT NULL CHECK (kind IN ('about', 'feature', 'decision', 'rule')),
     text       TEXT NOT NULL,
     why        TEXT,
     origin     TEXT NOT NULL CHECK (origin IN ('git', 'document', 'instructions', 'conversation', 'agent')),
     source     TEXT NOT NULL,
     unsure     TEXT,
     state      TEXT NOT NULL CHECK (state IN ('waiting', 'approved', 'deleted')),
     confirmed  INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),
     found_at   TEXT NOT NULL,
     decided_at TEXT
   ) STRICT;`,
  // 27: one project story (Phase 18, core/projectstory.ts). hashes and hash:
  // the files' fingerprints when a decision or change was written down; null
  // from before, so not known. finished: the agent said that the goal is done.
  // story_marks: lines ("d3", "c5") the person pinned, or took out (changes
  // only). past_lines is made again because its origin may now be the person.
  `ALTER TABLE decisions ADD COLUMN hashes TEXT;
   ALTER TABLE change_files ADD COLUMN hash TEXT;
   ALTER TABLE memories ADD COLUMN finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0, 1));
   CREATE TABLE story_marks (
     line   TEXT PRIMARY KEY,
     pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
     hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1))
   ) STRICT;
   CREATE TABLE past_lines_new (
     seq        INTEGER PRIMARY KEY AUTOINCREMENT,
     key        TEXT NOT NULL UNIQUE,
     kind       TEXT NOT NULL CHECK (kind IN ('about', 'feature', 'decision', 'rule')),
     text       TEXT NOT NULL,
     why        TEXT,
     origin     TEXT NOT NULL CHECK (origin IN ('git', 'document', 'instructions', 'conversation', 'agent', 'person')),
     source     TEXT NOT NULL,
     unsure     TEXT,
     state      TEXT NOT NULL CHECK (state IN ('waiting', 'approved', 'deleted')),
     confirmed  INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),
     found_at   TEXT NOT NULL,
     decided_at TEXT
   ) STRICT;
   INSERT INTO past_lines_new SELECT * FROM past_lines;
   DROP TABLE past_lines;
   ALTER TABLE past_lines_new RENAME TO past_lines;`,

  // 28: switching without a word (Phase 19). turn_began_at: when the session's
  // last turn began (a time, never the text), so that a turn that never ended
  // can be told from one that did. kept: the person said that a line of what
  // changehop saw is right.
  `ALTER TABLE sessions ADD COLUMN turn_began_at TEXT;
   UPDATE sessions SET turn_began_at = last_at WHERE turns = 0;
   ALTER TABLE story_marks ADD COLUMN kept INTEGER NOT NULL DEFAULT 0 CHECK (kept IN (0, 1));`,

  // 29: the receipt (Phase 20, core/receipt.ts). after_agent: the person let
  // the command run by itself after an agent says it is done; those from
  // before were confirmed for `changehop verify` only. done_at and done_tree:
  // when the session last finished a turn, and the code then; a turn that was
  // stopped or cut off does not count.
  `ALTER TABLE project_commands ADD COLUMN after_agent INTEGER NOT NULL DEFAULT 0 CHECK (after_agent IN (0, 1));
   ALTER TABLE sessions ADD COLUMN done_at TEXT;
   ALTER TABLE sessions ADD COLUMN done_tree TEXT;
   UPDATE sessions SET done_at = last_at, done_tree = last_tree WHERE ended = 'finished';
   ALTER TABLE app_notices ADD COLUMN receipt_seq INTEGER;
   CREATE TABLE receipts (
     seq         INTEGER PRIMARY KEY AUTOINCREMENT,
     agent_id    TEXT NOT NULL,
     session     TEXT NOT NULL,
     worktree    TEXT NOT NULL,
     since       TEXT NOT NULL,
     created_at  TEXT NOT NULL,
     from_tree   TEXT NOT NULL,
     to_tree     TEXT NOT NULL,
     background  INTEGER NOT NULL DEFAULT 0 CHECK (background IN (0, 1)),
     status      TEXT NOT NULL CHECK (status IN ('waiting', 'running', 'done')),
     pid         INTEGER,
     started_at  TEXT,
     finished_at TEXT,
     data        TEXT
   ) STRICT;
   CREATE INDEX receipts_by_worktree ON receipts (worktree, seq);`,
  // 30: the next step (Phase 22), and runs that belong to one instead of a
  // change. SQLite cannot drop NOT NULL, so agent_runs is made again; the
  // table that points to it is put aside meanwhile.
  `CREATE TABLE next_steps (
     seq         INTEGER PRIMARY KEY,
     worktree    TEXT NOT NULL,
     to_agent    TEXT NOT NULL,
     task        TEXT,
     created_at  TEXT NOT NULL,
     status      TEXT NOT NULL CHECK (status IN ('waiting', 'ready', 'done', 'off')),
     -- The receipt of the work it goes on from. Old receipts are deleted.
     receipt_seq INTEGER,
     ready_at    TEXT
   ) STRICT;
   CREATE UNIQUE INDEX next_steps_open ON next_steps (worktree) WHERE status IN ('waiting', 'ready');

   CREATE TABLE auto_decisions_kept AS SELECT * FROM auto_decisions;
   DROP TABLE auto_decisions;
   CREATE TABLE agent_runs_new (
     seq           INTEGER PRIMARY KEY,
     change_seq    INTEGER REFERENCES changes (seq),
     step_seq      INTEGER REFERENCES next_steps (seq),
     agent_id      TEXT NOT NULL,
     mode          TEXT NOT NULL DEFAULT 'manual' CHECK (mode IN ('manual', 'automatic')),
     branch        TEXT NOT NULL,
     worktree      TEXT NOT NULL,
     base_commit   TEXT NOT NULL,
     started_at    TEXT NOT NULL,
     finished_at   TEXT,
     status        TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed', 'timeout')),
     exit_code     INTEGER,
     cost_usd      REAL,
     summary       TEXT,
     verify_run_id INTEGER REFERENCES verify_runs (id),
     verify_exit   INTEGER,
     commit_hash   TEXT,
     commit_note   TEXT,
     cleaned_at    TEXT,
     pid           INTEGER,
     owner_pid     INTEGER,
     CHECK ((change_seq IS NULL) != (step_seq IS NULL))
   ) STRICT;
   INSERT INTO agent_runs_new (seq, change_seq, agent_id, mode, branch, worktree, base_commit, started_at, finished_at, status, exit_code, cost_usd, summary, verify_run_id, verify_exit, commit_hash, commit_note, cleaned_at, pid, owner_pid)
     SELECT seq, change_seq, agent_id, mode, branch, worktree, base_commit, started_at, finished_at, status, exit_code, cost_usd, summary, verify_run_id, verify_exit, commit_hash, commit_note, cleaned_at, pid, owner_pid FROM agent_runs;
   DROP TABLE agent_runs;
   ALTER TABLE agent_runs_new RENAME TO agent_runs;
   CREATE INDEX agent_runs_by_change ON agent_runs (change_seq, agent_id);
   CREATE TABLE auto_decisions (
     id          INTEGER PRIMARY KEY,
     at          TEXT NOT NULL,
     change_seq  INTEGER REFERENCES changes (seq),
     run_seq     INTEGER REFERENCES agent_runs (seq),
     agent_id    TEXT,
     action      TEXT NOT NULL CHECK (action IN ('approved', 'asked', 'ran', 'could-not-run', 'stopped', 'undone', 'mode')),
     reason      TEXT NOT NULL,
     detail      TEXT
   ) STRICT;
   INSERT INTO auto_decisions (id, at, change_seq, run_seq, agent_id, action, reason, detail) SELECT id, at, change_seq, run_seq, agent_id, action, reason, detail FROM auto_decisions_kept;
   DROP TABLE auto_decisions_kept;
   CREATE INDEX auto_decisions_by_change ON auto_decisions (change_seq, id);`,
  // 31: trying again (Phase 23). run_tries: each try of a run. problem: why a
  // step is not done, though its agent ended well. fixes: failures sent back
  // to an agent's open session; fix_waits: the hooks that wait for one.
  `ALTER TABLE agent_runs ADD COLUMN problem TEXT;
   ALTER TABLE receipts ADD COLUMN waited_at TEXT;
   CREATE TABLE run_tries (
     run_seq       INTEGER NOT NULL REFERENCES agent_runs (seq) ON DELETE CASCADE,
     n             INTEGER NOT NULL,
     finished_at   TEXT NOT NULL,
     commit_hash   TEXT,
     verify_run_id INTEGER,
     -- What failed after it, in a few words; null when nothing did.
     failed        TEXT,
     PRIMARY KEY (run_seq, n)
   ) STRICT;
   CREATE TABLE fixes (
     receipt_seq INTEGER PRIMARY KEY,
     agent_id    TEXT NOT NULL,
     worktree    TEXT NOT NULL,
     session     TEXT NOT NULL,
     at          TEXT NOT NULL,
     base_tree   TEXT NOT NULL,
     failure     TEXT NOT NULL,
     same        INTEGER NOT NULL,
     message     TEXT NOT NULL,
     sent_at     TEXT
   ) STRICT;
   CREATE INDEX fixes_by_session ON fixes (agent_id, worktree, session, at);
   CREATE TABLE fix_waits (
     agent_id TEXT NOT NULL,
     worktree TEXT NOT NULL,
     session  TEXT NOT NULL,
     pid      INTEGER NOT NULL,
     at       TEXT NOT NULL
   ) STRICT;`,
  // 32: whole jobs (Phase 24). job_turns: each time an agent is given
  // something to do for a step; for an open session its hooks take it and
  // say when the turn ended.
  `ALTER TABLE agent_runs ADD COLUMN about TEXT;
   CREATE TABLE jobs (
     seq         INTEGER PRIMARY KEY,
     worktree    TEXT NOT NULL,
     task        TEXT NOT NULL,
     branch      TEXT NOT NULL,
     base_commit TEXT NOT NULL,
     created_at  TEXT NOT NULL,
     finished_at TEXT,
     status      TEXT NOT NULL CHECK (status IN ('running', 'done', 'incomplete', 'stopped')),
     why         TEXT,
     minutes     INTEGER NOT NULL,
     tries       INTEGER NOT NULL,
     per_hour    INTEGER NOT NULL,
     allow       TEXT NOT NULL,
     owner_pid   INTEGER,
     -- What failed before it began, and what holds for the finished branch; JSON.
     before      TEXT,
     final       TEXT
   ) STRICT;
   CREATE UNIQUE INDEX jobs_running ON jobs (status) WHERE status = 'running';
   CREATE TABLE job_steps (
     job_seq     INTEGER NOT NULL REFERENCES jobs (seq) ON DELETE CASCADE,
     n           INTEGER NOT NULL,
     agent_id    TEXT NOT NULL,
     task        TEXT NOT NULL,
     folders     TEXT NOT NULL,
     after       TEXT NOT NULL,
     status      TEXT NOT NULL CHECK (status IN ('waiting', 'running', 'done', 'question', 'failed', 'skipped', 'stopped')),
     branch      TEXT,
     worktree    TEXT,
     run_seq     INTEGER,
     started_at  TEXT,
     finished_at TEXT,
     tries       INTEGER NOT NULL DEFAULT 0,
     commit_hash TEXT,
     says        TEXT,
     questions   TEXT NOT NULL DEFAULT '[]',
     files       TEXT NOT NULL DEFAULT '[]',
     look        TEXT NOT NULL DEFAULT '[]',
     why         TEXT,
     PRIMARY KEY (job_seq, n)
   ) STRICT;
   CREATE TABLE job_folders (
     job_seq   INTEGER NOT NULL REFERENCES jobs (seq) ON DELETE CASCADE,
     agent_id  TEXT NOT NULL,
     worktree  TEXT NOT NULL,
     setup     TEXT NOT NULL,
     session   TEXT,
     joined_at TEXT,
     PRIMARY KEY (job_seq, agent_id)
   ) STRICT;
   CREATE TABLE job_turns (
     seq      INTEGER PRIMARY KEY,
     job_seq  INTEGER NOT NULL REFERENCES jobs (seq) ON DELETE CASCADE,
     n        INTEGER NOT NULL,
     agent_id TEXT NOT NULL,
     at       TEXT NOT NULL,
     message  TEXT,
     taken_at TEXT,
     ended_at TEXT,
     said     TEXT,
     cut      TEXT
   ) STRICT;`,

  // 33: jobs that outlive sleep, a restart and a usage limit (Phase 25). A
  // job with paused_at is still "running" for the index above, so there is
  // one unfinished job at most. beat_at: when its process last wrote.
  `ALTER TABLE jobs ADD COLUMN paused_at TEXT;
   ALTER TABLE jobs ADD COLUMN paused_ms INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE jobs ADD COLUMN beat_at TEXT;
   ALTER TABLE job_steps ADD COLUMN start_commit TEXT;
   ALTER TABLE job_steps ADD COLUMN waits_why TEXT;
   ALTER TABLE job_steps ADD COLUMN waits_until TEXT;
   ALTER TABLE job_turns ADD COLUMN try INTEGER;
   ALTER TABLE job_turns ADD COLUMN cut_limit INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE agent_runs ADD COLUMN setup TEXT;
   ALTER TABLE agent_runs ADD COLUMN conversation TEXT;`,
  // 34: yes from the phone (Phase 26). phone_key: the paired phone, as in the
  // file outside the project. phone_alerts: only what kind of news there is.
  // yes_at, yes_commit: a next step the person said yes to away from the
  // terminal, and the code they saw. allowed_at: a step's work the person
  // allowed although the yes to the job did not cover it.
  `CREATE TABLE phone_key (
     id         INTEGER PRIMARY KEY CHECK (id = 1),
     public_key TEXT NOT NULL,
     since      TEXT NOT NULL
   ) STRICT;
   CREATE TABLE phone_alerts (
     id   INTEGER PRIMARY KEY AUTOINCREMENT,
     at   TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('waiting', 'needs', 'ended'))
   ) STRICT;
   ALTER TABLE next_steps ADD COLUMN yes_at TEXT;
   ALTER TABLE next_steps ADD COLUMN yes_commit TEXT;
   ALTER TABLE job_steps ADD COLUMN allowed_at TEXT;`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** How long a write waits for another process before giving up. */
export const BUSY_TIMEOUT_MS = 5_000;

export interface OpenOptions {
  /** Create the file if it is missing. Only `changehop init` does this. */
  create?: boolean;
}

export function openDatabase(dbPath: string, options: OpenOptions = {}): Db {
  if (!existsSync(dbPath)) {
    if (!options.create) {
      throw new BridgeError(
        `changehop is not set up for this repository (no database at ${dbPath}).`,
        "Run `changehop init` in the repository, then restart your agents.",
      );
    }
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  // Private to this person: it holds what they asked their agents.
  if (options.create) chmodSync(dirname(dbPath), 0o700);

  let db: Db | undefined;
  try {
    db = new DatabaseSync(dbPath);
    prepare(db, dbPath);
    return db;
  } catch (err) {
    db?.close();
    throw err instanceof BridgeError ? err : openProblem(err, dbPath);
  }
}

/** Why the database did not open, and what the person can do. changehop never deletes or replaces a damaged one. */
function openProblem(err: unknown, dbPath: string): unknown {
  const code = ((err as { errcode?: number }).errcode ?? 0) & 0xff;
  if (code === 11 || code === 26) {
    const backup = backupsOf(dbPath)[0];
    return new BridgeError(
      `The changehop database at ${dbPath} is damaged (${(err as Error).message}).`,
      `Close your agents and move ${dbPath} aside (with ${basename(dbPath)}-wal and -shm, if they are there). ` +
        (backup ? `Then copy ${join(dirname(dbPath), backup)}, the backup from before the last upgrade, to ${dbPath}, or run \`changehop init\` to start empty.` : "Then run `changehop init`, which starts an empty one."),
    );
  }
  if (code === 14) return new BridgeError(`Could not open the changehop database at ${dbPath}: ${(err as Error).message}`, `Check that the file and its folder are yours to read and write (\`ls -la "${dirname(dbPath)}"\`), then try again.`);
  return err;
}

const BACKUP = /^backup-schema-(\d+)\.db$/;

/** Backups made before upgrades, newest schema first. */
function backupsOf(dbPath: string): string[] {
  try {
    return readdirSync(dirname(dbPath)).filter((f) => BACKUP.test(f)).sort((a, b) => Number(b.match(BACKUP)![1]) - Number(a.match(BACKUP)![1]));
  } catch {
    return [];
  }
}

/**
 * Copy the database before an upgrade changes it. Another process may be
 * upgrading at the same moment, so the copy is kept only if it really is
 * from before.
 */
function backUp(db: Db, dbPath: string, version: number): void {
  const temp = join(dirname(dbPath), `backup-${process.pid}.tmp`);
  try {
    rmSync(temp, { force: true });
    db.prepare("VACUUM INTO ?").run(temp);
    const copy = new DatabaseSync(temp);
    const from = userVersion(copy);
    copy.close();
    if (from !== version) return;
    renameSync(temp, join(dirname(dbPath), `backup-schema-${version}.db`));
  } catch (err) {
    if (((err as { errcode?: number }).errcode ?? 0) % 256 === 5) throw err; // busy: say so
    throw new BridgeError(
      `changehop needs to upgrade its database, but could not back it up first (${(err as Error).message}). Nothing was changed.`,
      `Check that ${dirname(dbPath)} has free disk space and is yours to write, then try again.`,
    );
  } finally {
    rmSync(temp, { force: true });
  }
}

function prepare(db: Db, dbPath: string): void {
  // Wait for other processes instead of failing at once, then use WAL so
  // readers never block the writer. Two agents plus the CLI share this file.
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  const from = userVersion(db);
  if (from > 0 && from < SCHEMA_VERSION) backUp(db, dbPath, from);
  migrate(db, dbPath);
  if (from > 0 && from < SCHEMA_VERSION) for (const old of backupsOf(dbPath).slice(1)) rmSync(join(dirname(dbPath), old), { force: true });
}

function userVersion(db: Db): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

export function migrate(db: Db, dbPath = "the database"): void {
  if (userVersion(db) === SCHEMA_VERSION) return;

  // Migration 8 computes endpoint keys with changehop's own normalization.
  db.function("bridge_route_key", { deterministic: true }, (method, path) => routeKey(String(method), String(path)));

  // IMMEDIATE takes the write lock up front, so two processes starting at
  // once cannot both run the same migration.
  db.exec("BEGIN IMMEDIATE;");
  try {
    const current = userVersion(db);
    if (current > SCHEMA_VERSION) {
      throw new BridgeError(
        `${dbPath} was written by a newer version of changehop (schema ${current}, this changehop understands ${SCHEMA_VERSION}).`,
        "Update changehop to the latest version, then try again.",
      );
    }
    for (let i = current; i < SCHEMA_VERSION; i++) {
      db.exec(MIGRATIONS[i]!);
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

export function now(): string {
  return new Date().toISOString();
}

/**
 * Run `fn` in one write transaction. IMMEDIATE takes the write lock at the
 * start, so with busy_timeout a second process waits its turn instead of
 * failing halfway through.
 */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = fn();
    db.exec("COMMIT;");
    return result;
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}
