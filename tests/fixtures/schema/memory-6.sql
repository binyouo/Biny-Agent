CREATE TABLE memory_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);

CREATE TABLE memories (id TEXT PRIMARY KEY NOT NULL, content TEXT NOT NULL, metadata TEXT NOT NULL, thread_id TEXT, message_id TEXT, user_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, revision INTEGER NOT NULL, access_count INTEGER NOT NULL DEFAULT 0, last_accessed_at TEXT);

CREATE INDEX memories_thread_updated_id_idx ON memories(thread_id, updated_at DESC, id ASC);

CREATE INDEX memories_updated_id_idx ON memories(updated_at DESC, id ASC);

CREATE INDEX memories_user_idx ON memories(user_id);

CREATE TABLE memory_archive (id TEXT PRIMARY KEY NOT NULL, original_id TEXT NOT NULL, content TEXT NOT NULL, metadata TEXT NOT NULL, thread_id TEXT, message_id TEXT, user_id TEXT, original_created_at TEXT NOT NULL, original_updated_at TEXT NOT NULL, revision INTEGER NOT NULL, access_count INTEGER NOT NULL DEFAULT 0, last_accessed_at TEXT, archived_at TEXT NOT NULL, archived_reason TEXT NOT NULL, archived_by TEXT NOT NULL, merged_into TEXT);

CREATE INDEX memory_archive_original_idx ON memory_archive(original_id);

CREATE INDEX memory_archive_thread_idx ON memory_archive(thread_id);

CREATE INDEX memory_archive_user_idx ON memory_archive(user_id);

CREATE TABLE memory_metadata (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);

CREATE TABLE memory_maintenance (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL, started_at TEXT, last_scan_at TEXT, last_finished_at TEXT, eligible INTEGER NOT NULL, processed INTEGER NOT NULL, written INTEGER NOT NULL, failed INTEGER NOT NULL, error TEXT, last_run_json TEXT);

CREATE TABLE memory_sleep_runs (id TEXT PRIMARY KEY NOT NULL, status TEXT NOT NULL, trigger TEXT NOT NULL, examined INTEGER NOT NULL, written INTEGER NOT NULL, failed INTEGER NOT NULL, archived INTEGER NOT NULL, exact INTEGER NOT NULL, expired INTEGER NOT NULL, similarity INTEGER NOT NULL, llm INTEGER NOT NULL, archived_exact INTEGER NOT NULL DEFAULT 0, archived_expired INTEGER NOT NULL DEFAULT 0, archived_orphan INTEGER NOT NULL DEFAULT 0, archived_similarity INTEGER NOT NULL DEFAULT 0, archived_llm INTEGER NOT NULL DEFAULT 0, synthesis_failed INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, finished_at TEXT, ended_at TEXT, error TEXT);

CREATE INDEX memory_sleep_runs_started_idx ON memory_sleep_runs(started_at DESC, id DESC);

CREATE INDEX memory_sleep_runs_running_idx ON memory_sleep_runs(status) WHERE status = 'running';

PRAGMA user_version = 6;
