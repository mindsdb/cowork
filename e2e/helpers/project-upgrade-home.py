"""Seed the pre-import schema and the desktop's separate JSON catalogue."""

import hashlib
import json
import os
import sqlite3
import sys
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

from alembic import command
from alembic.config import Config
from sqlmodel import Session, create_engine

from cowork.factory.backup import backup_path, read_only_uri
from cowork.factory.lineage import factory_alembic_config
from cowork.services.settings import SettingService

PUBLIC_BASE = "520cc442e726"
FACTORY_BASE = "34ce8cd63dfd"
EVENT_SOURCE_ID = "upgrade-fixture-start"


def verify_backup(home: Path) -> None:
    database = home / "cowork.db"
    with sqlite3.connect(read_only_uri(database=backup_path(database=database)), uri=True) as before:
        assert before.execute("SELECT version_num FROM alembic_version").fetchall() == [(PUBLIC_BASE,)]
        assert before.execute("SELECT version_num FROM alembic_version_factory").fetchall() == [(FACTORY_BASE,)]
        assert [name for name, in before.execute("SELECT name FROM projects ORDER BY name")] == [
            "alpha", "beta", "gamma", "general",
        ]
        assert not before.execute("SELECT 1 FROM sqlite_master WHERE name='factory_code_project_aliases'").fetchall()
        columns = ", ".join(row[1] for row in before.execute("PRAGMA table_info(factory_events)"))
        event_query = f"SELECT {columns} FROM factory_events WHERE source_event_id = ?"
        original_events = before.execute(event_query, (EVENT_SOURCE_ID,)).fetchall()
        assert len(original_events) == 1
        position_query = "SELECT epoch, last_seq FROM factory_stream WHERE id = 1"
        old_epoch, old_seq = before.execute(position_query).fetchone()
        assert old_seq == 1
    with sqlite3.connect(read_only_uri(database=database), uri=True) as after:
        assert after.execute(event_query, (EVENT_SOURCE_ID,)).fetchall() == original_events
        epoch, last_seq = after.execute(position_query).fetchone()
        assert epoch == old_epoch and last_seq >= old_seq
        assert after.execute("SELECT count(*) FROM factory_code_project_aliases").fetchone() == (2,)
        assert not after.execute("PRAGMA foreign_key_check").fetchall()


def seed(home: Path) -> None:
    command.upgrade(Config("alembic.ini"), PUBLIC_BASE)
    command.upgrade(factory_alembic_config(), FACTORY_BASE)
    # A configured local installation opens the workspace on boot. The test
    # never sends a provider request; the endpoint and key are fixture values.
    with Session(create_engine(os.environ["DATABASE_URI"])) as session:
        settings = {
            "planning_provider": "openai_compatible",
            "coding_provider": "openai_compatible",
            "planning_model": "fixture-model",
            "coding_model": "fixture-model",
            "openai_base_url": "http://127.0.0.1:1/v1",
            "openai_compatible_api_key": "offline-test-value",
        }
        assert set(SettingService(session).bulk_upsert(settings)) == set(settings)
    alpha = UUID("c8166d03-a24a-41b4-95cf-23a6da85e501")
    beta = UUID("12a7cb85-8100-43d9-9103-7c12be2e4faf")
    gamma = UUID("4a1c07f2-9b48-4c74-a471-36b77e7ad7f0")
    with sqlite3.connect(home / "cowork.db") as db:
        for project_id, name, path in (
            (alpha, "alpha", home.parent / "alpha"),
            (beta, "beta", home / "projects" / "beta"),
            (gamma, "gamma", home.parent / "gamma"),
        ):
            path.mkdir(parents=True)
            db.execute(
                "INSERT INTO projects (id,name,display_name,path,is_active) VALUES (?,?,?,?,0)",
                (project_id.hex, name, name, str(path)),
            )
        folder = {"kind": "local_folder", "id": "reports", "name": "Reports",
                  "path": "/workspace/reports", "computer_id": "build-workstation"}
        db.execute(
            "INSERT INTO project_repositories (id,project_id,resource_id,kind,position,resource,location_key)"
            " VALUES (?,?,?,?,?,?,?)",
            (uuid4().hex, alpha.hex, folder["id"], folder["kind"], 0, json.dumps(folder),
             hashlib.sha256(folder["path"].encode()).hexdigest()),
        )
        # Seed the event using the columns available at FACTORY_BASE.
        now = datetime.now(UTC).isoformat()
        db.execute(
            "INSERT INTO factory_events (seq,event_id,schema_version,kind,at,received_at,user_id,"
            "project_id,session_id,harness,source,source_event_id,data) VALUES (1,?,1,?,?,?,?,?,?,?,?,?,?)",
            (str(uuid4()), "session.started", now, now, "upgrade-check", str(alpha), "prior-session",
             "codex_engine", "sidecar", EVENT_SOURCE_ID, json.dumps({"cwd": str(home.parent / "alpha")})),
        )
        db.execute("UPDATE factory_stream SET last_seq = 1 WHERE id = 1")
    catalogue = home / "coding" / "projects"
    catalogue.mkdir(parents=True)
    for legacy_id, name, location in (
        ("e4a9018b-925e-4b7d-8805-a57eb6ca28d1", "alpha-code", {"local_path": str(home.parent / "alpha")}),
        ("legacy-remote", "remote-only", {}),
    ):
        remote = {"id": "repo", "name": name, "kind": "repository", "source_url": f"https://github.com/example/{name}",
                  "default_branch": "main", **location}
        resources = [remote]
        if location:
            for index in range(1, 24):
                slug = f"library-{index}"
                resources.append({**remote, "id": slug, "name": slug, "local_path": None,
                                  "source_url": f"https://github.com/example/{slug}"})
        (catalogue / f"{legacy_id}.json").write_text(json.dumps({
            "schema_version": 2, "id": legacy_id, "name": name, "resources": resources,
        }))
    (catalogue / "broken.json").write_text('{"schema_version":2,')
    (catalogue / "broken-folder.json").write_text(json.dumps({
        "id": "broken-folder", "name": "Broken folder", "folders": [None],
    }))


if __name__ == "__main__":
    home = Path(os.environ["COWORK_HOME"])
    if sys.argv[1:] == ["--verify-backup"]:
        verify_backup(home)
    else:
        seed(home)
