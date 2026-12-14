import hashlib
import json
import logging
import os
import re
import secrets
from time import time
from pathlib import Path
from urllib.parse import urlsplit
from datetime import datetime, timedelta, timezone
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from dotenv import load_dotenv

from database import initialize_database, make_engine
from security import (
    PasswordCapacityError, RequestSecurity, hash_password, password_is_breached, verify_password,
)

load_dotenv()
production = os.getenv('APP_ENV', 'development').strip().lower() == 'production'
configured_origin = os.getenv('APP_ORIGIN', '').strip().rstrip('/')
secure = os.getenv('COOKIE_SECURE', 'false').lower() == 'true'
registration_enabled = os.getenv(
    'REGISTRATION_ENABLED', 'false' if production else 'true'
).strip().lower() == 'true'
screen_passwords = production or os.getenv('SCREEN_PASSWORDS', 'true').lower() == 'true'
logger = logging.getLogger('uvicorn.error')
email_pattern = re.compile(r'[^@\s\x00]+@[^@\s\x00]+\.[^@\s\x00]+')
session_pattern = re.compile(r'[A-Za-z0-9_-]{43}')
session_seconds = 43200
rate_window = 900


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
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, debug=False)
app.add_middleware(RequestSecurity, origin=configured_origin, secure=secure)


@app.exception_handler(RequestValidationError)
async def invalid_request(request, error):
    return JSONResponse({'detail': 'Dados inválidos.'}, status_code=422)


@app.exception_handler(PasswordCapacityError)
async def authentication_busy(request, error):
    logger.warning('authentication_capacity_reached')
    return JSONResponse({'detail': 'Tente novamente em instantes.'}, status_code=503)


@app.exception_handler(SQLAlchemyError)
async def database_error(request, error):
    logger.error('database_failure type=%s', type(error).__name__)
    return JSONResponse({'detail': 'Serviço temporariamente indisponível.'}, status_code=503)



class Credentials(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=6, max_length=128)


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def session_key(request):
    token = request.cookies.get('fb_session', '')
    return digest(token) if session_pattern.fullmatch(token) else None


def limit_attempts(scope, key, limit):
    now = int(time())
    window = now - now % rate_window
    params = {'key': digest(f'{scope}:{key}'), 'window': window, 'limit': limit + 1}
    with engine.begin() as conn:
        conn.execute(text('DELETE FROM auth_attempts WHERE window_start < :window'), {'window': window})
        count = conn.execute(text(
            'INSERT INTO auth_attempts (attempt_key, window_start, attempts) '
            'VALUES (:key, :window, 1) '
            'ON CONFLICT (attempt_key, window_start) DO UPDATE '
            'SET attempts=auth_attempts.attempts+1 WHERE auth_attempts.attempts < :limit '
            'RETURNING attempts'
        ), params).scalar_one_or_none()
    if count is None or count > limit:
        logger.warning('authentication_rate_limited scope=%s', scope)
        raise HTTPException(429, 'Muitas tentativas.', headers={'Retry-After': str(window + rate_window - now)})


def user(request):
    key = session_key(request)
    if key is None:
        raise HTTPException(401, 'Faça login')
    with engine.connect() as c:
        row = c.execute(
            text('SELECT email FROM sessions WHERE token=:t AND expires>:n'),
            {'t': key, 'n': datetime.now(timezone.utc).isoformat()},
        ).first()
    if not row:
        raise HTTPException(401, 'Faça login')
    return row[0]


@app.get('/api/health')
def health():
    try:
        with engine.connect() as connection:
            connection.execute(text('SELECT 1'))
    except SQLAlchemyError:
        return Response(status_code=503)
    return {'ok': True}


@app.get('/api/config')
def public_config():
    return {'registration_enabled': registration_enabled}


def valid_email(email):
    return len(email) <= 254 and email_pattern.fullmatch(email) and email.isprintable()


def create_account(a: Credentials, *, private=False):
    email = a.email.strip().lower()
    if not valid_email(email):
        raise HTTPException(422, 'E-mail inválido')
    if len(a.password) < 15:
        raise HTTPException(422, 'Use pelo menos 15 caracteres.')
    try:
        a.password.encode()
    except UnicodeError:
        raise HTTPException(422, 'Senha inválida.') from None
    if screen_passwords:
        try:
            breached = password_is_breached(a.password)
        except RuntimeError:
            logger.warning('password_screening_unavailable')
            raise HTTPException(503, 'Serviço temporariamente indisponível.') from None
        if breached:
            raise HTTPException(422, 'Escolha outra senha.')
    password = hash_password(a.password)
    with engine.begin() as conn:
        inserted = conn.execute(text(
            'INSERT INTO accounts(email,password) VALUES(:email,:password) ON CONFLICT (email) DO NOTHING'
        ), {'email': email, 'password': password}).rowcount
    if private:
        if not inserted:
            raise HTTPException(409, 'Conta já cadastrada')
        logger.info('account_provisioned')
    return {'ok': True}


@app.post('/api/register')
def register(a: Credentials, request: Request):
    if not registration_enabled:
        raise HTTPException(403, 'Cadastro público desativado')
    limit_attempts('registration_network', request.client.host if request.client else '', 20)
    return create_account(a)


@app.post('/api/login')
def login(a: Credentials, request: Request, response: Response):
    email = a.email.strip().lower()
    limit_attempts('login_network', request.client.host if request.client else '', 120)
    limit_attempts('login_account', email, 10)
    with engine.connect() as conn:
        stored = conn.execute(
            text('SELECT password FROM accounts WHERE email=:email'), {'email': email}
        ).scalar_one_or_none() if len(email) <= 254 and email.isprintable() and '@' in email else None
    valid, upgrade = verify_password(a.password, stored)
    if not valid:
        logger.warning('login_failed')
        raise HTTPException(401, 'Credenciais inválidas')

    token = secrets.token_urlsafe(32)
    now = datetime.now(timezone.utc)
    previous = session_key(request)
    replacement = hash_password(a.password) if upgrade else stored
    with engine.begin() as conn:
        if upgrade:
            conn.execute(text(
                'UPDATE accounts SET password=:new WHERE email=:email AND password=:old'
            ), {'new': replacement, 'email': email, 'old': stored})
        inserted = conn.execute(text(
            'INSERT INTO sessions(token,email,expires) '
            'SELECT :token,email,:expires FROM accounts WHERE email=:email AND password=:password'
        ), {'token': digest(token), 'email': email, 'password': replacement,
            'expires': (now + timedelta(seconds=session_seconds)).isoformat()}).rowcount
        if inserted != 1:
            raise HTTPException(401, 'Credenciais inválidas')
        conn.execute(text('DELETE FROM sessions WHERE expires<=:now'), {'now': now.isoformat()})
        if previous:
            conn.execute(text('DELETE FROM sessions WHERE token=:token'), {'token': previous})
    response.set_cookie(
        'fb_session', token, httponly=True, secure=secure, samesite='strict',
        max_age=session_seconds, path='/',
    )
    logger.info('login_succeeded')
    return {'ok': True}


@app.post('/api/logout')
def logout(request: Request, response: Response):
    key = session_key(request)
    if key:
        with engine.begin() as conn:
            conn.execute(text('DELETE FROM sessions WHERE token=:token'), {'token': key})
    response.delete_cookie('fb_session', path='/', secure=secure, httponly=True, samesite='strict')
    return {'ok': True}


@app.get('/api/data')
def get_data(request: Request, response: Response):
    email = user(request)
    with engine.connect() as c:
        stored = c.execute(
            text('SELECT data FROM accounts WHERE email=:e'), {'e': email}
        ).scalar_one()
    response.headers['ETag'] = f'"{digest(stored)}"'
    return json.loads(stored)


@app.put('/api/data')
def put_data(data: dict, request: Request, response: Response):
    email = user(request)
    fields = {
        'Salário': {'Descrição', 'Data', 'Valor'},
        'Movimentações': {'Descrição', 'Tipo', 'Categoria', 'Data', 'Valor', 'Status'},
        'Cartões': {
            'Cartão',
            'Descrição',
            'Vencimento',
            'Valor',
            'Status',
            'Pagamento',
        },
        'Contas fixas': {'Descrição', 'Vencimento', 'Valor', 'Status', 'Pagamento'},
        'Dívidas': {'Credor', 'Vencimento', 'Valor', 'Status', 'Pagamento'},
        'Metas': {'Objetivo', 'Valor alvo', 'Valor guardado'},
        'Investimentos': {'Ativo', 'Valor aplicado', 'Valor atual'},
    }
    from decimal import Decimal, InvalidOperation
    from datetime import date

    try:
        for k, rows in data.items():
            if k not in fields or not isinstance(rows, list) or len(rows) > 10000:
                raise ValueError()
            for r in rows:
                if (
                    not isinstance(r, dict)
                    or not set(r) <= fields[k]
                    or not (fields[k] - {'Pagamento', 'Status'}) <= set(r)
                ):
                    raise ValueError()
                for f, v in r.items():
                    if type(v) not in (str, int, float) or len(str(v)) > 500:
                        raise ValueError()
                    if f.startswith('Valor'):
                        n = Decimal(str(v))
                        if not n.is_finite() or n < 0 or n > 100000000000:
                            raise ValueError()
                    if f in ('Data', 'Vencimento', 'Pagamento'):
                        date.fromisoformat(v)
                    if f == 'Status' and v not in ('Pago', 'Pendente'):
                        raise ValueError()
                    if f == 'Tipo' and v not in ('Receita', 'Despesa'):
                        raise ValueError()
    except (ValueError, TypeError, InvalidOperation):
        raise HTTPException(422, 'Dados inválidos')
    try:
        serialized = json.dumps(data, ensure_ascii=False, allow_nan=False)
        serialized.encode('utf-8')
    except (ValueError, UnicodeError):
        raise HTTPException(422, 'Dados inválidos')
    expected = request.headers.get('if-match')
    if expected is None:
        raise HTTPException(428, 'Atualize o dashboard antes de salvar.')
    with engine.begin() as c:
        current = c.execute(
            text('SELECT data FROM accounts WHERE email=:email'), {'email': email}
        ).scalar_one()
        if expected != f'"{digest(current)}"':
            raise HTTPException(412, 'O dashboard foi atualizado em outra sessão')
        result = c.execute(
            text(
                'UPDATE accounts SET data=:data '
                'WHERE email=:email AND data=:current'
            ),
            {'data': serialized, 'email': email, 'current': current},
        )
        if result.rowcount != 1:
            raise HTTPException(412, 'O dashboard foi atualizado em outra sessão')
    response.headers['ETag'] = f'"{digest(serialized)}"'
    return {'ok': True}


app.mount(
    '/',
    StaticFiles(directory=Path(__file__).parent / 'static', html=True),
    name='static',
)
