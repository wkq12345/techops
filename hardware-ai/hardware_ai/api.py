"""Authenticated, read-only service API."""
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from secrets import compare_digest
from typing import Annotated, Literal
import os

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel
from sqlalchemy import select, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import SQLAlchemyError

from .store import Store, database_engine
from .embeddings import CpuEncoder
from .search import SearchRequest, SearchResult, retrieve

Category = Literal["cpu", "gpu", "motherboard", "ram", "storage", "psu", "case"]
bearer = HTTPBearer(auto_error=False)


class Health(BaseModel):
    status: Literal["ok"]


class PartSummary(BaseModel):
    id: int
    hardware_data_source_id: int
    external_id: str
    category: Category
    vendor: str
    model: str
    generic_gpu_family: bool


class PartDetails(PartSummary):
    specifications: dict
    original_record: dict


class PartPage(BaseModel):
    items: list[PartSummary]
    limit: int
    offset: int


class ImportStatus(BaseModel):
    source_key: str
    version: str
    sha256: str
    imported_at: datetime
    quality_report: dict


def create_app(engine: Engine | None = None, token: str | None = None, *,
               search_enabled: bool | None = None, encoder=None) -> FastAPI:
    configured = token if token is not None else os.environ.get("HARDWARE_API_TOKEN", "")
    if len(configured) < 32 or any(not 33 <= ord(char) <= 126 for char in configured):
        raise ValueError("HARDWARE_API_TOKEN must be at least 32 printable ASCII characters without spaces.")
    if search_enabled is None:
        search_enabled = os.environ.get("HARDWARE_SEARCH_ENABLED") == "1"
    warm_encoder = search_enabled and encoder is None
    encoder = encoder if encoder is not None else CpuEncoder()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        db = engine if engine is not None else database_engine()
        try:
            app.state.store = Store(db)
            if warm_encoder:
                encoder.load()
            yield
        finally:
            if engine is None:
                db.dispose()

    def authenticate(credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]) -> None:
        if credentials is None or not compare_digest(credentials.credentials.encode(), configured.encode()):
            raise HTTPException(401, "Valid service token required.", headers={"WWW-Authenticate": "Bearer"})

    app = FastAPI(title="TechOps Hardware Catalogue", lifespan=lifespan, docs_url=None, redoc_url=None,
                  openapi_url=None, dependencies=[Depends(authenticate)])

    @app.get("/health", response_model=Health)
    def health():
        try:
            with app.state.store.engine.connect() as connection:
                connection.execute(text("SELECT 1"))
        except SQLAlchemyError as exc:
            raise HTTPException(503, "Database unavailable.") from exc
        return {"status": "ok"}

    @app.get("/catalogue", response_model=PartPage)
    def catalogue(category: Category | None = None, limit: int = Query(50, ge=1, le=100),
                  offset: int = Query(0, ge=0)):
        store = app.state.store
        query = select(*(store.catalogue.c[name] for name in PartSummary.model_fields))
        if category:
            query = query.where(store.catalogue.c.category == category)
        with store.engine.connect() as connection:
            rows = connection.execute(query.order_by(store.catalogue.c.id).offset(offset).limit(limit)).mappings().all()
        return {"items": rows, "limit": limit, "offset": offset}

    @app.get("/catalogue/{part_id}", response_model=PartDetails)
    def details(part_id: int):
        store = app.state.store
        with store.engine.connect() as connection:
            row = connection.execute(select(store.catalogue).where(store.catalogue.c.id == part_id)).mappings().one_or_none()
        if row is None:
            raise HTTPException(404, "Hardware record not found.")
        return row

    @app.get("/imports", response_model=list[ImportStatus])
    def imports():
        store = app.state.store
        query = select(*(store.sources.c[name] for name in ImportStatus.model_fields))
        with store.engine.connect() as connection:
            return connection.execute(query.order_by(store.sources.c.id.desc())).mappings().all()

    if search_enabled:
        @app.post("/search", response_model=list[SearchResult])
        def search(request: SearchRequest):
            try:
                return retrieve(app.state.store.engine, request, encoder)
            except (SQLAlchemyError, ValueError, RuntimeError, ImportError) as exc:
                raise HTTPException(503, "Hardware search is temporarily unavailable.") from exc

    if os.environ.get("HARDWARE_RAG_ENABLED") == "1":
        from .rag_api import register
        register(app, encoder)

    if os.environ.get("HARDWARE_BUILD_AGENT_ENABLED") == "1":
        from .build_intake import register as register_build_intake
        register_build_intake(app)

    return app

