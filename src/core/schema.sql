CREATE TABLE repo (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE rung (
  id INTEGER PRIMARY KEY,
  repo_id INTEGER NOT NULL REFERENCES repo (id),
  name TEXT NOT NULL CHECK (name IN ('dev', 'staging', 'prod')),
  UNIQUE (repo_id, name)
) STRICT;

CREATE TABLE project (
  id INTEGER PRIMARY KEY,
  tracker TEXT NOT NULL CHECK (tracker IN ('github', 'linear')),
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  UNIQUE (tracker, source_id)
) STRICT;

CREATE TABLE issue (
  id INTEGER PRIMARY KEY,
  repo_id INTEGER NOT NULL REFERENCES repo (id),
  project_id INTEGER REFERENCES project (id),
  tracker TEXT NOT NULL CHECK (tracker IN ('github', 'linear')),
  source_id TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'closed')),
  UNIQUE (tracker, source_id)
) STRICT;

CREATE TABLE blocked_by (
  issue_id INTEGER NOT NULL REFERENCES issue (id),
  blocker_id INTEGER NOT NULL REFERENCES issue (id),
  PRIMARY KEY (issue_id, blocker_id),
  CHECK (issue_id <> blocker_id)
) STRICT;

CREATE TABLE mission (
  id INTEGER PRIMARY KEY,
  repo_id INTEGER NOT NULL REFERENCES repo (id),
  harness TEXT NOT NULL
) STRICT;

CREATE TABLE payload (
  id INTEGER PRIMARY KEY,
  mission_id INTEGER NOT NULL REFERENCES mission (id),
  issue_id INTEGER UNIQUE REFERENCES issue (id),
  request TEXT,
  CHECK ((issue_id IS NULL) <> (request IS NULL))
) STRICT;

CREATE TABLE pull_request (
  id INTEGER PRIMARY KEY,
  github_repo TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0),
  role TEXT NOT NULL CHECK (role IN ('change', 'fix', 'promotion')),
  payload_id INTEGER REFERENCES payload (id),
  rung_id INTEGER REFERENCES rung (id),
  opened_at INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  head_committed_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'closed', 'merged')),
  merge_sha TEXT,
  UNIQUE (github_repo, number),
  CHECK ((role = 'promotion') = (payload_id IS NULL)),
  CHECK ((role = 'promotion') = (rung_id IS NOT NULL)),
  CHECK ((state = 'merged') = (merge_sha IS NOT NULL))
) STRICT;

CREATE TABLE promotion_payload (
  pull_request_id INTEGER NOT NULL REFERENCES pull_request (id),
  payload_id INTEGER NOT NULL REFERENCES payload (id),
  PRIMARY KEY (pull_request_id, payload_id)
) STRICT;

CREATE TABLE check_run (
  id INTEGER PRIMARY KEY,
  pull_request_id INTEGER NOT NULL REFERENCES pull_request (id),
  commit_sha TEXT NOT NULL,
  name TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'passed', 'failed')),
  UNIQUE (pull_request_id, commit_sha, name)
) STRICT;

CREATE TABLE review (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  pull_request_id INTEGER NOT NULL REFERENCES pull_request (id),
  author TEXT NOT NULL,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('person', 'bot')),
  state TEXT NOT NULL CHECK (state IN ('approved', 'changes_requested', 'commented', 'dismissed')),
  submitted_at INTEGER NOT NULL
) STRICT;

CREATE TABLE thread (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  pull_request_id INTEGER NOT NULL REFERENCES pull_request (id),
  resolved INTEGER NOT NULL CHECK (resolved IN (0, 1))
) STRICT;

CREATE TABLE comment (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  pull_request_id INTEGER REFERENCES pull_request (id),
  thread_id INTEGER REFERENCES thread (id),
  issue_id INTEGER REFERENCES issue (id),
  mission_id INTEGER REFERENCES mission (id),
  author TEXT NOT NULL,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('person', 'bot')),
  body TEXT NOT NULL,
  posted_at INTEGER NOT NULL,
  CHECK ((pull_request_id IS NOT NULL) + (thread_id IS NOT NULL) + (issue_id IS NOT NULL) = 1)
) STRICT;

CREATE TABLE deployment (
  id INTEGER PRIMARY KEY,
  rung_id INTEGER NOT NULL REFERENCES rung (id),
  commit_sha TEXT NOT NULL,
  UNIQUE (rung_id, commit_sha)
) STRICT;

CREATE TABLE qa_run (
  id INTEGER PRIMARY KEY,
  payload_id INTEGER NOT NULL REFERENCES payload (id),
  rung_id INTEGER NOT NULL REFERENCES rung (id),
  commit_sha TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('pass', 'fail')),
  UNIQUE (payload_id, rung_id, commit_sha)
) STRICT;

CREATE TABLE evidence (
  id INTEGER PRIMARY KEY,
  qa_run_id INTEGER NOT NULL REFERENCES qa_run (id),
  command TEXT NOT NULL,
  output TEXT NOT NULL
) STRICT;

CREATE TABLE signal (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  observed_at INTEGER NOT NULL,
  pull_request_id INTEGER REFERENCES pull_request (id),
  issue_id INTEGER REFERENCES issue (id),
  fact TEXT NOT NULL,
  url TEXT NOT NULL
) STRICT;

CREATE TABLE delivery (
  signal_id INTEGER NOT NULL REFERENCES signal (id),
  mission_id INTEGER NOT NULL REFERENCES mission (id),
  PRIMARY KEY (signal_id, mission_id)
) STRICT;

PRAGMA user_version = 1;

CREATE TABLE workflow_run (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  github_repo TEXT NOT NULL,
  workflow TEXT NOT NULL,
  branch TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'passed', 'failed'))
) STRICT;

CREATE TABLE github_deployment (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  github_repo TEXT NOT NULL,
  environment TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'pending', 'in_progress', 'success', 'failure', 'error', 'inactive'))
) STRICT;

PRAGMA user_version = 2;

ALTER TABLE mission ADD COLUMN start TEXT NOT NULL DEFAULT 'manual' CHECK (start IN ('manual', 'auto'));

ALTER TABLE issue ADD COLUMN labels TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(labels) AND json_type(labels) = 'array');

PRAGMA user_version = 3;

ALTER TABLE mission ADD COLUMN session TEXT;

ALTER TABLE mission ADD COLUMN block TEXT;

ALTER TABLE mission ADD COLUMN folder TEXT;

ALTER TABLE mission ADD COLUMN started_at INTEGER CHECK ((session IS NULL) = (block IS NULL) AND (block IS NULL) = (folder IS NULL) AND (folder IS NULL) = (started_at IS NULL));

PRAGMA user_version = 4;

CREATE TABLE plan (
  mission_id INTEGER NOT NULL UNIQUE REFERENCES mission (id),
  issue_id INTEGER REFERENCES issue (id),
  project_id INTEGER REFERENCES project (id),
  CHECK ((issue_id IS NULL) <> (project_id IS NULL))
) STRICT;

PRAGMA user_version = 5;

CREATE TABLE required_check (
  pull_request_id INTEGER NOT NULL REFERENCES pull_request (id),
  name TEXT NOT NULL,
  PRIMARY KEY (pull_request_id, name)
) STRICT;

CREATE TABLE merge_yes (
  pull_request_id INTEGER PRIMARY KEY REFERENCES pull_request (id),
  said_at INTEGER NOT NULL
) STRICT;

PRAGMA user_version = 6;

CREATE TABLE review_candidate (
  id INTEGER PRIMARY KEY,
  github_repo TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0),
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  url TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  requested INTEGER NOT NULL CHECK (requested IN (0, 1)),
  reviewed INTEGER NOT NULL CHECK (reviewed IN (0, 1)),
  teams TEXT NOT NULL CHECK (json_valid(teams) AND json_type(teams) = 'array'),
  paths TEXT NOT NULL CHECK (json_valid(paths) AND json_type(paths) = 'array'),
  UNIQUE (github_repo, number)
) STRICT;

CREATE TABLE review_skip (
  github_repo TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0),
  skipped_at INTEGER NOT NULL,
  PRIMARY KEY (github_repo, number)
) STRICT;

CREATE TABLE review_mission (
  mission_id INTEGER NOT NULL UNIQUE REFERENCES mission (id),
  github_repo TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0)
) STRICT;

PRAGMA user_version = 7;

CREATE TABLE promote_yes (
  rung_id INTEGER NOT NULL REFERENCES rung (id),
  commit_sha TEXT NOT NULL,
  said_at INTEGER NOT NULL,
  PRIMARY KEY (rung_id, commit_sha)
) STRICT;

PRAGMA user_version = 8;

CREATE TABLE mission_new (
  id INTEGER PRIMARY KEY,
  repo_id INTEGER NOT NULL REFERENCES repo (id),
  harness TEXT NOT NULL,
  start TEXT NOT NULL DEFAULT 'manual' CHECK (start IN ('manual', 'auto')),
  session TEXT,
  block TEXT,
  folder TEXT,
  started_at INTEGER,
  CHECK ((block IS NULL) = (folder IS NULL) AND (folder IS NULL) = (started_at IS NULL) AND (session IS NULL OR block IS NOT NULL))
) STRICT;

INSERT INTO mission_new (id, repo_id, harness, start, session, block, folder, started_at) SELECT id, repo_id, harness, start, session, block, folder, started_at FROM mission;

DROP TABLE mission;

ALTER TABLE mission_new RENAME TO mission;

PRAGMA user_version = 9;

ALTER TABLE mission ADD COLUMN branch TEXT;

PRAGMA user_version = 10;

DROP TABLE review_candidate;

CREATE TABLE review_candidate (
  id INTEGER PRIMARY KEY,
  github_repo TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number > 0),
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  url TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  mine INTEGER NOT NULL CHECK (mine IN (0, 1)),
  requested INTEGER NOT NULL CHECK (requested IN (0, 1)),
  reviewed_at INTEGER,
  teams TEXT NOT NULL CHECK (json_valid(teams) AND json_type(teams) = 'array'),
  paths TEXT NOT NULL CHECK (json_valid(paths) AND json_type(paths) = 'array'),
  UNIQUE (github_repo, number)
) STRICT;

ALTER TABLE review_mission ADD COLUMN by_hand INTEGER NOT NULL DEFAULT 0 CHECK (by_hand IN (0, 1));

CREATE TABLE review_claim (
  github_repo TEXT NOT NULL CHECK (github_repo = lower(github_repo)),
  number INTEGER NOT NULL CHECK (number > 0),
  pid INTEGER NOT NULL,
  PRIMARY KEY (github_repo, number)
) STRICT;

PRAGMA user_version = 11;

ALTER TABLE delivery ADD COLUMN finished INTEGER NOT NULL DEFAULT 1 CHECK (finished IN (0, 1));

PRAGMA user_version = 12;

CREATE TABLE qa_run_new (
  id INTEGER PRIMARY KEY,
  payload_id INTEGER NOT NULL REFERENCES payload (id),
  rung_id INTEGER NOT NULL REFERENCES rung (id),
  commit_sha TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('pass', 'fail')),
  reported_at INTEGER NOT NULL,
  UNIQUE (payload_id, rung_id, commit_sha)
) STRICT;

INSERT INTO qa_run_new (id, payload_id, rung_id, commit_sha, result, reported_at) SELECT id, payload_id, rung_id, commit_sha, result, unixepoch() * 1000 FROM qa_run;

DROP TABLE qa_run;

ALTER TABLE qa_run_new RENAME TO qa_run;

ALTER TABLE signal ADD COLUMN wait_rung_id INTEGER REFERENCES rung (id);

PRAGMA user_version = 13;

PRAGMA legacy_alter_table = OFF;

ALTER TABLE mission RENAME TO agent;

ALTER TABLE payload RENAME TO work;

ALTER TABLE work RENAME COLUMN mission_id TO agent_id;

ALTER TABLE pull_request RENAME COLUMN payload_id TO work_id;

ALTER TABLE promotion_payload RENAME TO promotion_work;

ALTER TABLE promotion_work RENAME COLUMN payload_id TO work_id;

ALTER TABLE qa_run RENAME COLUMN payload_id TO work_id;

ALTER TABLE comment RENAME COLUMN mission_id TO agent_id;

ALTER TABLE delivery RENAME COLUMN mission_id TO agent_id;

ALTER TABLE plan RENAME COLUMN mission_id TO agent_id;

ALTER TABLE review_mission RENAME TO review_agent;

ALTER TABLE review_agent RENAME COLUMN mission_id TO agent_id;

PRAGMA legacy_alter_table = ON;

PRAGMA user_version = 14;

CREATE TABLE issue_new (
  id INTEGER PRIMARY KEY,
  repo_id INTEGER NOT NULL REFERENCES repo (id),
  tracker TEXT NOT NULL CHECK (tracker IN ('github', 'linear')),
  source TEXT NOT NULL COLLATE NOCASE,
  source_id TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'closed')),
  labels TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(labels) AND json_type(labels) = 'array'),
  assignees TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(assignees) AND json_type(assignees) = 'array' AND (tracker = 'github' OR json_array_length(assignees) <= 1)),
  milestone TEXT CHECK (milestone IS NULL OR (json_valid(milestone) AND json_type(milestone, '$.id') IS 'text' AND json_type(milestone, '$.name') IS 'text')),
  workflow_state TEXT CHECK (workflow_state IS NULL OR (json_valid(workflow_state) AND json_type(workflow_state, '$.id') IS 'text' AND json_type(workflow_state, '$.name') IS 'text')),
  priority INTEGER CHECK (priority BETWEEN 0 AND 4),
  due_date TEXT CHECK (due_date IS date(due_date)),
  CHECK (tracker = 'linear' OR (workflow_state IS NULL AND priority IS NULL AND due_date IS NULL)),
  UNIQUE (tracker, source_id)
) STRICT;

INSERT INTO issue_new (id, repo_id, tracker, source, source_id, key, title, body, url, state, labels)
  SELECT id, repo_id, tracker,
    CASE tracker WHEN 'github' THEN substr(url, 20, instr(substr(url, 20), '/issues/') - 1) ELSE substr(key, 1, instr(key, '-') - 1) END,
    source_id, key, title, body, url, state, labels
  FROM issue;

CREATE TABLE issue_project (
  issue_id INTEGER NOT NULL REFERENCES issue (id),
  project_id INTEGER NOT NULL REFERENCES project (id),
  position INTEGER NOT NULL CHECK (position >= 0),
  status_option TEXT CHECK (status_option IS NULL OR (json_valid(status_option) AND json_type(status_option, '$.id') IS 'text' AND json_type(status_option, '$.name') IS 'text')),
  PRIMARY KEY (issue_id, project_id),
  UNIQUE (issue_id, position)
) STRICT;

INSERT INTO issue_project (issue_id, project_id, position) SELECT id, project_id, 0 FROM issue WHERE project_id IS NOT NULL;

DROP TABLE issue;

ALTER TABLE issue_new RENAME TO issue;

CREATE TABLE option (
  id INTEGER PRIMARY KEY,
  tracker TEXT NOT NULL CHECK (tracker IN ('github', 'linear')),
  source TEXT NOT NULL COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('label', 'person', 'milestone', 'project', 'status')),
  parent TEXT,
  source_id TEXT NOT NULL,
  name TEXT NOT NULL,
  CHECK ((parent IS NOT NULL) = ((tracker = 'github' AND kind = 'status') OR (tracker = 'linear' AND kind = 'milestone')))
) STRICT;

CREATE UNIQUE INDEX option_value ON option (tracker, source, kind, coalesce(parent, ''), source_id);

CREATE TABLE write (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  issue_id INTEGER REFERENCES issue (id),
  repo_id INTEGER REFERENCES repo (id),
  tracker TEXT CHECK (tracker IN ('github', 'linear')),
  source TEXT COLLATE NOCASE,
  field TEXT NOT NULL CHECK (field IN ('issue', 'title', 'body', 'state', 'status', 'labels', 'projects', 'blockers', 'assignees', 'milestone', 'priority', 'due_date')),
  kind TEXT NOT NULL CHECK (kind IN ('create', 'set', 'add', 'remove')),
  base TEXT CHECK (json_valid(base)),
  value TEXT CHECK (json_valid(value)),
  made_at INTEGER NOT NULL,
  sent_at INTEGER,
  settled_at INTEGER,
  outcome TEXT CHECK (outcome IN ('done', 'skipped', 'failed')),
  reason TEXT,
  CHECK ((kind = 'create') = (field = 'issue')),
  CHECK (kind NOT IN ('add', 'remove') OR field IN ('labels', 'projects', 'blockers', 'assignees')),
  CHECK (kind <> 'set' OR field NOT IN ('labels', 'blockers')),
  CHECK ((kind = 'create') = (repo_id IS NOT NULL) AND (repo_id IS NULL) = (tracker IS NULL) AND (tracker IS NULL) = (source IS NULL)),
  CHECK (issue_id IS NOT NULL OR (kind = 'create' AND outcome IS NOT 'done')),
  CHECK (sent_at IS NULL OR value IS NOT NULL),
  CHECK (value IS NOT NULL OR outcome IS 'done'),
  CHECK ((base IS NULL) = (kind = 'create' OR value IS NULL)),
  CHECK ((settled_at IS NULL) = (outcome IS NULL)),
  CHECK ((reason IS NULL) = (outcome IS NULL OR outcome = 'done'))
) STRICT;

INSERT INTO write (source_id, issue_id, field, kind, made_at, settled_at, outcome)
  SELECT signal.source_id, signal.issue_id, CASE WHEN signal.source_id GLOB 'closed:*' THEN 'state' ELSE 'status' END, 'set', signal.observed_at, signal.observed_at, 'done'
  FROM signal JOIN issue ON issue.id = signal.issue_id
  WHERE signal.source_id GLOB 'status:*' OR signal.source_id GLOB 'closed:*' OR signal.source_id GLOB 'landed_status:*'
  ORDER BY signal.id;

PRAGMA user_version = 15;

ALTER TABLE agent ADD COLUMN tab_name TEXT;

PRAGMA user_version = 16;

CREATE TABLE merge_answer (
  pull_request_id INTEGER PRIMARY KEY REFERENCES pull_request (id),
  answer TEXT NOT NULL CHECK (answer IN ('yes', 'no')),
  said_at INTEGER NOT NULL
) STRICT;

INSERT INTO merge_answer (pull_request_id, answer, said_at) SELECT pull_request_id, 'yes', said_at FROM merge_yes;

DROP TABLE merge_yes;

PRAGMA user_version = 17;

ALTER TABLE issue ADD COLUMN parent_id INTEGER REFERENCES issue (id);

CREATE TABLE write_new (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  issue_id INTEGER REFERENCES issue (id),
  project_id INTEGER REFERENCES project (id),
  repo_id INTEGER REFERENCES repo (id),
  tracker TEXT CHECK (tracker IN ('github', 'linear')),
  source TEXT COLLATE NOCASE,
  field TEXT NOT NULL CHECK (field IN ('issue', 'project', 'title', 'body', 'state', 'status', 'labels', 'projects', 'blockers', 'parent', 'assignees', 'milestone', 'priority', 'due_date')),
  kind TEXT NOT NULL CHECK (kind IN ('create', 'delete', 'set', 'add', 'remove')),
  base TEXT CHECK (json_valid(base)),
  value TEXT CHECK (json_valid(value)),
  made_at INTEGER NOT NULL,
  sent_at INTEGER,
  settled_at INTEGER,
  outcome TEXT CHECK (outcome IN ('done', 'skipped', 'failed')),
  reason TEXT,
  CHECK ((kind IN ('create', 'delete')) = (field IN ('issue', 'project'))),
  CHECK (kind <> 'create' OR field = 'issue'),
  CHECK (field <> 'project' OR kind = 'delete'),
  CHECK ((project_id IS NOT NULL) = (field = 'project')),
  CHECK (kind NOT IN ('add', 'remove') OR field IN ('labels', 'projects', 'blockers', 'assignees')),
  CHECK (kind <> 'set' OR field NOT IN ('labels', 'blockers')),
  CHECK (field <> 'parent' OR kind = 'set'),
  CHECK (kind <> 'delete' OR (json_type(value, '$.rewire') IS 'array' AND json_type(base) IS 'object')),
  CHECK (field <> 'parent' OR (
    (json_type(base) IS 'null' OR (json_type(base, '$.id') IS 'text' AND json_type(base, '$.key') IS 'text'))
    AND (json_type(value) IS 'null' OR (json_type(value, '$.id') IS 'text' AND json_type(value, '$.key') IS 'text')))),
  CHECK ((kind = 'create') = (repo_id IS NOT NULL) AND (repo_id IS NULL) = (tracker IS NULL) AND (tracker IS NULL) = (source IS NULL)),
  CHECK (issue_id IS NOT NULL OR (kind = 'create' AND outcome IS NOT 'done') OR field = 'project'),
  CHECK (field <> 'project' OR issue_id IS NULL),
  CHECK (sent_at IS NULL OR value IS NOT NULL),
  CHECK (value IS NOT NULL OR outcome IS 'done'),
  CHECK ((base IS NULL) = (kind = 'create' OR value IS NULL)),
  CHECK ((settled_at IS NULL) = (outcome IS NULL)),
  CHECK ((reason IS NULL) = (outcome IS NULL OR outcome = 'done'))
) STRICT;

INSERT INTO write_new (id, source_id, issue_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason)
  SELECT id, source_id, issue_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason FROM write;

DROP TABLE write;

ALTER TABLE write_new RENAME TO write;

PRAGMA user_version = 18;

DELETE FROM work WHERE agent_id IN (SELECT agent_id FROM plan);

DELETE FROM comment WHERE agent_id IN (SELECT agent_id FROM plan);

DELETE FROM delivery WHERE agent_id IN (SELECT agent_id FROM plan);

DELETE FROM review_agent WHERE agent_id IN (SELECT agent_id FROM plan);

DELETE FROM agent WHERE id IN (SELECT agent_id FROM plan);

DROP TABLE plan;

PRAGMA user_version = 19;

CREATE TABLE project_review (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES project (id),
  repo_id INTEGER NOT NULL REFERENCES repo (id),
  agent_id INTEGER UNIQUE REFERENCES agent (id),
  made_at INTEGER NOT NULL,
  ended_at INTEGER CHECK (ended_at >= made_at),
  CHECK (agent_id IS NOT NULL OR ended_at IS made_at)
) STRICT;

CREATE TABLE project_review_pull_request (
  project_review_id INTEGER NOT NULL REFERENCES project_review (id),
  pull_request_id INTEGER NOT NULL REFERENCES pull_request (id),
  PRIMARY KEY (project_review_id, pull_request_id)
) STRICT;

CREATE TABLE project_review_claim (
  project_id INTEGER NOT NULL REFERENCES project (id),
  repo_id INTEGER NOT NULL REFERENCES repo (id),
  pid INTEGER NOT NULL,
  PRIMARY KEY (project_id, repo_id)
) STRICT;

INSERT INTO project_review (project_id, repo_id, made_at, ended_at)
  SELECT merged.project_id, merged.repo_id, clock.now, clock.now FROM (
    SELECT DISTINCT issue_project.project_id, issue.repo_id
    FROM issue_project JOIN issue ON issue.id = issue_project.issue_id JOIN work ON work.issue_id = issue.id JOIN pull_request ON pull_request.work_id = work.id
    WHERE pull_request.state = 'merged'
  ) AS merged, (SELECT unixepoch() * 1000 AS now) AS clock
  ORDER BY merged.project_id, merged.repo_id;

INSERT INTO project_review_pull_request (project_review_id, pull_request_id)
  SELECT project_review.id, pull_request.id
  FROM project_review JOIN issue_project ON issue_project.project_id = project_review.project_id
    JOIN issue ON issue.id = issue_project.issue_id AND issue.repo_id = project_review.repo_id
    JOIN work ON work.issue_id = issue.id JOIN pull_request ON pull_request.work_id = work.id
  WHERE pull_request.state = 'merged';

PRAGMA user_version = 20;

ALTER TABLE project ADD COLUMN summary TEXT NOT NULL DEFAULT '';

ALTER TABLE project ADD COLUMN body TEXT NOT NULL DEFAULT '';

CREATE TABLE write_new (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  issue_id INTEGER REFERENCES issue (id),
  project_id INTEGER REFERENCES project (id),
  repo_id INTEGER REFERENCES repo (id),
  tracker TEXT CHECK (tracker IN ('github', 'linear')),
  source TEXT COLLATE NOCASE,
  field TEXT NOT NULL CHECK (field IN ('issue', 'project', 'title', 'body', 'summary', 'state', 'status', 'labels', 'projects', 'blockers', 'parent', 'assignees', 'milestone', 'priority', 'due_date')),
  kind TEXT NOT NULL CHECK (kind IN ('create', 'delete', 'set', 'add', 'remove')),
  base TEXT CHECK (json_valid(base)),
  value TEXT CHECK (json_valid(value)),
  made_at INTEGER NOT NULL,
  sent_at INTEGER,
  settled_at INTEGER,
  outcome TEXT CHECK (outcome IN ('done', 'skipped', 'failed')),
  reason TEXT,
  CHECK ((kind IN ('create', 'delete')) = (field IN ('issue', 'project'))),
  CHECK (kind <> 'create' OR field = 'issue'),
  CHECK (field <> 'project' OR kind = 'delete'),
  CHECK (field NOT IN ('project', 'summary') OR project_id IS NOT NULL),
  CHECK (project_id IS NULL OR (issue_id IS NULL AND field IN ('project', 'summary', 'body'))),
  CHECK (field <> 'summary' OR kind = 'set'),
  CHECK (kind NOT IN ('add', 'remove') OR field IN ('labels', 'projects', 'blockers', 'assignees')),
  CHECK (kind <> 'set' OR field NOT IN ('labels', 'blockers')),
  CHECK (field <> 'parent' OR kind = 'set'),
  CHECK (kind <> 'delete' OR (json_type(value, '$.rewire') IS 'array' AND json_type(base) IS 'object')),
  CHECK (field <> 'parent' OR (
    (json_type(base) IS 'null' OR (json_type(base, '$.id') IS 'text' AND json_type(base, '$.key') IS 'text'))
    AND (json_type(value) IS 'null' OR (json_type(value, '$.id') IS 'text' AND json_type(value, '$.key') IS 'text')))),
  CHECK ((kind = 'create') = (repo_id IS NOT NULL) AND (repo_id IS NULL) = (tracker IS NULL) AND (tracker IS NULL) = (source IS NULL)),
  CHECK (issue_id IS NOT NULL OR (kind = 'create' AND outcome IS NOT 'done') OR project_id IS NOT NULL),
  CHECK (sent_at IS NULL OR value IS NOT NULL),
  CHECK (value IS NOT NULL OR outcome IS 'done'),
  CHECK ((base IS NULL) = (kind = 'create' OR value IS NULL)),
  CHECK ((settled_at IS NULL) = (outcome IS NULL)),
  CHECK ((reason IS NULL) = (outcome IS NULL OR outcome = 'done'))
) STRICT;

INSERT INTO write_new (id, source_id, issue_id, project_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason)
  SELECT id, source_id, issue_id, project_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason FROM write;

DROP TABLE write;

ALTER TABLE write_new RENAME TO write;

CREATE TABLE draft (
  id INTEGER PRIMARY KEY,
  issue_id INTEGER REFERENCES issue (id),
  project_id INTEGER REFERENCES project (id),
  field TEXT NOT NULL CHECK (field IN ('title', 'body', 'summary')),
  base TEXT NOT NULL,
  text TEXT NOT NULL,
  write_id INTEGER UNIQUE REFERENCES write (id),
  changed_at INTEGER NOT NULL,
  UNIQUE (issue_id, field),
  UNIQUE (project_id, field),
  CHECK ((issue_id IS NULL) <> (project_id IS NULL)),
  CHECK (field <> 'title' OR issue_id IS NOT NULL),
  CHECK (field <> 'summary' OR project_id IS NOT NULL)
) STRICT;

PRAGMA user_version = 21;

DROP TABLE merge_answer;

PRAGMA user_version = 22;

ALTER TABLE agent DROP COLUMN start;

PRAGMA user_version = 23;

CREATE TABLE agent_end (
  id INTEGER PRIMARY KEY,
  issue_id INTEGER NOT NULL REFERENCES issue (id),
  repo_id INTEGER NOT NULL REFERENCES repo (id),
  harness TEXT NOT NULL,
  started_at INTEGER,
  ended_at INTEGER NOT NULL CHECK (started_at IS NULL OR ended_at >= started_at),
  reason TEXT NOT NULL CHECK (reason IN ('closed', 'deleted', 'by_hand'))
) STRICT;

PRAGMA user_version = 24;

CREATE TABLE issue_claim (
  issue_id INTEGER PRIMARY KEY REFERENCES issue (id),
  pid INTEGER NOT NULL
) STRICT;

CREATE TABLE takeover_claim (
  github_repo TEXT NOT NULL CHECK (github_repo = lower(github_repo)),
  number INTEGER NOT NULL CHECK (number > 0),
  pid INTEGER NOT NULL,
  PRIMARY KEY (github_repo, number)
) STRICT;

PRAGMA user_version = 25;

CREATE TABLE agent_end_new (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER UNIQUE REFERENCES agent (id),
  issue_id INTEGER REFERENCES issue (id),
  repo_id INTEGER REFERENCES repo (id),
  harness TEXT,
  started_at INTEGER,
  ended_at INTEGER NOT NULL CHECK (started_at IS NULL OR ended_at >= started_at),
  reason TEXT NOT NULL CHECK (reason IN ('closed', 'deleted', 'by_hand', 'done', 'upgrade')),
  report TEXT CHECK ((report IS NOT NULL) = (reason = 'done')),
  cleaned_at INTEGER CHECK (cleaned_at IS NULL OR agent_id IS NOT NULL),
  CHECK ((agent_id IS NOT NULL) = (reason IN ('done', 'upgrade'))),
  CHECK ((agent_id IS NULL) = (issue_id IS NOT NULL)),
  CHECK ((issue_id IS NULL) = (repo_id IS NULL) AND (repo_id IS NULL) = (harness IS NULL)),
  CHECK (agent_id IS NULL OR started_at IS NULL)
) STRICT;

INSERT INTO agent_end_new (id, issue_id, repo_id, harness, started_at, ended_at, reason)
  SELECT id, issue_id, repo_id, harness, started_at, ended_at, reason FROM agent_end;

DROP TABLE agent_end;

ALTER TABLE agent_end_new RENAME TO agent_end;

INSERT INTO agent_end (agent_id, ended_at, reason)
  SELECT agent.id, unixepoch() * 1000, 'upgrade' FROM agent
  WHERE EXISTS (SELECT 1 FROM work WHERE work.agent_id = agent.id)
    AND NOT EXISTS (
      SELECT 1 FROM work WHERE work.agent_id = agent.id AND NOT EXISTS (
        SELECT 1 FROM pull_request AS newest
        WHERE newest.id = (SELECT id FROM pull_request WHERE work_id = work.id ORDER BY opened_at DESC, id DESC LIMIT 1)
          AND newest.state = 'merged'
          AND NOT EXISTS (
            SELECT 1 FROM rung WHERE rung.repo_id = agent.repo_id
              AND (NOT EXISTS (SELECT 1 FROM deployment WHERE deployment.rung_id = rung.id AND deployment.commit_sha = newest.merge_sha)
                OR NOT EXISTS (SELECT 1 FROM qa_run WHERE qa_run.work_id = work.id AND qa_run.rung_id = rung.id AND qa_run.commit_sha = newest.merge_sha AND qa_run.result = 'pass')))))
  ORDER BY agent.id;

PRAGMA user_version = 26;

CREATE TABLE merge_answer (
  pull_request_id INTEGER PRIMARY KEY REFERENCES pull_request (id),
  answer TEXT NOT NULL CHECK (answer IN ('yes', 'no')),
  said_at INTEGER NOT NULL
) STRICT;

CREATE TABLE merge_repo_yes (
  repo_id INTEGER PRIMARY KEY REFERENCES repo (id),
  said_at INTEGER NOT NULL
) STRICT;

PRAGMA user_version = 27;

ALTER TABLE qa_run ADD COLUMN qa_check TEXT;

CREATE TABLE qa_check_run (
  qa_run_id INTEGER PRIMARY KEY REFERENCES qa_run (id),
  exit_code INTEGER,
  failure TEXT CHECK (failure IN ('timeout', 'launch')),
  ran_at INTEGER NOT NULL,
  CHECK ((exit_code IS NULL) <> (failure IS NULL))
) STRICT;

PRAGMA user_version = 28;

ALTER TABLE pull_request ADD COLUMN base_branch TEXT;

ALTER TABLE pull_request ADD COLUMN merge_verdict TEXT CHECK (merge_verdict IS NULL OR (merge_verdict IN ('conflict', 'behind', 'clear') AND base_branch IS NOT NULL));

ALTER TABLE pull_request ADD COLUMN merge_verdict_sha TEXT CHECK ((merge_verdict IS NULL) = (merge_verdict_sha IS NULL));

PRAGMA user_version = 29;

CREATE TABLE agent_new (
  id INTEGER PRIMARY KEY,
  repo_id INTEGER NOT NULL REFERENCES repo (id),
  harness TEXT NOT NULL,
  session TEXT,
  block TEXT,
  folder TEXT,
  started_at INTEGER,
  branch TEXT,
  tab_name TEXT,
  CHECK ((block IS NULL) = (folder IS NULL) AND (block IS NULL OR started_at IS NOT NULL) AND (session IS NULL OR block IS NOT NULL))
) STRICT;

INSERT INTO agent_new (id, repo_id, harness, session, block, folder, started_at, branch, tab_name)
  SELECT id, repo_id, harness, session, block, folder, started_at, branch, tab_name FROM agent;

DROP TABLE agent;

ALTER TABLE agent_new RENAME TO agent;

CREATE TEMP TABLE legacy_end AS
  SELECT id, (SELECT coalesce(max(id), 0) FROM agent) + dense_rank() OVER (ORDER BY ended_at, repo_id, harness, started_at) AS agent_id, repo_id, harness, started_at
  FROM agent_end WHERE agent_id IS NULL;

INSERT INTO agent (id, repo_id, harness, started_at) SELECT DISTINCT agent_id, repo_id, harness, started_at FROM legacy_end ORDER BY agent_id;

CREATE TABLE agent_end_new (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES agent (id),
  issue_id INTEGER REFERENCES issue (id),
  ended_at INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('closed', 'deleted', 'by_hand', 'done', 'upgrade')),
  report TEXT CHECK ((report IS NOT NULL) = (reason = 'done')),
  cleaned_at INTEGER CHECK (cleaned_at IS NULL OR issue_id IS NULL),
  done_at INTEGER CHECK (done_at IS NULL OR reason = 'by_hand'),
  CHECK ((issue_id IS NULL) = (reason IN ('done', 'upgrade'))),
  UNIQUE (agent_id, issue_id)
) STRICT;

INSERT INTO agent_end_new (id, agent_id, issue_id, ended_at, reason, report, cleaned_at)
  SELECT agent_end.id, coalesce(agent_end.agent_id, legacy_end.agent_id), agent_end.issue_id, agent_end.ended_at, agent_end.reason, agent_end.report, agent_end.cleaned_at
  FROM agent_end LEFT JOIN legacy_end ON legacy_end.id = agent_end.id;

DROP TABLE legacy_end;

DROP TABLE agent_end;

ALTER TABLE agent_end_new RENAME TO agent_end;

CREATE UNIQUE INDEX agent_end_whole ON agent_end (agent_id) WHERE issue_id IS NULL;

CREATE TABLE agent_state (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES agent (id),
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('turn', 'waiting', 'needs_you', 'unobserved')),
  reason TEXT CHECK (reason IN ('question', 'permission', 'auth', 'stuck', 'lost')),
  stage TEXT,
  CHECK ((reason IS NOT NULL) = (kind = 'needs_you')),
  CHECK (kind <> 'unobserved' OR stage IS NULL)
) STRICT;

CREATE INDEX agent_state_at ON agent_state (agent_id, at);

CREATE TABLE agent_resume (
  id INTEGER PRIMARY KEY,
  agent_id INTEGER NOT NULL REFERENCES agent (id),
  at INTEGER NOT NULL,
  started_by TEXT NOT NULL CHECK (started_by IN ('user', 'telemetry'))
) STRICT;

ALTER TABLE pull_request ADD COLUMN merged_at INTEGER CHECK (merged_at IS NULL OR state = 'merged');

PRAGMA user_version = 30;

CREATE TABLE write_new (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  issue_id INTEGER REFERENCES issue (id),
  project_id INTEGER REFERENCES project (id),
  repo_id INTEGER REFERENCES repo (id),
  tracker TEXT CHECK (tracker IN ('github', 'linear')),
  source TEXT COLLATE NOCASE,
  field TEXT NOT NULL CHECK (field IN ('issue', 'project', 'title', 'body', 'summary', 'state', 'status', 'labels', 'projects', 'blockers', 'parent', 'assignees', 'milestone', 'priority', 'due_date', 'team')),
  kind TEXT NOT NULL CHECK (kind IN ('create', 'delete', 'set', 'add', 'remove')),
  base TEXT CHECK (json_valid(base)),
  value TEXT CHECK (json_valid(value)),
  made_at INTEGER NOT NULL,
  sent_at INTEGER,
  settled_at INTEGER,
  outcome TEXT CHECK (outcome IN ('done', 'skipped', 'failed')),
  reason TEXT,
  CHECK ((kind IN ('create', 'delete')) = (field IN ('issue', 'project'))),
  CHECK (kind <> 'create' OR field = 'issue'),
  CHECK (field <> 'project' OR kind = 'delete'),
  CHECK (field NOT IN ('project', 'summary') OR project_id IS NOT NULL),
  CHECK (project_id IS NULL OR (issue_id IS NULL AND field IN ('project', 'summary', 'body'))),
  CHECK (field <> 'summary' OR kind = 'set'),
  CHECK (kind NOT IN ('add', 'remove') OR field IN ('labels', 'projects', 'blockers', 'assignees')),
  CHECK (kind <> 'set' OR field NOT IN ('labels', 'blockers')),
  CHECK (field <> 'parent' OR kind = 'set'),
  CHECK (field <> 'team' OR (kind = 'set' AND json_type(base) IS 'text' AND json_type(value) IS 'text')),
  CHECK (kind <> 'delete' OR (json_type(value, '$.rewire') IS 'array' AND json_type(base) IS 'object')),
  CHECK (field <> 'parent' OR (
    (json_type(base) IS 'null' OR (json_type(base, '$.id') IS 'text' AND json_type(base, '$.key') IS 'text'))
    AND (json_type(value) IS 'null' OR (json_type(value, '$.id') IS 'text' AND json_type(value, '$.key') IS 'text')))),
  CHECK ((kind = 'create') = (repo_id IS NOT NULL) AND (repo_id IS NULL) = (tracker IS NULL) AND (tracker IS NULL) = (source IS NULL)),
  CHECK (issue_id IS NOT NULL OR (kind = 'create' AND outcome IS NOT 'done') OR project_id IS NOT NULL),
  CHECK (sent_at IS NULL OR value IS NOT NULL),
  CHECK (value IS NOT NULL OR outcome IS 'done'),
  CHECK ((base IS NULL) = (kind = 'create' OR value IS NULL)),
  CHECK ((settled_at IS NULL) = (outcome IS NULL)),
  CHECK ((reason IS NULL) = (outcome IS NULL OR outcome = 'done'))
) STRICT;

INSERT INTO write_new (id, source_id, issue_id, project_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason)
  SELECT id, source_id, issue_id, project_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason FROM write;

DROP TABLE write;

ALTER TABLE write_new RENAME TO write;

CREATE TABLE option_new (
  id INTEGER PRIMARY KEY,
  tracker TEXT NOT NULL CHECK (tracker IN ('github', 'linear')),
  source TEXT NOT NULL COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('label', 'person', 'milestone', 'project', 'status', 'team')),
  parent TEXT,
  source_id TEXT NOT NULL,
  name TEXT NOT NULL,
  CHECK ((parent IS NOT NULL) = ((tracker = 'github' AND kind = 'status') OR (tracker = 'linear' AND kind = 'milestone'))),
  CHECK (kind <> 'team' OR tracker = 'linear')
) STRICT;

INSERT INTO option_new (id, tracker, source, kind, parent, source_id, name) SELECT id, tracker, source, kind, parent, source_id, name FROM option;

DROP TABLE option;

ALTER TABLE option_new RENAME TO option;

CREATE UNIQUE INDEX option_value ON option (tracker, source, kind, coalesce(parent, ''), source_id);

PRAGMA user_version = 31;

ALTER TABLE issue ADD COLUMN estimate INTEGER CHECK (estimate IS NULL OR (estimate >= 0 AND tracker = 'linear'));

CREATE TABLE write_new (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  issue_id INTEGER REFERENCES issue (id),
  project_id INTEGER REFERENCES project (id),
  repo_id INTEGER REFERENCES repo (id),
  tracker TEXT CHECK (tracker IN ('github', 'linear')),
  source TEXT COLLATE NOCASE,
  field TEXT NOT NULL CHECK (field IN ('issue', 'project', 'title', 'body', 'summary', 'state', 'status', 'labels', 'projects', 'blockers', 'parent', 'assignees', 'milestone', 'priority', 'estimate', 'due_date', 'team')),
  kind TEXT NOT NULL CHECK (kind IN ('create', 'delete', 'set', 'add', 'remove')),
  base TEXT CHECK (json_valid(base)),
  value TEXT CHECK (json_valid(value)),
  made_at INTEGER NOT NULL,
  sent_at INTEGER,
  settled_at INTEGER,
  outcome TEXT CHECK (outcome IN ('done', 'skipped', 'failed')),
  reason TEXT,
  CHECK ((kind IN ('create', 'delete')) = (field IN ('issue', 'project'))),
  CHECK (kind <> 'create' OR field = 'issue'),
  CHECK (field <> 'project' OR kind = 'delete'),
  CHECK (field NOT IN ('project', 'summary') OR project_id IS NOT NULL),
  CHECK (project_id IS NULL OR (issue_id IS NULL AND field IN ('project', 'summary', 'body'))),
  CHECK (field <> 'summary' OR kind = 'set'),
  CHECK (kind NOT IN ('add', 'remove') OR field IN ('labels', 'projects', 'blockers', 'assignees')),
  CHECK (kind <> 'set' OR field NOT IN ('labels', 'blockers')),
  CHECK (field <> 'parent' OR kind = 'set'),
  CHECK (field <> 'team' OR (kind = 'set' AND json_type(base) IS 'text' AND json_type(value) IS 'text')),
  CHECK (field <> 'estimate' OR (kind = 'set'
    AND (json_type(base) IS 'null' OR (json_type(base, '$.id') IS 'text' AND json_type(base, '$.name') IS 'text'))
    AND (json_type(value) IS 'null' OR (json_type(value, '$.id') IS 'text' AND json_type(value, '$.name') IS 'text')))),
  CHECK (kind <> 'delete' OR (json_type(value, '$.rewire') IS 'array' AND json_type(base) IS 'object')),
  CHECK (field <> 'parent' OR (
    (json_type(base) IS 'null' OR (json_type(base, '$.id') IS 'text' AND json_type(base, '$.key') IS 'text'))
    AND (json_type(value) IS 'null' OR (json_type(value, '$.id') IS 'text' AND json_type(value, '$.key') IS 'text')))),
  CHECK ((kind = 'create') = (repo_id IS NOT NULL) AND (repo_id IS NULL) = (tracker IS NULL) AND (tracker IS NULL) = (source IS NULL)),
  CHECK (issue_id IS NOT NULL OR (kind = 'create' AND outcome IS NOT 'done') OR project_id IS NOT NULL),
  CHECK (sent_at IS NULL OR value IS NOT NULL),
  CHECK (value IS NOT NULL OR outcome IS 'done'),
  CHECK ((base IS NULL) = (kind = 'create' OR value IS NULL)),
  CHECK ((settled_at IS NULL) = (outcome IS NULL)),
  CHECK ((reason IS NULL) = (outcome IS NULL OR outcome = 'done'))
) STRICT;

INSERT INTO write_new (id, source_id, issue_id, project_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason)
  SELECT id, source_id, issue_id, project_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason FROM write;

DROP TABLE write;

ALTER TABLE write_new RENAME TO write;

CREATE TABLE option_new (
  id INTEGER PRIMARY KEY,
  tracker TEXT NOT NULL CHECK (tracker IN ('github', 'linear')),
  source TEXT NOT NULL COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('label', 'person', 'milestone', 'project', 'status', 'estimate', 'team')),
  parent TEXT,
  source_id TEXT NOT NULL,
  name TEXT NOT NULL,
  CHECK ((parent IS NOT NULL) = ((tracker = 'github' AND kind = 'status') OR (tracker = 'linear' AND kind = 'milestone'))),
  CHECK (kind NOT IN ('estimate', 'team') OR tracker = 'linear')
) STRICT;

INSERT INTO option_new (id, tracker, source, kind, parent, source_id, name) SELECT id, tracker, source, kind, parent, source_id, name FROM option WHERE tracker = 'github' OR kind = 'team';

DROP TABLE option;

ALTER TABLE option_new RENAME TO option;

CREATE UNIQUE INDEX option_value ON option (tracker, source, kind, coalesce(parent, ''), source_id);

PRAGMA user_version = 32;

DELETE FROM work WHERE agent_id IN (SELECT agent_id FROM project_review);

DELETE FROM comment WHERE agent_id IN (SELECT agent_id FROM project_review);

DELETE FROM delivery WHERE agent_id IN (SELECT agent_id FROM project_review);

DELETE FROM review_agent WHERE agent_id IN (SELECT agent_id FROM project_review);

DELETE FROM agent_end WHERE agent_id IN (SELECT agent_id FROM project_review);

DELETE FROM agent_state WHERE agent_id IN (SELECT agent_id FROM project_review);

DELETE FROM agent_resume WHERE agent_id IN (SELECT agent_id FROM project_review);

DELETE FROM agent WHERE id IN (SELECT agent_id FROM project_review);

DROP TABLE project_review_pull_request;

DROP TABLE project_review;

DROP TABLE project_review_claim;

PRAGMA user_version = 33;

CREATE TABLE issue_new (
  id INTEGER PRIMARY KEY,
  repo_id INTEGER NOT NULL REFERENCES repo (id),
  tracker TEXT NOT NULL CHECK (tracker IN ('github', 'linear')),
  source TEXT NOT NULL COLLATE NOCASE,
  source_id TEXT NOT NULL,
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  url TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'closed')),
  status TEXT CHECK (status IS NULL OR (json_valid(status) AND json_type(status, '$.id') IS 'text' AND json_type(status, '$.name') IS 'text')),
  status_position REAL CHECK (status_position IS NULL OR status IS NOT NULL),
  phase TEXT CHECK (phase IN ('triage', 'backlog', 'planned', 'started', 'completed', 'cancelled', 'duplicate')),
  labels TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(labels) AND json_type(labels) = 'array'),
  parent_id INTEGER REFERENCES issue (id),
  assignees TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(assignees) AND json_type(assignees) = 'array' AND (tracker = 'github' OR json_array_length(assignees) <= 1)),
  milestone TEXT CHECK (milestone IS NULL OR (json_valid(milestone) AND json_type(milestone, '$.id') IS 'text' AND json_type(milestone, '$.name') IS 'text')),
  priority INTEGER CHECK (priority BETWEEN 0 AND 4),
  estimate INTEGER CHECK (estimate >= 0),
  due_date TEXT CHECK (due_date IS date(due_date)),
  CHECK (tracker = 'linear' OR (priority IS NULL AND estimate IS NULL AND due_date IS NULL)),
  UNIQUE (tracker, source_id)
) STRICT;

INSERT INTO issue_new (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, labels, parent_id, assignees, milestone, priority, estimate, due_date)
  SELECT id, repo_id, tracker, source, source_id, key, title, body, url, state, workflow_state, labels, parent_id, assignees, milestone, priority, estimate, due_date FROM issue;

DROP TABLE issue;

ALTER TABLE issue_new RENAME TO issue;

CREATE TABLE option_new (
  id INTEGER PRIMARY KEY,
  tracker TEXT NOT NULL CHECK (tracker IN ('github', 'linear')),
  source TEXT NOT NULL COLLATE NOCASE,
  kind TEXT NOT NULL CHECK (kind IN ('label', 'person', 'milestone', 'project', 'status', 'estimate', 'team')),
  parent TEXT,
  source_id TEXT NOT NULL,
  name TEXT NOT NULL,
  CHECK (parent IS NOT NULL OR tracker = 'github' OR kind <> 'milestone'),
  CHECK (parent IS NULL OR (tracker = 'github' AND kind = 'status') OR (tracker = 'linear' AND kind = 'milestone')),
  CHECK (kind NOT IN ('estimate', 'team') OR tracker = 'linear')
) STRICT;

INSERT INTO option_new (id, tracker, source, kind, parent, source_id, name) SELECT id, tracker, source, kind, parent, source_id, name FROM option;

DROP TABLE option;

ALTER TABLE option_new RENAME TO option;

CREATE UNIQUE INDEX option_value ON option (tracker, source, kind, coalesce(parent, ''), source_id);

UPDATE write SET value = json_set(value, '$.project', 'each')
  WHERE field = 'status' AND json_type(value, '$.project') IS 'null' AND issue_id IN (SELECT id FROM issue WHERE tracker = 'github');

PRAGMA user_version = 34;

-- A row from before this migration has no event, so it is no run that a merge started.
ALTER TABLE workflow_run ADD COLUMN event TEXT;

ALTER TABLE pull_request ADD COLUMN push_runs_read INTEGER DEFAULT 0 CHECK (push_runs_read IN (0, 1) AND (push_runs_read IS 0 OR state = 'merged'));

-- No run decides the stage of a PR that merged before this migration, so no Issue that is done opens again.
UPDATE pull_request SET push_runs_read = NULL WHERE state = 'merged';

PRAGMA user_version = 35;

-- The status of the Issue when its agent started, and the JSON null for an Issue with no status. A row from before this migration has SQL NULL, so no agent that runs at the upgrade sets a status.
ALTER TABLE work ADD COLUMN start_status TEXT CHECK (start_status IS NULL OR (json_valid(start_status) AND (json_type(start_status) = 'null' OR (json_type(start_status, '$.id') IS 'text' AND json_type(start_status, '$.name') IS 'text'))));

ALTER TABLE agent ADD COLUMN project_id INTEGER REFERENCES project (id);

ALTER TABLE option ADD COLUMN start INTEGER NOT NULL DEFAULT 0 CHECK (start IN (0, 1) AND (start = 0 OR (kind = 'status' AND parent IS NULL)));

PRAGMA user_version = 36;

CREATE TABLE follow_up (
  id INTEGER PRIMARY KEY,
  issue_id INTEGER NOT NULL REFERENCES issue (id),
  agent_id INTEGER NOT NULL REFERENCES agent (id),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  write_id INTEGER UNIQUE REFERENCES write (id),
  dismissed_at INTEGER
) STRICT;

PRAGMA user_version = 37;

CREATE TABLE signal_new (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  observed_at INTEGER NOT NULL,
  pull_request_id INTEGER REFERENCES pull_request (id),
  issue_id INTEGER REFERENCES issue (id),
  fact TEXT NOT NULL,
  url TEXT NOT NULL,
  wait_rung_id INTEGER REFERENCES rung (id),
  step TEXT NOT NULL CHECK (step IN ('opened', 'ready', 'pr', 'ci', 'review', 'merged', 'qa', 'done'))
) STRICT;

-- The step of an old signal comes from its source ID, whose text before the first colon names its kind. A run of CI belongs to QA when it ran on
-- a merge commit that is not the head commit. The source ID of a check names no commit, and its URL names its workflow run, whose row has the commit. A check whose
-- URL names no stored run stands under CI, because no row tells its commit.
-- The time of the signal is no proof, because telemetry can see a check of the head commit after the merge. The kinds status, closed, and
-- landed_status are of old builds, which wrote a signal for each write to a Tracker.
INSERT INTO signal_new (id, source_id, observed_at, pull_request_id, issue_id, fact, url, wait_rung_id, step)
  SELECT signal.id, signal.source_id, observed_at, pull_request_id, issue_id, fact, url, wait_rung_id, CASE
    WHEN pull_request.role = 'promotion' THEN 'qa'
    WHEN signal.kind IN ('blocked_by', 'ready') THEN 'ready'
    WHEN signal.kind = 'mergeable' OR signal.source_id GLOB 'pull_request:*:merged:*' THEN 'merged'
    WHEN signal.kind IN ('pull_request', 'base') THEN 'pr'
    WHEN signal.kind IN ('check_run', 'workflow_run') THEN iif(workflow_run.commit_sha = pull_request.merge_sha AND workflow_run.commit_sha <> pull_request.head_sha, 'qa', 'ci')
    WHEN signal.kind IN ('comment', 'thread', 'review') THEN 'review'
    WHEN signal.kind IN ('promote', 'deployment', 'deployment_status', 'wait', 'qa_check', 'status') THEN 'qa'
    WHEN signal.kind IN ('done', 'closed', 'landed_status') THEN 'done'
    ELSE 'opened'
  END
  FROM (
    SELECT *, substr(source_id, 1, instr(source_id, ':') - 1) AS kind, CASE
      WHEN source_id GLOB 'workflow_run:*' THEN substr(source_id, 14, instr(substr(source_id, 14), ':') - 1)
      WHEN source_id GLOB 'check_run:*' AND url GLOB '*/actions/runs/*/job/*' THEN substr(url, instr(url, '/actions/runs/') + 14, instr(url, '/job/') - instr(url, '/actions/runs/') - 14)
    END AS run
    FROM signal
  ) AS signal LEFT JOIN pull_request ON pull_request.id = signal.pull_request_id LEFT JOIN workflow_run ON workflow_run.source_id = signal.run AND workflow_run.github_repo = pull_request.github_repo;

DROP TABLE signal;

ALTER TABLE signal_new RENAME TO signal;

PRAGMA user_version = 38;

ALTER TABLE follow_up ADD COLUMN action TEXT NOT NULL DEFAULT 'create' CHECK (action IN ('create', 'start'));
ALTER TABLE follow_up ADD COLUMN start_agent INTEGER NOT NULL DEFAULT 0 CHECK (start_agent IN (0, 1));

PRAGMA user_version = 39;

ALTER TABLE workflow_run ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt >= 1);

ALTER TABLE workflow_run ADD COLUMN url TEXT NOT NULL DEFAULT '';

-- An older attempt can arrive last. Take the highest attempt and the URL of the last signal independently.
UPDATE workflow_run SET url = 'https://github.com/' || github_repo || '/actions/runs/' || source_id;

WITH runs AS (
  SELECT substr(source_id, 14) AS rest, id FROM signal WHERE source_id GLOB 'workflow_run:*'
), attempts AS (
  SELECT substr(rest, 1, instr(rest, ':') - 1) AS run, substr(rest, instr(rest, ':') + 1) AS attempt, id FROM runs
), latest AS (
  SELECT run, max(id) AS id, max(CAST(substr(attempt, 1, instr(attempt, ':') - 1) AS INTEGER)) AS attempt
  FROM attempts GROUP BY run
)
UPDATE workflow_run SET attempt = max(1, latest.attempt), url = signal.url
FROM latest JOIN signal ON signal.id = latest.id WHERE workflow_run.source_id = latest.run;

CREATE TABLE workflow_rerun (
  id INTEGER PRIMARY KEY,
  workflow_run_id INTEGER NOT NULL REFERENCES workflow_run (id),
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  made_at INTEGER NOT NULL,
  sent_at INTEGER,
  accepted_at INTEGER,
  settled_at INTEGER,
  outcome TEXT CHECK (outcome IN ('done', 'skipped', 'failed')),
  reason TEXT,
  CHECK ((outcome IS NULL) = (settled_at IS NULL)),
  CHECK (accepted_at IS NULL OR sent_at IS NOT NULL),
  CHECK ((outcome IS 'skipped' OR outcome IS 'failed') = (reason IS NOT NULL))
) STRICT;

CREATE UNIQUE INDEX workflow_rerun_pending ON workflow_rerun (workflow_run_id) WHERE outcome IS NULL;

PRAGMA user_version = 40;

CREATE TABLE signal_new (
  id INTEGER PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  observed_at INTEGER NOT NULL,
  pull_request_id INTEGER REFERENCES pull_request (id),
  issue_id INTEGER REFERENCES issue (id),
  origin TEXT NOT NULL CHECK (origin IN ('GitHub', 'Linear', 'Lander')),
  fact TEXT NOT NULL,
  action TEXT CHECK (action IS NULL OR length(action) > 0),
  url TEXT NOT NULL,
  wait_rung_id INTEGER REFERENCES rung (id),
  step TEXT NOT NULL CHECK (step IN ('opened', 'ready', 'pr', 'ci', 'review', 'merged', 'qa', 'done')),
  head_sha TEXT
) STRICT;

-- Version 40 put the merge instruction in the fact. It also kept no separate event for a change of Issue state, or result for a deployment
-- status (the deployment row has only its latest state). Recover those old messages here, before new signals carry their own action.
WITH old AS (
  SELECT *, substr(source_id, 1, instr(source_id, ':') - 1) AS kind,
    CASE
      WHEN source_id GLOB 'workflow_run:*' THEN substr(source_id, 14, instr(substr(source_id, 14), ':') - 1)
      WHEN source_id GLOB 'check_run:*' AND url GLOB '*/actions/runs/*/job/*' THEN substr(url, instr(url, '/actions/runs/') + 14, instr(url, '/job/') - instr(url, '/actions/runs/') - 14)
    END AS run,
    CASE WHEN source_id GLOB 'base:*' THEN substr(source_id, 6 + instr(substr(source_id, 6), ':')) END AS verdict_sha,
    CASE WHEN source_id GLOB 'thread:*' THEN substr(source_id, 8, instr(substr(source_id, 8), ':') - 1) END AS thread,
    CASE WHEN source_id GLOB 'blocked_by:*:added:*' THEN substr(source_id, 19, instr(source_id, ':added:') - 19) END AS link,
    source_id GLOB 'issue:*' AND (fact GLOB '* is closed' OR fact GLOB '* is no longer open' OR fact GLOB '* was trashed' OR fact GLOB '* was archived') AS closes_issue
  FROM signal
), merged_issue AS (
  SELECT DISTINCT work.issue_id FROM work JOIN pull_request ON pull_request.work_id = work.id WHERE pull_request.state = 'merged'
), resolved AS (
  SELECT thread, min(id) AS first_id FROM old WHERE source_id GLOB 'thread:*:resolved:*' GROUP BY thread
), closed AS (
  SELECT issue_id, min(id) AS first_id FROM old WHERE closes_issue GROUP BY issue_id
), commands AS (
  SELECT work.id, first_value(issue.url) OVER (PARTITION BY work.agent_id ORDER BY work.id) AS issue_url,
    count(*) OVER (PARTITION BY work.agent_id) AS work_count
  FROM work LEFT JOIN issue ON issue.id = work.issue_id
), facts AS (
  SELECT old.*, pull_request.number,
    CASE
      WHEN kind = 'mergeable' THEN substr(old.source_id, 11 + instr(substr(old.source_id, 11), ':'))
      WHEN kind = 'base' THEN substr(verdict_sha, instr(verdict_sha, ':') + 1)
      WHEN workflow_run.commit_sha IS NOT NULL THEN workflow_run.commit_sha
      -- These old events have no run ID in the database. Only a unique commit can identify the head.
      WHEN kind = 'check_run' AND old.source_id GLOB '*:failed' THEN (
        SELECT min(commit_sha) FROM check_run
        WHERE check_run.pull_request_id = old.pull_request_id
          AND old.fact = 'check `' || check_run.name || '` failed on PR ' || pull_request.number
        HAVING count(DISTINCT commit_sha) = 1)
      WHEN kind = 'deployment_status' THEN (
        SELECT min(commit_sha) FROM github_deployment
        WHERE github_deployment.github_repo = pull_request.github_repo
          AND instr(old.fact, 'the deployment of ' || substr(commit_sha, 1, 7) || ' to `' || environment || '` ') = 1
        HAVING count(DISTINCT commit_sha) = 1)
    END AS commit_sha,
    CASE WHEN kind IN ('mergeable', 'base') THEN instr(fact, '. ') END AS split,
    CASE
      WHEN kind IN ('check_run', 'workflow_run') AND old.source_id GLOB '*:failed'
        THEN coalesce(workflow_run.commit_sha = pull_request.merge_sha, 0) OR fact GLOB '* on the merge commit *'
      WHEN kind = 'deployment_status' AND (fact GLOB '* failed' OR fact GLOB '* failed with an error')
        THEN pull_request.merge_sha IS NOT NULL AND fact GLOB ('the deployment of ' || substr(pull_request.merge_sha, 1, 7) || ' *')
    END AS failed_after_merge
  FROM old LEFT JOIN pull_request ON pull_request.id = old.pull_request_id
    LEFT JOIN workflow_run ON workflow_run.source_id = old.run AND workflow_run.github_repo = pull_request.github_repo
)
INSERT INTO signal_new (id, source_id, observed_at, pull_request_id, issue_id, origin, fact, action, url, wait_rung_id, step, head_sha)
  SELECT s.id,
    CASE WHEN s.kind IN ('workflow_run', 'deployment_status') AND s.pull_request_id IS NOT NULL
      THEN s.source_id || ':' || s.pull_request_id ELSE s.source_id END,
    s.observed_at, s.pull_request_id, s.issue_id,
    CASE
      WHEN s.kind IN ('issue', 'project', 'blocked_by', 'parent') AND s.source_id GLOB (s.kind || ':linear:*') THEN 'Linear'
      WHEN s.kind IN ('ready', 'promote', 'promotion_work', 'deployment', 'wait', 'qa_check', 'done', 'status', 'closed', 'landed_status') THEN 'Lander'
      ELSE 'GitHub'
    END,
    CASE
      WHEN s.split > 0 THEN replace(substr(s.fact, 1, s.split - 1), 'PR ' || s.number, 'PR ' || s.number || ' at ' || substr(s.commit_sha, 1, 7))
      WHEN s.kind = 'check_run' AND s.failed_after_merge = 0 AND s.commit_sha IS NOT NULL THEN s.fact || ' at ' || substr(s.commit_sha, 1, 7)
      ELSE s.fact
    END,
    CASE
      WHEN s.split > 0 THEN substr(s.fact, s.split + 2)
      WHEN s.kind = 'mergeable' THEN 'Merge the PR as the first prompt says'
      WHEN s.kind = 'base' THEN 'Update the branch, resolve the conflicts, run the checks, and push'
      WHEN s.failed_after_merge = 1 THEN 'Find out why it failed, and run it again, open a fix PR, or ask the user'
      WHEN s.failed_after_merge = 0 THEN 'Find out why it failed, and get it to pass'
      WHEN s.source_id GLOB 'pull_request:*:closed:*' THEN 'Ask the user how to go on'
      WHEN s.kind = 'comment' OR s.source_id GLOB 'review:*:changes_requested'
        OR (s.source_id GLOB 'thread:*:open:*' AND resolved.first_id < s.id) THEN 'Read it, and answer with a change, a reply, or both, unless you wrote it'
      WHEN blocker.state = 'open' AND NOT EXISTS (SELECT 1 FROM merged_issue WHERE issue_id = blocker.id)
        THEN 'Do not start it before its blocker is done, and ask the user if you started it already'
      WHEN s.kind = 'issue' AND (s.closes_issue OR s.source_id GLOB '*:deleted' OR s.source_id GLOB '*:gone:*' OR s.fact GLOB '* moved to *' OR s.fact GLOB '* which the config does not name')
        AND NOT EXISTS (SELECT 1 FROM merged_issue WHERE issue_id = s.issue_id) THEN 'Ask the user how to go on'
      WHEN s.kind = 'issue' AND s.fact GLOB '* is open' AND closed.first_id < s.id THEN 'Ask the user how to go on'
      WHEN s.kind = 'ready' THEN 'Start it'
      WHEN s.kind = 'promote' THEN 'Promote it'
      WHEN s.kind = 'promotion_work' THEN 'Get the promotion PR ready to merge, and open no second one'
      WHEN s.kind = 'deployment' THEN 'Run the QA, and report it with `lander qa report`'
      WHEN s.kind = 'wait' THEN 'Check why, and tell the user only when something looks wrong'
      WHEN s.kind = 'qa_check' THEN iif(qa_check_run.exit_code = 0, 'Nothing now: the next rung or the end of the work follows', 'Find the cause, and open a fix PR')
      WHEN s.kind = 'done' THEN iif(commands.work_count > 1, 'When every Issue is done, run', 'Run') ||
        ' the after-merge steps, write the closing report, and end with `lander end ' || coalesce(commands.issue_url, s.url) || '`, as the first prompt says'
    END,
    s.url, s.wait_rung_id, s.step,
    CASE WHEN s.kind IN ('mergeable', 'base') OR s.failed_after_merge = 0 THEN s.commit_sha END
  FROM facts AS s
    LEFT JOIN resolved ON resolved.thread = s.thread
    LEFT JOIN closed ON closed.issue_id = s.issue_id
    LEFT JOIN issue AS blocker ON blocker.tracker = substr(s.source_id, 12, 6) AND blocker.source_id = substr(s.link, instr(s.link, ':') + 1)
    LEFT JOIN qa_check_run ON s.kind = 'qa_check' AND qa_check_run.qa_run_id = CAST(substr(s.source_id, 10) AS INTEGER)
    LEFT JOIN commands ON s.kind = 'done' AND commands.id = CAST(substr(s.source_id, 6) AS INTEGER);

DROP TABLE signal;

ALTER TABLE signal_new RENAME TO signal;

-- Version 40 recorded only "changed" and the GitHub revision. Mark pending rows for a history read, but only where one
-- signal has that revision: a Project edit can reuse the time of a text edit, even one already delivered.
WITH revisions AS (
  SELECT min(signal.id) AS id FROM signal JOIN issue ON issue.id = signal.issue_id
  WHERE signal.source_id GLOB ('issue:github:' || issue.source_id || ':????-??-??T??:??:??Z:*')
  GROUP BY issue_id, substr(signal.source_id, 1, length('issue:github:' || issue.source_id || ':YYYY-MM-DDTHH:MM:SSZ'))
  HAVING count(*) = 1
)
UPDATE signal SET source_id = 'v40:' || source_id
WHERE id IN (SELECT id FROM revisions) AND fact GLOB '* changed'
  AND EXISTS (
    SELECT 1 FROM work JOIN agent ON agent.id = work.agent_id
    WHERE work.issue_id = signal.issue_id AND agent.started_at <= signal.observed_at
      AND NOT EXISTS (SELECT 1 FROM agent_end WHERE agent_id = agent.id)
      AND NOT EXISTS (SELECT 1 FROM delivery WHERE signal_id = signal.id AND agent_id = agent.id AND finished = 1)
  );

PRAGMA user_version = 41;
