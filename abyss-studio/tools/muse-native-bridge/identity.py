"""Stable identities shared by the native bridge and persisted receipts."""
import re


def profile_key(directory):
    if directory == 'Default':
        return 'pc-chrome-default'
    if not re.fullmatch(r'Profile \d+', directory):
        raise ValueError('Expected an existing native Chrome profile directory')
    return 'pc-chrome-profile-' + directory.split(' ')[1]


def identity(manifest, job):
    episode = manifest['episode']
    version = manifest.get('attempt_version', 'native-pc-v1')
    profile = job.get('profile_key', manifest['profile_key'])
    if not re.fullmatch(r'D\d{3}', episode):
        raise ValueError('Invalid episode')
    if not re.fullmatch(r'M(?:0[1-9]|[1-9]\d)', job['id']):
        raise ValueError('Invalid scene')
    if not re.fullmatch(r'native-pc-v[1-9]\d*', version):
        raise ValueError('Invalid attempt version')
    if not re.fullmatch(r'pc-chrome-(?:default|profile-\d+)', profile):
        raise ValueError('Invalid native profile key')
    legacy = episode == 'D002' and version == 'native-pc-v1' and profile == 'pc-chrome-profile-30'
    marker = f"Abyss {episode} {job['id']} {version}" + ('' if legacy else f' {profile}')
    key = job['id'] if legacy else ':'.join((episode, job['id'], version, profile))
    return {'key': key, 'marker': marker, 'profile_key': profile, 'version': version, 'episode': episode}
