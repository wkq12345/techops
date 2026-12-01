"""Database operations against the Laravel-owned schema."""
from datetime import date, datetime, timezone
import os

from sqlalchemy import Boolean, Column, JSON, MetaData, Table, create_engine, select
from sqlalchemy.dialects.postgresql import JSONB, insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.exc import IntegrityError

from .dataset import MANIFEST, SOURCE_KEY, DatasetError


def database_engine() -> Engine:
    value = os.environ.get("HARDWARE_DATABASE_URL")
    if not value:
        raise ValueError("Set HARDWARE_DATABASE_URL for the intended local PostgreSQL database.")
    url = make_url(value)
    if url.drivername != "postgresql+psycopg":
        raise ValueError("HARDWARE_DATABASE_URL must use postgresql+psycopg.")
    return create_engine(url, pool_pre_ping=True, connect_args={"connect_timeout": 5})


class Store:
    def __init__(self, engine: Engine):
        self.engine = engine
        metadata = MetaData()
        # Laravel's SQLite grammar stores JSON as text. Apply its logical type
        # when loading the same migration schema in the isolated test suite.
        json_spec = JSON().with_variant(JSONB(), "postgresql")
        self.sources = Table(
            "hardware_data_sources", metadata,
            Column("source_metadata", json_spec), Column("quality_report", json_spec),
            autoload_with=engine, resolve_fks=False,
        )
        self.catalogue = Table(
            "hardware_catalogue", metadata,
            Column("specifications", json_spec), Column("original_record", json_spec),
            Column("generic_gpu_family", Boolean),
            autoload_with=engine, resolve_fks=False,
        )
        self.mappings = Table("product_hardware_mappings", metadata, autoload_with=engine, resolve_fks=False)
        self.insert = pg_insert if engine.dialect.name == "postgresql" else sqlite_insert

    def import_release(self, doc: dict, rows: list[dict], report: dict) -> bool:
        with self.engine.begin() as connection:
            insert_source = self.insert(self.sources).values(
                source_key=SOURCE_KEY, version=MANIFEST["version"], sha256=report["sha256"],
                source_url=MANIFEST["source_url"], license=MANIFEST["license"],
                acquired_on=date.fromisoformat(MANIFEST["acquired_on"]),
                source_metadata={"publisher_metadata": doc["_meta"], "performance_tiers": doc["performance_tiers"],
                                 "manifest": MANIFEST},
                quality_report=report, imported_at=datetime.now(timezone.utc),
            ).on_conflict_do_nothing(index_elements=["source_key", "version"]).returning(self.sources.c.id)
            source_id = connection.execute(insert_source).scalar_one_or_none()
            if source_id is None:
                existing_hash = connection.execute(select(self.sources.c.sha256).where(
                    self.sources.c.source_key == SOURCE_KEY, self.sources.c.version == MANIFEST["version"],
                )).scalar_one()
                if existing_hash != report["sha256"]:
                    raise DatasetError("This source version already exists with a different checksum.")
                return False
            if rows:
                connection.execute(self.catalogue.insert(), [
                    dict(row, hardware_data_source_id=source_id) for row in rows
                ])
            return True

    def map_product(self, product_id: int, external_id: str) -> bool:
        if product_id < 1:
            raise DatasetError("Product ID must be positive.")
        with self.engine.begin() as connection:
            part = connection.execute(select(self.catalogue).join(self.sources).where(
                self.sources.c.source_key == SOURCE_KEY, self.sources.c.version == MANIFEST["version"],
                self.catalogue.c.external_id == external_id,
            )).mappings().one_or_none()
            if part is None:
                raise DatasetError("Hardware external ID is absent from the approved release.")
            if part["generic_gpu_family"]:
                raise DatasetError("Choose a board-specific GPU record before mapping a retail product.")
            try:
                insert_mapping = self.insert(self.mappings).values(
                    product_id=product_id, hardware_catalogue_id=part["id"], mapped_at=datetime.now(timezone.utc),
                ).on_conflict_do_nothing(index_elements=["product_id"]).returning(self.mappings.c.id)
                mapping_id = connection.execute(insert_mapping).scalar_one_or_none()
            except IntegrityError as exc:
                raise DatasetError("The mapping violates a database constraint. Check the product ID.") from exc
            if mapping_id is not None:
                return True
            mapped = connection.execute(select(self.mappings.c.hardware_catalogue_id).where(
                self.mappings.c.product_id == product_id,
            )).scalar_one()
            if mapped != part["id"]:
                raise DatasetError("Product already has a different hardware mapping.")
            return False

