(() => {
  "use strict";

  // ==================== STATE ====================
  const state = {
    sessionId: null,
    filename: null,
    profile: null,
    stages: ["Intro", "Tech Stack", "Tech Question", "Project", "Why Hire Me"],
    totalTurns: 10,
    status: "idle", // idle | uploading | ready | running | paused | completed
    activeSpeaker: null, // "Interviewer" | "My Clone" | null
    thinkingSpeaker: null, // "Interviewer" | "My Clone" | null
    currentStageIndex: -1,
    completedStages: new Set(),
    transcript: [], // { turn_index, stage_index, stage_label, speaker, text, timestamp, audio_url }
    timestampsMap: {},
    filterMode: "all", // all | Interviewer | My Clone
    interviewStartMs: null,
    playbackRate: 1.0,
    turnBeatMs: 650,
    model: "qwen3.5:4b",
    interviewerVoice: "am_michael",
    cloneVoice: "am_fenrir",
    abortController: null,
    runToken: 0,
    pauseWaiter: null,
    savedTranscripts: [],
    selectedSavedId: null,
  };

  // ==================== DOM REFS ====================
  const $ = (id) => document.getElementById(id);
  const resumeFileInput = $("resumeFileInput");
  const dropOverlay = $("dropOverlay");
  const resumeStatusPill = $("resumeStatusPill");
  const resumePillTitle = $("resumePillTitle");
  const resumePillSub = $("resumePillSub");
  const resumePillBadge = $("resumePillBadge");

  const stageCanvas = $("stageCanvas");
  const miniEqCanvas = $("miniEqCanvas");
  const interviewerBadge = $("interviewerBadge");
  const cloneBadge = $("cloneBadge");

  const captionBox = $("captionBox");
  const captionText = $("captionText");
  const primaryActionBtn = $("primaryActionBtn");
  const ctaIcon = $("ctaIcon");
  const ctaLabel = $("ctaLabel");
  const secondaryActionBtn = $("secondaryActionBtn");
  const secondaryLabel = $("secondaryLabel");

  const liveTranscriptFeed = $("liveTranscriptFeed");
  const liveFilterBtn = $("liveFilterBtn");
  const liveDot = $("liveDot");
  const liveBadgeText = $("liveBadgeText");
  const tipReviewBtn = $("tipReviewBtn");

  const reviewTitle = $("reviewTitle");
  const reviewMeta = $("reviewMeta");
  const reviewFeed = $("reviewFeed");
  const savedTranscriptList = $("savedTranscriptList");
  const saveTranscriptNowBtn = $("saveTranscriptNowBtn");
  const downloadTxtBtn = $("downloadTxtBtn");
  const copyTranscriptBtn = $("copyTranscriptBtn");
  const refreshSavedBtn = $("refreshSavedBtn");

  const settingsUploadBtn = $("settingsUploadBtn");
  const profileInspector = $("profileInspector");
  const modelInput = $("modelInput");
  const interviewerVoiceSelect = $("interviewerVoiceSelect");
  const cloneVoiceSelect = $("cloneVoiceSelect");
  const speedSlider = $("speedSlider");
  const speedValue = $("speedValue");
  const beatSlider = $("beatSlider");
  const beatValue = $("beatValue");
  const toastContainer = $("toastContainer");

  // ==================== AUDIO ENGINE (Web Audio API) ====================
  let audioCtx = null;
  let analyser = null;
  let audioEl = null;
  let freqData = null;
  let smoothedEnergy = 0;

  function ensureAudioEngine() {
    if (!audioEl) {
      audioEl = new Audio();
      audioEl.crossOrigin = "anonymous";
      audioEl.preload = "auto";
    }
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AC();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.78;
      freqData = new Uint8Array(analyser.frequencyBinCount);

      const src = audioCtx.createMediaElementSource(audioEl);
      src.connect(analyser);
      analyser.connect(audioCtx.destination);
    }
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
  }

  function sampleAudioMetrics() {
    if (!analyser || !freqData || !audioEl || audioEl.paused || audioEl.ended) {
      smoothedEnergy *= 0.88;
      return { energy: smoothedEnergy, bins: null };
    }
    analyser.getByteFrequencyData(freqData);
    let sum = 0;
    const count = 48;
    for (let i = 1; i <= count; i++) {
      sum += freqData[i];
    }
    const raw = sum / (count * 255);
    const boosted = Math.min(1, raw * 1.9);
    smoothedEnergy = boosted > smoothedEnergy
      ? smoothedEnergy * 0.45 + boosted * 0.55
      : smoothedEnergy * 0.82 + boosted * 0.18;
    return { energy: smoothedEnergy, bins: freqData };
  }

  // ==================== TOASTS & HELPERS ====================
  function showToast(msg, type = "info") {
    const el = document.createElement("div");
    el.className = `toast toast-${type}`;
    el.textContent = msg;
    toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(6px)";
      el.style.transition = "all 0.25s ease";
      setTimeout(() => el.remove(), 260);
    }, 3400);
  }

  function formatElapsed(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const h = String(Math.floor(totalSec / 3600)).padStart(2, "0");
    const m = String(Math.floor((totalSec % 3600) / 60)).padStart(2, "0");
    const s = String(totalSec % 60).padStart(2, "0");
    return `${h}:${m}:${s}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // ==================== NAVIGATION ====================
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  tipReviewBtn.addEventListener("click", () => switchView("transcript"));

  function switchView(viewName) {
    document.querySelectorAll(".nav-item").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === viewName);
    });
    document.querySelectorAll(".view").forEach((v) => {
      v.classList.toggle("active", v.id === `view-${viewName}`);
    });
    if (viewName === "transcript") {
      renderReviewView();
      loadSavedTranscripts();
    }
    if (viewName === "interview") {
      resizeCanvases();
    }
  }

  // ==================== RESUME UPLOAD & PROCESSING ====================
  resumeStatusPill.addEventListener("click", () => {
    if (state.status === "uploading") return;
    if (state.status === "running") {
      showToast("Pause or finish the interview before changing the resume.", "info");
      return;
    }
    resumeFileInput.click();
  });

  settingsUploadBtn.addEventListener("click", () => {
    if (state.status === "running") {
      showToast("Stop or finish the current interview first.", "info");
      return;
    }
    resumeFileInput.click();
  });

  resumeFileInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleResumeUpload(file);
    resumeFileInput.value = "";
  });

  // Global drag-and-drop PDF upload
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragDepth++;
    dropOverlay.classList.remove("hidden");
  });
  window.addEventListener("dragover", (e) => {
    e.preventDefault();
  });
  window.addEventListener("dragleave", (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.add("hidden");
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.add("hidden");
    const file = e.dataTransfer?.files?.[0];
    if (file) handleResumeUpload(file);
  });

  function setResumePillState(mode, title, subtitle) {
    resumeStatusPill.classList.remove("state-empty", "state-loading", "state-loaded");
    resumeStatusPill.classList.add(`state-${mode}`);
    resumePillTitle.textContent = title;
    resumePillSub.textContent = subtitle;

    if (mode === "loading") {
      resumePillBadge.innerHTML = `<div class="spinner-ring"></div>`;
    } else if (mode === "loaded") {
      resumePillBadge.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
          <polyline points="20 6 9 17 4 12" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>`;
    } else {
      resumePillBadge.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M12 16V4M12 4l-4 4M12 4l4 4" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" stroke-linecap="round"/>
        </svg>`;
    }
  }

  async function handleResumeUpload(file) {
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      showToast("Please upload a PDF file (.pdf).", "error");
      return;
    }

    stopInterview(false);
    state.status = "uploading";
    state.thinkingSpeaker = "My Clone";
    setResumePillState(
      "loading",
      "Processing Resume with Qwen 3.5 4B...",
      `Extracting skills, projects & experience from ${file.name}`
    );
    captionText.innerHTML = `Analyzing <span class="hl-green">${escapeHtml(file.name)}</span> with Qwen 3.5 4B...`;
    updateControlsUI();

    try {
      const form = new FormData();
      form.append("resume", file);
      const model = encodeURIComponent(state.model.trim() || "qwen3.5:4b");
      const resp = await fetch(`/api/interviews?model=${model}`, {
        method: "POST",
        body: form,
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.detail || "Upload failed");
      }

      state.sessionId = data.session_id;
      state.filename = data.filename;
      state.profile = data.profile;
      state.stages = data.stages;
      state.totalTurns = data.total_turns;
      state.transcript = [];
      state.timestampsMap = {};
      state.currentStageIndex = -1;
      state.completedStages = new Set();
      state.status = "ready";
      state.thinkingSpeaker = null;

      setResumePillState(
        "loaded",
        "Resume Loaded Successfully",
        "Ready for your AI interview!"
      );

      const firstName = (data.profile?.name || "").split(/\s+/)[0];
      const greeting = firstName && firstName !== "Candidate"
        ? `Welcome, <span class="hl-blue">${escapeHtml(firstName)}</span>! Your AI clone is ready — press <span class="hl-green">Start Interview</span>.`
        : `Resume loaded! Press <span class="hl-blue">Start Interview</span> to begin your AI session.`;
      captionText.innerHTML = greeting;
      captionBox.className = "caption-box";

      renderStepper();
      renderLiveTranscript();
      renderProfileInspector();
      updateControlsUI();
      showToast(`Resume loaded (${file.name})`, "success");
    } catch (err) {
      state.status = state.sessionId ? "ready" : "idle";
      state.thinkingSpeaker = null;
      setResumePillState(
        "empty",
        "Upload Resume (PDF)",
        "Click or drag & drop to prepare your AI clone"
      );
      captionText.textContent = "Could not process that PDF. Please try uploading another resume.";
      updateControlsUI();
      showToast(err.message || "Failed to process resume", "error");
    }
  }

  function renderProfileInspector() {
    if (!state.profile) {
      profileInspector.innerHTML = `<p class="muted-empty">Upload a PDF resume to inspect extracted name, skills, and projects.</p>`;
      return;
    }
    const p = state.profile;
    const skillsHtml = (p.skills || []).length
      ? `<div class="chip-group">${p.skills.map((s) => `<span class="skill-chip">${escapeHtml(s)}</span>`).join("")}</div>`
      : `<span class="muted-empty">Skills will be discussed live from the resume text.</span>`;
    const projectsHtml = (p.projects || []).length
      ? `<div class="chip-group">${p.projects.map((pr) => `<span class="project-chip">${escapeHtml(pr)}</span>`).join("")}</div>`
      : "";

    profileInspector.innerHTML = `
      <div class="profile-name">${escapeHtml(p.name || "Candidate")}</div>
      <div class="profile-headline">${escapeHtml(p.headline || state.filename || "")}</div>
      <p class="profile-summary">${escapeHtml(p.experience_summary || "")}</p>
      <div>
        <div class="setting-hint" style="margin-bottom:6px">Detected Skills</div>
        ${skillsHtml}
      </div>
      ${projectsHtml ? `<div><div class="setting-hint" style="margin-bottom:6px">Detected Projects</div>${projectsHtml}</div>` : ""}
    `;
  }

  // ==================== INTERVIEW LOOP & PREFETCH ENGINE ====================
  primaryActionBtn.addEventListener("click", () => {
    if (state.status === "uploading") return;
    if (!state.sessionId || state.status === "idle") {
      resumeFileInput.click();
      return;
    }
    if (state.status === "ready") {
      startInterview();
    } else if (state.status === "running") {
      pauseInterview();
    } else if (state.status === "paused") {
      resumeInterview();
    } else if (state.status === "completed") {
      restartInterview();
    }
  });

  secondaryActionBtn.addEventListener("click", async () => {
    if (state.status === "running" || state.status === "paused") {
      stopInterview(true);
    } else if (state.status === "completed") {
      await saveCurrentTranscript();
    }
  });

  async function restartInterview() {
    // Re-create a fresh session from the uploaded resume if needed?
    // Even simpler: prompt user to upload or re-use by re-uploading, or if we want instant replay,
    // let's open file picker OR let user replay saved audio? Better: re-upload PDF or click resume pill.
    if (!state.sessionId) {
      resumeFileInput.click();
      return;
    }
    // Check if completed — re-trigger upload if they want a fresh run, or notify them
    resumeFileInput.click();
  }

  async function fetchNextTurnWithAudio(sessionId, signal) {
    const resp = await fetch(`/api/interviews/${sessionId}/next`, {
      method: "POST",
      signal,
    });
    const turn = await resp.json();
    if (!resp.ok) {
      throw new Error(turn.detail || "Failed to generate interview turn");
    }
    const voice = turn.speaker === "Interviewer" ? state.interviewerVoice : state.cloneVoice;
    const audioUrl = `${turn.audio_url}?voice=${encodeURIComponent(voice)}`;
    const audioResp = await fetch(audioUrl, { signal });
    if (!audioResp.ok) {
      throw new Error("Failed to synthesize voice audio");
    }
    const blob = await audioResp.blob();
    const blobUrl = URL.createObjectURL(blob);
    return { turn, blobUrl };
  }

  async function startInterview() {
    if (!state.sessionId) return;
    ensureAudioEngine();

    state.status = "running";
    state.interviewStartMs = Date.now();
    state.runToken += 1;
    const myRun = state.runToken;
    state.abortController = new AbortController();
    const signal = state.abortController.signal;

    liveDot.classList.add("pulsing");
    updateControlsUI();

    try {
      // Kick off Turn 0 (Interviewer)
      state.thinkingSpeaker = "Interviewer";
      state.currentStageIndex = 0;
      renderStepper();
      setCaptionThinking("Interviewer", "Preparing opening question...");

      let nextPromise = fetchNextTurnWithAudio(state.sessionId, signal);

      for (let i = 0; i < state.totalTurns; i++) {
        if (myRun !== state.runToken) return;
        await waitIfPaused(myRun);
        if (myRun !== state.runToken) return;

        const expectedSpeaker = i % 2 === 0 ? "Interviewer" : "My Clone";
        state.activeSpeaker = null;
        state.thinkingSpeaker = expectedSpeaker;
        updateSpeakerBadges();

        const { turn, blobUrl } = await nextPromise;
        if (myRun !== state.runToken) {
          URL.revokeObjectURL(blobUrl);
          return;
        }

        // Prefetch the NEXT turn in the background while current audio plays!
        if (!turn.done) {
          nextPromise = fetchNextTurnWithAudio(state.sessionId, signal);
        } else {
          nextPromise = null;
        }

        await waitIfPaused(myRun);
        if (myRun !== state.runToken) {
          URL.revokeObjectURL(blobUrl);
          return;
        }

        // Update stage progress
        if (turn.stage_index > 0) {
          for (let s = 0; s < turn.stage_index; s++) state.completedStages.add(s);
        }
        state.currentStageIndex = turn.stage_index;
        renderStepper();

        // Record timestamp & append to live transcript
        const ts = formatElapsed(Date.now() - state.interviewStartMs);
        state.timestampsMap[turn.turn_index] = ts;
        const entry = { ...turn, timestamp: ts };
        state.transcript.push(entry);
        renderLiveTranscript(turn.turn_index);

        // Activate speaking orb + opposite listening/thinking orb
        state.activeSpeaker = turn.speaker;
        state.thinkingSpeaker = turn.speaker === "Interviewer" ? "My Clone" : "Interviewer";
        updateSpeakerBadges();

        // Play audio & animate synced word-by-word caption
        await playTurnAudio(turn, blobUrl, myRun);
        URL.revokeObjectURL(blobUrl);

        if (myRun !== state.runToken) return;

        // Mark stage completed after My Clone finishes answering
        if (turn.speaker === "My Clone") {
          state.completedStages.add(turn.stage_index);
          renderStepper();
        }

        // Natural brief thinking beat before next speaker responds
        if (!turn.done) {
          state.activeSpeaker = null;
          state.thinkingSpeaker = turn.speaker === "Interviewer" ? "My Clone" : "Interviewer";
          updateSpeakerBadges();
          await sleep(state.turnBeatMs);
        }
      }

      // Interview Complete!
      if (myRun !== state.runToken) return;
      state.status = "completed";
      state.activeSpeaker = null;
      state.thinkingSpeaker = null;
      for (let s = 0; s < state.stages.length; s++) state.completedStages.add(s);
      state.currentStageIndex = -1;

      liveDot.classList.remove("pulsing");
      updateSpeakerBadges();
      renderStepper();
      renderLiveTranscript(-1);
      captionBox.className = "caption-box speaker-green";
      captionText.innerHTML = `Interview complete! Review or <span class="hl-green">Save Transcript</span> anytime.`;
      updateControlsUI();

      // Auto-save transcript in background so it's ready in Transcript tab
      await saveCurrentTranscript(true);
      showToast("Interview complete & transcript saved!", "success");
    } catch (err) {
      if (err.name === "AbortError" || myRun !== state.runToken) return;
      state.status = "ready";
      state.activeSpeaker = null;
      state.thinkingSpeaker = null;
      liveDot.classList.remove("pulsing");
      updateSpeakerBadges();
      updateControlsUI();
      captionText.textContent = "Connection interrupted. Make sure Ollama is running locally and try again.";
      showToast(err.message || "Error running interview", "error");
    }
  }

  function playTurnAudio(turn, blobUrl, myRun) {
    return new Promise((resolve) => {
      ensureAudioEngine();
      audioEl.src = blobUrl;
      audioEl.playbackRate = state.playbackRate;

      const words = turn.text.split(/\s+/).filter(Boolean);
      const isBlue = turn.speaker === "Interviewer";
      const hlClass = isBlue ? "hl-blue" : "hl-green";
      captionBox.className = `caption-box ${isBlue ? "speaker-blue" : "speaker-green"}`;

      const renderWords = (activeIdx) => {
        captionText.innerHTML = words
          .map((w, idx) => {
            const cls = idx === activeIdx ? `caption-word ${hlClass}` : "caption-word";
            return `<span class="${cls}">${escapeHtml(w)}</span>`;
          })
          .join(" ");
      };
      renderWords(0);

      let rafId = null;
      const syncWords = () => {
        if (myRun !== state.runToken) {
          cancelAnimationFrame(rafId);
          return;
        }
        if (audioEl.duration && isFinite(audioEl.duration) && audioEl.duration > 0) {
          const progress = Math.min(0.999, audioEl.currentTime / audioEl.duration);
          const idx = Math.min(words.length - 1, Math.floor(progress * words.length));
          renderWords(idx);
        }
        if (!audioEl.ended) {
          rafId = requestAnimationFrame(syncWords);
        }
      };

      const cleanup = () => {
        cancelAnimationFrame(rafId);
        audioEl.onended = null;
        audioEl.onerror = null;
        renderWords(words.length - 1);
        resolve();
      };

      audioEl.onended = cleanup;
      audioEl.onerror = cleanup;

      audioEl
        .play()
        .then(() => {
          rafId = requestAnimationFrame(syncWords);
        })
        .catch(() => {
          // Fallback timer if browser blocked autoplay
          setTimeout(cleanup, Math.max(2200, words.length * 260));
        });
    });
  }

  function pauseInterview() {
    if (state.status !== "running") return;
    state.status = "paused";
    if (audioEl && !audioEl.paused) audioEl.pause();
    liveDot.classList.remove("pulsing");
    updateControlsUI();
  }

  function resumeInterview() {
    if (state.status !== "paused") return;
    ensureAudioEngine();
    state.status = "running";
    if (audioEl && audioEl.src && audioEl.paused && !audioEl.ended) {
      audioEl.play().catch(() => {});
    }
    liveDot.classList.add("pulsing");
    if (state.pauseWaiter) {
      const fn = state.pauseWaiter;
      state.pauseWaiter = null;
      fn();
    }
    updateControlsUI();
  }

  function waitIfPaused(myRun) {
    if (state.status !== "paused") return Promise.resolve();
    return new Promise((resolve) => {
      state.pauseWaiter = () => resolve();
      const check = setInterval(() => {
        if (myRun !== state.runToken || state.status !== "paused") {
          clearInterval(check);
          resolve();
        }
      }, 150);
    });
  }

  function stopInterview(showMsg = false) {
    state.runToken += 1;
    if (state.abortController) {
      state.abortController.abort();
      state.abortController = null;
    }
    if (audioEl) {
      audioEl.pause();
      audioEl.removeAttribute("src");
    }
    if (state.pauseWaiter) {
      state.pauseWaiter();
      state.pauseWaiter = null;
    }
    state.activeSpeaker = null;
    state.thinkingSpeaker = null;
    state.status = state.sessionId ? "ready" : "idle";
    liveDot.classList.remove("pulsing");
    updateSpeakerBadges();
    updateControlsUI();
    if (showMsg) showToast("Interview stopped.", "info");
  }

  function setCaptionThinking(speaker, text) {
    const isBlue = speaker === "Interviewer";
    captionBox.className = `caption-box ${isBlue ? "speaker-blue" : "speaker-green"}`;
    captionText.innerHTML = `<span class="${isBlue ? "hl-blue" : "hl-green"}">${escapeHtml(speaker)}:</span> ${escapeHtml(text)}`;
  }

  function updateSpeakerBadges() {
    interviewerBadge.classList.toggle("speaking", state.activeSpeaker === "Interviewer");
    cloneBadge.classList.toggle("speaking", state.activeSpeaker === "My Clone");
    cloneBadge.classList.toggle("thinking", state.thinkingSpeaker === "My Clone");
  }

  function updateControlsUI() {
    const playSvg = `<path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11.02-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14z"/>`;
    const pauseSvg = `<rect x="6" y="4" width="4" height="16" rx="1.2"/><rect x="14" y="4" width="4" height="16" rx="1.2"/>`;
    const uploadSvg = `<path d="M12 16V4M12 4l-4 4M12 4l4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;

    primaryActionBtn.classList.toggle("is-running", state.status === "running");

    if (state.status === "idle") {
      ctaIcon.innerHTML = uploadSvg;
      ctaLabel.textContent = "Upload Resume";
      secondaryActionBtn.classList.add("hidden");
    } else if (state.status === "uploading") {
      ctaIcon.innerHTML = playSvg;
      ctaLabel.textContent = "Processing...";
      secondaryActionBtn.classList.add("hidden");
    } else if (state.status === "ready") {
      ctaIcon.innerHTML = playSvg;
      ctaLabel.textContent = "Start Interview";
      secondaryActionBtn.classList.add("hidden");
    } else if (state.status === "running") {
      ctaIcon.innerHTML = pauseSvg;
      ctaLabel.textContent = "Pause Interview";
      secondaryActionBtn.classList.remove("hidden");
      secondaryLabel.textContent = "Stop";
    } else if (state.status === "paused") {
      ctaIcon.innerHTML = playSvg;
      ctaLabel.textContent = "Resume Interview";
      secondaryActionBtn.classList.remove("hidden");
      secondaryLabel.textContent = "Stop";
    } else if (state.status === "completed") {
      ctaIcon.innerHTML = uploadSvg;
      ctaLabel.textContent = "New Interview";
      secondaryActionBtn.classList.remove("hidden");
      secondaryLabel.textContent = "Save Transcript";
    }
  }

  // ==================== STEPPER ====================
  function renderStepper() {
    document.querySelectorAll(".step").forEach((el) => {
      const idx = Number(el.dataset.step);
      el.classList.toggle("completed", state.completedStages.has(idx));
      el.classList.toggle(
        "active",
        idx === state.currentStageIndex && !state.completedStages.has(idx)
      );
    });
    document.querySelectorAll(".step-line").forEach((line) => {
      const idx = Number(line.dataset.line);
      const isFilled =
        state.completedStages.has(idx) ||
        (state.currentStageIndex > idx);
      line.classList.toggle("filled", isFilled);
    });
  }

  // ==================== TRANSCRIPT RENDERING & SAVING ====================
  liveFilterBtn.addEventListener("click", () => {
    const order = ["all", "Interviewer", "My Clone"];
    const next = order[(order.indexOf(state.filterMode) + 1) % order.length];
    state.filterMode = next;
    liveBadgeText.textContent = next === "all" ? "Live" : next;
    renderLiveTranscript();
  });

  function miniAvatarHtml(speaker) {
    if (speaker === "Interviewer") {
      return `
        <div class="tx-avatar tx-avatar-blue">
          <svg viewBox="0 0 24 24" fill="none">
            <rect x="8.2" y="7.5" width="2.4" height="7.5" rx="1.2" fill="#e8f5ff"/>
            <rect x="13.4" y="7.5" width="2.4" height="7.5" rx="1.2" fill="#e8f5ff"/>
          </svg>
        </div>`;
    }
    return `
      <div class="tx-avatar tx-avatar-green">
        <svg viewBox="0 0 24 24" fill="none">
          <path d="M7.2 13.5 C8.2 10.2, 10.4 10.2, 11.4 13.5" stroke="#eafff5" stroke-width="2.1" stroke-linecap="round"/>
          <path d="M12.6 13.5 C13.6 10.2, 15.8 10.2, 16.8 13.5" stroke="#eafff5" stroke-width="2.1" stroke-linecap="round"/>
        </svg>
      </div>`;
  }

  function renderLiveTranscript(activeTurnIndex = -1) {
    const items = state.transcript.filter((t) =>
      state.filterMode === "all" ? true : t.speaker === state.filterMode
    );

    if (!items.length) {
      liveTranscriptFeed.innerHTML = `
        <div class="transcript-empty">
          <div class="empty-orbs">
            <span class="mini-orb mini-orb-blue"></span>
            <span class="mini-orb mini-orb-green"></span>
          </div>
          <p>Live conversation with timestamps will appear here as the interview runs.</p>
        </div>`;
      return;
    }

    liveTranscriptFeed.innerHTML = items
      .map((t) => {
        const isInterviewer = t.speaker === "Interviewer";
        const activeCls = t.turn_index === activeTurnIndex ? "active-turn" : "";
        return `
          <div class="tx-item ${activeCls} ${isInterviewer ? "speaker-interviewer" : "speaker-clone"}">
            ${miniAvatarHtml(t.speaker)}
            <div class="tx-body">
              <div class="tx-meta">
                <span class="tx-speaker ${isInterviewer ? "interviewer" : "clone"}">${escapeHtml(t.speaker)}</span>
                <span class="tx-time">${escapeHtml(t.timestamp || "00:00:00")}</span>
              </div>
              <div class="tx-text">${escapeHtml(t.text)}</div>
            </div>
          </div>`;
      })
      .join("");

    liveTranscriptFeed.scrollTop = liveTranscriptFeed.scrollHeight;
  }

  async function saveCurrentTranscript(silent = false) {
    if (!state.sessionId || !state.transcript.length) {
      if (!silent) showToast("No transcript to save yet.", "info");
      return;
    }
    try {
      const resp = await fetch(`/api/interviews/${state.sessionId}/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timestamps: state.timestampsMap }),
      });
      if (!resp.ok) throw new Error("Could not save transcript");
      if (!silent) showToast("Transcript saved to transcripts/ folder!", "success");
      loadSavedTranscripts();
    } catch (err) {
      if (!silent) showToast(err.message, "error");
    }
  }

  async function loadSavedTranscripts() {
    try {
      const resp = await fetch("/api/transcripts");
      const data = await resp.json();
      state.savedTranscripts = data.transcripts || [];
      renderSavedList();
    } catch {
      // ignore
    }
  }

  function renderSavedList() {
    if (!state.savedTranscripts.length) {
      savedTranscriptList.innerHTML = `<p class="muted-empty">No saved transcripts yet. Complete an interview to save one automatically.</p>`;
      return;
    }
    savedTranscriptList.innerHTML = state.savedTranscripts
      .map((rec) => {
        const dt = rec.saved_at ? new Date(rec.saved_at).toLocaleString() : rec.id;
        const selected = state.selectedSavedId === rec.id ? "selected" : "";
        return `
          <button class="saved-item ${selected}" data-id="${escapeHtml(rec.id)}" type="button">
            <div class="saved-item-name">${escapeHtml(rec.candidate_name || "Candidate")} &middot; ${escapeHtml(rec.filename || "")}</div>
            <div class="saved-item-meta">${escapeHtml(dt)} &bull; ${(rec.turns || []).length} turns</div>
          </button>`;
      })
      .join("");

    savedTranscriptList.querySelectorAll(".saved-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedSavedId = btn.dataset.id;
        renderSavedList();
        const rec = state.savedTranscripts.find((r) => r.id === state.selectedSavedId);
        if (rec) renderReviewEntries(rec.turns || [], `${rec.candidate_name} (${rec.filename})`);
      });
    });
  }

  function renderReviewView() {
    state.selectedSavedId = null;
    renderReviewEntries(
      state.transcript,
      state.profile?.name ? `Current Session — ${state.profile.name}` : "Current Session"
    );
  }

  function renderReviewEntries(turns, title) {
    reviewTitle.textContent = title;
    reviewMeta.textContent = `${turns.length} turns`;
    if (!turns.length) {
      reviewFeed.innerHTML = `<p class="muted-empty">Run an interview or select a saved transcript on the right to review it here.</p>`;
      return;
    }
    reviewFeed.innerHTML = turns
      .map((t) => {
        const isInterviewer = t.speaker === "Interviewer";
        return `
          <div class="tx-item ${isInterviewer ? "speaker-interviewer" : "speaker-clone"}">
            ${miniAvatarHtml(t.speaker)}
            <div class="tx-body">
              <div class="tx-meta">
                <span class="tx-speaker ${isInterviewer ? "interviewer" : "clone"}">${escapeHtml(t.speaker)} <span style="opacity:.55;font-weight:400">&middot; ${escapeHtml(t.stage_label || "")}</span></span>
                <span class="tx-time">${escapeHtml(t.timestamp || "")}</span>
              </div>
              <div class="tx-text">${escapeHtml(t.text)}</div>
            </div>
          </div>`;
      })
      .join("");
  }

  function getActiveReviewText() {
    const rec = state.selectedSavedId
      ? state.savedTranscripts.find((r) => r.id === state.selectedSavedId)
      : null;
    const turns = rec ? rec.turns || [] : state.transcript;
    return turns
      .map((t) => `${t.timestamp ? `[${t.timestamp}] ` : ""}${t.speaker}: ${t.text}`)
      .join("\n\n");
  }

  saveTranscriptNowBtn.addEventListener("click", () => saveCurrentTranscript(false));
  refreshSavedBtn.addEventListener("click", () => loadSavedTranscripts());

  downloadTxtBtn.addEventListener("click", () => {
    const text = getActiveReviewText();
    if (!text) {
      showToast("No transcript content to download.", "info");
      return;
    }
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `selfinterview_transcript_${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  });

  copyTranscriptBtn.addEventListener("click", async () => {
    const text = getActiveReviewText();
    if (!text) {
      showToast("No transcript content to copy.", "info");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast("Transcript copied to clipboard!", "success");
    } catch {
      showToast("Could not copy to clipboard.", "error");
    }
  });

  // ==================== SETTINGS CONTROLS ====================
  modelInput.addEventListener("change", () => {
    state.model = modelInput.value.trim() || "qwen3.5:4b";
    showToast(`Model set to ${state.model}`, "info");
  });

  interviewerVoiceSelect.addEventListener("change", () => {
    state.interviewerVoice = interviewerVoiceSelect.value;
    showToast(`Interviewer voice set to ${interviewerVoiceSelect.selectedOptions[0].text}`, "info");
  });

  cloneVoiceSelect.addEventListener("change", () => {
    state.cloneVoice = cloneVoiceSelect.value;
    showToast(`My Clone voice set to ${cloneVoiceSelect.selectedOptions[0].text}`, "info");
  });

  speedSlider.addEventListener("input", () => {
    state.playbackRate = Number(speedSlider.value);
    speedValue.textContent = `${state.playbackRate.toFixed(2)}x`;
    if (audioEl) audioEl.playbackRate = state.playbackRate;
  });

  beatSlider.addEventListener("input", () => {
    state.turnBeatMs = Number(beatSlider.value);
    beatValue.textContent = `${(state.turnBeatMs / 1000).toFixed(2)}s`;
  });

  // ==================== 60FPS CINEMATIC ORB & WAVEFORM CANVAS ====================
  const ctx = stageCanvas.getContext("2d");
  const eqCtx = miniEqCanvas.getContext("2d");

  let canvasW = 800;
  let canvasH = 380;

  // Smooth blend factors for butter-smooth state transitions
  const anim = {
    blueSpeak: 0.45, // idle showcase: blue orb softly illuminated
    greenSpeak: 0.0,
    blueThink: 0.0,
    greenThink: 0.85, // idle showcase: emerald orb gently shows its iconic swirling rings + thought bubbles
    blueBlink: 1,
    greenBlink: 1,
    nextBlueBlink: 2.4,
    nextGreenBlink: 3.9,
    particles: Array.from({ length: 28 }, (_, i) => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.9 + Math.random() * 1.8,
      speed: 0.015 + Math.random() * 0.025,
      phase: i * 0.7,
      hue: i % 2 === 0 ? "blue" : "green",
    })),
  };

  function resizeCanvases() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = stageCanvas.parentElement.getBoundingClientRect();
    canvasW = Math.max(320, rect.width);
    canvasH = Math.max(240, rect.height);
    stageCanvas.width = Math.floor(canvasW * dpr);
    stageCanvas.height = Math.floor(canvasH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const eqW = 340;
    const eqH = 26;
    miniEqCanvas.width = Math.floor(eqW * dpr);
    miniEqCanvas.height = Math.floor(eqH * dpr);
    eqCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  window.addEventListener("resize", resizeCanvases);
  resizeCanvases();

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function drawStageFloor(w, h, leftX, rightX, baseY, bluePower, greenPower) {
    ctx.save();

    // Subtle dark circular studio platform deck
    const deckY = baseY + Math.min(w, h) * 0.24;
    const deckRx = w * 0.48;
    const deckRy = h * 0.14;

    const deckGrad = ctx.createRadialGradient(w * 0.5, deckY - 12, 10, w * 0.5, deckY, deckRx);
    deckGrad.addColorStop(0, "rgba(28, 42, 86, 0.32)");
    deckGrad.addColorStop(0.55, "rgba(12, 18, 40, 0.52)");
    deckGrad.addColorStop(1, "rgba(5, 7, 18, 0)");

    ctx.fillStyle = deckGrad;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, deckY, deckRx, deckRy, 0, 0, Math.PI * 2);
    ctx.fill();

    // Crisp illuminated front studio rim arc
    const rimGrad = ctx.createLinearGradient(w * 0.08, deckY, w * 0.92, deckY);
    rimGrad.addColorStop(0, "rgba(59, 158, 255, 0)");
    rimGrad.addColorStop(0.28, `rgba(59, 158, 255, ${0.22 + bluePower * 0.22})`);
    rimGrad.addColorStop(0.5, "rgba(129, 140, 248, 0.22)");
    rimGrad.addColorStop(0.72, `rgba(16, 240, 160, ${0.2 + greenPower * 0.22})`);
    rimGrad.addColorStop(1, "rgba(16, 240, 160, 0)");

    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(w * 0.5, deckY - 4, deckRx * 0.94, deckRy * 0.72, 0, Math.PI * 1.02, Math.PI * 1.98);
    ctx.stroke();

    // Soft colored reflections on stage floor under each orb
    const leftRef = ctx.createRadialGradient(leftX, deckY + 6, 4, leftX, deckY + 6, w * 0.2);
    leftRef.addColorStop(0, `rgba(45, 140, 255, ${0.2 + bluePower * 0.22})`);
    leftRef.addColorStop(1, "rgba(45, 140, 255, 0)");
    ctx.fillStyle = leftRef;
    ctx.beginPath();
    ctx.ellipse(leftX, deckY + 6, w * 0.2, deckRy * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();

    const rightRef = ctx.createRadialGradient(rightX, deckY + 6, 4, rightX, deckY + 6, w * 0.2);
    rightRef.addColorStop(0, `rgba(16, 240, 160, ${0.18 + greenPower * 0.22})`);
    rightRef.addColorStop(1, "rgba(16, 240, 160, 0)");
    ctx.fillStyle = rightRef;
    ctx.beginPath();
    ctx.ellipse(rightX, deckY + 6, w * 0.2, deckRy * 0.55, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawAmbientParticles(w, h, t) {
    ctx.save();
    for (const p of anim.particles) {
      const py = ((p.y - t * p.speed) % 1 + 1) % 1;
      const px = p.x + Math.sin(t * 0.6 + p.phase) * 0.012;
      const alpha = Math.sin(py * Math.PI) * 0.32;
      ctx.fillStyle = p.hue === "blue"
        ? `rgba(110, 190, 255, ${alpha})`
        : `rgba(80, 245, 185, ${alpha})`;
      ctx.beginPath();
      ctx.arc(px * w, py * h, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawOrbFloorRings(cx, cy, r, colorRgb, intensity, t) {
    ctx.save();
    const ringY = cy + r * 1.15;
    for (let i = 0; i < 3; i++) {
      const phase = (t * 0.6 + i * 0.33) % 1;
      const rx = r * (0.9 + i * 0.24 + Math.sin(t * 1.4 + i) * 0.04);
      const ry = rx * 0.14;
      const alpha = (0.36 - i * 0.09) * (0.65 + intensity * 0.6);
      ctx.strokeStyle = `rgba(${colorRgb}, ${alpha})`;
      ctx.lineWidth = i === 0 ? 1.5 : 1.0;
      ctx.shadowColor = `rgba(${colorRgb}, 0.7)`;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.ellipse(cx, ringY + i * 7, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      void phase;
    }
    ctx.restore();
  }

  function drawSideWaveforms(cx, cy, r, colorCore, colorGlow, speakAmount, energy, bins, t) {
    if (speakAmount < 0.02) return;
    ctx.save();
    const barCount = 15;
    const gap = Math.max(6.2, r * 0.115);
    const startOffset = r + 14;
    const maxH = r * (0.72 + energy * 0.45);

    ctx.lineCap = "round";
    ctx.shadowColor = colorGlow;
    ctx.shadowBlur = 14;

    for (let side of [-1, 1]) {
      for (let i = 0; i < barCount; i++) {
        const norm = i / (barCount - 1);
        const envelope = Math.pow(Math.sin((1 - norm * 0.88) * Math.PI * 0.82), 1.15);

        let amp;
        if (bins && energy > 0.03) {
          const binIdx = 2 + Math.floor(norm * 26);
          const raw = (bins[binIdx] || 0) / 255;
          const wave = 0.55 + 0.45 * Math.sin(t * 10 - i * 0.65);
          amp = Math.max(0.08, raw * 0.85 + energy * wave * 0.4);
        } else {
          // Gentle alive showcase waveform when idle/ready
          amp = 0.22 + 0.34 * Math.abs(Math.sin(t * 3.1 - i * 0.52)) * (0.7 + 0.3 * Math.cos(t * 1.9 + i));
        }

        const barH = Math.max(5, maxH * envelope * amp * speakAmount);
        const x = cx + side * (startOffset + i * gap);
        const alpha = (0.35 + 0.65 * (1 - norm * 0.65)) * speakAmount;

        // Outer neon bar
        ctx.strokeStyle = colorGlow.replace("ALPHA", String(alpha));
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(x, cy - barH * 0.5);
        ctx.lineTo(x, cy + barH * 0.5);
        ctx.stroke();

        // Bright white-tinted inner core
        ctx.strokeStyle = colorCore.replace("ALPHA", String(alpha * 0.9));
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(x, cy - barH * 0.38);
        ctx.lineTo(x, cy + barH * 0.38);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function drawSwirlingRings(cx, cy, r, colorRgb, thinkAmount, t, pass) {
    if (thinkAmount < 0.02) return;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";

    const rings = [
      { rx: r * 1.32, ry: r * 0.28, tilt: -0.18, yOff: r * 0.08, speed: 1.1 },
      { rx: r * 1.24, ry: r * 0.25, tilt: 0.14, yOff: r * 0.34, speed: -0.85 },
      { rx: r * 1.12, ry: r * 0.22, tilt: -0.06, yOff: -r * 0.2, speed: 0.7 },
    ];

    for (let i = 0; i < rings.length; i++) {
      const rg = rings[i];
      ctx.save();
      ctx.translate(cx, cy + rg.yOff + Math.sin(t * 1.6 + i) * 3);
      ctx.rotate(rg.tilt + Math.sin(t * 0.7 + i) * 0.06);

      const startAngle = pass === "back" ? Math.PI : 0;
      const endAngle = pass === "back" ? Math.PI * 2 : Math.PI;
      const alpha = (pass === "back" ? 0.22 : 0.52) * thinkAmount;

      ctx.strokeStyle = `rgba(${colorRgb}, ${alpha})`;
      ctx.lineWidth = pass === "back" ? 1.4 : 2.1;
      ctx.shadowColor = `rgba(${colorRgb}, 0.85)`;
      ctx.shadowBlur = 12;

      ctx.beginPath();
      ctx.ellipse(0, 0, rg.rx, rg.ry, 0, startAngle, endAngle);
      ctx.stroke();

      // Orbiting bright energy spark along front half
      if (pass === "front") {
        const a = (t * rg.speed + i * 2.1) % (Math.PI * 2);
        if (Math.sin(a) >= 0) {
          const sx = Math.cos(a) * rg.rx;
          const sy = Math.sin(a) * rg.ry;
          ctx.fillStyle = `rgba(230, 255, 245, ${0.85 * thinkAmount})`;
          ctx.beginPath();
          ctx.arc(sx, sy, 2.3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }
    ctx.restore();
  }

  function drawThinkingBubbles(cx, cy, r, side, colorRgb, thinkAmount, t) {
    if (thinkAmount < 0.04) return;
    ctx.save();
    const bubbles = [
      { bx: side * r * 0.92, by: -r * 0.72, br: r * 0.075, phase: 0 },
      { bx: side * r * 1.15, by: -r * 1.02, br: r * 0.115, phase: 1.5 },
      { bx: side * r * 0.72, by: -r * 1.06, br: r * 0.05, phase: 3.1 },
    ];
    for (const b of bubbles) {
      const floatY = Math.sin(t * 2.0 + b.phase) * 5;
      const pulse = 0.88 + 0.16 * Math.sin(t * 2.4 + b.phase);
      const x = cx + b.bx;
      const y = cy + b.by + floatY;
      const rad = b.br * pulse;

      const grad = ctx.createRadialGradient(x - rad * 0.3, y - rad * 0.3, 0.5, x, y, rad);
      grad.addColorStop(0, `rgba(230, 255, 245, ${0.85 * thinkAmount})`);
      grad.addColorStop(0.55, `rgba(${colorRgb}, ${0.42 * thinkAmount})`);
      grad.addColorStop(1, `rgba(${colorRgb}, ${0.08 * thinkAmount})`);

      ctx.shadowColor = `rgba(${colorRgb}, 0.8)`;
      ctx.shadowBlur = 12;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(${colorRgb}, ${0.75 * thinkAmount})`;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawGlassSphere(cx, cy, r, theme, energy, speakAmount) {
    ctx.save();
    const isBlue = theme === "blue";
    const glowRgb = isBlue ? "56, 156, 255" : "16, 240, 160";
    const rimLight = isBlue ? "#9cd8ff" : "#9cffdb";
    const rimMid = isBlue ? "#2d8cff" : "#10e89b";
    const coreDark = isBlue ? "rgba(7, 16, 46, 0.92)" : "rgba(5, 26, 24, 0.92)";
    const coreMid = isBlue ? "rgba(18, 52, 128, 0.62)" : "rgba(10, 74, 62, 0.62)";

    // Outer ambient bloom
    const bloomRadius = r * (1.78 + energy * 0.25 + speakAmount * 0.14);
    const bloom = ctx.createRadialGradient(cx, cy, r * 0.6, cx, cy, bloomRadius);
    bloom.addColorStop(0, `rgba(${glowRgb}, ${0.36 + energy * 0.28 + speakAmount * 0.14})`);
    bloom.addColorStop(0.5, `rgba(${glowRgb}, ${0.12 + energy * 0.1})`);
    bloom.addColorStop(1, `rgba(${glowRgb}, 0)`);
    ctx.fillStyle = bloom;
    ctx.beginPath();
    ctx.arc(cx, cy, bloomRadius, 0, Math.PI * 2);
    ctx.fill();

    // Main translucent 3D glass sphere fill (Fresnel edge glow)
    const bodyGrad = ctx.createRadialGradient(cx - r * 0.12, cy - r * 0.14, r * 0.12, cx, cy, r);
    bodyGrad.addColorStop(0, coreDark);
    bodyGrad.addColorStop(0.62, coreMid);
    bodyGrad.addColorStop(0.86, `rgba(${glowRgb}, ${0.58 + energy * 0.22})`);
    bodyGrad.addColorStop(0.96, rimMid);
    bodyGrad.addColorStop(1, rimLight);

    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    // Crisp luminous outer glass rim stroke
    ctx.shadowColor = `rgba(${glowRgb}, 0.95)`;
    ctx.shadowBlur = 18 + energy * 16;
    ctx.strokeStyle = rimLight;
    ctx.lineWidth = 2.4 + energy * 1.1;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 1, 0, Math.PI * 2);
    ctx.stroke();

    // Inner secondary subtle glass ring
    ctx.shadowBlur = 0;
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.22 + energy * 0.12})`;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 5, 0, Math.PI * 2);
    ctx.stroke();

    // Top-left curved glass specular highlight
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r - 3, 0, Math.PI * 2);
    ctx.clip();

    const specGrad = ctx.createLinearGradient(cx - r, cy - r, cx, cy);
    specGrad.addColorStop(0, "rgba(255, 255, 255, 0.42)");
    specGrad.addColorStop(0.45, "rgba(255, 255, 255, 0.08)");
    specGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = specGrad;
    ctx.beginPath();
    ctx.ellipse(cx - r * 0.3, cy - r * 0.38, r * 0.62, r * 0.34, -0.58, 0, Math.PI * 2);
    ctx.fill();

    // Bottom rim reflection arc
    const botGrad = ctx.createRadialGradient(cx, cy + r * 0.85, 2, cx, cy + r * 0.78, r * 0.75);
    botGrad.addColorStop(0, `rgba(${glowRgb}, 0.55)`);
    botGrad.addColorStop(1, `rgba(${glowRgb}, 0)`);
    ctx.fillStyle = botGrad;
    ctx.beginPath();
    ctx.arc(cx, cy + r * 0.75, r * 0.72, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }

  function drawInterviewerEyes(cx, cy, r, blinkScale, energy, t) {
    ctx.save();
    const lookX = r * 0.14 + Math.sin(t * 0.9) * 1.5;
    const lookY = -r * 0.02 + Math.cos(t * 1.1) * 1.2;
    const eyeGap = r * 0.27;
    const eyeW = r * 0.135;
    const eyeH = Math.max(3, r * 0.34 * blinkScale * (1 + energy * 0.12));

    ctx.shadowColor = "rgba(130, 210, 255, 0.95)";
    ctx.shadowBlur = 16 + energy * 10;
    ctx.fillStyle = "#f2f9ff";

    for (const dx of [-eyeGap * 0.5, eyeGap * 0.5]) {
      const ex = cx + lookX + dx - eyeW * 0.5;
      const ey = cy + lookY - eyeH * 0.5;
      const rad = eyeW * 0.5;
      ctx.beginPath();
      ctx.roundRect(ex, ey, eyeW, eyeH, rad);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawCloneEyes(cx, cy, r, blinkScale, energy, t) {
    ctx.save();
    const lookX = -r * 0.14 + Math.sin(t * 0.85) * 1.2;
    const lookY = r * 0.04 - energy * 3 + Math.sin(t * 1.3) * 1.0;
    const eyeSpacing = r * 0.34;
    const arcW = r * 0.17;
    const arcH = Math.max(2, r * 0.15 * blinkScale * (1 + energy * 0.15));

    ctx.shadowColor = "rgba(100, 255, 200, 0.95)";
    ctx.shadowBlur = 16 + energy * 10;
    ctx.strokeStyle = "#f0fff8";
    ctx.lineWidth = Math.max(4, r * 0.085);
    ctx.lineCap = "round";

    for (const dx of [-eyeSpacing * 0.5, eyeSpacing * 0.5]) {
      const ex = cx + lookX + dx;
      const ey = cy + lookY;
      ctx.beginPath();
      ctx.moveTo(ex - arcW, ey + arcH * 0.35);
      ctx.quadraticCurveTo(ex, ey - arcH * 1.45, ex + arcW, ey + arcH * 0.35);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawMiniEq(energy, bins, isGreen, t) {
    const w = 340;
    const h = 26;
    eqCtx.clearRect(0, 0, w, h);

    const bars = 45;
    const spacing = w / bars;
    const mid = h / 2;
    const rgb = isGreen ? "16, 240, 160" : "75, 168, 255";

    eqCtx.save();
    eqCtx.lineCap = "round";
    eqCtx.shadowColor = `rgba(${rgb}, 0.8)`;
    eqCtx.shadowBlur = 8;

    for (let i = 0; i < bars; i++) {
      const dist = Math.abs(i - (bars - 1) / 2) / ((bars - 1) / 2);
      const env = Math.pow(1 - dist, 1.35);
      let amp;
      if (bins && energy > 0.03) {
        const idx = 2 + Math.floor(dist * 24);
        amp = Math.max(0.12, ((bins[idx] || 0) / 255) * 0.95);
      } else {
        amp = 0.18 + 0.28 * Math.abs(Math.sin(t * 3.2 - i * 0.45));
      }
      const barH = Math.max(2.5, h * 0.86 * env * amp);
      const x = i * spacing + spacing * 0.5;
      const alpha = 0.22 + 0.78 * env;

      eqCtx.strokeStyle = `rgba(${rgb}, ${alpha})`;
      eqCtx.lineWidth = 2;
      eqCtx.beginPath();
      eqCtx.moveTo(x, mid - barH * 0.5);
      eqCtx.lineTo(x, mid + barH * 0.5);
      eqCtx.stroke();
    }
    eqCtx.restore();
  }

  // ==================== MAIN ANIMATION LOOP ====================
  let lastTs = performance.now();

  function renderFrame(now) {
    const dt = Math.min(0.05, (now - lastTs) / 1000);
    lastTs = now;
    const t = now / 1000;

    const { energy, bins } = sampleAudioMetrics();

    // Target animation states
    let targetBlueSpeak, targetGreenSpeak, targetBlueThink, targetGreenThink;
    if (state.status === "running") {
      targetBlueSpeak = state.activeSpeaker === "Interviewer" ? 1 : 0;
      targetGreenSpeak = state.activeSpeaker === "My Clone" ? 1 : 0;
      targetBlueThink = state.thinkingSpeaker === "Interviewer" ? 1 : 0;
      targetGreenThink = state.thinkingSpeaker === "My Clone" ? 1 : 0;
    } else if (state.status === "uploading") {
      targetBlueSpeak = 0.12;
      targetGreenSpeak = 0.12;
      targetBlueThink = 0.3;
      targetGreenThink = 1.0;
    } else {
      // Idle / Ready / Completed: iconic studio pose matching the reference screenshot!
      targetBlueSpeak = 0.72;
      targetGreenSpeak = 0.0;
      targetBlueThink = 0.0;
      targetGreenThink = 0.92;
    }

    const smooth = 1 - Math.exp(-dt * 6.5);
    anim.blueSpeak = lerp(anim.blueSpeak, targetBlueSpeak, smooth);
    anim.greenSpeak = lerp(anim.greenSpeak, targetGreenSpeak, smooth);
    anim.blueThink = lerp(anim.blueThink, targetBlueThink, smooth);
    anim.greenThink = lerp(anim.greenThink, targetGreenThink, smooth);

    // Natural blinking timers
    anim.nextBlueBlink -= dt;
    if (anim.nextBlueBlink <= 0) {
      anim.nextBlueBlink = 3.0 + Math.random() * 2.8;
    }
    anim.blueBlink = anim.nextBlueBlink < 0.14 ? Math.max(0.12, Math.abs((anim.nextBlueBlink - 0.07) / 0.07)) : 1;

    anim.nextGreenBlink -= dt;
    if (anim.nextGreenBlink <= 0) {
      anim.nextGreenBlink = 3.6 + Math.random() * 3.0;
    }
    anim.greenBlink = anim.nextGreenBlink < 0.14 ? Math.max(0.2, Math.abs((anim.nextGreenBlink - 0.07) / 0.07)) : 1;

    // Clear stage
    ctx.clearRect(0, 0, canvasW, canvasH);

    const orbR = Math.max(52, Math.min(76, Math.min(canvasW * 0.105, canvasH * 0.24)));
    const leftX = canvasW * 0.295;
    const rightX = canvasW * 0.705;
    const baseY = canvasH * 0.54;

    const blueEnergy = state.activeSpeaker === "Interviewer" ? energy : 0;
    const greenEnergy = state.activeSpeaker === "My Clone" ? energy : 0;

    // Subtle audio-driven vibration + smooth levitation
    const blueFloatY = Math.sin(t * 1.45) * 6.5 + Math.sin(t * 28) * blueEnergy * 2.0;
    const greenFloatY = Math.sin(t * 1.45 + 1.8) * 6.5 + Math.sin(t * 26) * greenEnergy * 2.0;
    const blueVibX = Math.cos(t * 32) * blueEnergy * 1.6;
    const greenVibX = Math.cos(t * 30) * greenEnergy * 1.6;

    const blueR = orbR * (1 + blueEnergy * 0.075);
    const greenR = orbR * (1 + greenEnergy * 0.075);

    const lx = leftX + blueVibX;
    const ly = baseY + blueFloatY;
    const rx = rightX + greenVibX;
    const ry = baseY + greenFloatY;

    // 1. Background stage floor & floating ambient particles
    drawStageFloor(canvasW, canvasH, leftX, rightX, baseY, anim.blueSpeak + blueEnergy, anim.greenSpeak + greenEnergy);
    drawAmbientParticles(canvasW, canvasH, t);

    // 2. Left Orb (Interviewer — Electric Blue)
    drawOrbFloorRings(leftX, baseY, orbR, "59, 158, 255", anim.blueSpeak + blueEnergy, t);
    drawSwirlingRings(lx, ly, blueR, "59, 158, 255", anim.blueThink, t, "back");
    drawSideWaveforms(
      lx,
      ly,
      blueR,
      "rgba(215, 242, 255, ALPHA)",
      "rgba(59, 158, 255, ALPHA)",
      anim.blueSpeak,
      blueEnergy,
      state.activeSpeaker === "Interviewer" ? bins : null,
      t
    );
    drawGlassSphere(lx, ly, blueR, "blue", blueEnergy, anim.blueSpeak);
    drawInterviewerEyes(lx, ly, blueR, anim.blueBlink, blueEnergy, t);
    drawSwirlingRings(lx, ly, blueR, "59, 158, 255", anim.blueThink, t, "front");
    drawThinkingBubbles(lx, ly, blueR, -1, "70, 172, 255", anim.blueThink, t);

    // 3. Right Orb (My Clone — Emerald Green)
    drawOrbFloorRings(rightX, baseY, orbR, "16, 240, 160", anim.greenSpeak + greenEnergy + anim.greenThink * 0.35, t);
    drawSwirlingRings(rx, ry, greenR, "16, 240, 160", anim.greenThink, t, "back");
    drawSideWaveforms(
      rx,
      ry,
      greenR,
      "rgba(220, 255, 242, ALPHA)",
      "rgba(16, 240, 160, ALPHA)",
      anim.greenSpeak,
      greenEnergy,
      state.activeSpeaker === "My Clone" ? bins : null,
      t
    );
    drawGlassSphere(rx, ry, greenR, "green", greenEnergy, anim.greenSpeak);
    drawCloneEyes(rx, ry, greenR, anim.greenBlink, greenEnergy, t);
    drawSwirlingRings(rx, ry, greenR, "16, 240, 160", anim.greenThink, t, "front");
    drawThinkingBubbles(rx, ry, greenR, 1, "16, 240, 160", anim.greenThink, t);

    // 4. Center Mini Equalizer under caption box
    const eqIsGreen = state.activeSpeaker === "My Clone";
    drawMiniEq(energy, state.activeSpeaker ? bins : null, eqIsGreen, t);

    requestAnimationFrame(renderFrame);
  }

  // ==================== INIT ====================
  updateControlsUI();
  renderStepper();
  loadSavedTranscripts();
  requestAnimationFrame(renderFrame);
})();
