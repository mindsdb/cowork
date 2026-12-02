"""Seed the pre-import schema and the desktop's separate JSON catalogue."""

import json
import os
import sqlite3
from pathlib import Path
from uuid import UUID

from alembic import command
from alembic.config import Config
from sqlmodel import Session, create_engine

from cowork.services.settings import SettingService

home = Path(os.environ["COWORK_HOME"])
command.upgrade(Config("alembic.ini"), "520cc442e726")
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
catalogue = home / "coding" / "projects"
catalogue.mkdir(parents=True)
for legacy_id, name, location in (
    ("e4a9018b-925e-4b7d-8805-a57eb6ca28d1", "alpha-code", {"local_path": str(home.parent / "alpha")}),
    ("legacy-remote", "remote-only", {}),
):
    remote = {"id": "repo", "name": name, "kind": "repository", "source_url": f"https://github.com/example/{name}",
              "default_branch": "main", **location}
    (catalogue / f"{legacy_id}.json").write_text(json.dumps({
        "schema_version": 2, "id": legacy_id, "name": name, "resources": [remote],
    }))
(catalogue / "broken.json").write_text('{"schema_version":2,')
