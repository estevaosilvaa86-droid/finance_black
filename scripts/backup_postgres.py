"""Backup cifrado do PostgreSQL e restauração num banco vazio:
`python -m scripts.backup_postgres backup|restore ARQUIVO.backup`."""
import argparse
import os
import shutil
import subprocess
from pathlib import Path
from threading import Timer
from tempfile import NamedTemporaryFile

from cryptography.fernet import Fernet, InvalidToken
from dotenv import dotenv_values
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError, SQLAlchemyError

from app.database import make_engine

MAX_ARCHIVE = 64 * 1024 * 1024
MAX_ENCRYPTED = (MAX_ARCHIVE + 128) * 4 // 3 + 16
TIMEOUT = 180
OPTIONS = {
    'sslmode': 'PGSSLMODE', 'sslrootcert': 'PGSSLROOTCERT',
    'channel_binding': 'PGCHANNELBINDING',
}


def binary(name):
    directory = os.getenv('PG_BIN_DIR')
    program = Path(directory, name + ('.exe' if os.name == 'nt' else '')) if directory else shutil.which(name)
    if not program or not Path(program).is_file():
        raise ValueError(f'Configure PG_BIN_DIR ou disponibilize {name} no PATH.')
    return str(program)


def connection_config(dsn):
    url = make_url(dsn)
    if url.get_backend_name() not in {'postgres', 'postgresql'} or not all((url.host, url.database, url.username)):
        raise ValueError('Informe uma URL PostgreSQL com host, usuário e banco.')
    if set(url.query) - OPTIONS.keys():
        raise ValueError('A URL contém opções que a rotina de backup não reconhece.')
    if url.host not in {'127.0.0.1', 'localhost', '::1'} and url.query.get('sslmode') != 'verify-full':
        raise ValueError('Conexões remotas exigem sslmode=verify-full e uma CA confiável.')
    if any(not isinstance(value, str) for value in url.query.values()):
        raise ValueError('As opções da URL precisam ter um único valor.')
    return url


def connection_env(url):
    prefixes = ('PG', 'BACKUP_', 'NEON_', 'PLUGGY_', 'RENDER_')
    env = {
        key: value for key, value in os.environ.items()
        if not key.upper().startswith(prefixes) and key.upper() != 'DATABASE_URL'
    }
    env.update({
        'PGHOST': url.host, 'PGPORT': str(url.port or 5432), 'PGDATABASE': url.database,
        'PGUSER': url.username, 'PGPASSWORD': url.password or '', 'PGCONNECT_TIMEOUT': '10',
    })
    env.update({OPTIONS[key]: value for key, value in url.query.items()})
    return env


def new_archive(url):
    command = [
        binary('pg_dump'), '--no-password', '--format=custom', '--no-owner', '--no-privileges',
        '--table=public.*', '--exclude-table-data=public.sessions',
        '--exclude-table-data=public.auth_attempts',
        '--exclude-table-data=public.password_reset_tokens',
    ]
    with subprocess.Popen(command, env=connection_env(url), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as run:
        timer = Timer(TIMEOUT, run.kill)
        timer.start()
        try:
            archive = run.stdout.read(MAX_ARCHIVE + 1)
            if len(archive) > MAX_ARCHIVE:
                raise ValueError('O backup excede o limite de 64 MiB deste utilitário.')
            if run.wait() != 0 or not archive.startswith(b'PGDMP'):
                raise ValueError('pg_dump falhou. Confira versão, credenciais e conectividade.')
            return archive
        finally:
            timer.cancel()
            if run.poll() is None:
                run.kill()


def backup(dsn, key, output):
    cipher = Fernet(key)
    if output.suffix != '.backup':
        raise ValueError('Use a extensão .backup para o arquivo criptografado.')
    if output.exists():
        raise ValueError('O arquivo de destino já existe.')
    encrypted = cipher.encrypt(new_archive(connection_config(dsn)))
    temporary = None
    try:
        with NamedTemporaryFile(dir=output.parent, prefix='.finance-', suffix='.backup', delete=False) as file:
            temporary = Path(file.name)
            file.write(encrypted)
            file.flush()
            os.fsync(file.fileno())
        os.link(temporary, output)
    except FileExistsError:
        raise ValueError('O arquivo de destino já existe.') from None
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def identity(url):
    host = 'loopback' if url.host in {'localhost', '127.0.0.1', '::1'} else url.host.lower()
    return host, url.port or 5432, url.database


def restore(dsn, key, source, protected=()):
    url = connection_config(dsn)
    if any(identity(url) == identity(make_url(item)) for item in protected if item):
        raise ValueError('Use um banco vazio e separado dos bancos configurados para a aplicação.')
    with source.open('rb') as file:
        encrypted = file.read(MAX_ENCRYPTED + 1)
    if len(encrypted) > MAX_ENCRYPTED:
        raise ValueError('O arquivo ultrapassa o limite do utilitário.')
    try:
        archive = Fernet(key).decrypt(encrypted)
    except InvalidToken:
        raise ValueError('Arquivo alterado, inválido ou chave de backup incorreta.') from None
    if not archive.startswith(b'PGDMP') or len(archive) > MAX_ARCHIVE:
        raise ValueError('Arquivo de backup inválido.')
    engine = make_engine(url.update_query_dict({'connect_timeout':'10'}))
    try:
        with engine.connect() as connection:
            existing = connection.execute(text(
                "SELECT EXISTS(SELECT 1 FROM pg_tables "
                "WHERE schemaname NOT IN ('pg_catalog', 'information_schema'))"
            )).scalar_one()
            if existing:
                raise ValueError('O PostgreSQL de teste precisa estar vazio.')
    finally:
        engine.dispose()

    restored = subprocess.run([
        binary('pg_restore'), '--no-password', '--single-transaction', '--exit-on-error',
        '--no-owner', '--no-privileges', '--dbname', url.database,
    ], input=archive, env=connection_env(url), stdout=subprocess.DEVNULL,
       stderr=subprocess.DEVNULL, timeout=TIMEOUT)
    if restored.returncode:
        raise ValueError('pg_restore falhou e a transação não foi confirmada.')


def main():
    parser = argparse.ArgumentParser(description='Backup criptografado e restauração de teste do Finance DevCore.')
    parser.add_argument('operation', choices=['backup', 'restore'])
    parser.add_argument('archive', type=Path)
    args = parser.parse_args()
    config = {**dotenv_values('.env'), **os.environ}
    key = config.get('BACKUP_ENCRYPTION_KEY')
    name = 'BACKUP_DATABASE_URL' if args.operation == 'backup' else 'BACKUP_RESTORE_URL'
    if not key or not config.get(name):
        parser.error(f'Configure BACKUP_ENCRYPTION_KEY e {name}.')
    try:
        if args.operation == 'backup':
            backup(config[name], key, args.archive)
        else:
            restore(config[name], key, args.archive, protected=(
                config.get('BACKUP_DATABASE_URL'), config.get('DATABASE_URL'), config.get('NEON_DATABASE_URL'),
            ))
    except ArgumentError:
        parser.exit(1, 'Configuração do PostgreSQL inválida.\n')
    except ValueError as error:
        parser.exit(1, str(error) + '\n')
    except (OSError, SQLAlchemyError, subprocess.TimeoutExpired):
        parser.exit(1, 'Operação interrompida. Confira a conexão, arquivo e ferramentas PostgreSQL.\n')
    print('Backup criptografado criado.' if args.operation == 'backup' else 'Restauração de teste concluída.')


if __name__ == '__main__':
    main()
