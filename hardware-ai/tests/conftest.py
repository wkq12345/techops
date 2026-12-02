from pathlib import Path
import os
import shutil
import subprocess

import pytest
from sqlalchemy import create_engine, event

from hardware_ai.dataset import DATA, MANIFEST, verify
from hardware_ai.store import Store


@pytest.fixture(scope="session")
def release():
    return verify((DATA / MANIFEST["filename"]).read_bytes())


@pytest.fixture(scope="session")
def migrated_database(tmp_path_factory):
    backend = Path(__file__).resolve().parents[2] / "backend"
    if (backend / "bootstrap/cache/config.php").exists():
        pytest.fail("Clear cached Laravel configuration before SQLite fixture setup.")
    database = tmp_path_factory.mktemp("migrations") / "fixture.sqlite"
    database.touch()
    sqlite_url = f"sqlite:///{database.as_posix()}"
    env = {
        **os.environ, "APP_ENV": "testing", "DB_CONNECTION": "sqlite",
        "DB_DATABASE": str(database), "DB_URL": sqlite_url,
        "CACHE_STORE": "array", "SESSION_DRIVER": "array", "QUEUE_CONNECTION": "sync",
    }
    subprocess.run(["php", "artisan", "migrate", "--no-interaction", "--database=sqlite"],
                   cwd=backend, env=env, stdin=subprocess.DEVNULL, check=True, capture_output=True, text=True)
    return database


@pytest.fixture
def store(tmp_path, migrated_database):
    test_database = tmp_path / "test.sqlite"
    shutil.copyfile(migrated_database, test_database)
    engine = create_engine("sqlite:///" + test_database.as_posix())

    @event.listens_for(engine, "connect")
    def enable_foreign_keys(dbapi_connection, _):
        dbapi_connection.execute("PRAGMA foreign_keys = ON")

    try:
        yield Store(engine)
    finally:
        engine.dispose()

