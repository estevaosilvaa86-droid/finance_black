"""Funções que as rotas compartilham: sessão, limite de tentativas, auditoria,
regras de senha e segundo fator."""
import hashlib
import ipaddress
import json
import re
from datetime import datetime, timedelta, timezone
from time import time

from fastapi import HTTPException
from sqlalchemy import text

from app import config, mfa
from app.security import hash_password, password_is_breached, verify_password

email_pattern = re.compile(r'[^@\s\x00]+@[^@\s\x00]+\.[^@\s\x00]+')
session_pattern = re.compile(r'[A-Za-z0-9_-]{43}')


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def utc_now():
    return datetime.now(timezone.utc)


def client_ip(request):
    if config.client_ip_header:
        try:
            return str(ipaddress.ip_address(request.headers.get(config.client_ip_header, '').strip()))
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


def clear_session_cookie(response):
    response.delete_cookie('fb_session', path='/', secure=config.secure, httponly=True, samesite='strict')


def limit_attempts(scope, key, limit):
    now = int(time())
    window = now - now % config.rate_window
    params = {'key': digest(f'{scope}:{key}'), 'window': window, 'limit': limit + 1}
    with config.engine.begin() as conn:
        conn.execute(text('DELETE FROM auth_attempts WHERE window_start < :window'), {'window': window})
        count = conn.execute(text(
            'INSERT INTO auth_attempts (attempt_key, window_start, attempts) '
            'VALUES (:key, :window, 1) '
            'ON CONFLICT (attempt_key, window_start) DO UPDATE '
            'SET attempts=auth_attempts.attempts+1 WHERE auth_attempts.attempts < :limit '
            'RETURNING attempts'
        ), params).scalar_one_or_none()
    if count is None or count > limit:
        config.logger.warning('authentication_rate_limited scope=%s', scope)
        raise HTTPException(429, 'Muitas tentativas.',
                            headers={'Retry-After': str(window + config.rate_window - now)})


def user(request):
    """Devolve o e-mail da sessão válida ou levanta 401. Encerra sessões ociosas."""
    key = session_key(request)
    if key is None:
        raise HTTPException(401, 'Faça login')
    now = utc_now()
    with config.engine.begin() as c:
        row = c.execute(
            text('SELECT email, last_seen FROM sessions WHERE token=:t AND expires>:n'),
            {'t': key, 'n': now.isoformat()},
        ).first()
        if not row:
            raise HTTPException(401, 'Faça login')
        email, last_seen = row
        idle = bool(last_seen) and last_seen <= (now - timedelta(seconds=config.session_idle_seconds)).isoformat()
        if idle:
            c.execute(text('DELETE FROM sessions WHERE token=:t'), {'t': key})
        elif not last_seen or last_seen <= (now - timedelta(seconds=config.session_touch_seconds)).isoformat():
            c.execute(text('UPDATE sessions SET last_seen=:n WHERE token=:t'), {'t': key, 'n': now.isoformat()})
    if idle:
        raise HTTPException(401, 'Sessão expirada por inatividade')
    return email


def valid_email(email):
    return len(email) <= 254 and email_pattern.fullmatch(email) and email.isprintable()


def new_password_hash(password):
    if len(password) < 15:
        raise HTTPException(422, 'Use pelo menos 15 caracteres.')
    try:
        password.encode()
    except UnicodeError:
        raise HTTPException(422, 'Senha inválida.') from None
    if config.screen_passwords:
        try:
            breached = password_is_breached(password)
        except RuntimeError:
            config.logger.warning('password_screening_unavailable')
            raise HTTPException(503, 'Serviço temporariamente indisponível.') from None
        if breached:
            raise HTTPException(422, 'Escolha outra senha.')
    return hash_password(password)


def lock_account(conn, email):
    """Trava a linha da conta até o fim da transação (só existe no PostgreSQL;
    o SQLite já serializa as escritas)."""
    if conn.dialect.name == 'postgresql':
        conn.execute(text('SELECT email FROM accounts WHERE email=:email FOR UPDATE'), {'email': email})


def confirm_password(email, password):
    """Confere a senha atual e devolve o hash conferido.

    Roda fora de transação: o Argon2 pode esperar uma vaga por até 2 s, e
    segurar uma conexão do banco nesse tempo esgotaria o pool sob carga.
    """
    with config.engine.connect() as conn:
        stored = conn.execute(
            text('SELECT password FROM accounts WHERE email=:email'), {'email': email}
        ).scalar_one()
    valid, _ = verify_password(password, stored)
    if not valid:
        config.logger.warning('reauthentication_failed')
        raise HTTPException(403, 'Senha incorreta.')
    return stored


def require_same_password(conn, email, confirmed):
    """Dentro da transação: trava a conta e recusa se a senha mudou depois da
    conferência (por exemplo, uma redefinição concluída nesse intervalo)."""
    lock_account(conn, email)
    current = conn.execute(
        text('SELECT password FROM accounts WHERE email=:email'), {'email': email}
    ).scalar_one()
    if current != confirmed:
        raise HTTPException(409, 'A senha foi alterada. Tente novamente.')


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
    config.logger.warning('mfa_failed')
    raise HTTPException(401, 'Código de verificação inválido.', headers=required)
