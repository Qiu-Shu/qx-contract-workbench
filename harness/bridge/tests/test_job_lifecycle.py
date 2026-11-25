import asyncio
from pathlib import Path
import sys
from uuid import uuid4

import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from media.service import MediaService
from media.jobs import KnownFailure


def queued(service):
    return service.jobs.submit(dict(kind='source_refresh', request_id=str(uuid4()),
                                    source_ids=['fixture'], query='fixture'))


def check_sent_cancel_timeout_remains_unknown(tmp_path):
    service = MediaService(tmp_path)
    job = queued(service)
    def execute(claim):
        service.jobs.mark_sent(claim)
        service.jobs.cancel(claim['id'])
        raise TimeoutError()
    service.execute = execute
    asyncio.run(service.run_next())
    assert service.jobs.get(job['id'])['state'] == 'outcome_unknown'


def check_recover_matches_live_transition(tmp_path, sent, cancelled, expected):
    service = MediaService(tmp_path)
    jobs = service.jobs
    states = []
    for recover in (True, False):
        queued(service)
        claim = jobs.claim(str(uuid4()))
        if sent:
            jobs.mark_sent(claim)
        if cancelled:
            jobs.cancel(claim['id'])
        if recover:
            jobs.recover(claim['worker_run_id'])
        else:
            jobs.finish(claim, interrupted=True)
        states.append(jobs.get(claim['id'])['state'])
        if states[-1] == 'queued':
            jobs.cancel(claim['id'])
    assert states == [expected, expected]


def check_public_job_error(tmp_path, failure, expected):
    service = MediaService(tmp_path)
    job = queued(service)
    def execute(claim):
        raise failure
    service.execute = execute
    asyncio.run(service.run_next())
    message = service.jobs.get(job['id'])['error']
    if expected:
        assert expected in message and '密钥' in message
    assert not any(value in message for value in ['sk-fixture', 'signature=', 'PRIVATE-INPUT'])

class JobLifecycle(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.workspace = Path(tmp.name)

    def test_sent_cancel_timeout_remains_unknown(self):
        check_sent_cancel_timeout_remains_unknown(self.workspace)

    def test_recover_matches_live_transition(self):
        for sent, cancelled, expected in [
            (True, True, 'outcome_unknown'), (True, False, 'outcome_unknown'),
            (False, True, 'cancelled'), (False, False, 'queued')]:
            with self.subTest(sent=sent, cancelled=cancelled):
                check_recover_matches_live_transition(self.workspace, sent, cancelled, expected)

    def test_recovered_refresh_keeps_partial_results_for_repeated_source_ids(self):
        service = MediaService(self.workspace)
        request = dict(kind='source_refresh', request_id=str(uuid4()),
                       source_ids=['national', 'jilin', 'national'], query='fixture')
        job = service.dispatch('submit', request)
        service.jobs.claim('interrupted-worker')

        reopened = MediaService(self.workspace)
        reopened.jobs.recover('interrupted-worker')
        self.assertEqual(reopened.dispatch('submit', request)['id'], job['id'])
        fetched = []

        def fixture_fetch(config):
            fetched.append(config['id'])
            if config['id'] == 'jilin':
                raise TimeoutError()
            return {'title': 'Fixture', 'url': config['url'], 'text': 'Fixture source'}

        reopened.fetch = fixture_fetch
        asyncio.run(reopened.run_next())
        result = reopened.jobs.get(job['id'])
        self.assertEqual(fetched, ['national', 'jilin'])
        self.assertEqual(result['state'], 'succeeded')
        self.assertEqual([source['state'] for source in result['output']['sources']], ['fresh', 'error'])
        self.assertEqual(len(reopened.store.list('source')), 1)

        # The successful source remains available from cache on the next refresh.
        reopened.dispatch('submit', {**request, 'request_id': str(uuid4())})
        fetched.clear()
        asyncio.run(reopened.run_next())
        self.assertEqual(fetched, ['jilin'])

    def test_provider_401_keeps_safe_reason(self):
        check_public_job_error(self.workspace, KnownFailure('PROVIDER_HTTP_401'), '401')

    def test_error_does_not_include_secret(self):
        check_public_job_error(self.workspace, ValueError(
            'sk-fixture https://fixture.invalid/?signature=secret PRIVATE-INPUT'), None)

    def test_recovered_authorized_job_resolves_credential_before_sending(self):
        import os
        from unittest.mock import AsyncMock, patch
        service = MediaService(self.workspace)
        job = service.jobs.submit(dict(kind='source_search', request_id=str(uuid4()),
                                       query='fixture', purpose='media_sources', model_authorized=True))
        service.jobs.claim('old-worker')
        service.jobs.recover('old-worker')
        resolve = AsyncMock(return_value='fixture-key')
        with patch.dict(os.environ, {'DEEPSEEK_API_KEY':''}), patch(
                'media.service.official_request', side_effect=KnownFailure('PROVIDER_HTTP_401')) as send:
            asyncio.run(service.run_next(resolve))
        resolve.assert_awaited_once()
        assert send.call_args.args[-1] == 'fixture-key'
        result = service.jobs.get(job['id'])
        assert result['error_detail']['provider_code'] == '401'
        assert result['state'] == 'failed'
        assert 'fixture-key' not in str(result)

    def test_provider_http_401_normalizes_without_response_or_url(self):
        from urllib.error import HTTPError
        from unittest.mock import patch
        from media.deepseek import official_request
        from media.errors import public_error
        with patch('media.deepseek.build_opener') as opener:
            opener.return_value.open.side_effect = HTTPError(
                'https://fixture.invalid/?signature=secret',401,'PRIVATE-INPUT',None,None)
            with self.assertRaises(KnownFailure) as failed:
                official_request('search',{'query':'PRIVATE-INPUT'},'sk-fixture')
        detail = public_error(failed.exception,'source_search')
        assert detail['provider_code'] == '401' and detail['retry_class'] == 'user_action'
        assert not any(word in str(detail) for word in ['signature=', 'PRIVATE-INPUT', 'sk-fixture'])

    def test_rotated_or_revoked_key_never_sends(self):
        from unittest.mock import AsyncMock, patch
        from media.store import digest
        service = MediaService(self.workspace)
        for current, reason in [('fixture-new', 'CREDENTIAL_CHANGED'), ('', 'MODEL_NOT_AUTHORIZED')]:
            req=dict(kind='source_search', request_id=str(uuid4()), query='fixture',
                     purpose='media_sources', model_authorized=True)
            job=service.dispatch('_submit_with_credential',dict(value='fixture-old',request=req))
            with patch('media.service.official_request') as send:
                asyncio.run(service.run_next(AsyncMock(return_value=current)))
            send.assert_not_called()
            view=service.jobs.get(job['id'])
            assert view['error_detail']['code']==reason and view['sent']==0
            assert 'fixture-old' not in str(view) and digest('fixture-old') not in str(view)

    def test_cancel_receipt_preserves_intent_and_attempts(self):
        service=MediaService(self.workspace)
        jobs=service.jobs
        queued_job=queued(service)
        claim=jobs.claim('runner')
        jobs.mark_sent(claim)
        jobs.record_receipt(claim, {'stage':1})
        row=jobs.cancel(queued_job['id'])
        timestamp=row['receipt']['cancel_requested_at']
        jobs.record_receipt(claim, {'stage':2})
        jobs.cancel(queued_job['id'])
        result=jobs.finish(claim, {}, receipt={'confirmed':True})
        assert result['state']=='succeeded'
        assert result['receipt']==dict(cancel_requested_at=timestamp,attempts=[{'stage':1},{'stage':2}],confirmed=True)

    def test_old_json_error_is_rebuilt_from_known_codes(self):
        import json
        service=MediaService(self.workspace)
        job=queued(service)
        with service.store.db(write=True) as db:
            db.execute('UPDATE media_jobs SET error=? WHERE id=?',(json.dumps(dict(code='STALE_INPUT',
                safe_message='PRIVATE-INPUT',provider_code='sk-fixture',correlation_id='secret',retry_class='secret')),job['id']))
        result=service.jobs.get(job['id'])
        assert result['error_detail']['code']=='STALE_INPUT'
        assert not any(s in str(result) for s in ['PRIVATE-INPUT','sk-fixture','secret'])

    def test_eof_keeps_owner_lock_while_executor_thread_drains(self):
        import json
        import subprocess
        import time
        from pathlib import Path
        from uuid import uuid4
        service=MediaService(self.workspace)
        job=queued(service)
        bridge=Path(__file__).resolve().parents[1]
        entered=self.workspace/'entered'
        release=self.workspace/'release'
        wrapper="""
import sys,time
from pathlib import Path
sys.path.insert(0,sys.argv.pop(1))
import media_service
from media.service import MediaService
def blocked(self,claim):
    root=Path(sys.argv[-1])
    (root/'entered').touch()
    deadline=time.monotonic()+12
    while not (root/'release').exists() and time.monotonic()<deadline:
        time.sleep(.025)
    return None,None
MediaService.execute=blocked
media_service.main()
"""
        command=[sys.executable,'-X','utf8',str(bridge/'media_service.py'),'--workspace',str(self.workspace)]
        child=subprocess.Popen([sys.executable,'-X','utf8','-c',wrapper,str(bridge),'--workspace',str(self.workspace)],
                               stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        def wait_until(check):
            deadline=time.monotonic()+8
            while not check() and time.monotonic()<deadline:
                time.sleep(.025)
            self.assertTrue(check())
        try:
            wait_until(entered.exists)
            child.stdin.close()
            # Cancellation has completed, but the blocked executor thread is still alive.
            wait_until(lambda:service.jobs.get(job['id'])['state']=='queued')
            self.assertIsNone(child.poll())
            second=subprocess.run(command,input='',text=True,capture_output=True,timeout=5)
            self.assertNotEqual(second.returncode,0)
            self.assertIn('lock',second.stderr.lower())
        finally:
            release.touch()
            if not child.stdin.closed:
                child.stdin.close()
            try: child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        self.assertEqual(child.returncode,0)
        # After the owner drained, a new process can enter safely.
        service.jobs.cancel(job['id'])
        frame=json.dumps(dict(id=str(uuid4()),action='status',args={}))+'\n'
        third=subprocess.run(command,input=frame,capture_output=True,text=True,encoding='utf8',timeout=8)
        self.assertEqual(third.returncode,0,third.stderr)
        self.assertTrue(json.loads(third.stdout)['ok'])
