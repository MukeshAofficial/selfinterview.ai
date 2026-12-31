<div align="center">

# 🎙️ selfinterview.ai

### **Interview Yourself. Get Better.**

*A 100% local, privacy-first AI voice interview studio where an AI interviewer questions an AI clone of **you** — built directly from your PDF resume.*

[![100% Local](https://img.shields.io/badge/100%25%20Local-No%20API%20Keys-10f0a0?style=for-the-badge)](https://ollama.com)
[![LLM](https://img.shields.io/badge/LLM-Qwen%203.5%204B-6366f1?style=for-the-badge)](https://ollama.com)
[![TTS](https://img.shields.io/badge/Voice-Kokoro--82M-3b9eff?style=for-the-badge)](https://huggingface.co/hexgrad/Kokoro-82M)
[![Backend](https://img.shields.io/badge/Backend-FastAPI-009688?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)

</div>

---

## ✨ What Is selfinterview.ai?

Upload your PDF resume and watch two local AI agents conduct a realistic, voice-driven mock interview right on your machine:

- 🔵 **Interviewer Orb (Electric Blue):** Conducts a focused 5-stage interview with its own neural voice.
- 🟢 **My Clone Orb (Emerald Green):** Answers naturally using facts extracted strictly from your resume.
- 🌊 **Live Audio-Reactive Studio:** Real-time Web Audio API FFT waveforms, speaking pulse/vibration, listening thinking rings & thought bubbles, synced captions, and a live timestamped transcript.
- 🔒 **100% Offline & Private:** Runs completely on your own hardware using **Ollama (`qwen3.5:4b`)** and **Kokoro-82M TTS** — your resume never leaves your computer.

---

## 🎯 5-Stage Interview Flow

1. **Intro** — Warm greeting & brief self-introduction
2. **Tech Stack** — Core languages, frameworks, and tools you work with
3. **Tech Question** — A practical technical question drawn from your stated tech stack
4. **Project** — Deep dive into one project from your resume
5. **Why Hire Me** — Your closing pitch based on your real background

---

## 🚀 Features

- **Drag & Drop PDF Resume Upload:** Extracts text via `PyMuPDF` and parses your name, role, skills, projects, and summary locally with **Qwen 3.5 4B**.
- **Dual Local Neural Voices:** Powered by **Kokoro-82M** with customizable voices for both the Interviewer and My Clone in Settings.
- **Zero-Lag Turn Prefetching:** While one orb is speaking, the next turn's response and audio are generated in the background for smooth, natural pacing.
- **Cinematic Dark Studio UI:** 60fps HiDPI HTML5 Canvas orbs, volumetric spotlights, subtle glassmorphism, live audio equalizer, and a 5-step progress tracker.
- **Live Transcript & Saved History:** Real-time timestamped conversation panel with auto-save to disk (`transcripts/`), one-click copy, and `.txt` export.
- **Web Studio + CLI Support:** Run the full browser studio via FastAPI, or run the lightweight terminal voice version via `main.py`.

---

## 🏗️ Architecture

```mermaid
flowchart LR
    A[Upload PDF Resume] --> B[PyMuPDF Text Extraction]
    B --> C[Qwen 3.5 4B via Ollama<br/>Profile Parsing & Q&A]
    C --> D[Kokoro-82M TTS<br/>Dual Neural Voices]
    D --> E[FastAPI Backend]
    E --> F[Dark Studio Frontend<br/>Web Audio FFT + 60fps Orbs]
    E --> G[Saved Transcripts<br/>transcripts/*.json & .txt]
```

---

## 🛠️ Quickstart

### Prerequisites
- **Python 3.10+**
- **[Ollama](https://ollama.com/)** installed and running locally

### 1. Clone the repository
```bash
git clone https://github.com/MukeshAofficial/selfinterview.ai.git
cd selfinterview.ai
```

### 2. Pull the local LLM model
```bash
ollama pull qwen3.5:4b
```

### 3. Create a virtual environment & install dependencies
```bash
python -m venv .venv
```

**Windows (PowerShell):**
```powershell
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

**macOS / Linux:**
```bash
source .venv/bin/activate
pip install -r requirements.txt
```

### 4. Launch the Studio Web App
```bash
uvicorn api:app --host 127.0.0.1 --port 8000 --reload
```
Open **[http://127.0.0.1:8000](http://127.0.0.1:8000)** in your browser, upload your PDF resume, and hit **Start Interview**.

### Optional: Run the Terminal CLI Version
Place a `Resume.pdf` file in the project root and run:
```bash
python main.py
```

---

## 🔌 FastAPI Endpoints

Interactive Swagger docs are available at `http://127.0.0.1:8000/docs`.

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Health check, active model, voices, and stage list |
| `POST` | `/api/interviews` | Upload a PDF resume (`multipart/form-data`), extract profile, and create a session |
| `POST` | `/api/interviews/{session_id}/next` | Generate the next turn (alternates between `Interviewer` and `My Clone`) |
| `GET` | `/api/interviews/{session_id}/turns/{turn_index}/audio` | Stream synthesized Kokoro-82M `audio/wav` (supports `?voice=` override) |
| `GET` | `/api/interviews/{session_id}` | Fetch current session metadata and transcript |
| `POST` | `/api/interviews/{session_id}/save` | Save completed interview transcript to `transcripts/` |
| `GET` | `/api/transcripts` | List all saved interview transcripts |
| `DELETE` | `/api/interviews/{session_id}` | Remove an in-memory session |

---

## 📁 Project Structure

```text
selfinterview.ai/
├── api.py               # FastAPI server & static frontend host
├── interview.py         # Core 5-stage interview engine, Qwen profile parser & Kokoro TTS
├── main.py              # Standalone terminal voice runner
├── requirements.txt     # Python dependencies
└── frontend/
    ├── index.html       # Dark studio UI, transcript review, settings & about views
    ├── styles.css       # Glassmorphism, electric blue & emerald lighting, stepper
    └── app.js           # 60fps Canvas orb engine, Web Audio FFT & prefetch loop
```

---

## ⚙️ Customization

- **Voices:** Open the **Settings** tab in the UI to switch Kokoro-82M voices for both **Interviewer** and **My Clone** (`am_michael`, `am_fenrir`, `am_liam`, `am_adam`, `am_onyx`, `af_heart`, `af_bella`, etc.), or edit `VOICES` in `interview.py`.
- **LLM Model:** Change the Ollama model directly in **Settings** or update `DEFAULT_MODEL` in `interview.py`.
- **Interview Stages:** Edit `STAGES` in `interview.py` to customize questions or add/remove rounds.

---

## 📄 License

MIT License — feel free to fork, customize, and build on top of it!
