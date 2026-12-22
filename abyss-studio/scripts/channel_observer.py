"""Read each channel's upload inventory and keep the last successful local observation."""
import json
import msvcrt
import re
import sys
from datetime import datetime, timedelta, timezone
from importlib import import_module
from pathlib import Path
from urllib.parse import urlencode

from youtube_account import CHANNEL, DATA_URL, GoogleError, access_token, atomic, connected_ids, http, items, profile_path, snippet_metadata, update_profile_metadata

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'data'
OUT = DATA / 'channel-observations'
SHORT_MAX_SECONDS = 65
ISO_DURATION_RE = re.compile(r'^P(?:(?P<days>\d+)D)?(?:T(?:(?P<hours>\d+)H)?(?:(?P<minutes>\d+)M)?(?:(?P<seconds>\d+)S)?)?$')


def parse_iso8601_duration(value):
    """Parse YouTube ISO-8601 contentDetails.duration (e.g. 'PT58S', 'PT9M18S') into whole seconds."""
    if not isinstance(value, str) or not value.strip():
        return None
    m = ISO_DURATION_RE.match(value.strip())
    if not m or not any(m.group(k) for k in ('days', 'hours', 'minutes', 'seconds')):
        return None
    days = int(m.group('days') or 0)
    hours = int(m.group('hours') or 0)
    minutes = int(m.group('minutes') or 0)
    seconds = int(m.group('seconds') or 0)
    return days * 86400 + hours * 3600 + minutes * 60 + seconds

def read(file, default):
    return json.loads(file.read_text(encoding='utf-8-sig')) if file.exists() else default

def api_inventory(token, channel):
    owner = items(token, DATA_URL+'channels', dict(part='snippet,contentDetails,statistics', mine='true', maxResults=50))
    own = next((r for r in owner if r['id']==channel), None)
    if own is None:
        raise GoogleError('Tài khoản chưa cấp quyền đọc kênh này.')
    meta = snippet_metadata(own)
    try:
        if meta.get('title'):
            update_profile_metadata(channel, title=meta['title'], handle=meta.get('handle'), thumbnail=meta.get('thumbnail'))
    except Exception:
        pass
    uploads = own['contentDetails']['relatedPlaylists']['uploads']
    entries = items(token, DATA_URL+'playlistItems', dict(playlistId=uploads, part='contentDetails', maxResults=50))
    ids = list(dict.fromkeys(e['contentDetails']['videoId'] for e in entries))
    rows = []
    for start in range(0,len(ids),50):
        query = urlencode(dict(part='snippet,status,statistics,contentDetails', id=','.join(ids[start:start+50])))
        for v in http(DATA_URL+'videos?'+query,token=token)['items']:
            snippet, status = v['snippet'], v['status']
            if snippet['channelId'] != channel:
                continue
            privacy = status['privacyStatus']
            scheduled = status.get('publishAt') if privacy=='private' else None
            views = v.get('statistics',{}).get('viewCount')
            duration_s = parse_iso8601_duration(v.get('contentDetails',{}).get('duration'))
            is_short = (duration_s <= SHORT_MAX_SECONDS) if duration_s is not None else None
            rows.append(dict(id=v['id'],title=snippet['title'],status='scheduled' if scheduled else privacy,
                             publishedAt=snippet['publishedAt'] if privacy=='public' else None,
                             scheduledAt=scheduled,views=int(views) if views is not None else None,
                             duration_s=duration_s,is_short=is_short))
    return dict(source='api',videos=rows,statistics=own['statistics'],
                channelTitle=meta.get('title') or None,
                channelHandle=meta.get('handle') or None,
                channelThumbnail=meta.get('thumbnail') or None)

def public_inventory(channel):
    feed = DATA/'fieldnotes-feed.json' if channel==CHANNEL else OUT/(channel+'-feed.json')
    import_module('fieldnotes-feed').refresh(channel, feed)
    doc=read(feed,{})
    rows=[]
    for vid,v in doc['videos'].items():
        latest=max(v['daily'].values(),key=lambda p:p['at'],default={})
        rows.append(dict(id=vid,title=v['title'],status='public' if v.get('seen')==doc['checked_at'] else 'archived',
                         publishedAt=v['published'],views=latest.get('views'),seen=v.get('seen')))
    return dict(source='feed',videos=rows,statistics={},channelTitle=doc.get('channel_title') or None)

def reconcile(last, inventory, now, episodes):
    # Bind local episodes only to a stable ID or a unique exact title within this channel.
    clock=datetime.fromisoformat(now)
    tracking=dict(last.get('tracking',{}))
    changes=list(last.get('changes',[]))
    rows=inventory['videos']
    norm=lambda text: (text or '').strip().casefold()
    names={}
    for row in rows:
        names.setdefault(norm(row['title']),[]).append(row['id'])
    episode_names={}
    aliases={}
    for ep in episodes:
        titles={norm(ep['title'])}
        manifest=(ep.get('active_build',{}).get('delivery_manifest') or {}).get('path')
        if manifest:
            file=(ROOT/manifest).resolve()
            if file.is_relative_to(ROOT/'production/episodes'/ep['id']) and file.name=='manifest.json':
                titles.add(norm(read(file,{}).get('title')))
        aliases[ep['id']]=titles-{''}
        for title in aliases[ep['id']]:
            episode_names.setdefault(title,[]).append(ep['id'])
    bindings={item['episode']:vid for vid,item in tracking.items() if item.get('episode')}
    for ep in episodes:
        pub=ep.get('publication') or {}
        link=pub.get('url') or ''
        key=pub.get('video_id') or (link.split('watch?v=')[-1].split('&')[0] if 'watch?v=' in link else None)
        matches={names[label][0] for label in aliases[ep['id']] if len(episode_names[label])==1 and len(names.get(label,[]))==1}
        if not key and len(matches)==1:
            key=bindings.get(ep['id']) or matches.pop()
        if key and key not in bindings.values():
            bindings[ep['id']]=key
    bound={vid:ep for ep,vid in bindings.items()}
    for row in rows:
        vid=row['id']
        item=tracking.setdefault(vid,{'firstSeen':now,'milestones':{}})
        if vid in bound: item['episode']=bound[vid]
        if item.get('status')!=row['status']:
            changes.append(dict(video=vid,status=row['status'],at=now,source=inventory['source']))
        item['status']=row['status']
        if row['status']!='public' or not row.get('publishedAt') or row.get('views') is None:
            continue
        start=datetime.fromisoformat(row['publishedAt'].replace('Z','+00:00'))
        for hours in (24,48,168):
            due=start+timedelta(hours=hours)
            if due<=clock and str(hours) not in item['milestones']:
                lag=(clock-due).total_seconds()
                point=dict(due=due.isoformat(),checked=now)
                # Late discovery cannot reconstruct historical views for a missed window.
                if lag<=3600:
                    point.update(state='captured',views=row['views'])
                else:
                    point.update(state='missed')
                item['milestones'][str(hours)]=point
    return dict(tracking=tracking,changes=changes)


def observe(channel):
    profile_path(channel)
    OUT.mkdir(parents=True,exist_ok=True)
    file=OUT/(channel+'.json')
    with file.with_suffix('.lock').open('a+b') as lock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
        except OSError:
            return
        try:
            now=datetime.now(timezone.utc).isoformat(timespec='seconds')
            last=read(file,{})
            try:
                token=access_token(channel)
                inventory=api_inventory(token,channel) if token else public_inventory(channel)
                prev_by_id={v.get('id'):v for v in (last.get('videos') or []) if isinstance(v,dict) and v.get('id')}
                for row in inventory.get('videos') or []:
                    prev=prev_by_id.get(row.get('id'))
                    if prev:
                        if row.get('duration_s') is None and prev.get('duration_s') is not None:
                            row['duration_s']=prev['duration_s']
                        if row.get('is_short') is None and prev.get('is_short') is not None:
                            row['is_short']=prev['is_short']
                episodes=read(ROOT/'production/state.json',{}).get('episodes',[]) if channel==CHANNEL else []
                progress=reconcile(last,inventory,now,episodes)
                doc=dict(inventory,**progress,at=now,error=None)
            except Exception as err:
                doc=dict(last,error=str(err) if isinstance(err,GoogleError) else 'Lần đọc YouTube gặp lỗi mạng hoặc nguồn chưa sẵn sàng.')
            doc.update(channel=channel,attempt=now)
            atomic(file,json.dumps(doc,ensure_ascii=False).encode())
            return not doc.get('error')
        finally:
            lock.seek(0)
            msvcrt.locking(lock.fileno(),msvcrt.LK_UNLCK,1)

if __name__=='__main__':
    ids=[CHANNEL,*connected_ids(),*read(DATA/'channel-links.json',{}).values()]
    reg=read(DATA/'channel-registry.json',{})
    for entry in (reg.get('channels') or {}).values():
        if isinstance(entry,dict) and entry.get('youtubeId') and not entry.get('archived') and not entry.get('removedFromApp'):
            ids.append(entry['youtubeId'])
    for cp in (ROOT/'production/channels').glob('*/checkpoint.json'):
        channel=read(cp,{}).get('youtube_channel_id')
        if channel: ids.append(channel)
    failed=False
    selected=sys.argv[1:] or list(dict.fromkeys(ids))
    if any(channel not in ids for channel in selected): sys.exit(2)
    for channel in selected:
        if observe(channel) is False: failed=True
    sys.exit(1 if failed else 0)
