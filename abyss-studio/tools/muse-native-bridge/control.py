"""Local maintenance client; never print the connection credential or signed media URLs."""
import argparse
import json
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser()
parser.add_argument('action', choices=('status', 'inspect', 'usage', 'reset-probe', 'reload-extension', 'resume-queue', 'refresh-job', 'reconcile-job', 'configure', 'discard-completed'))
parser.add_argument('--job', default='probe')
parser.add_argument('--manifest')
parser.add_argument('--batch', choices=('single','preflight','remaining'), default='single')
parser.add_argument('--brief',action='store_true')
args = parser.parse_args()
if args.action == 'status':
    request = Request('http://127.0.0.1:4332/status')
else:
    token = json.loads((ROOT / 'data/muse-native-bridge-secret.json').read_text('utf-8'))['token']
    payload={'action': args.action, 'job': args.job}
    if args.action=='configure':
        if not args.manifest: parser.error('--manifest is required for configure')
        payload.update(manifest=args.manifest, batch=args.batch)
    request = Request('http://127.0.0.1:4332/control', data=json.dumps(payload).encode(),
                      headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token}, method='POST')
try:
    with urlopen(request, timeout=55) as response:
        result = json.load(response)
except HTTPError as error:
    print(error.read().decode('utf-8', errors='replace'))
    raise SystemExit(1)

def sanitize(value):
    if isinstance(value, dict):
        return {key: sanitize(item) for key, item in value.items() if key not in ('token', 'base64')}
    if isinstance(value, list):
        return [sanitize(item) for item in value]
    if isinstance(value, str) and value.startswith(('https://', 'blob:https://')):
        return value.split('?')[0].split('#')[0]
    return value

if args.brief and isinstance(result,dict):
    result={k:result[k] for k in ('status','pid','connected','profile_key','current_scene','thread_url','reason','quota','agent_text','busy','marker_present','media','connections') if k in result}
print(json.dumps(sanitize(result), ensure_ascii=True, indent=2))
