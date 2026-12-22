"""Backup e restauração reais entre dois bancos de um PostgreSQL descartável, e a
inicialização em modo de produção com uma conta já existente."""
import os
import secrets
import socket
import subprocess
import tempfile
import time
from pathlib import Path

import psycopg
from cryptography.fernet import Fernet
from sqlalchemy import text

from scripts.backup_postgres import backup, binary, restore
from app.database import initialize_database, make_engine


def main():
    with tempfile.TemporaryDirectory(prefix='finance-backup-test-') as tmp:
        folder = Path(tmp)
        cluster = folder / 'cluster'
        pw = folder / 'password'
        secret = secrets.token_hex(24)
        pw.write_text(secret + '\n', encoding='ascii')
        flags = {'creationflags': subprocess.CREATE_NO_WINDOW} if os.name == 'nt' else {}
        quiet = {'stdout': subprocess.DEVNULL, 'stderr': subprocess.DEVNULL, **flags}
        subprocess.run([
            binary('initdb'), '-D', str(cluster), '-U', 'finance_test',
            '--auth=scram-sha-256', '--pwfile', str(pw), '--locale=C', '--encoding=UTF8',
        ], check=True, timeout=60, **quiet)
        pw.unlink()
        with socket.socket() as reservation:
            reservation.bind(('127.0.0.1', 0))
            port = reservation.getsockname()[1]
        base = f'postgresql://finance_test:{secret}@127.0.0.1:{port}/'
        with (folder / 'pg.log').open('wb') as log:
            server = subprocess.Popen(
                [binary('postgres'), '-D', str(cluster), '-h', '127.0.0.1', '-p', str(port)],
                stdout=log, stderr=log, **flags,
            )
            try:
                for _ in range(40):
                    try:
                        with psycopg.connect(base + 'postgres', connect_timeout=2, autocommit=True) as conn:
                            conn.execute('CREATE DATABASE finance_source')
                            conn.execute('CREATE DATABASE finance_restore')
                        break
                    except psycopg.OperationalError:
                        if server.poll() is not None:
                            raise RuntimeError('O PostgreSQL descartável falhou na inicialização.') from None
                        time.sleep(.25)
                else:
                    raise RuntimeError('O PostgreSQL descartável não iniciou a tempo.')
                verify_backup(base, folder)
                verify_deploy(base + 'postgres')
            finally:
                if server.poll() is None:
                    subprocess.run([binary('pg_ctl'), 'stop', '-D', str(cluster), '-m', 'fast', '-w', '-t', '10'],
                                   timeout=15, **quiet)
                    if server.poll() is None:
                        server.terminate()
                    server.wait(timeout=10)


def verify_backup(base, folder):
    source, target = base + 'finance_source', base + 'finance_restore'
    origin = make_engine(source)
    recovery = make_engine(target)
    sample = {'email':'fixture@example.test', 'password':'mock-hash', 'data':'{"Metas":[{"Objetivo":"Reserva fictícia"}]}'}
    key = Fernet.generate_key()
    archive = folder / 'fixture.backup'
    try:
        initialize_database(origin)
        with origin.begin() as conn:
            conn.execute(text('INSERT INTO accounts VALUES (:email,:password,:data)'), sample)
            conn.execute(text("INSERT INTO sessions VALUES ('test-token',:email,'2040-01-01')"), sample)
            conn.execute(text("INSERT INTO auth_attempts VALUES ('test-key',0,1)"))
        backup(source, key, archive)
        encrypted = archive.read_bytes()
        assert not encrypted.startswith(b'PGDMP') and b'fixture@example.test' not in encrypted

        def rejected(call, message):
            try:
                call()
            except ValueError as error:
                assert message in str(error), str(error)
            else:
                raise AssertionError('A operação deveria ter sido recusada.')

        rejected(lambda: backup(source, key, archive), 'já existe')
        rejected(lambda: restore(target, Fernet.generate_key(), archive), 'chave')
        altered = folder / 'altered.backup'
        altered.write_bytes(bytes([encrypted[0] ^ 1]) + encrypted[1:])
        rejected(lambda: restore(target, key, altered), 'alterado')
        rejected(lambda: restore(source, key, archive, protected=(source,)), 'separado')

        restore(target, key, archive, protected=(source,))
        with recovery.connect() as conn:
            assert dict(conn.execute(text('SELECT email,password,data FROM accounts')).mappings().one()) == sample
            assert conn.execute(text('SELECT count(*) FROM sessions')).scalar_one() == 0
            assert conn.execute(text('SELECT count(*) FROM auth_attempts')).scalar_one() == 0
        rejected(lambda: restore(target, key, archive), 'vazio')
        with recovery.connect() as conn:
            assert conn.execute(text('SELECT count(*) FROM accounts')).scalar_one() == 1
        print('pg_dump e pg_restore reais: conta e dados idênticos; sessões excluídas; chave incorreta, corrupção e sobrescrita recusadas.')
    finally:
        origin.dispose()
        recovery.dispose()


def verify_deploy(url):
    """Inicia o app como em produção, num banco descartável com uma conta existente."""
    from unittest.mock import patch
    from fastapi.testclient import TestClient
    from app.security import hash_password

    old = make_engine(url)
    initialize_database(old)
    existing = {'email': 'existing@example.test', 'password': 'existing test password'}
    payload = {'Metas': [{'Objetivo': 'Reserva', 'Valor alvo': 100, 'Valor guardado': 50}]}
    import json
    with old.begin() as conn:
        conn.execute(text('INSERT INTO accounts(email,password,data) VALUES (:email,:password,:data)'),
                     dict(email=existing['email'], password=hash_password(existing['password']), data=json.dumps(payload)))
    old.dispose()
    origin = 'https://app.example.test'
    headers = {'Origin': origin}
    with patch.dict(os.environ, DATABASE_URL=url, APP_ENV='production', APP_ORIGIN=origin,
                    COOKIE_SECURE='true', REGISTRATION_ENABLED='true'):
        import main
        from app import config, core
        assert config.engine.url.database == 'postgres' and config.engine.url.host == '127.0.0.1'
        try:
            with TestClient(main.app, base_url=origin, headers=headers) as client:
                assert client.get('/api/health').status_code == 200
                assert client.get('/api/config').json()['registration_enabled']
                assert client.post('/api/login', json=existing).status_code == 200
                assert client.get('/api/data').json() == payload
                assert client.post('/api/logout').status_code == 200
                new = {'email':'new@example.test', 'password':'second test password'}
                with patch.object(core, 'password_is_breached', return_value=False):
                    assert client.post('/api/register', json=new).status_code == 200
                    assert client.post('/api/register', json=dict(new, email=existing['email'])).status_code == 200
                assert client.post('/api/login', json=new).status_code == 200
                assert client.get('/api/data').json() == {}
                assert client.post('/api/logout').status_code == 200
                assert client.post('/api/login', json=existing).status_code == 200
                assert client.get('/api/data').json() == payload
        finally:
            config.engine.dispose()
    print('Produção: inicialização, conta existente, cadastro e isolamento passaram.')


if __name__ == '__main__':
    main()
