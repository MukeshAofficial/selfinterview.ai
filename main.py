import sounddevice as sd

from interview import (
    SAMPLE_RATE,
    InterviewSession,
    extract_resume_from_file,
    extract_resume_profile,
    synthesize_audio_chunks,
)


def main():
    resume_text = extract_resume_from_file("Resume.pdf")
    profile = extract_resume_profile(resume_text)
    session = InterviewSession(resume_text=resume_text, profile=profile)

    while not session.done:
        turn = session.next_turn()
        print(f"\n[{turn.stage_label}] {turn.speaker}: {turn.text}")
        for audio in synthesize_audio_chunks(turn.speaker, turn.text):
            sd.play(audio, SAMPLE_RATE)
            sd.wait()

    with open("transcript.txt", "w", encoding="utf-8") as f:
        f.write(session.format_transcript())


if __name__ == "__main__":
    main()
