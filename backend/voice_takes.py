"""Voiceover takes of a montage: every ElevenLabs or VoxCPM2 result stays listed, so an earlier take can be
listened to, renamed, downloaded or put back on the timeline. Files live in the montage media library."""

import time

from fastapi import APIRouter, HTTPException
from pydantic import Field

from . import db
from .montage import MontagePlan, last_voice_text, media_json, project_or_404, voice_items, voice_media_words
from .schemas import StrictModel

router = APIRouter(prefix='/api/montage', tags=['Voice takes'])
MAX_TAKES = 100
PROVIDERS = ('elevenlabs', 'voxcpm')


def provider_of(label: str):
    return 'voxcpm' if (label or '').startswith('VoxCPM2') else 'elevenlabs'


def record_take(pid: str, media_id: str, provider: str, label: str, text: str):
    """The same file again (ElevenLabs serves identical requests from its cache) moves the take to the top."""
    now = time.time()
    with db.WRITE_LOCK, db.connect() as c:
        updated = c.execute('UPDATE voice_takes SET created_at=?, label=?, text=? WHERE project_id=? AND media_id=?',
                            (now, label, text, pid, media_id)).rowcount
        if not updated:
            c.execute('INSERT INTO voice_takes(id,project_id,media_id,provider,label,name,text,created_at) VALUES(?,?,?,?,?,?,?,?)',
                      (db.uid(), pid, media_id, provider, label, None, text, now))
    return db.one('SELECT * FROM voice_takes WHERE project_id=? AND media_id=?', (pid, media_id))


def _backfill(row):
    """Takes made before the history existed: the voices already on the timeline."""
    plan = MontagePlan.model_validate_json(row['data'])
    for item in voice_items(plan):
        if db.one('SELECT 1 FROM voice_takes WHERE project_id=? AND media_id=?', (row['id'], item.media_id)):
            continue
        media = db.one('SELECT created_at FROM montage_media WHERE id=?', (item.media_id,))
        if media:
            db.execute('INSERT OR IGNORE INTO voice_takes(id,project_id,media_id,provider,label,name,text,created_at) VALUES(?,?,?,?,?,?,?,?)',
                       (db.uid(), row['id'], item.media_id, provider_of(item.label), item.label or '', None,
                        last_voice_text(row, plan) or '', media['created_at']))


def take_json(take, media):
    return {'id': take['id'], 'media_id': take['media_id'], 'provider': take['provider'], 'label': take['label'],
            'name': take['name'] or '', 'text': take['text'], 'created_at': take['created_at'],
            'duration': media['duration'], 'media_url': media_json(media)['media_url']}


def _take_or_404(pid, tid):
    take = db.one('SELECT * FROM voice_takes WHERE id=? AND project_id=?', (tid, pid))
    media = take and db.one('SELECT * FROM montage_media WHERE id=?', (take['media_id'],))
    if not take or not media:
        raise HTTPException(404, 'Дубль не найден')
    return take, media


@router.get('/projects/{pid}/voice/takes')
def list_takes(pid: str):
    row = project_or_404(pid)
    _backfill(row)
    result = []
    for take in db.rows('SELECT * FROM voice_takes WHERE project_id=? ORDER BY created_at DESC LIMIT ?', (pid, MAX_TAKES)):
        media = db.one('SELECT * FROM montage_media WHERE id=?', (take['media_id'],))
        if media:
            result.append(take_json(take, media))
    return {'takes': result}


@router.get('/projects/{pid}/voice/takes/{tid}')
def get_take(pid: str, tid: str):
    """With words: an ElevenLabs take keeps its exact timings when it goes back on the timeline."""
    project_or_404(pid)
    take, media = _take_or_404(pid, tid)
    return {**take_json(take, media), 'words': voice_media_words(take['media_id'])}


class TakeName(StrictModel):
    name: str = Field(max_length=80)


@router.patch('/projects/{pid}/voice/takes/{tid}')
def rename_take(pid: str, tid: str, body: TakeName):
    project_or_404(pid)
    take, media = _take_or_404(pid, tid)
    name = ' '.join(body.name.split()) or None
    db.execute('UPDATE voice_takes SET name=? WHERE id=?', (name, tid))
    return take_json({**take, 'name': name}, media)


@router.delete('/projects/{pid}/voice/takes/{tid}')
def delete_take(pid: str, tid: str):
    """Removes the take from the list only: the file stays in the library and on the timeline if it is used there."""
    project_or_404(pid)
    _take_or_404(pid, tid)
    db.execute('DELETE FROM voice_takes WHERE id=?', (tid,))
    return {'deleted': True}
