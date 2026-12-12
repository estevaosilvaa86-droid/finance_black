from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url


def make_engine(database_url=None):
    if database_url is None:
        database_url = f'sqlite:///{Path(__file__).resolve().with_name("finance.db").as_posix()}'
    url = make_url(database_url)
    if url.drivername in {'postgres', 'postgresql'}:
        url = url.set(drivername='postgresql+psycopg')
    return create_engine(url, pool_pre_ping=True, hide_parameters=True)


def initialize_database(engine):
    with engine.begin() as c:
        c.execute(
            text(
                'CREATE TABLE IF NOT EXISTS accounts (email VARCHAR(254) PRIMARY KEY, password TEXT NOT NULL, data TEXT NOT NULL DEFAULT \'{}\')'
            )
        )
        c.execute(
            text(
                'CREATE TABLE IF NOT EXISTS sessions (token VARCHAR(64) PRIMARY KEY, email VARCHAR(254) NOT NULL REFERENCES accounts(email), expires VARCHAR(40) NOT NULL)'
            )
        )
        c.execute(text(
            'CREATE TABLE IF NOT EXISTS auth_attempts ('
            'attempt_key VARCHAR(64) NOT NULL, window_start BIGINT NOT NULL, '
            'attempts INTEGER NOT NULL, PRIMARY KEY (attempt_key, window_start))'
        ))
        c.execute(text(
            'CREATE INDEX IF NOT EXISTS auth_attempts_window_idx ON auth_attempts (window_start)'
        ))
