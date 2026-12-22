"""Rotas públicas de acesso: configuração, cadastro, login, logout e
recuperação de senha por e-mail."""
import json
import os
import secrets
from datetime import datetime, timedelta, timezone
from http.client import HTTPSConnection, HTTPException as HTTPError
from time import time

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app import config
from app.core import (
    audit, check_second_factor, clear_session_cookie, client_ip, digest, limit_attempts,
    lock_account, new_password_hash, session_key, valid_email,
)
from app.security import hash_password, verify_password

router = APIRouter()


class Credentials(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=6, max_length=128)
    code: str | None = Field(default=None, max_length=20)


class RecoveryRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    email: str = Field(min_length=3, max_length=254)


class ResetRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    token: str = Field(pattern=r'^[A-Za-z0-9_-]{43}$')
    password: str = Field(min_length=15, max_length=128)


def recovery_configured():
    """O "Esqueci minha senha" só aparece quando o envio de e-mail está configurado."""
    return bool(config.configured_origin and os.getenv('RESEND_API_KEY', '').strip()
                and os.getenv('RESET_EMAIL_FROM', '').strip())


@router.get('/api/config')
def public_config():
    return {'registration_enabled': config.registration_enabled, 'password_recovery': recovery_configured()}


def create_account(a: Credentials, *, private=False):
    """Cria a conta. Pelo site (private=False) responde igual quando o e-mail
    já existe, para não revelar quem tem conta; pelo terminal avisa o conflito."""
    email = a.email.strip().lower()
    if not valid_email(email):
        raise HTTPException(422, 'E-mail inválido')
    password = new_password_hash(a.password)
    with config.engine.begin() as conn:
        inserted = conn.execute(text(
            'INSERT INTO accounts(email,password) VALUES(:email,:password) ON CONFLICT (email) DO NOTHING'
        ), {'email': email, 'password': password}).rowcount
    if private:
        if not inserted:
            raise HTTPException(409, 'Conta já cadastrada')
        config.logger.info('account_provisioned')
    return {'ok': True}


@router.post('/api/register')
def register(a: Credentials, request: Request):
    if not config.registration_enabled:
        raise HTTPException(403, 'Cadastro público desativado')
    limit_attempts('registration_network', client_ip(request), 20)
    return create_account(a)


def send_reset_email(email, token):
    message = {
        'from': os.environ['RESET_EMAIL_FROM'].strip(),
        'to': [email],
        'subject': 'Redefina sua senha do Finance Dev Core',
        'text': (
            'Recebemos um pedido para redefinir sua senha do Finance Dev Core.\n\n'
            f'Abra este link em até 15 minutos para escolher uma nova senha:\n'
            f'{config.configured_origin}/#reset={token}\n\n'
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
    """Roda em segundo plano: grava só o hash do token e envia o link.
    Se o envio falhar, apaga o token para não deixar link órfão."""
    token = secrets.token_urlsafe(32)
    key = digest(token)
    now = int(time())
    try:
        with config.engine.begin() as conn:
            conn.execute(text('DELETE FROM password_resets WHERE expires<=:now'), {'now': now})
            inserted = conn.execute(text(
                'INSERT INTO password_resets(token_hash,email,expires) '
                'SELECT :key,email,:expires FROM accounts WHERE email=:email'
            ), {'key': key, 'email': email, 'expires': now + 900}).rowcount
        if inserted:
            try:
                send_reset_email(email, token)
            except (HTTPError, OSError, ValueError):
                config.logger.error('reset_delivery_failed')
                with config.engine.begin() as conn:
                    conn.execute(text('DELETE FROM password_resets WHERE token_hash=:key'), {'key': key})
    except SQLAlchemyError:
        config.logger.error('reset_storage_failed')


@router.post('/api/forgot-password', status_code=202)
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


@router.post('/api/reset-password')
def reset_password(body: ResetRequest, request: Request, response: Response):
    limit_attempts('reset_network', client_ip(request), 30)
    key = digest(body.token)
    invalid = HTTPException(400, 'Link inválido ou expirado.')
    with config.engine.connect() as conn:
        email = conn.execute(text(
            'SELECT email FROM password_resets WHERE token_hash=:key AND expires>:now'
        ), {'key': key, 'now': int(time())}).scalar_one_or_none()
    if not email:
        raise invalid
    replacement = new_password_hash(body.password)
    with config.engine.begin() as conn:
        lock_account(conn, email)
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
    clear_session_cookie(response)
    return {'ok': True}


@router.post('/api/login')
def login(a: Credentials, request: Request, response: Response):
    email = a.email.strip().lower()
    ip = client_ip(request)
    limit_attempts('login_network', ip, 120)
    # Tentativas por conta e por origem: quem erra a senha de outra pessoa
    # bloqueia só a si mesmo, não o dono da conta.
    limit_attempts('login_account_network', f'{email}|{ip}', 10)
    # Teto global por conta, alto, contra ataques distribuídos.
    limit_attempts('login_account', email, 100)
    with config.engine.connect() as conn:
        stored = conn.execute(
            text('SELECT password FROM accounts WHERE email=:email'), {'email': email}
        ).scalar_one_or_none() if len(email) <= 254 and email.isprintable() and '@' in email else None
    valid, upgrade = verify_password(a.password, stored)
    if not valid:
        config.logger.warning('login_failed')
        raise HTTPException(401, 'Credenciais inválidas')

    token = secrets.token_urlsafe(32)
    now = datetime.now(timezone.utc)
    previous = session_key(request)
    replacement = hash_password(a.password) if upgrade else stored
    with config.engine.begin() as conn:
        # Serializa a criação da sessão com uma redefinição de senha simultânea.
        lock_account(conn, email)
        factor = check_second_factor(conn, email, a.code)
        if upgrade:
            conn.execute(text(
                'UPDATE accounts SET password=:new WHERE email=:email AND password=:old'
            ), {'new': replacement, 'email': email, 'old': stored})
        # Só cria a sessão se a senha conferida ainda é a do banco.
        inserted = conn.execute(text(
            'INSERT INTO sessions(token,email,expires,last_seen) '
            'SELECT :token,email,:expires,:now FROM accounts WHERE email=:email AND password=:password'
        ), {'token': digest(token), 'email': email, 'password': replacement, 'now': now.isoformat(),
            'expires': (now + timedelta(seconds=config.session_seconds)).isoformat()}).rowcount
        if inserted != 1:
            raise HTTPException(401, 'Credenciais inválidas')
        conn.execute(text('DELETE FROM sessions WHERE expires<=:now OR last_seen<=:idle'), {
            'now': now.isoformat(),
            'idle': (now - timedelta(seconds=config.session_idle_seconds)).isoformat(),
        })
        if previous:
            conn.execute(text('DELETE FROM sessions WHERE token=:token'), {'token': previous})
        audit(conn, email, 'login', {'segundo_fator': factor} if factor else None)
    response.set_cookie(
        'fb_session', token, httponly=True, secure=config.secure, samesite='strict',
        max_age=config.session_seconds, path='/',
    )
    config.logger.info('login_succeeded')
    return {'ok': True}


@router.post('/api/logout')
def logout(request: Request, response: Response):
    key = session_key(request)
    if key:
        with config.engine.begin() as conn:
            email = conn.execute(
                text('SELECT email FROM sessions WHERE token=:token'), {'token': key}
            ).scalar_one_or_none()
            conn.execute(text('DELETE FROM sessions WHERE token=:token'), {'token': key})
            if email:
                audit(conn, email, 'logout')
    clear_session_cookie(response)
    return {'ok': True}
