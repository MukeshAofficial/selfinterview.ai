from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from interview import (
    DEFAULT_MODEL,
    STAGES,
    VOICES,
    InterviewSession,
    Turn,
    extract_resume_from_bytes,
    extract_resume_profile,
    list_saved_transcripts,
    save_session_transcript,
)

BASE_DIR = Path(__file__).parent
FRONTEND_DIR = BASE_DIR / "frontend"

app = FastAPI(title="SelfInterview.ai API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

sessions: dict[str, InterviewSession] = {}


class ResumeProfile(BaseModel):
    name: str
    headline: str
    skills: list[str]
    projects: list[str]
    experience_summary: str


class CreateInterviewResponse(BaseModel):
    session_id: str
    filename: str
    profile: ResumeProfile
    stages: list[str]
    total_stages: int
    total_turns: int


class TurnResponse(BaseModel):
    session_id: str
    turn_index: int
    stage_index: int
    stage_label: str
    speaker: str
    text: str
    audio_url: str
    done: bool


class InterviewStateResponse(BaseModel):
    session_id: str
    filename: str
    profile: ResumeProfile
    stages: list[str]
    total_stages: int
    total_turns: int
    completed_turns: int
    done: bool
    transcript: list[TurnResponse]


class SaveTranscriptRequest(BaseModel):
    timestamps: dict[str, str] = {}


def _serialize_turn(session: InterviewSession, turn: Turn) -> TurnResponse:
    return TurnResponse(
        session_id=session.session_id,
        turn_index=turn.turn_index,
        stage_index=turn.stage_index,
        stage_label=turn.stage_label,
        speaker=turn.speaker,
        text=turn.text,
        audio_url=f"/api/interviews/{session.session_id}/turns/{turn.turn_index}/audio",
        done=session.done,
    )


def _get_session_or_404(session_id: str) -> InterviewSession:
    session = sessions.get(session_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Interview session not found.")
    return session


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "model": DEFAULT_MODEL,
        "voices": {"Interviewer": VOICES["Interviewer"], "My Clone": VOICES["My Clone"]},
        "stages": [label for label, _ in STAGES],
    }


@app.post("/api/interviews", response_model=CreateInterviewResponse)
async def create_interview(resume: UploadFile = File(...), model: str = DEFAULT_MODEL):
    if not resume.filename or not resume.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Please upload a PDF resume.")

    pdf_bytes = await resume.read()
    if not pdf_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    try:
        resume_text = extract_resume_from_bytes(pdf_bytes)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not read PDF: {exc}") from exc

    if not resume_text:
        raise HTTPException(status_code=400, detail="No text found in the uploaded PDF.")

    profile = await run_in_threadpool(extract_resume_profile, resume_text, model)

    session = InterviewSession(
        resume_text=resume_text,
        filename=resume.filename,
        profile=profile,
        model=model,
    )
    sessions[session.session_id] = session

    return CreateInterviewResponse(
        session_id=session.session_id,
        filename=session.filename,
        profile=ResumeProfile(**profile),
        stages=[label for label, _ in STAGES],
        total_stages=session.total_stages,
        total_turns=session.total_turns,
    )


@app.post("/api/interviews/{session_id}/next", response_model=TurnResponse)
def next_turn(session_id: str):
    session = _get_session_or_404(session_id)
    if session.done:
        raise HTTPException(status_code=400, detail="Interview is already complete.")
    try:
        turn = session.next_turn()
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail=f"Failed to generate turn from Ollama: {exc}",
        ) from exc
    return _serialize_turn(session, turn)


@app.get("/api/interviews/{session_id}/turns/{turn_index}/audio")
def get_turn_audio(session_id: str, turn_index: int, voice: str | None = None):
    session = _get_session_or_404(session_id)
    try:
        wav_bytes = session.get_turn_audio(turn_index, voice_override=voice)
    except IndexError as exc:
        raise HTTPException(status_code=404, detail="Turn not found.") from exc
    return Response(content=wav_bytes, media_type="audio/wav")


@app.get("/api/interviews/{session_id}", response_model=InterviewStateResponse)
def get_interview(session_id: str):
    session = _get_session_or_404(session_id)
    return InterviewStateResponse(
        session_id=session.session_id,
        filename=session.filename,
        profile=ResumeProfile(**session.profile),
        stages=[label for label, _ in STAGES],
        total_stages=session.total_stages,
        total_turns=session.total_turns,
        completed_turns=len(session.turns),
        done=session.done,
        transcript=[_serialize_turn(session, t) for t in session.turns],
    )


@app.post("/api/interviews/{session_id}/save")
def save_transcript(session_id: str, body: SaveTranscriptRequest | None = None):
    session = _get_session_or_404(session_id)
    ts_map: dict[int, str] = {}
    if body and body.timestamps:
        for k, v in body.timestamps.items():
            try:
                ts_map[int(k)] = v
            except ValueError:
                continue
    saved = save_session_transcript(session, ts_map)
    return {"saved": True, "record": saved}


@app.get("/api/transcripts")
def get_saved_transcripts() -> dict[str, Any]:
    return {"transcripts": list_saved_transcripts()}


@app.delete("/api/interviews/{session_id}")
def delete_interview(session_id: str):
    if session_id not in sessions:
        raise HTTPException(status_code=404, detail="Interview session not found.")
    del sessions[session_id]
    return {"deleted": True}


if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/")
def serve_index():
    index_path = FRONTEND_DIR / "index.html"
    if not index_path.exists():
        return {"message": "SelfInterview.ai API is running. Frontend files not found yet."}
    return FileResponse(str(index_path))
