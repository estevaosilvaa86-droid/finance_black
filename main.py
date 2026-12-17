import hashlib
import ipaddress
import json
import logging
import os
import re
import secrets
from collections import Counter
from decimal import Decimal, InvalidOperation
from time import time
from pathlib import Path
from urllib.parse import urlsplit
from datetime import datetime, timedelta, timezone
from http.client import HTTPSConnection, HTTPException as HTTPError
from fastapi import BackgroundTasks, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from dotenv import load_dotenv

import mfa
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
session_idle_seconds = max(5, int(os.getenv('SESSION_IDLE_MINUTES', '30'))) * 60
session_touch_seconds = 60
CENT = Decimal('0.01')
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
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, debug=False)
app.add_middleware(RequestSecurity, origin=configured_origin, secure=secure)


@app.exception_handler(RequestValidationError)
async def invalid_request(request, error):
    return JSONResponse({'detail': 'Dados inválidos.'}, status_code=422)


@app.exception_handler(PasswordCapacityError)
async def authentication_busy(request, error):
    logger.warning('authentication_capacity_reached')
    return JSONResponse({'detail': 'Tente novamente em instantes.'}, status_code=503)


@app.exception_handler(mfa.MfaUnavailable)
async def mfa_unavailable(request, error):
    logger.error('mfa_unavailable')
    return JSONResponse({'detail': 'Verificação em duas etapas indisponível.'}, status_code=503)


@app.exception_handler(SQLAlchemyError)
async def database_error(request, error):
    logger.error('database_failure type=%s', type(error).__name__)
    return JSONResponse({'detail': 'Serviço temporariamente indisponível.'}, status_code=503)



class Credentials(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=6, max_length=128)
    code: str | None = Field(default=None, max_length=20)


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def utc_now():
    return datetime.now(timezone.utc)


def client_ip(request):
    if client_ip_header:
        try:
            return str(ipaddress.ip_address(request.headers.get(client_ip_header, '').strip()))
        except ValueError:
            pass
    return request.client.host if request.client else ''


def audit(conn, email, action, details=None):
    """Registra quem, quando e o quê. Nunca grava valores, senhas ou tokens."""
    conn.execute(text(
        'INSERT INTO audit_log(email, at, action, details) VALUES (:email, :at, :action, :details)'
    ), {
        'email': email, 'at': utc_now().isoformat(), 'action': action,
        'details': json.dumps(details or {}, ensure_ascii=False),
    })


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
    now = utc_now()
    with engine.begin() as c:
        row = c.execute(
            text('SELECT email, last_seen FROM sessions WHERE token=:t AND expires>:n'),
            {'t': key, 'n': now.isoformat()},
        ).first()
        if not row:
            raise HTTPException(401, 'Faça login')
        email, last_seen = row
        idle = bool(last_seen) and last_seen <= (now - timedelta(seconds=session_idle_seconds)).isoformat()
        if idle:
            c.execute(text('DELETE FROM sessions WHERE token=:t'), {'t': key})
        elif not last_seen or last_seen <= (now - timedelta(seconds=session_touch_seconds)).isoformat():
            c.execute(text('UPDATE sessions SET last_seen=:n WHERE token=:t'), {'t': key, 'n': now.isoformat()})
    if idle:
        raise HTTPException(401, 'Sessão expirada por inatividade')
    return email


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
    return {'registration_enabled': registration_enabled, 'password_recovery': recovery_configured()}


def recovery_configured():
    """O "Esqueci minha senha" só aparece quando o envio de e-mail está configurado."""
    return bool(configured_origin and os.getenv('RESEND_API_KEY', '').strip()
                and os.getenv('RESET_EMAIL_FROM', '').strip())


def valid_email(email):
    return len(email) <= 254 and email_pattern.fullmatch(email) and email.isprintable()


def new_password_hash(password):
    if len(password) < 15:
        raise HTTPException(422, 'Use pelo menos 15 caracteres.')
    try:
        password.encode()
    except UnicodeError:
        raise HTTPException(422, 'Senha inválida.') from None
    if screen_passwords:
        try:
            breached = password_is_breached(password)
        except RuntimeError:
            logger.warning('password_screening_unavailable')
            raise HTTPException(503, 'Serviço temporariamente indisponível.') from None
        if breached:
            raise HTTPException(422, 'Escolha outra senha.')
    return hash_password(password)


def create_account(a: Credentials, *, private=False):
    email = a.email.strip().lower()
    if not valid_email(email):
        raise HTTPException(422, 'E-mail inválido')
    password = new_password_hash(a.password)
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
    limit_attempts('registration_network', client_ip(request), 20)
    return create_account(a)


class RecoveryRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    email: str = Field(min_length=3, max_length=254)


class ResetRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    token: str = Field(pattern=r'^[A-Za-z0-9_-]{43}$')
    password: str = Field(min_length=15, max_length=128)


def send_reset_email(email, token):
    message = {
        'from': os.environ['RESET_EMAIL_FROM'].strip(),
        'to': [email],
        'subject': 'Redefina sua senha do Finance Dev Core',
        'text': (
            'Recebemos um pedido para redefinir sua senha do Finance Dev Core.\n\n'
            f'Abra este link em até 15 minutos para escolher uma nova senha:\n'
            f'{configured_origin}/#reset={token}\n\n'
            'O link é de uso único. Não o compartilhe. Se você não fez este pedido, ignore a mensagem.'
        ),
    }
    client = HTTPSConnection('api.resend.com', timeout=10)
    try:
        client.request('POST', '/emails', body=json.dumps(message).encode(), headers={
            'Authorization': 'Bearer ' + os.environ['RESEND_API_KEY'].strip(),
            'Content-Type': 'application/json', 'User-Agent': 'FinanceDevCore/1.0',
        })
        response = client.getresponse()
        if not 200 <= response.status < 300:
            raise OSError('Mail delivery rejected')
    finally:
        client.close()


def issue_reset(email):
    token = secrets.token_urlsafe(32)
    key = digest(token)
    now = int(time())
    try:
        with engine.begin() as conn:
            conn.execute(text('DELETE FROM password_resets WHERE expires<=:now'), {'now': now})
            inserted = conn.execute(text(
                'INSERT INTO password_resets(token_hash,email,expires) '
                'SELECT :key,email,:expires FROM accounts WHERE email=:email'
            ), {'key': key, 'email': email, 'expires': now + 900}).rowcount
        if inserted:
            try:
                send_reset_email(email, token)
            except (HTTPError, OSError, ValueError):
                logger.error('reset_delivery_failed')
                with engine.begin() as conn:
                    conn.execute(text('DELETE FROM password_resets WHERE token_hash=:key'), {'key': key})
    except SQLAlchemyError:
        logger.error('reset_storage_failed')


@app.post('/api/forgot-password', status_code=202)
def forgot_password(body: RecoveryRequest, request: Request, tasks: BackgroundTasks):
    email = body.email.strip().lower()
    limit_attempts('forgot_network', client_ip(request), 20)
    if not valid_email(email) or any(c in email for c in '<>,;:"()\\'):
        raise HTTPException(422, 'E-mail inválido.')
    if not recovery_configured():
        raise HTTPException(503, 'Envio de e-mail indisponível.')
    limit_attempts('forgot_account', email, 3)
    tasks.add_task(issue_reset, email)
    return {'ok': True}


@app.post('/api/reset-password')
def reset_password(body: ResetRequest, request: Request, response: Response):
    limit_attempts('reset_network', client_ip(request), 30)
    key = digest(body.token)
    invalid = HTTPException(400, 'Link inválido ou expirado.')
    with engine.connect() as conn:
        email = conn.execute(text(
            'SELECT email FROM password_resets WHERE token_hash=:key AND expires>:now'
        ), {'key': key, 'now': int(time())}).scalar_one_or_none()
    if not email:
        raise invalid
    replacement = new_password_hash(body.password)
    with engine.begin() as conn:
        if conn.dialect.name == 'postgresql':
            conn.execute(text('SELECT email FROM accounts WHERE email=:email FOR UPDATE'), {'email': email})
        consumed = conn.execute(text(
            'DELETE FROM password_resets WHERE token_hash=:key AND expires>:now'
        ), {'key': key, 'now': int(time())}).rowcount
        if consumed != 1:
            raise invalid
        conn.execute(text('UPDATE accounts SET password=:password WHERE email=:email'),
                     {'email': email, 'password': replacement})
        conn.execute(text('DELETE FROM password_resets WHERE email=:email'), {'email': email})
        conn.execute(text('DELETE FROM sessions WHERE email=:email'), {'email': email})
        audit(conn, email, 'senha_redefinida')
    response.delete_cookie('fb_session', path='/', secure=secure, httponly=True, samesite='strict')
    return {'ok': True}


def check_second_factor(conn, email, code):
    """Confere TOTP ou código de recuperação dentro da transação do chamador.

    Devolve None quando a conta não usa 2FA. Levanta 401 com o cabeçalho
    X-MFA-Required quando o código falta ou não confere.
    """
    secret, last_step, recovery = conn.execute(text(
        'SELECT totp_secret, totp_last_step, totp_recovery FROM accounts WHERE email=:email'
    ), {'email': email}).one()
    if not secret:
        return None
    required = {'X-MFA-Required': 'true'}
    if not code:
        raise HTTPException(401, 'Informe o código de verificação.', headers=required)
    try:
        step = mfa.matching_step(mfa.unseal(secret), code.strip(), last_step)
        key_missing = False
    except mfa.MfaUnavailable:
        # Sem a chave não dá para conferir o TOTP, mas os códigos de
        # recuperação (só hashes) continuam funcionando como saída de emergência.
        step, key_missing = None, True
    if step is not None:
        claimed = conn.execute(text(
            'UPDATE accounts SET totp_last_step=:step WHERE email=:email '
            'AND (totp_last_step IS NULL OR totp_last_step < :step)'
        ), {'step': step, 'email': email}).rowcount
        if claimed == 1:
            return 'totp'
    remaining = mfa.use_recovery_code(recovery, code)
    if remaining is not None:
        claimed = conn.execute(text(
            'UPDATE accounts SET totp_recovery=:new WHERE email=:email AND totp_recovery=:old'
        ), {'new': remaining, 'old': recovery, 'email': email}).rowcount
        if claimed == 1:
            audit(conn, email, 'codigo_recuperacao_usado', {'restantes': len(json.loads(remaining))})
            return 'recovery'
    if key_missing:
        raise mfa.MfaUnavailable
    logger.warning('mfa_failed')
    raise HTTPException(401, 'Código de verificação inválido.', headers=required)


@app.post('/api/login')
def login(a: Credentials, request: Request, response: Response):
    email = a.email.strip().lower()
    ip = client_ip(request)
    limit_attempts('login_network', ip, 120)
    # Tentativas por conta e por origem: quem erra a senha de outra pessoa
    # bloqueia só a si mesmo, não o dono da conta.
    limit_attempts('login_account_network', f'{email}|{ip}', 10)
    # Teto global por conta, alto, contra ataques distribuídos.
    limit_attempts('login_account', email, 100)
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
        if conn.dialect.name == 'postgresql':
            # Serialize session creation with a concurrent password reset.
            conn.execute(text('SELECT email FROM accounts WHERE email=:email FOR UPDATE'), {'email': email})
        factor = check_second_factor(conn, email, a.code)
        if upgrade:
            conn.execute(text(
                'UPDATE accounts SET password=:new WHERE email=:email AND password=:old'
            ), {'new': replacement, 'email': email, 'old': stored})
        inserted = conn.execute(text(
            'INSERT INTO sessions(token,email,expires,last_seen) '
            'SELECT :token,email,:expires,:now FROM accounts WHERE email=:email AND password=:password'
        ), {'token': digest(token), 'email': email, 'password': replacement, 'now': now.isoformat(),
            'expires': (now + timedelta(seconds=session_seconds)).isoformat()}).rowcount
        if inserted != 1:
            raise HTTPException(401, 'Credenciais inválidas')
        conn.execute(text('DELETE FROM sessions WHERE expires<=:now OR last_seen<=:idle'), {
            'now': now.isoformat(),
            'idle': (now - timedelta(seconds=session_idle_seconds)).isoformat(),
        })
        if previous:
            conn.execute(text('DELETE FROM sessions WHERE token=:token'), {'token': previous})
        audit(conn, email, 'login', {'segundo_fator': factor} if factor else None)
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
            email = conn.execute(
                text('SELECT email FROM sessions WHERE token=:token'), {'token': key}
            ).scalar_one_or_none()
            conn.execute(text('DELETE FROM sessions WHERE token=:token'), {'token': key})
            if email:
                audit(conn, email, 'logout')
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


# Campos que registros antigos podem não ter.
OPTIONAL_FIELDS = {'Pagamento', 'Status', 'Recorrente', 'Prazo'}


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
        'Contas fixas': {'Descrição', 'Vencimento', 'Valor', 'Status', 'Pagamento', 'Recorrente'},
        'Dívidas': {'Credor', 'Vencimento', 'Valor', 'Status', 'Pagamento'},
        'Metas': {'Objetivo', 'Valor alvo', 'Valor guardado', 'Prazo'},
        'Investimentos': {'Ativo', 'Valor aplicado', 'Valor atual'},
        'Orçamentos': {'Categoria', 'Valor limite'},
    }
    from datetime import date

    try:
        for k, rows in data.items():
            if k not in fields or not isinstance(rows, list) or len(rows) > 10000:
                raise ValueError()
            for r in rows:
                if (
                    not isinstance(r, dict)
                    or not set(r) <= fields[k]
                    or not (fields[k] - OPTIONAL_FIELDS) <= set(r)
                ):
                    raise ValueError()
                for f, v in r.items():
                    if type(v) not in (str, int, float) or len(str(v)) > 500:
                        raise ValueError()
                    if f.startswith('Valor'):
                        n = Decimal(str(v))
                        if not n.is_finite() or n < 0 or n > 100000000000:
                            raise ValueError()
                        # Dinheiro tem no máximo 2 casas: recusa frações de centavo.
                        if n != n.quantize(CENT):
                            raise ValueError()
                    if f in ('Data', 'Vencimento', 'Pagamento', 'Prazo'):
                        date.fromisoformat(v)
                    if f == 'Status' and v not in ('Pago', 'Pendente'):
                        raise ValueError()
                    if f == 'Recorrente' and v not in ('Sim', 'Não'):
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
        changes = summarize_changes(current, data)
        if changes:
            audit(c, email, 'dados_alterados', changes)
    response.headers['ETag'] = f'"{digest(serialized)}"'
    return {'ok': True}


def summarize_changes(before, after):
    """Conta registros incluídos, alterados e excluídos por seção, sem valores."""
    try:
        before = json.loads(before)
    except ValueError:
        before = {}
    if not isinstance(before, dict):
        before = {}
    summary = {}
    for section in sorted(set(before) | set(after)):
        def count(rows):
            rows = rows if isinstance(rows, list) else []
            return Counter(json.dumps(r, sort_keys=True, ensure_ascii=False) for r in rows)
        old, new = count(before.get(section)), count(after.get(section))
        removed, added = sum((old - new).values()), sum((new - old).values())
        changed = min(removed, added)
        if added or removed:
            summary[section] = {
                'incluidos': added - changed, 'alterados': changed, 'excluidos': removed - changed,
            }
    return summary


# ---------------------------------------------------------------------------
# Conta: segurança, 2FA e direitos do titular (LGPD)
# ---------------------------------------------------------------------------

class PasswordConfirmation(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    password: str = Field(min_length=6, max_length=128)
    code: str | None = Field(default=None, max_length=20)


class CodeConfirmation(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    code: str = Field(min_length=6, max_length=20)


def confirm_password(conn, email, password):
    stored = conn.execute(
        text('SELECT password FROM accounts WHERE email=:email'), {'email': email}
    ).scalar_one()
    valid, _ = verify_password(password, stored)
    if not valid:
        logger.warning('reauthentication_failed')
        raise HTTPException(403, 'Senha incorreta.')


@app.get('/api/account')
def account_status(request: Request):
    email = user(request)
    with engine.connect() as conn:
        enabled = conn.execute(
            text('SELECT totp_secret IS NOT NULL FROM accounts WHERE email=:email'), {'email': email}
        ).scalar_one()
    return {'email': email, 'mfa_enabled': bool(enabled), 'mfa_available': mfa.available()}


@app.post('/api/mfa/setup')
def mfa_setup(body: PasswordConfirmation, request: Request):
    email = user(request)
    limit_attempts('mfa_account', email, 10)
    if not mfa.available():
        raise mfa.MfaUnavailable
    secret = mfa.new_secret()
    with engine.begin() as conn:
        confirm_password(conn, email, body.password)
        enabled = conn.execute(
            text('SELECT totp_secret IS NOT NULL FROM accounts WHERE email=:email'), {'email': email}
        ).scalar_one()
        if enabled:
            raise HTTPException(409, 'A verificação em duas etapas já está ativa.')
        conn.execute(text('UPDATE accounts SET totp_pending=:sealed WHERE email=:email'),
                     {'sealed': mfa.seal(secret), 'email': email})
    uri, qr = mfa.provisioning(secret, email)
    return {'secret': secret, 'uri': uri, 'qr': qr}


@app.post('/api/mfa/enable')
def mfa_enable(body: CodeConfirmation, request: Request):
    email = user(request)
    limit_attempts('mfa_account', email, 10)
    with engine.begin() as conn:
        pending = conn.execute(
            text('SELECT totp_pending FROM accounts WHERE email=:email AND totp_secret IS NULL'),
            {'email': email},
        ).scalar_one_or_none()
        if not pending:
            raise HTTPException(409, 'Inicie a ativação novamente.')
        step = mfa.matching_step(mfa.unseal(pending), body.code.strip(), None)
        if step is None:
            raise HTTPException(422, 'Código de verificação inválido.')
        codes, hashes = mfa.new_recovery_codes()
        conn.execute(text(
            'UPDATE accounts SET totp_secret=totp_pending, totp_pending=NULL, '
            'totp_last_step=:step, totp_recovery=:hashes WHERE email=:email'
        ), {'step': step, 'hashes': hashes, 'email': email})
        audit(conn, email, '2fa_ativado')
    return {'recovery_codes': codes}


@app.post('/api/mfa/disable')
def mfa_disable(body: PasswordConfirmation, request: Request):
    email = user(request)
    limit_attempts('mfa_account', email, 10)
    with engine.begin() as conn:
        confirm_password(conn, email, body.password)
        if check_second_factor(conn, email, body.code) is None:
            raise HTTPException(409, 'A verificação em duas etapas não está ativa.')
        conn.execute(text(
            'UPDATE accounts SET totp_secret=NULL, totp_pending=NULL, totp_last_step=NULL, '
            'totp_recovery=NULL WHERE email=:email'
        ), {'email': email})
        audit(conn, email, '2fa_desativado')
    return {'ok': True}


@app.get('/api/export')
def export_data(request: Request):
    email = user(request)
    with engine.begin() as conn:
        data, enabled = conn.execute(text(
            'SELECT data, totp_secret IS NOT NULL FROM accounts WHERE email=:email'
        ), {'email': email}).one()
        history = conn.execute(text(
            'SELECT at, action, details FROM audit_log WHERE email=:email ORDER BY id'
        ), {'email': email}).all()
        audit(conn, email, 'dados_exportados')
    payload = {
        'conta': {'email': email, 'verificacao_em_duas_etapas': bool(enabled)},
        'dados': json.loads(data),
        'historico': [
            {'quando': at, 'acao': action, 'detalhes': json.loads(details)}
            for at, action, details in history
        ],
        'exportado_em': utc_now().isoformat(),
    }
    return JSONResponse(payload, headers={
        'Content-Disposition': 'attachment; filename="finance-dev-core-meus-dados.json"',
    })


@app.post('/api/account/delete')
def delete_account(body: PasswordConfirmation, request: Request, response: Response):
    email = user(request)
    limit_attempts('delete_account', email, 5)
    with engine.begin() as conn:
        if conn.dialect.name == 'postgresql':
            conn.execute(text('SELECT email FROM accounts WHERE email=:email FOR UPDATE'), {'email': email})
        confirm_password(conn, email, body.password)
        check_second_factor(conn, email, body.code)
        for table in ('audit_log', 'password_resets', 'sessions'):
            conn.execute(text(f'DELETE FROM {table} WHERE email=:email'), {'email': email})
        conn.execute(text('DELETE FROM accounts WHERE email=:email'), {'email': email})
    logger.info('account_deleted')
    response.delete_cookie('fb_session', path='/', secure=secure, httponly=True, samesite='strict')
    return {'ok': True}


app.mount(
    '/',
    StaticFiles(directory=Path(__file__).parent / 'static', html=True),
    name='static',
)
