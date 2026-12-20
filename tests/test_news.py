from datetime import date

import httpx
import pytest

from backend import news, news_format


def entry(ident='one', **extra):
    return {'id': ident, 'title': {'ru': 'Новое'}, 'text': {'ru': 'Текст', 'en': 'Text'}, **extra}


@pytest.fixture
def feed(monkeypatch):
    """Stands in for announcements.json on GitHub."""
    state = {'status': 200, 'body': {'news': [entry()]}, 'requests': [], 'error': None}
    real_client = httpx.Client

    def handle(request):
        state['requests'].append(request)
        if state['error']:
            raise state['error']
        return httpx.Response(state['status'], json=state['body'])

    monkeypatch.setattr(news.httpx, 'Client', lambda **kw: real_client(transport=httpx.MockTransport(handle), **kw))
    monkeypatch.setattr(news, '_cache', {'at': 0.0, 'items': []})
    monkeypatch.setattr(news, 'app_version', lambda: '2.0.6')
    return state


def test_news_shown_until_closed(client, feed):
    first = client.get('/api/news').json()['items']
    assert [(item['id'], item['read']) for item in first] == [('one', False)]
    assert client.post('/api/news/one/seen').status_code == 200
    # Read news stay in the bell, just without the unread mark.
    assert [(item['id'], item['read']) for item in client.get('/api/news').json()['items']] == [('one', True)]
    # One download serves both reads, and it carries nothing about the user.
    assert len(feed['requests']) == 1
    request = feed['requests'][0]
    assert request.method == 'GET' and not request.url.query and not request.content
    assert request.headers['User-Agent'] == 'VDS-Shorts-Factory' and 'cookie' not in request.headers


def test_turned_off_means_no_request(client, feed):
    assert client.put('/api/settings', json={'values': {'news_enabled': False}}).status_code == 200
    assert client.get('/api/news').json() == {'items': []}
    assert not feed['requests']


@pytest.mark.parametrize('broken', [
    {'status': 404}, {'body': ['not', 'a', 'feed']}, {'body': {'news': 'x'}},
    {'error': httpx.ConnectError('offline')}, {'body': {'news': [entry(text={'ru': 'x' * news_format.MAX_BYTES})]}},
])
def test_unreachable_or_broken_feed_is_silent(client, feed, broken):
    feed.update(broken)
    response = client.get('/api/news')
    assert response.status_code == 200 and response.json() == {'items': []}


def test_bad_entries_are_skipped():
    bad = [entry('a b'), entry('http', link='http://github.com/x'), entry('host', link='https://evil.example/'),
           entry('userinfo', link='https://github.com@evil.example/'), entry('script', link='javascript:alert(1)'),
           entry('style', style='card'), entry('long', title={'ru': 'x' * 121}), entry('os', platforms=['ios']),
           entry('day', until='soon'), 'text']
    good = entry('good', link='https://www.shorts-factory.xyz/ru/')
    assert [item['id'] for item in news_format.parse_feed({'news': [*bad, good, good]})] == ['good']


def test_targeting():
    today = date(2026, 12, 20)

    def shown(version='2.0.6', platform='macos', **extra):
        return news_format.applies(news_format.parse_item(entry(**extra)), version, platform, today)

    assert shown()
    assert shown(until='2026-12-20') and not shown(until='2026-12-19')
    assert shown(platforms=['macos']) and not shown(platforms=['windows'])
    assert shown(min_version='2.0.6') and not shown(min_version='2.1')
    assert shown(max_version='2.0.6') and not shown(max_version='2.0.5')
    assert shown('2.0.10', min_version='2.0.9')
