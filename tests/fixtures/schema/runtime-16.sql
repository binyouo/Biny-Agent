CREATE TABLE runtime_events (
            event_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            invocation_id TEXT NOT NULL,
            run_id TEXT NOT NULL,
            turn_id TEXT NOT NULL,
            event_seq INTEGER,
            sequence INTEGER NOT NULL,
            event_type TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            UNIQUE (workspace_id, sequence)
          );

CREATE INDEX runtime_events_toolcall_idx
          ON runtime_events (workspace_id, json_extract(payload_json, '$.toolCallId'), sequence)
          WHERE event_type IN ('session.tool_call', 'session.tool_execution', 'session.tool_result');

CREATE INDEX runtime_events_run_idx ON runtime_events (workspace_id, run_id, sequence);

CREATE INDEX runtime_events_session_idx ON runtime_events (workspace_id, session_id, sequence);

CREATE UNIQUE INDEX runtime_events_session_event_seq_idx ON runtime_events (workspace_id, session_id, event_seq) WHERE event_seq IS NOT NULL;

CREATE TABLE agent_runs (
            run_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            invocation_id TEXT NOT NULL,
            turn_id TEXT NOT NULL,
            parent_run_id TEXT,
            continuation_source TEXT,
            status TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            terminal_event_id TEXT,
            terminal_status TEXT,
            terminal_payload_json TEXT,
            payload_json TEXT NOT NULL
          );

CREATE INDEX agent_runs_workspace_idx ON agent_runs (workspace_id, created_at);

CREATE INDEX agent_runs_session_idx ON agent_runs (workspace_id, session_id, created_at);

CREATE TABLE run_continuation_claims (
            source_run_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            child_run_id TEXT NOT NULL,
            claim_token TEXT NOT NULL,
            created_at TEXT NOT NULL
          );

CREATE TABLE task_runs (
            task_run_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            session_id TEXT,
            parent_run_id TEXT,
            status TEXT NOT NULL,
            task_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            terminal_event_id TEXT,
            revision INTEGER NOT NULL DEFAULT 0
          );

CREATE TABLE task_attempts (
            attempt_id TEXT PRIMARY KEY,
            task_run_id TEXT NOT NULL REFERENCES task_runs(task_run_id) ON DELETE CASCADE,
            run_id TEXT NOT NULL,
            turn_id TEXT NOT NULL,
            parent_run_id TEXT,
            status TEXT NOT NULL,
            high_water_sequence INTEGER,
            retry_safety TEXT NOT NULL,
            verification_json TEXT,
            artifacts_json TEXT,
            failure_json TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

CREATE TABLE task_events (
            event_id TEXT PRIMARY KEY,
            task_run_id TEXT NOT NULL REFERENCES task_runs(task_run_id) ON DELETE CASCADE,
            attempt_id TEXT,
            event_type TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL
          );

CREATE TABLE automations (
            automation_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            name TEXT NOT NULL,
            trigger_type TEXT NOT NULL,
            schedule_json TEXT NOT NULL,
            execution_template_json TEXT NOT NULL,
            status TEXT NOT NULL,
            next_fire_at TEXT,
            last_fire_at TEXT,
            fire_count INTEGER NOT NULL DEFAULT 0,
            consecutive_failures INTEGER NOT NULL DEFAULT 0,
            max_fires INTEGER,
            expires_at TEXT,
            revision INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

CREATE TABLE automation_pending_fires (
            fire_id TEXT PRIMARY KEY,
            automation_id TEXT NOT NULL REFERENCES automations(automation_id) ON DELETE CASCADE,
            scheduled_at TEXT NOT NULL,
            retry_at TEXT,
            claim_token TEXT,
            claimed_at TEXT,
            status TEXT NOT NULL,
            run_id TEXT,
            error TEXT,
            created_at TEXT NOT NULL,
            UNIQUE (automation_id, scheduled_at)
          );

CREATE TABLE graphs (
            graph_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            status TEXT NOT NULL,
            mode TEXT NOT NULL CHECK (mode = 'supervised'),
            supervisor_session_id TEXT NOT NULL,
            max_replans INTEGER NOT NULL DEFAULT 0,
            replan_count INTEGER NOT NULL DEFAULT 0,
            revision INTEGER NOT NULL DEFAULT 0,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

CREATE TABLE graph_nodes (
            node_id TEXT PRIMARY KEY,
            graph_id TEXT NOT NULL REFERENCES graphs(graph_id) ON DELETE CASCADE,
            node_key TEXT NOT NULL,
            status TEXT NOT NULL,
            dependencies_json TEXT NOT NULL,
            intent_json TEXT NOT NULL,
            task_run_id TEXT,
            artifact_json TEXT,
            replaces_node_id TEXT REFERENCES graph_nodes(node_id),
            revision INTEGER NOT NULL DEFAULT 0,
            UNIQUE (graph_id, node_key)
          );

CREATE TABLE graph_intent_claims (
            claim_id TEXT PRIMARY KEY,
            graph_id TEXT NOT NULL REFERENCES graphs(graph_id) ON DELETE CASCADE,
            node_id TEXT NOT NULL REFERENCES graph_nodes(node_id) ON DELETE CASCADE,
            intent_fingerprint TEXT NOT NULL,
            claim_token TEXT NOT NULL,
            status TEXT NOT NULL,
            claimed_at TEXT NOT NULL,
            UNIQUE (graph_id, node_id, intent_fingerprint)
          );

CREATE TABLE graph_wakes (
            wake_id TEXT PRIMARY KEY,
            graph_id TEXT NOT NULL REFERENCES graphs(graph_id) ON DELETE CASCADE,
            reason TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'dispatch',
            graph_revision INTEGER,
            checkpoint TEXT,
            session_id TEXT,
            run_id TEXT,
            status TEXT NOT NULL,
            attempt INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            completed_at TEXT
          );

CREATE UNIQUE INDEX graph_supervisor_wakes_unique
            ON graph_wakes (graph_id, graph_revision, checkpoint, session_id)
            WHERE kind = 'supervisor';

CREATE TABLE capability_registrations (
            registration_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            owner_type TEXT NOT NULL,
            owner_id TEXT NOT NULL,
            capability_name TEXT NOT NULL,
            revision INTEGER NOT NULL,
            schema_json TEXT NOT NULL,
            status TEXT NOT NULL,
            expires_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE (workspace_id, owner_id, capability_name)
          );

CREATE TABLE capability_invocations (
            invocation_id TEXT PRIMARY KEY,
            registration_id TEXT NOT NULL REFERENCES capability_registrations(registration_id) ON DELETE CASCADE,
            offer_id TEXT,
            session_id TEXT,
            turn_id TEXT,
            tool_call_id TEXT,
            status TEXT NOT NULL,
            request_json TEXT NOT NULL,
            request_hash TEXT,
            dispatch_state TEXT NOT NULL DEFAULT 'dispatched',
            result_json TEXT,
            error TEXT,
            outcome_unknown_reason TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

CREATE INDEX capability_invocations_offer_idx ON capability_invocations (registration_id, offer_id);

CREATE TABLE capability_invocation_chunks (
            invocation_id TEXT NOT NULL REFERENCES capability_invocations(invocation_id) ON DELETE CASCADE,
            chunk_index INTEGER NOT NULL,
            data_json TEXT NOT NULL,
            final INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            PRIMARY KEY (invocation_id, chunk_index)
          );

CREATE TABLE runtime_backfills (
            session_id TEXT PRIMARY KEY,
            completed_at TEXT NOT NULL,
            event_count INTEGER NOT NULL,
            file_size INTEGER,
            modified_at_ms INTEGER,
            file_mtime_ms REAL,
            changed_at_ms REAL,
            file_dev TEXT,
            file_ino TEXT,
            content_hash TEXT
          );

CREATE INDEX agent_runs_continuation_source_idx
        ON agent_runs (workspace_id, session_id, continuation_source);

CREATE TABLE session_goals (
        workspace_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        goal_id TEXT NOT NULL UNIQUE,
        objective TEXT NOT NULL,
        status TEXT NOT NULL,
        token_budget INTEGER,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        time_used_ms INTEGER NOT NULL DEFAULT 0,
        usage_known INTEGER NOT NULL DEFAULT 1,
        generation INTEGER NOT NULL DEFAULT 1,
        revision INTEGER NOT NULL DEFAULT 0,
        evidence_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, session_id)
      );

CREATE INDEX session_goals_status_idx ON session_goals (workspace_id, status);

CREATE TABLE session_goal_usage (
        workspace_id TEXT NOT NULL,
        goal_id TEXT NOT NULL,
        usage_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, goal_id, usage_id)
      );

CREATE INDEX task_attempts_task_run_idx ON task_attempts(task_run_id);

PRAGMA user_version = 16;
