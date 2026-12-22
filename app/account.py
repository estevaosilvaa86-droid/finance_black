"""Rotas da conta logada: estado, verificação em duas etapas (2FA) e direitos
do titular (exportar e excluir os dados, conforme a LGPD)."""
import json

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from app import config, mfa
from app.core import (
    audit, check_second_factor, clear_session_cookie, confirm_password, limit_attempts,
    require_same_password, user, utc_now,
)

router = APIRouter()


class PasswordConfirmation(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    password: str = Field(min_length=6, max_length=128)
    code: str | None = Field(default=None, max_length=20)


class CodeConfirmation(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    code: str = Field(min_length=6, max_length=20)


@router.get('/api/account')
def account_status(request: Request):
    email = user(request)
    with config.engine.connect() as conn:
        enabled = conn.execute(
            text('SELECT totp_secret IS NOT NULL FROM accounts WHERE email=:email'), {'email': email}
        ).scalar_one()
    return {'email': email, 'mfa_enabled': bool(enabled), 'mfa_available': mfa.available()}


@router.post('/api/mfa/setup')
def mfa_setup(body: PasswordConfirmation, request: Request):
    """Primeira etapa: guarda um segredo pendente e devolve o QR code.
    O 2FA só passa a valer depois que /api/mfa/enable confere um código."""
    email = user(request)
    limit_attempts('mfa_account', email, 10)
    if not mfa.available():
        raise mfa.MfaUnavailable
    secret = mfa.new_secret()
    confirmed = confirm_password(email, body.password)
    with config.engine.begin() as conn:
        require_same_password(conn, email, confirmed)
        enabled = conn.execute(
            text('SELECT totp_secret IS NOT NULL FROM accounts WHERE email=:email'), {'email': email}
        ).scalar_one()
        if enabled:
            raise HTTPException(409, 'A verificação em duas etapas já está ativa.')
        conn.execute(text('UPDATE accounts SET totp_pending=:sealed WHERE email=:email'),
                     {'sealed': mfa.seal(secret), 'email': email})
    uri, qr = mfa.provisioning(secret, email)
    return {'secret': secret, 'uri': uri, 'qr': qr}


@router.post('/api/mfa/enable')
def mfa_enable(body: CodeConfirmation, request: Request):
    email = user(request)
    limit_attempts('mfa_account', email, 10)
    with config.engine.begin() as conn:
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


@router.post('/api/mfa/disable')
def mfa_disable(body: PasswordConfirmation, request: Request):
    email = user(request)
    limit_attempts('mfa_account', email, 10)
    confirmed = confirm_password(email, body.password)
    with config.engine.begin() as conn:
        require_same_password(conn, email, confirmed)
        if check_second_factor(conn, email, body.code) is None:
            raise HTTPException(409, 'A verificação em duas etapas não está ativa.')
        conn.execute(text(
            'UPDATE accounts SET totp_secret=NULL, totp_pending=NULL, totp_last_step=NULL, '
            'totp_recovery=NULL WHERE email=:email'
        ), {'email': email})
        audit(conn, email, '2fa_desativado')
    return {'ok': True}


@router.get('/api/export')
def export_data(request: Request):
    email = user(request)
    with config.engine.begin() as conn:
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


@router.post('/api/account/delete')
def delete_account(body: PasswordConfirmation, request: Request, response: Response):
    email = user(request)
    limit_attempts('delete_account', email, 5)
    confirmed = confirm_password(email, body.password)
    with config.engine.begin() as conn:
        require_same_password(conn, email, confirmed)
        check_second_factor(conn, email, body.code)
        for table in ('audit_log', 'password_resets', 'sessions'):
            conn.execute(text(f'DELETE FROM {table} WHERE email=:email'), {'email': email})
        conn.execute(text('DELETE FROM accounts WHERE email=:email'), {'email': email})
    config.logger.info('account_deleted')
    clear_session_cookie(response)
    return {'ok': True}
