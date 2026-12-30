from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.boards import router as boards_router
from app.api.exams import router as exams_router
from app.api.prep import router as prep_router
from app.api.reflection import router as reflection_router
from app.api.system import router as system_router
from app.api.ws_session import router as ws_session_router
from app.config import SettingsStore
from app.llama_manager import LlamaProcessManager
from app.prep.exam_jobs import ExamJobManager
from app.prep.lesson_builder import PrepJobManager
from app.providers.registry import ProviderRegistry
from app.session.orchestrator import SessionRegistry


@asynccontextmanager
async def lifespan(app: FastAPI):
    store = SettingsStore()
    settings = store.load()
    app.state.settings_store = store
    app.state.llama_manager = LlamaProcessManager()
    app.state.provider_registry = ProviderRegistry(settings)
    app.state.session_registry = SessionRegistry(store)
    app.state.prep_job_manager = PrepJobManager(
        store,
        app.state.provider_registry,
        session_registry=app.state.session_registry,
    )
    app.state.exam_job_manager = ExamJobManager(store, app.state.provider_registry)
    app.state.health_http_client = httpx.AsyncClient(timeout=3.0)
    try:
        yield
    finally:
        try:
            await app.state.session_registry.aclose()
        finally:
            try:
                await app.state.prep_job_manager.aclose()
            finally:
                try:
                    await app.state.exam_job_manager.aclose()
                finally:
                    try:
                        await app.state.llama_manager.stop()
                    finally:
                        try:
                            await app.state.provider_registry.aclose()
                        finally:
                            await app.state.health_http_client.aclose()


app = FastAPI(title="Local AI CS Tutor", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(system_router)
app.include_router(prep_router)
app.include_router(exams_router)
app.include_router(boards_router)
app.include_router(reflection_router)
app.include_router(ws_session_router)
