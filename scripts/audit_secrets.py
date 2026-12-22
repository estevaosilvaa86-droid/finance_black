"""Procura senhas e chaves nos arquivos e em todos os commits do Git, sem mostrar
o valor encontrado: `python -m scripts.audit_secrets`."""
import re
import subprocess
from pathlib import Path

from dotenv import dotenv_values
from sqlalchemy.engine import make_url


TEMPLATES = (
    rb'-----BEGIN [A-Z ]*PRIVATE KEY-----',
    rb'\bgh[pousr]_[A-Za-z0-9]{20,}',
    rb'\b(?:npg_|rnd_)[A-Za-z0-9_]{10,}',
    rb'\bAKIA[A-Z0-9]{16}\b',
)


def git(*args):
    return subprocess.check_output(['git', *args])


def possible_secret(content, known):
    return any(secret in content for secret in known) or any(
        re.search(pattern, content) for pattern in TEMPLATES
    )


def main():
    config = dotenv_values('.env')
    known = set()
    for name, value in config.items():
        if not value:
            continue
        if name.endswith('DATABASE_URL'):
            password = make_url(value).password
            if password:
                known.add(password.encode())
        elif name.endswith(('_SECRET', '_API_KEY', '_TOKEN', '_ENCRYPTION_KEY')):
            known.add(value.encode())
    findings = []
    revisions = git('rev-list', '--all').splitlines()
    for revision in revisions:
        for filename in filter(None, git('ls-tree', '-r', '--name-only', '-z', revision).split(b'\0')):
            if possible_secret(git('show', revision + b':' + filename), known):
                findings.append((revision[:7].decode(), filename.decode('utf-8', errors='replace')))
    for filename in filter(None, git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split(b'\0')):
        path = Path(filename.decode('utf-8'))
        if path.is_file() and possible_secret(path.read_bytes(), known):
            findings.append(('working tree', str(path)))
    for rev, path in findings:
        print(f'Possível segredo em {rev} — {path}')
    print(f'{len(revisions)} commits revisados. Ocorrências sinalizadas: {len(findings)}.')
    return bool(findings)


if __name__ == '__main__':
    raise SystemExit(main())
