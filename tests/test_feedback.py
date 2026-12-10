import json
import time
from pathlib import Path

import httpx
import pytest

from backend import feedback, voxcpm_engine


@pytest.fixture
def worker(monkeypatch):
    """Stands in for the website's /api/feedback Worker."""
    state = {'status': 200, 'body': {'ok': True, 'reference': 'A1B2C3D4'}, 'requests': [], 'error': None}
    real_client = httpx.Client

    def handle(request):
        if state['error']:
            raise state['error']
        state['requests'].append(request)
        return httpx.Response(state['status'], json=state['body'])

    monkeypatch.setattr(feedback.httpx, 'Client', lambda **kw: real_client(transport=httpx.MockTransport(handle), **kw))
    monkeypatch.setattr(voxcpm_engine, 'status', lambda: {'supported': True, 'running': False, 'installed': True})
    return state


def test_feedback_relays_message_to_worker(client, worker):
    response = client.post('/api/feedback', json={
        'kind': 'bug', 'subject': 'Экспорт', 'message': '  Экспорт падает на 90%  ', 'steps': '1. Открыть\n2. Экспорт',
        'contact': '@tester', 'diagnostics': False, 'language': 'ru'})
    assert response.status_code == 200
    assert response.json() == {'ok': True, 'reference': 'A1B2C3D4'}
    request = worker['requests'][0]
    assert str(request.url) == feedback.FEEDBACK_URL
    assert 'origin' not in request.headers
    sent = json.loads(request.content)
    assert sent['kind'] == 'bug' and sent['message'] == 'Экспорт падает на 90%'
    assert sent['steps'] == '1. Открыть\n2. Экспорт' and sent['contact'] == '@tester'
    assert sent['diagnostics'] == ''
    assert sent['app']['language'] == 'ru' and sent['app']['version']


def test_feedback_attaches_private_diagnostics_only_when_asked(client, worker, isolated_db):
    home = str(Path.home())
    now = time.time()
    isolated_db.execute(
        "INSERT INTO jobs(id,kind,status,stage,payload,error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
        ('j1', 'render', 'Failed', 'Rendering', '{}', f'FFmpeg failed on {home}/Movies/secret clip.mp4 sk-proj-ABCDEFGHIJKLMNOP', now - 120, now - 120))
    preview = client.get('/api/feedback/diagnostics').json()['text']
    assert 'VDS Shorts Factory' in preview and 'VoxCPM2: installed' in preview
    assert '~/Movies/secret clip.mp4' in preview and home + '/' not in preview
    assert 'sk-proj-' not in preview and 'render (Rendering, 2 min ago)' in preview

    client.post('/api/feedback', json={'kind': 'support', 'message': 'Где лежат готовые ролики?', 'diagnostics': True})
    assert json.loads(worker['requests'][0].content)['diagnostics'] == preview


@pytest.mark.parametrize('status,expected,text', [
    (429, 429, 'Подождите минуту'),
    (503, 503, 'ещё не настроен'),
    (422, 422, 'Проверьте поля'),
    (502, 502, 'не смог доставить'),
    (500, 502, 'не смог доставить'),
])
def test_feedback_explains_worker_errors(client, worker, status, expected, text):
    worker['status'], worker['body'] = status, {'error': 'x'}
    response = client.post('/api/feedback', json={'kind': 'idea', 'message': 'Добавить тёмную тему'})
    assert response.status_code == expected
    assert text in response.json()['detail']


def test_feedback_reports_offline(client, worker):
    worker['error'] = httpx.ConnectError('offline')
    response = client.post('/api/feedback', json={'kind': 'idea', 'message': 'Добавить тёмную тему'})
    assert response.status_code == 502
    assert 'подключение к интернету' in response.json()['detail']


def test_feedback_validates_before_sending(client, worker):
    assert client.post('/api/feedback', json={'kind': 'spam', 'message': 'Привет всем'}).status_code == 422
    assert client.post('/api/feedback', json={'kind': 'idea', 'message': '     ok    '}).status_code == 422
    assert client.post('/api/feedback', json={'kind': 'idea', 'message': 'x' * 4001}).status_code == 422
    assert worker['requests'] == []


def test_feedback_post_requires_app_header(isolated_db, worker, monkeypatch):
    from fastapi.testclient import TestClient
    from backend.main import app, farm
    monkeypatch.setattr(farm, 'start', lambda: None)
    monkeypatch.setattr(farm, 'stop', lambda: None)
    with TestClient(app) as bare:
        assert bare.post('/api/feedback', json={'kind': 'idea', 'message': 'Добавить тёмную тему'}).status_code == 403
    assert worker['requests'] == []
