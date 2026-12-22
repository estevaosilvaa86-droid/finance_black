"""Aplica a migração de estrutura (só adiciona tabelas e colunas; não apaga dados).

Uso, com a URL do DONO do banco (não a do usuário restrito da aplicação):

    MIGRATION_DATABASE_URL=postgresql://... python -m scripts.migrate_schema           # mostra o que falta
    MIGRATION_DATABASE_URL=postgresql://... python -m scripts.migrate_schema --apply   # aplica

Faça o backup antes (scripts/backup_postgres.py). A URL nunca é exibida.
"""
import argparse
import os

from dotenv import load_dotenv
from sqlalchemy.exc import SQLAlchemyError

from app.database import initialize_database, make_engine, pending_migrations


def main():
    parser = argparse.ArgumentParser(description='Aplica a migração de estrutura do Finance Dev Core.')
    parser.add_argument('--apply', action='store_true', help='Aplica os comandos pendentes.')
    args = parser.parse_args()
    load_dotenv()
    url = os.getenv('MIGRATION_DATABASE_URL', '').strip()
    if not url:
        parser.error('Defina MIGRATION_DATABASE_URL com a URL do dono do banco.')
    engine = make_engine(url)
    try:
        statements = pending_migrations(engine)
        if not statements:
            print('Nada a fazer: a estrutura já está atualizada.')
            return
        print('Comandos pendentes:')
        for statement in statements:
            print('  ' + statement)
        if not args.apply:
            print('\nNada foi alterado. Rode de novo com --apply depois do backup.')
            return
        initialize_database(engine)
        print('\nMigração aplicada. Pendentes agora: %d.' % len(pending_migrations(engine)))
    except SQLAlchemyError as error:
        parser.exit(1, f'Falha na migração ({type(error).__name__}). Nada foi confirmado.\n')
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
