"""Owner-authorized, in-memory transfer from Profile 30 to the local encrypted API.

The authenticated worker is the only caller. No cookie values are returned,
logged, or written by this adapter. Repeated calls reconcile the account label
before touching Chrome, including after an ambiguous HTTP response.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from aiohttp import ClientSession, ClientTimeout

BASE = 'http://127.0.0.1:18610'
PROFILE = 'pc-chrome-profile-30'
LABEL = 'Abyss / Chrome Profile 30'


async def import_session(root: Path, profile: str, rpc, refresh=False):
    if profile != PROFILE:
        raise RuntimeError('Only the owner-authorized Profile 30 may be imported')
    authorization = root / 'production/checkpoints/MUSE-API-SESSION-AUTHORIZATION-20261116.json'
    if not authorization.is_file():
        raise RuntimeError('Local owner authorization evidence is missing')
    config = json.loads((root / 'data/muse-api-vip/local-credentials.json').read_text('utf-8'))
    receipt_path = root / ('data/muse-api-vip/session-refresh.json' if refresh else 'data/muse-api-vip/session-import.json')
    payload = None
    try:
        async with ClientSession(timeout=ClientTimeout(total=20)) as client:
            async with client.post(BASE + '/admin/login', json={
                'username': config['admin_username'], 'password': config['admin_password']
            }, allow_redirects=False) as response:
                if response.status != 200 or not response.cookies:
                    raise RuntimeError('Local API administrator login failed')
                admin_cookie = '; '.join(f'{key}={item.value}' for key, item in response.cookies.items())
            headers = {'Cookie': admin_cookie}
            async with client.get(BASE + '/admin/accounts', headers=headers, allow_redirects=False) as response:
                if response.status != 200:
                    raise RuntimeError('Could not reconcile existing API accounts')
                accounts = (await response.json()).get('accounts', [])
            existing = [account for account in accounts if account.get('label') == LABEL]
            if len(existing) > 1 or any(account.get('label') != LABEL for account in accounts):
                raise RuntimeError('API account selection is ambiguous; nothing imported')
            if existing and not refresh:
                account = existing[0]
                imported = False
            else:
                if refresh and len(existing) != 1:
                    raise RuntimeError('Refresh requires the single already-imported authorized account')
                payload = await rpc('export-api-session', 'probe', timeout=15,
                                    authorization='owner-approved-20261116')
                if payload.get('profile_key') != PROFILE:
                    raise RuntimeError('Chrome profile identity did not match authorization')
                cookies = payload.get('cookies', {})
                if not all(cookies.get(key) for key in ('hatch_sess', 'hatch_vml')):
                    raise RuntimeError('The selected Chrome session is missing required Muse cookies')
                route = '/admin/accounts/' + existing[0]['id'] + '/cookies' if refresh else '/admin/accounts'
                async with client.post(BASE + route, headers=headers, json={
                    'label': LABEL, 'cookies': cookies, 'expires': payload.get('expires', {})
                }, allow_redirects=False) as response:
                    if response.status != (200 if refresh else 201):
                        raise RuntimeError('API import response was not confirmed; reconcile before retry')
                    result = await response.json()
                    if refresh:
                        if not result.get('ok') or result.get('id') != existing[0]['id']:
                            raise RuntimeError('Session refresh response was not confirmed; inspect the existing account')
                        account = {**existing[0], 'cookie_count': result.get('cookie_count'), 'essential_ok': True}
                    elif result.get('count') != 1 or result.get('essential_missing'):
                        raise RuntimeError('API import needs review; do not import again')
                    else:
                        account = result['added'][0]
                imported = True
            receipt = {
                'at': datetime.now(timezone.utc).isoformat(), 'profile_key': PROFILE,
                'account_id': account['id'], 'label': LABEL, 'imported_now': imported,
                'refreshed_existing_account': refresh,
                'session_present': True, 'cookie_count': account.get('cookie_count'),
                'essential_ok': account.get('essential_ok'), 'storage': 'backend AES-256-GCM',
                'generation_submitted': False, 'raw_credentials_in_receipt': False,
                'authorization': authorization.relative_to(root).as_posix()
            }
            receipt_path.write_text(json.dumps(receipt, indent=2) + '\n', encoding='utf-8')
            return receipt
    except Exception as error:
        # Exceptions from HTTP/transport libraries can contain request details.
        if isinstance(error, RuntimeError):
            raise
        raise RuntimeError('Session import was not confirmed; inspect API account status before retry') from None
    finally:
        if payload:
            payload.get('cookies', {}).clear()
            payload.get('expires', {}).clear()
            payload.clear()
        config.clear()
