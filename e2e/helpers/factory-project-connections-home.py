"""Populate the paired test's fresh, migrated desktop store with offline accounts."""

import os
from pathlib import Path
from uuid import UUID

from sqlmodel import Session

# Register the ORM relationships loaded by a normal server boot.
import cowork.models.message  # noqa: F401
import cowork.models.message_event  # noqa: F401
import cowork.models.schedule  # noqa: F401

from cowork.coding.project_models import RepositoryResource
from cowork.db.scoped import LOCAL_SCOPE, ScopedSession
from cowork.db.session import get_engine
from cowork.services.connectors.persist import own_vault_for_scope
from cowork.services.projects import ProjectService
from cowork.services.settings import SettingService


def seed() -> None:
    home = Path(os.environ["COWORK_HOME"])
    assert home.parent.name.startswith("cowork-project-connections-")
    with Session(get_engine(os.environ["DATABASE_URI"])) as session:
        ProjectService(ScopedSession(session, LOCAL_SCOPE)).create_project(
            "alpha",
            project_id=UUID("5938733f-6626-4828-9bdf-ba039dfed799"),
            repositories=[
                RepositoryResource(
                    id="api", name="alpha-api", source_url="https://github.com/example/alpha-api", default_branch="main"
                )
            ],
        )
        SettingService(session).bulk_upsert({
            "planning_provider": "openai_compatible", "coding_provider": "openai_compatible",
            "planning_model": "fixture", "coding_model": "fixture",
            "openai_base_url": "http://127.0.0.1:1/v1", "openai_compatible_api_key": "offline-fixture",
        })
    vault = own_vault_for_scope(LOCAL_SCOPE)
    for provider, name, label in (
        ("github", "personal", "Personal"),
        ("github", "work", "Work"),
        ("linear", "engineering", "Engineering workspace"),
    ):
        vault.save(provider, name, {"_user_label": label})


if __name__ == "__main__":
    seed()
