#!/usr/bin/env python3
"""Деплой готовой статики на удалённый сервер по SSH с бэкапом и сверкой SHA-256."""
import argparse
import hashlib
import json
import os
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

REMOTE = r'''
import hashlib, json, os, pwd, shutil, tempfile
from pathlib import Path
stage = Path(STAGE)
live = Path(LIVE_DIR)
info = json.loads((stage / 'build-info.json').read_text())
def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()
for name, expected in info['files_sha256'].items():
    source = stage / name
    if source.is_symlink() or not source.is_file() or not source.resolve().is_relative_to(stage.resolve()):
        raise RuntimeError('Некорректный путь artifact: ' + name)
    if digest(source) != expected: raise RuntimeError('Upload SHA mismatch: ' + name)
if live.is_symlink() or not live.is_dir(): raise RuntimeError('Неожиданный DocumentRoot')
backup = Path(BACKUP_DIR) / JOB
backup.parent.mkdir(exist_ok=True)
shutil.copytree(live, backup, symlinks=True)
backup_hashes = {str(p.relative_to(backup)): digest(p) for p in backup.rglob('*') if p.is_file()}
live_hashes = {str(p.relative_to(live)): digest(p) for p in live.rglob('*') if p.is_file()}
if backup_hashes != live_hashes: raise RuntimeError('Backup SHA mismatch')
owner = pwd.getpwnam(OWNER)
def publish(source):
    # Хэшированные assets сначала; входные документы и marker — последними.
    order = {'gerber-bridge.js': 1, 'demo.html': 2, 'index.html': 3, 'build-info.json': 4}
    files = sorted((p for p in source.rglob('*') if p.is_file()),
                   key=lambda p: (order.get(str(p.relative_to(source)), 0), str(p.relative_to(source))))
    for p in files:
        target = live / p.relative_to(source)
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=target.parent, prefix='.gerber-viewer-', delete=False) as f:
            tmp = Path(f.name)
            f.write(p.read_bytes())
            f.flush(); os.fsync(f.fileno())
            os.fchmod(f.fileno(), 0o644); os.fchown(f.fileno(), owner.pw_uid, owner.pw_gid)
        os.replace(tmp, target)
try:
    publish(stage)
    for name, expected in info['files_sha256'].items():
        if digest(live / name) != expected: raise RuntimeError('Live SHA mismatch: ' + name)
    if (live / 'build-info.json').read_bytes() != (stage / 'build-info.json').read_bytes():
        raise RuntimeError('Build marker mismatch')
except Exception:
    publish(backup)
    raise
print(json.dumps({'backup': str(backup), 'source_commit': info['source_commit'],
                  'verified_files': len(info['files_sha256']), 'document_root': str(live)}))
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--revision', required=True, help='Проверенный Git SHA источников')
    args = parser.parse_args()
    if not re.fullmatch(r'[0-9a-f]{40}', args.revision):
        parser.error('Нужен полный Git SHA')
    ssh_host = os.environ.get('DEPLOY_SSH_HOST', '').strip()
    if not ssh_host:
        parser.error('Задайте переменную окружения DEPLOY_SSH_HOST (например, user@your-server)')
    stage_prefix = os.environ.get('DEPLOY_REMOTE_STAGE_PREFIX', '/tmp/gerber-viewer-dist-')
    live_dir = os.environ.get('DEPLOY_LIVE_DIR', '/var/www/gerber-viewer')
    backup_dir = os.environ.get('DEPLOY_BACKUP_DIR', '/var/www/gerber-viewer-backups')
    owner = os.environ.get('DEPLOY_OWNER', 'www-data')
    ssh = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', ssh_host]
    if subprocess.check_output(['jj', 'diff', '--summary'], cwd=ROOT, text=True).strip():
        parser.error('Перед деплоем зафиксируйте рабочие изменения')
    revision = subprocess.check_output(['jj', '--ignore-working-copy', 'log', '-r', '@-',
                                        '--no-graph', '-T', 'commit_id'], cwd=ROOT, text=True).strip()
    if revision != args.revision:
        parser.error('Revision не совпадает с проверенным родительским коммитом workspace')
    dist = ROOT / 'app/dist'
    if not (dist / 'index.html').is_file():
        parser.error('Сначала выполните npm run build')
    # Vite копирует public целиком, включая локальные неотслеживаемые файлы.
    # Для публикуемого artifact разрешены только public-файлы данного коммита.
    tracked = set(subprocess.check_output(['git', 'ls-tree', '-r', '--name-only', '-z',
                                         args.revision, '--', 'app/public'], cwd=ROOT).decode().split('\0'))
    for p in (ROOT / 'app/public').rglob('*'):
        if p.is_file() and p.relative_to(ROOT).as_posix() not in tracked:
            copied = dist / p.relative_to(ROOT / 'app/public')
            if copied.is_file(): copied.unlink()
    now = datetime.now(timezone.utc)
    job = now.strftime('%Y%m%dT%H%M%SZ') + '-' + args.revision[:12]
    hashes = {p.relative_to(dist).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
              for p in sorted(dist.rglob('*')) if p.is_file() and p.name != 'build-info.json'}
    info = {'source_commit': args.revision, 'built_at_utc': now.isoformat(), 'files_sha256': hashes}
    (dist / 'build-info.json').write_text(json.dumps(info, indent=2) + '\n')
    stage = stage_prefix + job
    subprocess.run(['rsync', '-az', '--checksum', '-e', 'ssh -o BatchMode=yes -o ConnectTimeout=10',
                    str(dist) + '/', ssh_host + ':' + stage + '/'], check=True, timeout=120)
    code = (
        'STAGE=' + repr(stage) + '\n'
        'JOB=' + repr(job) + '\n'
        'LIVE_DIR=' + repr(live_dir) + '\n'
        'BACKUP_DIR=' + repr(backup_dir) + '\n'
        'OWNER=' + repr(owner) + '\n'
        + REMOTE
    )
    subprocess.run(ssh + ['sudo -n python3 -'], input=code, text=True, check=True, timeout=120)
    print('Деплой файлов проверен; далее необходим внешний HTTPS/browser smoke.')


if __name__ == '__main__':
    main()
