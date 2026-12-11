# SourcePilot

SourcePilot is a professional, AI-powered research, knowledge intelligence, and learning platform. It enables users to ingest documents from multiple formats, retrieve information using retrieval-augmented generation (RAG), conduct research grounded in source evidence, and generate learning artifacts such as flashcards, quizzes, reports, and presentations.

## Features

- **Multi-Format Ingestion**: Upload PDFs, DOCX, TXT, Markdown, images, audio, video, and more.
- **Source-Grounded AI Chat**: Ask questions with answers grounded in your uploaded sources.
- **Citation Verification**: Every answer includes verifiable citations with passage-level evidence.
- **Research Workflows**: Fast web research and deep cross-source analysis.
- **Studio Learning Artifacts**: Generate flashcards, quizzes, reports, mind maps, and presentations.
- **Secure Collaboration**: Share notebooks with fine-grained permissions.
- **Enterprise Admin**: Organization management, quotas, feature flags, and audit logs.

## Project Status

This is an early-stage implementation. See [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md) for current progress, [FEATURE_MATRIX.md](FEATURE_MATRIX.md) for detailed feature status, and [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) for constraints.

## Quick Start

### Prerequisites

- Node.js (see `.nvmrc`)
- Docker and Docker Compose
- PostgreSQL (included in Docker Compose)

### Local Development

```bash
# Install dependencies
npm ci

# Set up environment
cp .env.example .env.local

# Start PostgreSQL and Redis
docker-compose up -d

# Run migrations
npm run db:migrate

# Start backend (development)
npm run dev:backend

# Start frontend (development)
npm run dev:frontend
```

The application will be available at `http://localhost:3000`.

### AI Provider Configuration

SourcePilot features a universal multi-provider AI architecture. You can configure your preferred AI provider (OmniRoute, Ollama, Anthropic Claude, OpenAI, NVIDIA NIM, Google Gemini, or generic OpenAI-compatible endpoints) in `.env.local`:

- **Ollama (Local LLM)**:
  ```env
  AI_PROVIDER=ollama
  AI_MODEL=llama3.1
  AI_EMBEDDING_MODEL=nomic-embed-text
  OLLAMA_BASE_URL=http://localhost:11434/v1
  OLLAMA_API_KEY=ollama
  ```
- **OmniRoute / Cloud Providers**: Set `AI_PROVIDER=omniroute` (or `anthropic`, `openai`, `nvidia`, `gemini`) along with the corresponding API key.

### Running Tests

```bash
npm run test:local
npm run test:focused
```

`test:local` runs the tests that use local fixtures and mocks. `npm test` also runs the backend integration and performance suites. Run those against a migrated test PostgreSQL database with `DATABASE_URL` and an AI provider configured in the test process environment.

### Production Build

```bash
npm run build
npm run start
```

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for system design, [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) for data models, and [API_DOCUMENTATION.md](API_DOCUMENTATION.md) for API endpoints.

## Security

See [SECURITY.md](SECURITY.md) for security practices, [THREAT_MODEL.md](THREAT_MODEL.md) for threat analysis, and [DATA_RETENTION_POLICY.md](DATA_RETENTION_POLICY.md) for data handling policies.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines.

## Studio media

Studio uses the configured chat provider to plan content from ready notebook sources. Redis runs a dedicated media worker alongside the source workers. `STUDIO_WORKER_CONCURRENCY` defaults to 1 and can be increased to 2. Files and editable drafts are associated with their notebooks in PostgreSQL. Keep `STUDIO_MEDIA_DIR` (default `generated/studio`) on persistent storage and share that directory between the worker and API if they run separately.

- Slide Deck exports editable PPTX and PDF. It supports 1–30 slides, and introduction and conclusion slides count toward the selected total. Set `STUDIO_PDF_FONT` to a TrueType font with the target script for PDF exports beyond the default Latin font.
- Media rendering requires FFmpeg with MP3 encoding and ffprobe. Video also needs `libx264` and AAC. The backend uses the bundled FFmpeg executable where available. Set `STUDIO_FFMPEG` and `STUDIO_FFPROBE` for custom installations.
- Video Overview plans its scenes and timing from notebook evidence. The Studio gallery offers previews rendered by all 13 visual styles. Play a sample or pick a style manually. **Auto Select (Arivu)** chooses a style from the sources and displays its reason on the storyboard. Set an exact scene count for shoots with fixed pacing or leave the count on automatic.
- Stickman Animation and 2D Character Storytelling use articulated rigs with a stable cast, scene-level blocking, timed actions and expressions. The storyboard lists character actions and their narration cues. Character style is configurable for both renderers.
- Choose one of three aspect ratios and 720p or 1080p. Keep storyboard review on to preview actual rendered frames, edit or reorder scenes, and then select **Approve and render MP4**. Turn review off to plan and render in one job.
- Every video stores its generation seed. **Generate new variation** starts a fresh storyboard with a new seed. Reusing the displayed seed with the same notebook and configuration reopens the matching storyboard. Re-rendering the saved storyboard preserves its visual direction.
- Studio draws assets locally from storyboard instructions, including concept-specific illustrations, timelines, schematic maps, and charts grounded in the supplied evidence. Upload a PNG, JPEG, or WebP to use an image in a scene. Speech cues drive object reveals and optional captions. Narration can be disabled. The worker reuses cached scene clips and speech when the inputs match.
- Video voiceover has a separate writing and review stage. It uses the notebook evidence, lesson objectives, audience level, and scene timing. The visual director receives the approved speech as timing context. Studio checks edited or older scripts before recording and rewrites sections that fail the content checks. Re-render an older export to apply these checks to its voiceover.
- A rendering job reports completion after verifying the exported files. Cancelling or retrying a job preserves any previous completed export. Media files are private to the notebook owner and use short-lived playback links.

The preview clips ship with the frontend. Rebuild them from the current renderer with `node --import tsx packages/backend/scripts/generate-studio-previews.ts` from the repository root.

### Video style references

- Reviewed the alternating layout and emphasized type in [AI codes a brand-new video](https://www.youtube.com/watch?v=K9wpUT1kYXY).
- Reviewed the progression from handwritten shapes to animated geometry in [Claude Opus 5.5 Turns Sketches Into Animations](https://www.youtube.com/watch?v=CTCQa1hUqCU).
- Reviewed the character scale, setting changes, and composited depth in [How to Make Viral 3D Stickman Videos](https://www.youtube.com/watch?v=00mLuVZ5w4s).
- Reviewed the high-contrast character examples and the visual workflow breakdown in [How to Create Stickman Animation with AI](https://www.youtube.com/watch?v=QQVmuuSqv18).

### Video narration with Kokoro ONNX

Video Overview defaults to a single Kokoro narrator. Use **Include narration** in the video configuration to opt out for an individual export. Audio Overview still uses the speech provider configured in Settings. Install Python 3.12, plus FFmpeg with H.264, AAC, and the `loudnorm` filter.

From the repository root, install the tested `kokoro-onnx` release and download the official weights:

```sh
mkdir -p kokoro-models
python3.12 -m venv kokoro-models/.venv
kokoro-models/.venv/bin/python -m pip install 'kokoro-onnx==0.6.1'
kokoro_release=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1
curl -fL "$kokoro_release/kokoro-v1.0.onnx" -o kokoro-models/kokoro-v1.0.onnx
curl -fL "$kokoro_release/voices-v1.0.bin" -o kokoro-models/voices-v1.0.bin
```

Add these values to the root `.env.local` with the actual absolute paths on the backend host, then restart the backend.

```dotenv
STUDIO_KOKORO_PYTHON=/absolute/path/to/kokoro-models/.venv/bin/python
STUDIO_KOKORO_MODEL_PATH=/absolute/path/to/kokoro-models/kokoro-v1.0.onnx
STUDIO_KOKORO_VOICES_PATH=/absolute/path/to/kokoro-models/voices-v1.0.bin
STUDIO_KOKORO_VOICE=af_sarah
STUDIO_KOKORO_LANG=en-us
STUDIO_KOKORO_SPEED=1.0
```

Match the Kokoro voice and phonemizer language to the video script. Speed accepts 0.5–2.0. The planned length is a target. Actual scene lengths follow the generated audio, with a one-second minimum and frame-aligned padding. Sentence timing comes from PCM sample counts. Long sentences use estimated caption timing at punctuation boundaries. An unusually long clause may use smaller text to fit two lines.

The [official Kokoro ONNX README](https://github.com/thewh1teagle/kokoro-onnx#readme) links model and voice downloads. The Python package is MIT, the model is Apache 2.0, and the default phonemizer uses GPL-licensed eSpeak NG. Review the eSpeak NG license before commercial distribution.

Run the focused tests with the same environment loaded. The model-backed render is skipped when model configuration is absent.

```sh
node --env-file=.env.local node_modules/vitest/vitest.mjs run --root packages/backend src/services/studioKokoro.test.ts
```

### Local speech with Piper

Install [Piper](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/API_HTTP.md) and start its HTTP server. These two English voices support single narration and two-person dialogue. The Piper server keeps loaded models available for subsequent speech requests.

```sh
tts_dir="$HOME/.local/share/sourcepilot/tts"
mkdir -p "$tts_dir/voices"
python3 -m venv "$tts_dir/venv"
"$tts_dir/venv/bin/python" -m pip install 'piper-tts[http]==1.9.0'
(cd "$tts_dir/voices" && "$tts_dir/venv/bin/python" -m piper.download_voices en_US-lessac-medium en_US-ryan-medium)
"$tts_dir/venv/bin/python" -m piper.http_server --host 127.0.0.1 --port 5098 \
  --model en_US-lessac-medium --data-dir "$tts_dir/voices"
```

Add the following to the repository-root `.env.local` and restart the backend. The backend loads the first existing file in this order: root `.env.local`, root `.env`, backend `.env.local`, backend `.env`. Deployment environment variables take precedence. Run the Piper command in a separate terminal or service.

```dotenv
STUDIO_TTS_PROVIDER=piper
STUDIO_PIPER_BASE_URL=http://127.0.0.1:5098
```

```sh
curl -fsS http://127.0.0.1:5098/health
curl -fsS http://127.0.0.1:5098/synthesize -H 'Content-Type: application/json' \
  -d '{"text":"SourcePilot speech test.","voice":"en_US-ryan-medium"}' -o speech-test.wav
ffprobe -v error -show_format speech-test.wav
```

Open **Settings → Text-to-speech** to select a server-configured provider and default voice for this browser, view the connection details, and test speech output. Provider endpoints, models, and keys are administered on the backend. Arivu continues to use the existing chat configuration.

Piper and Kokoro voices are language-specific. Set `STUDIO_PIPER_VOICES` to comma-separated installed `voice@Language` entries when using other Piper models. OpenAI-compatible providers use `STUDIO_TTS_BASE_URL` ending in `/v1`, `STUDIO_TTS_MODEL`, and optionally `STUDIO_TTS_API_KEY` and `STUDIO_TTS_VOICES`. Set `STUDIO_TTS_PROVIDER=kokoro` for a [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI) speech endpoint. Use `openai-tts` or `elevenlabs` with their existing server API keys, or `espeak` with `STUDIO_ESPEAK` set to the eSpeak NG executable for a lightweight local fallback.

Audio Overview targets the selected duration. Actual timing varies with the source and narration. Providers with fewer than two voices in the selected language offer only single narration. The background music option uses a quiet generated instrumental bed.

## License

Proprietary. All rights reserved.
