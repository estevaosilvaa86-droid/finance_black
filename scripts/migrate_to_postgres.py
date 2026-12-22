"""Copia contas de um SQLite antigo para o PostgreSQL, sem sobrescrever:
`python -m scripts.migrate_to_postgres ARQUIVO.db`."""
import argparse
import os
import sqlite3
from contextlib import closing
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.database import initialize_database, make_engine


def copy_accounts(source_path, destination):
    source_uri = source_path.resolve().as_uri() + '?mode=ro'
    with closing(sqlite3.connect(source_uri, uri=True)) as source:
        rows = source.execute('SELECT email, password, data FROM accounts')
        copied = 0
        with destination.begin() as conn:
            for email, password, data in rows:
                account = {'email': email, 'password': password, 'data': data}
                result = conn.execute(
                    text(
                        'INSERT INTO accounts (email, password, data) '
                        'VALUES (:email, :password, :data) '
                        'ON CONFLICT (email) DO NOTHING'
                    ),
                    account,
                )
                if result.rowcount:
                    copied += 1
                    continue
                existing = conn.execute(
                    text('SELECT password, data FROM accounts WHERE email=:email'),
                    {'email': email},
                ).one()
                if tuple(existing) != (password, data):
                    raise ValueError('Conta divergente no destino. A cópia foi revertida.')
    return copied


def main():
    parser = argparse.ArgumentParser(
        description='Copia contas e dashboards do SQLite para PostgreSQL.'
    )
    parser.add_argument('source', type=Path, help='Caminho para o arquivo SQLite.')
    args = parser.parse_args()
    load_dotenv()
    database_url = os.getenv('DATABASE_URL')
    if not database_url:
        parser.error('Configure DATABASE_URL com o endereço do PostgreSQL.')
    try:
        destination = make_engine(database_url)
        try:
            if destination.dialect.name != 'postgresql':
                parser.error('DATABASE_URL precisa apontar para PostgreSQL.')
            initialize_database(destination)
            copied = copy_accounts(args.source, destination)
        finally:
            destination.dispose()
    except (sqlite3.Error, SQLAlchemyError, ImportError) as exc:
        parser.exit(1, f'Falha na migração ({type(exc).__name__}). Confira origem e destino.\n')
    except ValueError as exc:
        parser.exit(1, f'{exc}\n')
    print(f'Migração concluída. Contas copiadas: {copied}.')


if __name__ == '__main__':
    main()
