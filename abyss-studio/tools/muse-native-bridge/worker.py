"""D002 queue over an owner-enabled Chrome extension. Loopback only; no browser launch."""
from __future__ import annotations

import argparse
import asyncio
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from urllib.parse import urlparse
import uuid

from aiohttp import web, WSMsgType
sys.path.insert(0, str(Path(__file__).resolve().parent))
from identity import identity
from api_session import import_session

ROOT = Path(__file__).resolve().parents[2]
BASE = ROOT / 'production/episodes/D002/revision-v7/muse-native-v1'
DATA = ROOT / 'data'
STATUS = DATA / 'muse-native-worker-status.json'
FFPROBE = Path(os.environ.get('VIRAL_RESEARCH_ROOT', 'E:/DROPSHIP/SHARE LAPTOP/VIRAL RESEARCH')) / 'repo/bin/ffprobe.exe'


def now():
    return datetime.now(timezone.utc).isoformat()


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def save_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(temporary, path)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def media_allowed(raw):
    if raw.startswith('blob:https://muse.ai/'):
        return True
    parsed = urlparse(raw)
    return parsed.scheme == 'https' and not parsed.username and not parsed.password and any(
        parsed.hostname == host or (parsed.hostname or '').endswith('.' + host)
        for host in ('muse.ai', 'metaaivm.com', 'fbcdn.net', 'fbsbx.com'))


def valid_thread(url):
    return bool(re.fullmatch(r'https://muse\.ai/thread/(?!new$)[A-Za-z0-9_-]+', url or ''))


def guarded_download(path, download_root):
    candidate = Path(path).resolve()
    allowed = Path(download_root).resolve()
    if not candidate.is_relative_to(allowed) or candidate == allowed:
        raise ValueError('Downloaded path is outside the dedicated D002 directory')
    if candidate.suffix.lower() not in ('.mp4', '.webm', '.mov'):
        raise ValueError('Unexpected download extension')
    return candidate


def fresh_attempt_allowed(receipt):
    return receipt.get('status') == 'prepared_not_submitted' and not receipt.get('attempted_at') and not receipt.get('submitted_at') and not receipt.get('thread_url')


def safe_snapshot(snapshot):
    result = {key: snapshot.get(key) for key in ('url', 'thread_url', 'composer_ready', 'input_empty', 'agent_count', 'marker_present', 'busy', 'approval', 'login_required', 'challenge')}
    text = snapshot.get('agent_text', '')
    text = re.sub(r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}', '[email omitted]', text)
    text = re.sub(r'https?://[^\s<>]+', lambda m: m.group(0).split('?')[0].split('#')[0], text)
    result.update(agent_text=text[-5000:], media_count=len(snapshot.get('media', [])))
    return result


def provider_stop(snapshot):
    if snapshot.get('login_required'):
        return 'login_required'
    if snapshot.get('challenge'):
        return 'browser_challenge_requires_owner'
    if snapshot.get('approval'):
        return 'provider_approval_requires_review'
    text = snapshot.get('agent_text', '')
    if re.search(r'(country|region).{0,160}(restrict|unavailable|not available|not supported)|(?:unavailable|not available|restricted).{0,160}(country|region)|cannot generate (?:a |the )?video|unable to generate (?:a |the )?video', text, re.I | re.S):
        return 'provider_generation_restricted'
    if re.search(r'not enough tokens|insufficient (?:credits|tokens)|(?:token|credit) limit reached|buy more (?:tokens|credits)', text, re.I):
        return 'provider_capacity_requires_review'
    return None


class Attention(Exception):
    pass


class Worker:
    def __init__(self, batch='preflight', download_root=None, start_on_connect=True, base=None):
        self.base = Path(base or BASE).resolve()
        if not self.base.is_relative_to(ROOT / 'production/episodes'):
            raise ValueError('Manifest must belong to local episode production')
        self.manifest = read_json(self.base / 'manifest.json')
        self.token = read_json(DATA / 'muse-native-bridge-secret.json')['token']
        self.download_root = Path(download_root or Path(os.environ['USERPROFILE']) / 'Downloads/Abyss-D002-native')
        self.batch = batch
        self.start_on_connect = start_on_connect
        self.required_extension_version = read_json(ROOT / 'tools/muse-native-bridge/extension/manifest.json')['version']
        self.ws = None
        self.connections = {}
        self.pending_profile = {}
        self.pending = {}
        self.queue_task = None
        self.started = now()
        self.state = {'status': 'initializing', 'episode': 'D002', 'pid': os.getpid(), 'started_at': self.started,
                      'batch': batch, 'profile': self.manifest['profile_directory'], 'owner_profile_confirmation': False, 'submitted_this_process': 0,
                      'completed_this_process': 0, 'connected': False, 'public_publish_allowed': False,
                      'manifest': (self.base / 'manifest.json').relative_to(ROOT).as_posix(),
                      'profile_key': self.manifest['profile_key'], 'attempt_version': self.manifest.get('attempt_version', 'native-pc-v1'), 'connections': {}}

    def status(self, status=None, **fields):
        self.state.update(fields)
        if status:
            self.state['status'] = status
        self.state['updated_at'] = now()
        save_json(STATUS, self.state)

    def verify_inputs(self):
        source = self.manifest['source_plan']
        if digest((ROOT / source['path']).read_bytes()) != source['sha256']:
            raise ValueError('Source shot plan hash changed')
        jobs = self.manifest['jobs']
        if len(jobs) != 10 or len({job['id'] for job in jobs}) != 10:
            raise ValueError('Expected the ten distinct planned D002 scenes')
        for job in jobs:
            if not re.fullmatch(r'M(?:0[1-9]|10)', job['id']) or job['marker'] != identity(self.manifest, job)['marker']:
                raise ValueError('Invalid job identity')
            if digest(job['prompt'].encode()) != job['prompt_sha256']:
                raise ValueError('Prompt hash mismatch')
            if job.get('reference'):
                reference = (ROOT / job['reference']['path']).resolve()
                if not reference.is_relative_to(ROOT) or digest(reference.read_bytes()) != job['reference']['sha256']:
                    raise ValueError('Reference hash/path mismatch')
        if not FFPROBE.is_file():
            raise ValueError('ffprobe is required before downloading assets')
        if self.batch == 'remaining':
            qa = read_json(self.base / 'preflight-visual-review.json')
            if qa.get('status') != 'passed' or set(qa.get('approved_scene_ids', [])) != set(self.manifest['preflight_order']):
                raise ValueError('The first three actual videos need visual review before the remaining batch')
            for job in self.manifest['preflight_order']:
                receipt = read_json(self.base / 'receipts' / f'{job}.json')
                if receipt.get('status') != 'downloaded_pending_visual_review' or qa.get('clip_sha256', {}).get(job) != receipt.get('clip', {}).get('sha256'):
                    raise ValueError('Preflight QA must reference the actual downloaded clips')

    async def rpc(self, action, job, timeout=60, **payload):
        if self.ws is None or self.ws.closed:
            raise Attention('Chrome extension disconnected; no automatic resubmit')
        request_id = uuid.uuid4().hex
        future = asyncio.get_running_loop().create_future()
        self.pending[request_id] = future
        self.pending_profile[request_id] = self.manifest['profile_key']
        try:
            identity_fields = identity(self.manifest, next(j for j in self.manifest['jobs'] if j['id'] == job)) if job != 'probe' else {'key': 'probe', 'profile_key': self.manifest['profile_key']}
            await self.ws.send_json({'type': 'command', 'id': request_id, 'action': action, 'job': identity_fields['key'], 'profile_key': identity_fields['profile_key'], **payload})
            return await asyncio.wait_for(future, timeout)
        except asyncio.TimeoutError as error:
            raise Attention(f'{action} timed out for {job}; inspect the existing tab before any retry') from error
        finally:
            self.pending.pop(request_id, None)
            self.pending_profile.pop(request_id, None)

    async def bridge(self, request):
        origin = request.headers.get('Origin', '')
        if request.remote not in ('127.0.0.1', '::1') or not re.fullmatch(r'chrome-extension://[a-p]{32}', origin):
            raise web.HTTPForbidden()
        ws = web.WebSocketResponse(max_msg_size=32 * 1024 * 1024, heartbeat=25)
        await ws.prepare(request)
        profile = None
        try:
            message = await asyncio.wait_for(ws.receive_json(), 10)
            profile = message.get('profile_key', 'pc-chrome-profile-30')
            pairs_path=DATA / 'native-chrome-pairings.json'
            pairs=read_json(pairs_path).get('profiles',{}) if pairs_path.exists() else {}
            pairs.setdefault('pc-chrome-profile-30', {'directory':'Profile 30','token':self.token})
            pairing=pairs.get(profile,{})
            if message.get('type') != 'hello' or not pairing or not hmac.compare_digest(str(message.get('token', '')), str(pairing.get('token',''))) or message.get('profile_confirmed_by_owner') != pairing.get('directory'):
                await ws.close(code=1008, message=b'Authentication required')
                return ws
            if not hasattr(self,'connections'):
                self.connections={}
            if profile in self.connections and not self.connections[profile].closed:
                await ws.close(code=1008, message=b'One connection per native profile')
                return ws
            self.connections[profile] = ws
            active_profile=getattr(self,'manifest',{}).get('profile_key','pc-chrome-profile-30')
            if profile==active_profile:
                self.ws = ws
            supported = message.get('version') == getattr(self, 'required_extension_version', '1.0.1')
            connection_status = 'needs_extension_reload' if not supported else ('connected_waiting_local_check' if not getattr(self, 'start_on_connect', True) else 'connected')
            if hasattr(self,'state'):
                self.state.setdefault('connections',{})[profile]={'connected':True,'directory':pairing['directory'],'version':message.get('version'),'last_seen':now()}
            if profile==active_profile:
                self.status(connection_status, connected=True, extension_origin=origin, owner_profile_confirmation=True, extension_version=message.get('version'), required_extension_version=getattr(self, 'required_extension_version', '1.0.1'))
            else:
                self.status()
            await ws.send_json({'type': 'hello-ok'})
            if profile==active_profile and supported and self.queue_task is None and getattr(self, 'start_on_connect', True):
                self.queue_task = asyncio.create_task(self.run_queue())
            async for message in ws:
                if message.type != WSMsgType.TEXT:
                    continue
                try:
                    data = json.loads(message.data)
                except (TypeError, ValueError):
                    continue
                if data.get('type') == 'ping':
                    await ws.send_json({'type': 'pong'})
                    if hasattr(self,'state'):
                        self.state.setdefault('connections',{}).setdefault(profile,{})['last_seen']=now()
                    self.status()
                elif data.get('type') == 'result':
                    future = self.pending.get(data.get('id'))
                    expected=getattr(self,'pending_profile',{}).get(data.get('id'),active_profile)
                    if future and not future.done() and profile==expected:
                        if data.get('ok'):
                            future.set_result(data.get('result'))
                        else:
                            future.set_exception(Attention(data.get('error', 'Extension operation failed')))
        finally:
            if profile and getattr(self,'connections',{}).get(profile) is ws:
                self.connections.pop(profile,None)
                if hasattr(self,'state'):
                    self.state.setdefault('connections',{}).setdefault(profile,{})['connected']=False
            if self.ws is ws:
                self.ws = None
                self.status(connected=False)
                for future in list(self.pending.values()):
                    if not future.done():
                        future.set_exception(Attention('Chrome connection lost; do not submit this job again'))
        return ws

    async def control(self, request):
        # Agent-local maintenance only; the browser and arbitrary websites cannot call it.
        if request.remote not in ('127.0.0.1', '::1') or request.headers.get('Origin'):
            raise web.HTTPForbidden()
        if not hmac.compare_digest(request.headers.get('Authorization', ''), 'Bearer ' + self.token):
            raise web.HTTPForbidden()
        data = await request.json()
        action = data.get('action')
        job = data.get('job', 'probe')
        if not re.fullmatch(r'(M0[1-9]|M10|probe)', str(job)):
            raise web.HTTPBadRequest(text='Invalid D002 scene')
        try:
            if action in ('inspect', 'usage'):
                if action == 'usage' and job != 'probe':
                    raise web.HTTPBadRequest(text='Usage is restricted to the disposable probe')
                selected = next((j for j in self.manifest['jobs'] if j['id'] == job), None)
                result = await self.rpc(action, job, marker=selected['marker'] if selected else '')
                return web.json_response(result)
            if self.queue_task and not self.queue_task.done():
                raise web.HTTPConflict(text='Queue is already active')
            if action in ('import-api-session', 'refresh-api-session'):
                if job != 'probe':
                    raise Attention('Session import is a maintenance operation')
                try:
                    return web.json_response(await import_session(ROOT, self.manifest['profile_key'], self.rpc, refresh=action == 'refresh-api-session'))
                except RuntimeError as error:
                    raise Attention(str(error)) from None
            if action == 'discard-completed':
                completed=[]
                for manifest_file in (ROOT/'production/episodes/D002/revision-v7').glob('muse-native-v*/manifest.json'):
                    candidate=read_json(manifest_file)
                    if candidate.get('profile_key')!=self.manifest['profile_key']:continue
                    for item in candidate['jobs']:
                        receipt=read_json(manifest_file.parent/'receipts'/f'{item["id"]}.json')
                        clip=receipt.get('clip')
                        if not clip or not valid_thread(receipt.get('thread_url')):continue
                        file=(ROOT/clip['path']).resolve()
                        if file.is_relative_to(ROOT/'production/episodes') and file.is_file() and digest(file.read_bytes())==clip['sha256']:
                            completed.append({'key':identity(candidate,item)['key'],'thread_url':receipt['thread_url']})
                return web.json_response(await self.rpc('discard-completed','probe',completed=completed))
            if action == 'configure':
                candidate=(ROOT / str(data.get('manifest',''))).resolve()
                if not candidate.is_relative_to(ROOT/'production/episodes') or candidate.name!='manifest.json':
                    raise Attention('Invalid production manifest path')
                manifest=read_json(candidate)
                profile=manifest['profile_key']
                if profile not in self.connections or self.connections[profile].closed:
                    raise Attention('Selected native profile has no live extension connection')
                batch=data.get('batch','single')
                if batch not in ('single','preflight','remaining'):
                    raise Attention('Invalid batch')
                previous=(self.base,self.manifest,self.batch,self.ws)
                self.base,self.manifest,self.batch,self.ws=candidate.parent,manifest,batch,self.connections[profile]
                try:self.verify_inputs()
                except Exception:
                    self.base,self.manifest,self.batch,self.ws=previous
                    raise
                connection=self.state['connections'][profile]
                self.status('connected_waiting_local_check',manifest=candidate.relative_to(ROOT).as_posix(),profile_key=profile,profile=manifest['profile_directory'],batch=batch,attempt_version=manifest.get('attempt_version'),connected=True,extension_version=connection['version'],current_scene=None,thread_url=None,reason=None)
                return web.json_response({'configured':True,'profile_key':profile,'manifest':self.state['manifest']})
            if action == 'reset-probe':
                return web.json_response(await self.rpc('refresh-probe', 'probe'))
            if action == 'reload-extension':
                return web.json_response(await self.rpc('reload-extension', 'probe'))
            if action == 'refresh-job':
                receipt = read_json(self.base / 'receipts' / f'{job}.json')
                if not valid_thread(receipt.get('thread_url')):
                    raise Attention('No recorded thread to refresh')
                return web.json_response(await self.rpc('refresh-owned',job,thread_url=receipt['thread_url'],marker=receipt['marker']))
            if action == 'reconcile-job':
                receipt = read_json(self.base / 'receipts' / f'{job}.json')
                if not receipt.get('attempted_at') or not valid_thread(receipt.get('thread_url')):
                    raise Attention('Reconciliation only accepts an existing submitted job')
                selected = next(j for j in self.manifest['jobs'] if j['id'] == job)
                async def reconcile():
                    try:
                        await self.run_job(selected)
                        self.status('downloaded_visual_review_required',current_scene=None)
                    except Exception as error:
                        self.status('needs_attention',reason=str(error)[:800])
                self.queue_task=asyncio.create_task(reconcile())
                return web.json_response({'reconciling':job,'new_submission_allowed':False})
            if action == 'resume-queue':
                if not self.ws or self.ws.closed:
                    raise Attention('Extension is not connected')
                if self.state.get('extension_version') != self.required_extension_version:
                    raise Attention('Reload the updated extension before starting the queue')
                self.state.pop('reason', None)
                self.queue_task = asyncio.create_task(self.run_queue())
                return web.json_response({'started': True, 'batch': self.batch})
            raise web.HTTPBadRequest(text='Unsupported maintenance action')
        except Attention as error:
            return web.json_response({'error': str(error)}, status=409)

    async def run_queue(self):
        try:
            self.status('checking_muse_usage')
            await self.rpc('open', 'probe')
            probe = await self.rpc('usage', 'probe')
            usage_record = {'checked_at': now(), 'quota': probe.get('quota'), 'snapshot': safe_snapshot(probe), 'usage_debug': probe.get('usage_debug')}
            save_json(self.base / f'usage-before-{self.batch}.json', usage_record)
            save_json(self.base / 'usage-history' / (datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-before.json'), usage_record)
            stop = provider_stop(probe)
            if stop:
                raise Attention(stop)
            if not probe.get('quota', {}).get('verified'):
                raise Attention('Could not read Muse Usage in Profile 30; inspect the bridge-owned probe tab')
            await self.rpc('close-probe', 'probe')
            order = [self.manifest['preflight_order'][0]] if self.batch == 'single' else self.manifest['preflight_order' if self.batch == 'preflight' else 'remaining_order']
            by_id = {job['id']: job for job in self.manifest['jobs']}
            for scene in order:
                await self.run_job(by_id[scene])
            self.status('reading_usage_after')
            await self.rpc('open', 'probe')
            after = await self.rpc('usage', 'probe')
            save_json(self.base / f'usage-after-{self.batch}.json', {'checked_at': now(), 'quota': after.get('quota')})
            await self.rpc('close-probe', 'probe')
            self.status('preflight_downloaded_visual_review_required' if self.batch in ('single', 'preflight') else 'batch_downloaded_visual_review_required', current_scene=None)
        except Exception as error:
            # Stop the entire batch after any uncertainty. Do not silently move to another prompt.
            self.status('needs_attention', reason=str(error)[:800])

    async def run_job(self, job):
        scene = job['id']
        receipt_path = getattr(self, 'base', BASE) / 'receipts' / f'{scene}.json'
        receipt = read_json(receipt_path)
        if receipt.get('status') == 'downloaded_pending_visual_review':
            clip = receipt['clip']
            if digest((ROOT / clip['path']).read_bytes()) != clip['sha256']:
                raise Attention(f'{scene} completed clip hash changed')
            return
        if receipt.get('prompt_sha256') != job['prompt_sha256']:
            raise Attention(f'{scene} receipt does not match this prompt')
        if receipt.get('status') == 'provider_terminal':
            raise Attention(f'{scene} has a terminal provider response; no retry')
        self.status('preparing_scene', current_scene=scene)
        if fresh_attempt_allowed(receipt):
            await self.rpc('open', scene, marker=job['marker'])
            reference = None
            if job.get('reference'):
                reference = {**job['reference'], 'base64': base64.b64encode((ROOT / job['reference']['path']).read_bytes()).decode('ascii')}
            prepared = await self.rpc('prepare', scene, marker=job['marker'], prompt=job['prompt'], prompt_sha256=job['prompt_sha256'], reference=reference)
            if not prepared.get('prepared') or prepared.get('prompt_sha256') != job['prompt_sha256']:
                raise Attention(f'{scene} composer is not verified')
            receipt.update(status='attempt_persisted_before_send', attempted_at=now(), reference_verified=prepared.get('reference_verified'))
            save_json(receipt_path, receipt)
            submitted = await self.rpc('submit', scene, marker=job['marker'], prompt_sha256=job['prompt_sha256'])
            receipt['last_snapshot'] = safe_snapshot(submitted)
            if not submitted.get('submitted') or not valid_thread(submitted.get('thread_url')):
                receipt.update(status='ambiguous_submit_needs_review', checked_at=now())
                save_json(receipt_path, receipt)
                raise Attention(f'{scene} submission is ambiguous; do not resend')
            receipt.update(status='submitted_waiting_video', thread_url=submitted['thread_url'], submitted_at=now())
            self.state['submitted_this_process'] += 1
            save_json(receipt_path, receipt)
        elif receipt.get('attempted_at'):
            # Recovery is read-only. No call to prepare/submit on any previously attempted scene.
            snapshot = await self.rpc('inspect', scene, marker=job['marker'])
            if not snapshot.get('marker_present') or not valid_thread(snapshot.get('thread_url')):
                raise Attention(f'{scene} previous attempt cannot be reconciled; no resubmission')
            if receipt.get('thread_url') and snapshot['thread_url'] != receipt['thread_url']:
                raise Attention(f'{scene} owned tab no longer contains its recorded thread')
            receipt.update(status='submitted_waiting_video', thread_url=snapshot['thread_url'], reconciled_at=now())
            save_json(receipt_path, receipt)
        else:
            raise Attention(f'{scene} receipt state is not safe to submit')

        self.status('generating_scene', current_scene=scene, thread_url=receipt['thread_url'])
        deadline = asyncio.get_running_loop().time() + 1800
        idle_attachment_checks = 0
        refreshed_at = None
        while asyncio.get_running_loop().time() < deadline:
            snapshot = await self.rpc('inspect', scene, marker=job['marker'])
            if (refreshed_at is not None and asyncio.get_running_loop().time() - refreshed_at < 12
                    and snapshot.get('thread_url') == receipt['thread_url']
                    and not snapshot.get('marker_present') and not snapshot.get('agent_count')):
                # The verified owned thread may briefly show its empty loading shell after reload.
                await asyncio.sleep(1)
                continue
            if snapshot.get('thread_url') != receipt['thread_url'] or not snapshot.get('marker_present'):
                raise Attention(f'{scene} thread identity changed; generation stopped locally')
            receipt.update(checked_at=now(), last_snapshot=safe_snapshot(snapshot))
            stop = provider_stop(snapshot)
            if stop:
                receipt.update(status='provider_terminal' if stop == 'provider_generation_restricted' else 'needs_attention', stop_reason=stop)
                save_json(receipt_path, receipt)
                raise Attention(f'{scene}: {stop}')
            candidates = [media for media in snapshot.get('media', []) if media_allowed(media.get('url', ''))]
            save_json(receipt_path, receipt)
            if candidates and not snapshot.get('busy'):
                await self.download(job, receipt, candidates[0]['url'])
                return
            completed_without_attachment = (not candidates and not snapshot.get('busy')
                and re.search(r'\b(?:attached|file is attached)\b', snapshot.get('agent_text', ''), re.I))
            idle_attachment_checks = idle_attachment_checks + 1 if completed_without_attachment else 0
            if idle_attachment_checks >= 4 and refreshed_at is None:
                # Muse occasionally renders the final response before mounting its video element.
                # Refresh only the exact recorded owned thread once. This cannot prepare or submit.
                await self.rpc('refresh-owned', scene, thread_url=receipt['thread_url'], marker=job['marker'])
                refreshed_at = asyncio.get_running_loop().time()
                receipt['attachment_refresh'] = {'at': now(), 'reason': 'Completed response, no mounted video after four idle inspections', 'new_submission': False}
                save_json(receipt_path, receipt)
                await asyncio.sleep(2)
                continue
            await asyncio.sleep(8)
            self.status()
        receipt.update(status='generation_timeout_resume_exact_thread_only', checked_at=now())
        save_json(receipt_path, receipt)
        raise Attention(f'{scene} still has no finished video after 30 minutes; inspect its exact recorded thread')

    async def download(self, job, receipt, url):
        scene = job['id']
        self.status('downloading_scene', current_scene=scene)
        await self.rpc('download', scene, url=url)
        for _ in range(120):
            result = await self.rpc('download-status', scene)
            if result.get('state') == 'interrupted' or result.get('error'):
                raise Attention(f'{scene} browser download interrupted: {result.get("error")}')
            if result.get('danger') not in (None, 'safe'):
                raise Attention(f'{scene} browser flagged the download; no safety override')
            if result.get('state') == 'complete':
                source = guarded_download(result['filename'], self.download_root)
                metadata = await asyncio.to_thread(self.inspect_clip, source)
                video = metadata['video']
                if video['duration_s'] < job['required_usable_seconds']:
                    raise Attention(f'{scene} actual clip is shorter than its planned usable interval')
                target = self.base / 'clips' / f'{scene}.mp4'
                sha = await asyncio.to_thread(lambda: digest(source.read_bytes()))
                if target.exists() and digest(target.read_bytes()) != sha:
                    raise Attention(f'{scene} destination already has a different clip')
                if not target.exists():
                    await asyncio.to_thread(shutil.copy2, source, target)
                save_json(self.base / 'clips' / f'{scene}-ffprobe.json', metadata['ffprobe'])
                receipt.update(status='downloaded_pending_visual_review', downloaded_at=now(),
                               clip={'path': target.relative_to(ROOT).as_posix(), 'sha256': sha, 'bytes': source.stat().st_size, **video},
                               media_host=urlparse(url.removeprefix('blob:')).hostname, visual_qa='pending', usable_seconds_approved=0)
                save_json(self.base / 'receipts' / f'{scene}.json', receipt)
                self.state['completed_this_process'] += 1
                self.status()
                return
            await asyncio.sleep(3)
        raise Attention(f'{scene} download did not complete; inspect the existing download, do not regenerate')

    @staticmethod
    def inspect_clip(path):
        if not path.is_file() or path.stat().st_size < 50_000 or path.stat().st_size > 2_000_000_000:
            raise Attention('Downloaded video has an unexpected size or is missing')
        result = subprocess.run([str(FFPROBE), '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(path)], capture_output=True, text=True, timeout=40, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if result.returncode:
            raise Attention('Downloaded file is not a readable video container')
        probe = json.loads(result.stdout)
        video = next((s for s in probe.get('streams', []) if s.get('codec_type') == 'video'), None)
        if not video or video.get('codec_name') in ('png', 'mjpeg'):
            raise Attention('Provider returned no supported animated video stream')
        duration = float(video.get('duration') or probe.get('format', {}).get('duration') or 0)
        if duration <= 1 or not video.get('width') or not video.get('height'):
            raise Attention('Video duration or dimensions are invalid')
        return {'ffprobe': probe, 'video': {'duration_s': duration, 'width': video['width'], 'height': video['height'], 'codec': video['codec_name'], 'frame_rate': video.get('avg_frame_rate')}}


async def main(args):
    worker = Worker(args.batch, args.download_root, start_on_connect=not args.manual, base=args.base)
    worker.verify_inputs()
    if args.check:
        print(json.dumps({'valid': True, 'jobs': len(worker.manifest['jobs']), 'batch': worker.batch, 'no_browser_actions': True}))
        return
    app = web.Application(client_max_size=32 * 1024 * 1024)
    app.router.add_get('/bridge', worker.bridge)
    app.router.add_post('/control', worker.control)
    async def status_handler(request):
        # Health endpoint contains no credentials or prompt/media URLs; browser origins get no CORS grant.
        return web.json_response(worker.state)
    app.router.add_get('/status', status_handler)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, '127.0.0.1', 4332)
    await site.start()
    worker.status('waiting_for_owner_extension_connection', listener='127.0.0.1:4332')
    print('D002 native Muse worker: waiting for owner-enabled extension on 127.0.0.1:4332', flush=True)
    try:
        await asyncio.Event().wait()
    finally:
        worker.status('stopped', connected=False)
        await runner.cleanup()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--batch', choices=('single', 'preflight', 'remaining'), default='preflight')
    parser.add_argument('--base', type=Path)
    parser.add_argument('--download-root', type=Path)
    parser.add_argument('--check', action='store_true')
    parser.add_argument('--manual', action='store_true', help='Connect for diagnosis; start the guarded queue through authenticated local control')
    arguments = parser.parse_args()
    try:
        asyncio.run(main(arguments))
    except KeyboardInterrupt:
        pass
