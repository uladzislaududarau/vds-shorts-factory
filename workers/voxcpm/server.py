"""Local VoxCPM2 speech service for VDS Shorts Factory (API part of Golos Studio).

Runs in the engine's own Python environment, started and stopped by Factory (backend/voxcpm_engine.py).
Listens on 127.0.0.1 only. Factory's API is the only intended client; the browser never calls it directly.

Environment: GOLOS_PORT (8787), GOLOS_MODEL_DIR, GOLOS_PRELOAD=1 loads the model at startup,
GOLOS_PARENT_PID exits when that process is gone, GOLOS_IDLE_EXIT=<seconds> exits after that long
without speech requests so the model does not hold memory forever.
"""
import io
import logging
import os
import signal
import tempfile
import threading
import time
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, Response
from starlette.middleware.trustedhost import TrustedHostMiddleware

from model_config import MODEL_DIR, model_available

MAX_AUDIO_BYTES = 3_000_000
MAX_BODY_BYTES = MAX_AUDIO_BYTES + 32_768
SPEECH = threading.Lock()
LOADING = threading.Lock()
LOG = logging.getLogger("uvicorn.error")
STATE = {"model": None, "loading": False, "error": None, "active": time.monotonic()}
# MLX streams belong to the thread that created them: loading the model and every synthesis must run
# on the same thread, or evaluating the audio fails with "There is no Stream(cpu, 1) in current thread".
MLX = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mlx")

app = FastAPI(title="VoxCPM2 for VDS Shorts Factory", docs_url=None, redoc_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])


def validate_wave(data):
    try:
        with wave.open(io.BytesIO(data), "rb") as wav:
            channels, width, rate, frames = wav.getnchannels(), wav.getsampwidth(), wav.getframerate(), wav.getnframes()
            if channels not in (1, 2) or width != 2 or not 8000 <= rate <= 48000:
                raise ValueError
            if len(wav.readframes(frames)) != frames * channels * width:
                raise ValueError
    except (ValueError, wave.Error, EOFError) as error:
        raise HTTPException(422, "Загрузите корректный WAV в формате PCM 16 бит.") from error
    if not 3 <= frames / rate <= 30:
        raise HTTPException(422, "Запись должна длиться от 3 до 30 секунд.")


def model():
    """Load once; a concurrent caller waits for the load already in progress."""
    if STATE["model"] is not None:
        return STATE["model"]
    with LOADING:
        if STATE["model"] is None:
            from mlx_audio.tts import load_model

            STATE.update(loading=True, error=None)
            started = time.monotonic()
            try:
                STATE["model"] = load_model(str(MODEL_DIR))
            except Exception as error:
                STATE["error"] = f"{type(error).__name__}: {error}"[:500]
                raise
            finally:
                STATE["loading"] = False
            LOG.info("VoxCPM2 loaded in %.1f seconds", time.monotonic() - started)
    return STATE["model"]


def synthesize(input_text, reference):
    import numpy as np
    import soundfile as sf

    engine = model()
    with tempfile.TemporaryDirectory(prefix="golos-reference-") as directory:
        path = Path(directory) / "reference.wav"
        path.write_bytes(reference)
        audio = list(engine.generate(text=input_text, ref_audio=str(path), inference_timesteps=10, cfg_value=2.0))
    if not audio:
        raise RuntimeError("The engine returned no audio")
    samples = np.concatenate([np.asarray(part.audio).reshape(-1) for part in audio])
    if not samples.size or not np.isfinite(samples).all():
        raise RuntimeError("The engine returned invalid audio")
    output = io.BytesIO()
    sf.write(output, samples, audio[0].sample_rate, format="WAV", subtype="PCM_16")
    return output.getvalue()


@app.middleware("http")
async def local_requests(request: Request, call_next):
    if request.method == "POST":
        # Browsers send Origin; Factory's server-side client does not. No web page may post here.
        if request.headers.get("origin") is not None:
            return JSONResponse({"detail": "Запросы принимаются только от VDS Shorts Factory."}, status_code=403)
        try:
            size = int(request.headers["content-length"])
        except (KeyError, ValueError):
            return JSONResponse({"detail": "Укажите размер запроса."}, status_code=411)
        if size < 0 or size > MAX_BODY_BYTES:
            return JSONResponse({"detail": "Образец слишком большой. Обрежьте запись."}, status_code=413)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/api/status")
def status():
    return {"available": model_available(MODEL_DIR), "loaded": STATE["model"] is not None,
            "loading": STATE["loading"], "error": STATE["error"], "engine": "VoxCPM2"}


@app.post("/api/speech", response_class=Response, responses={200: {"content": {"audio/wav": {}}}})
def speech(text: Annotated[str, Form()], reference: Annotated[UploadFile, File()]):
    input_text = text.strip()
    if not input_text or len(input_text) > 1000:
        raise HTTPException(422, "Введите текст длиной от 1 до 1000 символов.")
    data = reference.file.read(MAX_AUDIO_BYTES + 1)
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(413, "Образец слишком большой. Обрежьте запись.")
    validate_wave(data)
    if not model_available(MODEL_DIR):
        raise HTTPException(503, "Модель ещё не установлена.")
    if not SPEECH.acquire(blocking=False):
        raise HTTPException(429, "Движок занят другой записью. Попробуйте через несколько секунд.")
    STATE["active"] = time.monotonic()
    started = time.monotonic()
    try:
        result = MLX.submit(synthesize, input_text, data).result()
    except Exception as error:
        LOG.exception("VoxCPM2 inference failed")
        raise HTTPException(500, "Движок не смог озвучить текст.") from error
    finally:
        STATE["active"] = time.monotonic()
        SPEECH.release()
    LOG.info("WAV generated in %.2f seconds (%d bytes)", time.monotonic() - started, len(result))
    return Response(content=result, media_type="audio/wav",
                    headers={"Content-Disposition": 'inline; filename="voxcpm2.wav"'})


def watch(parent, idle):
    """Exit with the app (even after a crash of its server) and release the model when unused."""
    while True:
        time.sleep(2)
        orphaned = parent and os.getppid() != parent
        unused = idle and not SPEECH.locked() and not STATE["loading"] and time.monotonic() - STATE["active"] > idle
        if orphaned or unused:
            LOG.info("Stopping VoxCPM2: %s", "Factory has exited" if orphaned else "idle")
            os.kill(os.getpid(), signal.SIGTERM)
            return


def preload():
    try:
        model()
    except Exception:
        LOG.exception("VoxCPM2 could not be loaded")


if __name__ == "__main__":
    import uvicorn

    parent = int(os.environ.get("GOLOS_PARENT_PID") or 0)
    idle = float(os.environ.get("GOLOS_IDLE_EXIT") or 0)
    if parent or idle:
        threading.Thread(target=watch, args=(parent, idle), daemon=True).start()
    if os.environ.get("GOLOS_PRELOAD") == "1" and model_available(MODEL_DIR):
        STATE["loading"] = True  # visible before the first status request
        MLX.submit(preload)
    if os.environ.get("GOLOS_SOCKET"):   # started by Factory: a socket in a folder only this user can open
        uvicorn.run(app, uds=os.environ["GOLOS_SOCKET"], access_log=False)
    else:
        uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("GOLOS_PORT", "8787")), access_log=False)
