"""Autenticação em dois fatores (TOTP, RFC 6238) com bibliotecas consolidadas.

- pyotp gera e confere os códigos.
- cryptography (Fernet) cifra o segredo guardado no banco, com uma chave que
  fica só na variável de ambiente TOTP_ENCRYPTION_KEY. Um vazamento do banco,
  sozinho, não revela os segredos.
- segno desenha o QR code em SVG no servidor, sem depender de serviço externo.
"""
import hashlib
import hmac
import io
import json
import os
import re
import secrets
from time import time

import pyotp
import segno
from cryptography.fernet import Fernet, InvalidToken

ISSUER = 'Finance Dev Core'
STEP = 30
code_pattern = re.compile(r'\d{6}')
recovery_pattern = re.compile(r'[a-z0-9]{5}-[a-z0-9]{5}')
_recovery_alphabet = 'abcdefghijkmnpqrstuvwxyz23456789'


class MfaUnavailable(Exception):
    pass


def _cipher():
    key = os.getenv('TOTP_ENCRYPTION_KEY', '').strip()
    if not key:
        raise MfaUnavailable
    try:
        return Fernet(key)
    except ValueError as error:
        raise MfaUnavailable from error


def available():
    try:
        _cipher()
    except MfaUnavailable:
        return False
    return True


def new_secret():
    return pyotp.random_base32()


def seal(secret):
    return _cipher().encrypt(secret.encode()).decode()


def unseal(sealed):
    try:
        return _cipher().decrypt(sealed.encode()).decode()
    except InvalidToken as error:
        raise MfaUnavailable from error


def provisioning(secret, email):
    uri = pyotp.TOTP(secret).provisioning_uri(name=email, issuer_name=ISSUER)
    buffer = io.BytesIO()
    segno.make(uri, error='m').save(buffer, kind='svg', scale=5, border=2, dark='#0b0b10', light='#ffffff', xmldecl=False, svgns=True)
    return uri, buffer.getvalue().decode()


def matching_step(secret, code, last_step, now=None):
    """Devolve o passo de tempo aceito ou None.

    Aceita o passo atual e um de cada lado (relógio do celular adiantado ou
    atrasado) e recusa qualquer passo já usado, o que impede reaproveitar um
    código interceptado.
    """
    if not code_pattern.fullmatch(code or ''):
        return None
    current = int((time() if now is None else now) // STEP)
    totp = pyotp.TOTP(secret)
    for step in (current - 1, current, current + 1):
        if last_step is not None and step <= last_step:
            continue
        if hmac.compare_digest(totp.at(step * STEP), code):
            return step
    return None


def _recovery_hash(code):
    return hashlib.sha256(code.encode()).hexdigest()


def new_recovery_codes(count=8):
    codes = [
        '-'.join(''.join(secrets.choice(_recovery_alphabet) for _ in range(5)) for _ in range(2))
        for _ in range(count)
    ]
    return codes, json.dumps([_recovery_hash(c) for c in codes])


def use_recovery_code(stored, code):
    """Devolve a lista atualizada (sem o código usado) ou None se não bater."""
    code = (code or '').strip().lower()
    if not recovery_pattern.fullmatch(code) or not stored:
        return None
    hashes = json.loads(stored)
    wanted = _recovery_hash(code)
    for index, value in enumerate(hashes):
        if hmac.compare_digest(value, wanted):
            return json.dumps(hashes[:index] + hashes[index + 1:])
    return None
