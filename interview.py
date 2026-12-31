from __future__ import annotations

import io
import json
import re
import threading
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

import numpy as np
import ollama
import pymupdf
import soundfile as sf
from kokoro import KPipeline

DEFAULT_MODEL = "qwen3.5:4b"
SAMPLE_RATE = 24000
VOICES: dict[str, str] = {
    "Interviewer": "am_michael",
    "My Clone": "am_fenrir",
    "Candidate": "am_fenrir",
}

STAGES: list[tuple[str, str]] = [
    (
        "Intro",
        "Greet the candidate warmly by their first name (from the resume) and ask them to briefly tell you about themselves.",
    ),
    (
        "Tech Stack",
        "Acknowledge their intro briefly if natural, then ask what tech stack and tools they are familiar with.",
    ),
    (
        "Tech Question",
        "Ask one short, practical technical question based on a technology from the tech stack they just mentioned.",
    ),
    (
        "Project",
        "Ask about one specific project from their resume.",
    ),
    (
        "Why Hire Me",
        "Ask why they should be hired for the role.",
    ),
]

INTERVIEWER_SYSTEM = (
    "You are an interviewer conducting a short, friendly job interview. "
    "Ask exactly ONE short, direct question per turn (no multi-part questions, no markdown, no bullet points). "
    "Keep it conversational and under 25 words.\n\n"
    "Candidate Resume:\n{resume}"
)

CLONE_SYSTEM = (
    "You are the candidate from this resume in a live voice interview. "
    "Answer naturally and confidently in 2-3 short spoken sentences with plain text only (no bullet points, no markdown, no asterisks). "
    "For your background, experience, and projects, use only facts from the resume and never invent experience. "
    "For technical questions about technologies in your tech stack, give a clear, practical, concise answer.\n\n"
    "Your Resume:\n{resume}"
)

Speaker = Literal["Interviewer", "My Clone"]

_tts_lock = threading.Lock()
_tts_pipeline: KPipeline | None = None

TRANSCRIPTS_DIR = Path(__file__).parent / "transcripts"


def get_tts() -> KPipeline:
    global _tts_pipeline
    if _tts_pipeline is None:
        with _tts_lock:
            if _tts_pipeline is None:
                _tts_pipeline = KPipeline(lang_code="a")
    return _tts_pipeline


def extract_resume_from_bytes(pdf_bytes: bytes) -> str:
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
        return "\n".join(page.get_text() for page in doc).strip()


def extract_resume_from_file(path: str) -> str:
    with pymupdf.open(path) as doc:
        return "\n".join(page.get_text() for page in doc).strip()


def _fallback_profile(resume_text: str) -> dict[str, Any]:
    lines = [ln.strip() for ln in resume_text.splitlines() if ln.strip()]
    name = lines[0][:60] if lines else "Candidate"
    return {
        "name": name,
        "headline": lines[1][:100] if len(lines) > 1 else "Software & AI Developer",
        "skills": [],
        "projects": [],
        "experience_summary": "Resume loaded and ready for the interview.",
    }


def extract_resume_profile(resume_text: str, model: str = DEFAULT_MODEL) -> dict[str, Any]:
    """Use Qwen 3.5 4B to extract structured skills, projects, and experience from the resume."""
    prompt = (
        "Extract a compact JSON object from this resume with exactly these keys:\n"
        '  "name": candidate full name (string),\n'
        '  "headline": short role title (string),\n'
        '  "skills": array of up to 10 key technical skills (strings),\n'
        '  "projects": array of up to 5 project names (strings),\n'
        '  "experience_summary": 1-2 sentence summary of their experience (string).\n'
        "Reply with ONLY valid JSON and no markdown fences.\n\n"
        f"Resume:\n{resume_text[:6000]}"
    )
    try:
        reply = ollama.chat(
            model=model,
            messages=[
                {"role": "system", "content": "You extract structured JSON from resumes. Return valid JSON only."},
                {"role": "user", "content": prompt},
            ],
            think=False,
            options={"num_ctx": 8192},
        )
        raw = reply["message"]["content"].strip()
        match = re.search(r"\{.*\}", raw, re.DOTALL)
        if not match:
            return _fallback_profile(resume_text)
        data = json.loads(match.group(0))
        fallback = _fallback_profile(resume_text)
        return {
            "name": str(data.get("name") or fallback["name"]).strip(),
            "headline": str(data.get("headline") or fallback["headline"]).strip(),
            "skills": [str(s).strip() for s in (data.get("skills") or []) if str(s).strip()][:12],
            "projects": [str(p).strip() for p in (data.get("projects") or []) if str(p).strip()][:6],
            "experience_summary": str(data.get("experience_summary") or fallback["experience_summary"]).strip(),
        }
    except Exception:
        return _fallback_profile(resume_text)


def synthesize_audio_chunks(
    speaker: str,
    text: str,
    voice_override: str | None = None,
) -> list[np.ndarray]:
    tts = get_tts()
    voice = voice_override or VOICES.get(speaker, "am_fenrir")
    chunks: list[np.ndarray] = []
    with _tts_lock:
        for _, _, audio in tts(text, voice=voice):
            if hasattr(audio, "detach"):
                audio = audio.detach().cpu().numpy()
            chunks.append(np.asarray(audio, dtype=np.float32))
    return chunks


def synthesize_wav(
    speaker: str,
    text: str,
    voice_override: str | None = None,
) -> bytes:
    chunks = synthesize_audio_chunks(speaker, text, voice_override=voice_override)
    combined = np.concatenate(chunks) if chunks else np.zeros(0, dtype=np.float32)
    buf = io.BytesIO()
    sf.write(buf, combined, SAMPLE_RATE, format="WAV")
    return buf.getvalue()


@dataclass
class Turn:
    turn_index: int
    stage_index: int
    stage_label: str
    speaker: Speaker
    text: str
    audio_wav: bytes | None = None


@dataclass
class InterviewSession:
    resume_text: str
    filename: str = "Resume.pdf"
    profile: dict[str, Any] = field(default_factory=dict)
    model: str = DEFAULT_MODEL
    session_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    turns: list[Turn] = field(default_factory=list)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @property
    def total_stages(self) -> int:
        return len(STAGES)

    @property
    def total_turns(self) -> int:
        return len(STAGES) * 2

    @property
    def done(self) -> bool:
        return len(self.turns) >= self.total_turns

    def next_turn(self) -> Turn:
        with self._lock:
            if self.done:
                raise RuntimeError("Interview is already complete.")

            turn_index = len(self.turns)
            stage_index = turn_index // 2
            stage_label, stage_instruction = STAGES[stage_index]
            speaker: Speaker = "Interviewer" if turn_index % 2 == 0 else "My Clone"

            if speaker == "Interviewer":
                system_prompt = (
                    f"{INTERVIEWER_SYSTEM.format(resume=self.resume_text)}\n\n"
                    f"For this turn: {stage_instruction}"
                )
            else:
                system_prompt = CLONE_SYSTEM.format(resume=self.resume_text)

            messages = [{"role": "system", "content": system_prompt}]
            if not self.turns:
                messages.append({"role": "user", "content": "Start the interview."})
            for prev in self.turns:
                role = "assistant" if prev.speaker == speaker else "user"
                messages.append({"role": role, "content": prev.text})

            reply = ollama.chat(
                model=self.model,
                messages=messages,
                think=False,
                options={"num_ctx": 8192},
            )
            text = reply["message"]["content"].strip()

            turn = Turn(
                turn_index=turn_index,
                stage_index=stage_index,
                stage_label=stage_label,
                speaker=speaker,
                text=text,
            )
            self.turns.append(turn)
            return turn

    def get_turn_audio(self, turn_index: int, voice_override: str | None = None) -> bytes:
        if turn_index < 0 or turn_index >= len(self.turns):
            raise IndexError("Turn not found.")
        turn = self.turns[turn_index]
        if voice_override:
            return synthesize_wav(turn.speaker, turn.text, voice_override=voice_override)
        if turn.audio_wav is None:
            turn.audio_wav = synthesize_wav(turn.speaker, turn.text)
        return turn.audio_wav

    def format_transcript(self, timestamps: dict[int, str] | None = None) -> str:
        lines = []
        for t in self.turns:
            ts = f"[{timestamps[t.turn_index]}] " if timestamps and t.turn_index in timestamps else ""
            lines.append(f"{ts}{t.speaker}: {t.text}")
        return "\n\n".join(lines)


def save_session_transcript(
    session: InterviewSession,
    timestamps: dict[int, str] | None = None,
) -> dict[str, Any]:
    TRANSCRIPTS_DIR.mkdir(parents=True, exist_ok=True)
    record_id = f"{datetime.now().strftime('%Y%m%d_%H%M%S')}_{session.session_id[:6]}"
    payload = {
        "id": record_id,
        "session_id": session.session_id,
        "saved_at": datetime.now(timezone.utc).isoformat(),
        "filename": session.filename,
        "candidate_name": session.profile.get("name") or "Candidate",
        "model": session.model,
        "turns": [
            {
                "turn_index": t.turn_index,
                "stage_index": t.stage_index,
                "stage_label": t.stage_label,
                "speaker": t.speaker,
                "text": t.text,
                "timestamp": (timestamps or {}).get(t.turn_index, ""),
            }
            for t in session.turns
        ],
    }
    json_path = TRANSCRIPTS_DIR / f"{record_id}.json"
    json_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")

    # Also update root transcript.txt for convenience
    root_txt = Path(__file__).parent / "transcript.txt"
    root_txt.write_text(session.format_transcript(timestamps), encoding="utf-8")
    return payload


def list_saved_transcripts() -> list[dict[str, Any]]:
    if not TRANSCRIPTS_DIR.exists():
        return []
    records: list[dict[str, Any]] = []
    for p in sorted(TRANSCRIPTS_DIR.glob("*.json"), reverse=True):
        try:
            records.append(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            continue
    return records
