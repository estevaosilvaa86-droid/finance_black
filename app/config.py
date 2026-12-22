"""Lê as variáveis de ambiente, confere as exigências de produção e abre o banco.

Os outros módulos leem estes valores como `config.nome`, então um teste pode
trocar um valor num único lugar.
"""
import logging
import os
from urllib.parse import urlsplit

from dotenv import load_dotenv

from app.database import initialize_database, make_engine

load_dotenv()
production = os.getenv('APP_ENV', 'development').strip().lower() == 'production'
configured_origin = os.getenv('APP_ORIGIN', '').strip().rstrip('/')
secure = os.getenv('COOKIE_SECURE', 'false').lower() == 'true'
registration_enabled = os.getenv(
    'REGISTRATION_ENABLED', 'false' if production else 'true'
).strip().lower() == 'true'
screen_passwords = production or os.getenv('SCREEN_PASSWORDS', 'true').lower() == 'true'
logger = logging.getLogger('uvicorn.error')
session_seconds = 43200
session_idle_seconds = max(5, int(os.getenv('SESSION_IDLE_MINUTES', '30'))) * 60
session_touch_seconds = 60
rate_window = 900
# Cabeçalho com o IP real do visitante, preenchido pela borda da hospedagem
# (no Render: True-Client-IP, definido pelo Cloudflare). Vazio = IP da conexão.
client_ip_header = os.getenv('CLIENT_IP_HEADER', '').strip()


if production:
    parsed_origin = urlsplit(configured_origin)
    if (
        parsed_origin.scheme != 'https'
        or not parsed_origin.hostname
        or parsed_origin.username is not None
        or parsed_origin.path
        or parsed_origin.query
        or parsed_origin.fragment
        or not secure
    ):
        raise RuntimeError('Produção exige APP_ORIGIN em HTTPS e COOKIE_SECURE=true.')

engine = make_engine(os.getenv('DATABASE_URL'))
if production and engine.dialect.name != 'postgresql':
    raise RuntimeError('Produção exige DATABASE_URL com PostgreSQL.')
initialize_database(engine)
