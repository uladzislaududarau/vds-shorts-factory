import pytest
from fastapi.testclient import TestClient

from backend import main, session, db

def test_first_launch_restart_and_revision(isolated_db,monkeypatch):
    starts=[]
    monkeypatch.setattr(main.farm,'start',lambda:starts.append(1))
    monkeypatch.setattr(main.farm,'stop',lambda:None)
    def launch():
        return TestClient(main.app,headers=session.headers())
    with launch() as c:
        assert not starts
        revision=c.get('/api/legal').json()['revision']
        assert c.get('/api/health').status_code==200
        for path in ['/api/news','/api/settings','/api/sources','/api/jobs']:
            assert c.get(path).status_code==428
        assert c.post('/api/youtube/login').status_code==428
        for bad in [False,1,'true',None]:
            assert c.post('/api/legal',json={'revision':revision,'accepted':bad}).status_code in (409,422)
        assert c.post('/api/legal',json={'revision':'old','accepted':True}).status_code==409
        assert not starts and not c.get('/api/legal').json()['accepted_at']
        request={'revision':revision,'accepted':True}
        saved=c.post('/api/legal',json=request).json()
        assert saved['accepted_at']>0 and c.post('/api/legal',json=request).json()==saved
        assert starts==[1] and c.get('/api/sources').status_code==200
    with launch() as c:
        assert c.get('/api/legal').json()==saved and starts==[1,1]
    monkeypatch.setattr(main,'LEGAL_REVISION','next')
    with launch() as c:
        assert c.get('/api/legal').json()=={'revision':'next','accepted_at':None}
        assert c.post('/api/legal',json=request).status_code==409
        assert starts==[1,1] and c.get('/api/news').status_code==428

@pytest.mark.parametrize('path,extra',[('/api/import/youtube',{}),('/api/import/url',{'download':True}),('/api/import/url',{'download':False})])
def test_youtube_requires_rights_on_each_request(client,path,extra,monkeypatch):
    monkeypatch.setattr(main,'run_youtube',lambda *a,**kw:pytest.fail('Unexpected YouTube request'))
    payload=dict(extra,url='https://youtu.be/abcdef12345',rights_status='owned',license='test',use_account=False)
    for wrong in [{},{'rights_confirmed':False},{'rights_confirmed':1},{'rights_confirmed':'true'}]:
        assert client.post(path,json={**payload,**wrong}).status_code==422
    assert not db.rows("SELECT id FROM jobs WHERE kind='download'")


def test_legal_translations_match_the_russian_documents():
    import json
    import re
    from pathlib import Path
    root = Path(__file__).resolve().parents[1] / 'frontend/src'
    docs = root / 'legal'
    languages = {'ru', *(path.stem for path in (root/'locales').glob('*.json'))}
    assert languages == {p.name for p in docs.iterdir() if p.is_dir()}
    component = (root/'components/legal.tsx').read_text(encoding='utf-8')
    keys = set(re.findall(r'tr\("([^"]+)"', component))
    keys.update(re.findall(r"setError\('([^']+)'", component))
    for language in sorted(languages - {'ru'}):
        dictionary = json.loads((root/'locales'/f'{language}.json').read_text(encoding='utf-8'))
        for key in keys:
            value = dictionary[key]
            assert value.strip() and not re.search('[А-Яа-яЁё]', value), (language, key)
            assert sorted(re.findall(r'\{\d+\}', value)) == sorted(re.findall(r'\{\d+\}', key)), (language,key)
        for name in ('terms', 'privacy', 'limits'):
            original = (docs/'ru'/f'{name}.md').read_text(encoding='utf-8')
            translated = (docs/language/f'{name}.md').read_text(encoding='utf-8')
            def structure(text):
                return [line.split()[0] if line.startswith('#') else 'p' for line in text.splitlines() if line.strip()]
            assert structure(original) == structure(translated), (language, name)
            assert re.findall(r'\]\(([^)]+)\)', original) == re.findall(r'\]\(([^)]+)\)', translated)
            assert not re.search('[А-Яа-яЁё]', translated), (language, name)
