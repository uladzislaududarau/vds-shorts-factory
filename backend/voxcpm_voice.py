"""VDS Shorts Factory adapter for the local VoxCPM2 voice engine (see backend/voxcpm_engine.py)."""

import io
import time
import wave
from typing import Annotated

import httpx
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import Field

from . import db
from . import voxcpm_engine as engine
from .config import DATA, safe_path
from .media import check_space
from .montage import project_or_404, register_media
from .schemas import StrictModel
from .voice_takes import record_take

router = APIRouter(prefix="/api/montage", tags=["Local VoxCPM2"])
MAX_REFERENCE_BYTES = 3_000_000
MAX_OUTPUT_BYTES = 20 * 1024**2
MAX_TEXT_LENGTH = 1000
MAX_VOICES = 20
MAX_VOICE_NAME = 60
# Up to 1,000 characters, plus loading the model into memory on the first request.
SPEECH_TIMEOUT = 600.0


@router.get("/voice/voxcpm/status")
def voxcpm_status():
    return engine.status()


@router.post("/voice/voxcpm/install")
def voxcpm_install():
    """Queued like other long tasks: progress, pause and retry appear in the queue as well as in the voice panel."""
    return engine.enqueue_install()


@router.post("/voice/voxcpm/start")
def voxcpm_start(restart: bool = False):
    engine.start(restart)
    return engine.status()


@router.post("/voice/voxcpm/studio")
def voxcpm_connect_studio():
    """Connect the Golos Studio the user runs separately (see voxcpm_engine.current_route)."""
    engine.pair_studio()
    return engine.status()


def _validate_reference(source: bytes):
    """Returns the duration in seconds."""
    try:
        with wave.open(io.BytesIO(source), "rb") as audio:
            channels, rate, frames = audio.getnchannels(), audio.getframerate(), audio.getnframes()
            if audio.getsampwidth() != 2 or channels not in (1, 2) or not 8000 <= rate <= 48000:
                raise ValueError
            if not 3 <= frames / rate <= 30:
                raise HTTPException(422, "Запись должна длиться от 3 до 30 секунд.")
            if len(audio.readframes(frames)) != frames * channels * 2:
                raise ValueError
            return frames / rate
    except (wave.Error, EOFError, ValueError) as error:
        raise HTTPException(422, "Загрузите корректный WAV в формате PCM 16 бит.") from error


def _read_reference(upload: UploadFile):
    source = upload.file.read(MAX_REFERENCE_BYTES + 1)
    if len(source) > MAX_REFERENCE_BYTES:
        raise HTTPException(413, "Обрежьте запись до 30 секунд.")
    return source, _validate_reference(source)


# ---------------------------------------------------------------- My voices
# Saved samples of one narrator each, kept outside data/voxcpm so reinstalling the engine never removes them.

def voices_dir():
    path = DATA / "voices"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _voice_name(value: str):
    name = " ".join(value.split())[:MAX_VOICE_NAME]
    if not name:
        raise HTTPException(422, "Введите название голоса.")
    return name


def voice_json(row):
    return {"id": row["id"], "name": row["name"], "duration": row["duration"], "created_at": row["created_at"],
            "used_at": row["used_at"], "url": f"/api/montage/voice/voxcpm/voices/{row['id']}/file"}


def voice_or_404(vid: str):
    row = db.one("SELECT * FROM voxcpm_voices WHERE id=?", (vid,))
    if not row:
        raise HTTPException(404, "Голос не найден. Возможно, его удалили в настройках.")
    return row


@router.get("/voice/voxcpm/voices")
def list_voices():
    return {"voices": [voice_json(r) for r in db.rows(
        "SELECT * FROM voxcpm_voices ORDER BY COALESCE(used_at, created_at) DESC")], "limit": MAX_VOICES}


@router.post("/voice/voxcpm/voices")
def create_voice(
    name: Annotated[str, Form(max_length=200)],
    consent: Annotated[bool, Form()],
    sample: Annotated[UploadFile, File()],
):
    if not consent:
        raise HTTPException(422, "Подтвердите, что это ваш голос или у вас есть согласие его владельца.")
    name = _voice_name(name)
    source, duration = _read_reference(sample)
    if db.one("SELECT COUNT(*) AS n FROM voxcpm_voices")["n"] >= MAX_VOICES:
        raise HTTPException(409, "Сохранено {0} голосов — это максимум. Удалите ненужный голос и сохраните снова.".format(MAX_VOICES))
    vid = db.uid()
    path = voices_dir() / f"{vid}.wav"
    path.write_bytes(source)
    now = time.time()
    try:
        db.execute("INSERT INTO voxcpm_voices(id,name,path,duration,consent_at,created_at,used_at) VALUES(?,?,?,?,?,?,?)",
                   (vid, name, str(path.relative_to(DATA)), round(duration, 3), now, now, None))
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return voice_json(voice_or_404(vid))


class VoiceName(StrictModel):
    name: str = Field(max_length=200)


@router.patch("/voice/voxcpm/voices/{vid}")
def rename_voice(vid: str, body: VoiceName):
    voice_or_404(vid)
    db.execute("UPDATE voxcpm_voices SET name=? WHERE id=?", (_voice_name(body.name), vid))
    return voice_json(voice_or_404(vid))


@router.delete("/voice/voxcpm/voices/{vid}")
def delete_voice(vid: str):
    """Takes already made with this voice stay in their montages."""
    row = voice_or_404(vid)
    db.execute("DELETE FROM voxcpm_voices WHERE id=?", (vid,))
    safe_path(row["path"]).unlink(missing_ok=True)
    return {"deleted": True}


@router.get("/voice/voxcpm/voices/{vid}/file")
def voice_file(vid: str):
    path = safe_path(voice_or_404(vid)["path"])
    if not path.exists():
        raise HTTPException(404, "Файл образца удалён с диска. Удалите этот голос и сохраните образец заново.")
    return FileResponse(path, media_type="audio/wav")


@router.post("/projects/{pid}/voice/voxcpm")
def create_voxcpm_voice(
    pid: str,
    text: Annotated[str, Form(max_length=MAX_TEXT_LENGTH)],
    reference: Annotated[UploadFile | None, File()] = None,
    voice_id: Annotated[str, Form(max_length=64)] = "",
):
    """Speaks with a saved voice (voice_id) or with a sample that was not saved (reference)."""
    project_or_404(pid)
    text = text.strip()
    if not text:
        raise HTTPException(422, "Введите текст для озвучки.")
    if voice_id:
        voice = voice_or_404(voice_id)
        path = safe_path(voice["path"])
        if not path.exists():
            raise HTTPException(404, "Файл образца удалён с диска. Удалите этот голос и сохраните образец заново.")
        source = path.read_bytes()
        _validate_reference(source)
        label = f"VoxCPM2 · {voice['name']}"
    elif reference is not None:
        source, _ = _read_reference(reference)
        voice, label = None, "VoxCPM2"
    else:
        raise HTTPException(422, "Выберите сохранённый голос или запишите образец.")
    # The engine stops itself when idle; start it again instead of asking the user to. The sample and text go only
    # to the engine this returns: Factory's own service or the Golos Studio the user connected.
    route = engine.ensure_running()

    output = DATA / "temp" / f"{db.uid()}-voxcpm.wav"
    try:
        try:
            with engine.client(SPEECH_TIMEOUT, route) as client, client.stream(
                "POST",
                "/api/speech",
                data={"text": text},
                files={"reference": ("reference.wav", source, "audio/wav")},
            ) as response:
                if response.status_code == 429:
                    raise HTTPException(429, "VoxCPM2 занят другой записью. Попробуйте ещё раз.")
                if response.status_code == 503:
                    raise HTTPException(503, "Веса VoxCPM2 не установлены. Установите модель в панели озвучки.")
                if response.status_code in {413, 422}:
                    raise HTTPException(response.status_code, "VoxCPM2 не принял образец. Проверьте длительность и формат.")
                response.raise_for_status()
                if response.headers.get("content-type", "").split(";")[0] != "audio/wav":
                    raise HTTPException(502, "VoxCPM2 вернул ответ без аудио WAV.")
                check_space(MAX_OUTPUT_BYTES, db.settings()["min_free_mb"])
                size = 0
                with output.open("wb") as file:
                    for part in response.iter_bytes():
                        size += len(part)
                        if size > MAX_OUTPUT_BYTES:
                            raise HTTPException(502, "VoxCPM2 вернул слишком большой WAV.")
                        file.write(part)
        except httpx.TimeoutException as error:
            raise HTTPException(504, "Локальный VoxCPM2 не ответил вовремя.") from error
        except httpx.RequestError as error:
            raise HTTPException(503, "VoxCPM2 не установлен или не запущен. Установите модель в панели озвучки.") from error
        except httpx.HTTPStatusError as error:
            raise HTTPException(502, "VoxCPM2 не смог озвучить текст. Повторите попытку. Если ошибка повторится, подробности в data/voxcpm/service.log.") from error

        # A project may have been deleted in another window while the model was running.
        project_or_404(pid)
        try:
            media = register_media(output, f"AI-озвучка · {label.replace('/', '-')}.wav")
        except (ValueError, RuntimeError) as error:
            raise HTTPException(502, "VoxCPM2 вернул некорректный WAV.") from error
        db.execute("UPDATE montage_projects SET last_voice_text=? WHERE id=?", (text, pid))
        if voice:
            db.execute("UPDATE voxcpm_voices SET used_at=? WHERE id=?", (time.time(), voice["id"]))
        take = record_take(pid, media["id"], "voxcpm", label, text)
        return {
            "media": {**media, "title": media["name"]},
            "label": label,
            "cached": False,
            "characters": len(text),
            "words": None,
            "take_id": take["id"],
        }
    finally:
        output.unlink(missing_ok=True)
