"""Phase 5: file generation (currently README.md)."""

from __future__ import annotations

import logging

from fastapi import APIRouter
from fastapi.concurrency import run_in_threadpool

from app.core.exceptions import RepositoryNotFoundError
from app.models.schemas import GenerateReadmeRequest, GenerateReadmeResponse
from app.services.readme_service import generate_readme
from app.services.repository_store import repository_store

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/generate", tags=["generate"])


@router.post("/readme", response_model=GenerateReadmeResponse)
async def readme(payload: GenerateReadmeRequest) -> GenerateReadmeResponse:
    """Draft a README.md for an analysed repository.

    Unlike /api/chat this does no vector search: a README describes the
    project's structure, which is read exactly off disk rather than retrieved
    approximately. The response carries the evidence the draft was built from,
    so the reader can judge it.
    """
    record = repository_store.get(payload.repository_id)
    if record is None:
        raise RepositoryNotFoundError(
            f"No analysed repository with id '{payload.repository_id}'.",
            detail="Call POST /api/repository/analyze first.",
        )

    # Reading files and the Groq call are both blocking, so they run off the
    # event loop - a README takes several seconds and would otherwise stall
    # every other request.
    draft = await run_in_threadpool(generate_readme, record)

    return GenerateReadmeResponse(
        repository_id=record.repository_id,
        markdown=draft.markdown,
        model=draft.model,
        elapsed_ms=draft.elapsed_ms,
        truncated=draft.truncated,
        prompt_tokens=draft.prompt_tokens,
        completion_tokens=draft.completion_tokens,
        evidence=draft.evidence,
    )
