"""Hash de senhas (Argon2), consulta a senhas vazadas e o middleware que protege
todas as requisições: origem, tamanho, tipo de conteúdo e cabeçalhos."""
import hashlib
import hmac
import re
from contextlib import contextmanager
from threading import BoundedSemaphore
from urllib.error import URLError
from urllib.request import Request as URLRequest, urlopen

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from starlette.requests import Request
from starlette.responses import JSONResponse

_hasher = PasswordHasher(time_cost=2, memory_cost=19456, parallelism=1)
_dummy_hash = _hasher.hash('unused account verification value')
_legacy = re.compile(r'[0-9a-f]{32}:[0-9a-f]{128}')


class PasswordCapacityError(Exception):
    pass


_password_slots = BoundedSemaphore(2)
# Espera curta por uma vaga: picos legítimos aguardam em vez de receber 503,
# e o limite continua protegendo a memória do servidor.
password_wait_seconds = 2.0


@contextmanager
def password_slot():
    if not _password_slots.acquire(timeout=password_wait_seconds):
        raise PasswordCapacityError
    try:
        yield
    finally:
        _password_slots.release()


def hash_password(password):
    with password_slot():
        return _hasher.hash(password)


def verify_password(password, stored):
    with password_slot():
        return _verify_password(password, stored)


def _verify_password(password, stored):
    try:
        if stored and _legacy.fullmatch(stored):
            salt, expected = stored.split(':')
            actual = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1)
            return hmac.compare_digest(actual.hex(), expected), True
        verified = _hasher.verify(stored or _dummy_hash, password)
        return bool(stored and verified), bool(stored and _hasher.check_needs_rehash(stored))
    except (InvalidHashError, VerificationError, UnicodeError):
        return False, False


def password_is_breached(password):
    digest = hashlib.sha1(password.encode(), usedforsecurity=False).hexdigest().upper()
    request = URLRequest(
        'https://api.pwnedpasswords.com/range/' + digest[:5],
        headers={'Add-Padding': 'true', 'User-Agent': 'FinanceDevCore/1.0'},
    )
    try:
        with urlopen(request, timeout=4) as response:
            lines = response.read(128_000).decode('ascii').splitlines()
        if not lines:
            raise ValueError('Empty response')
        records = [line.split(':', 1) for line in lines]
        return any(hmac.compare_digest(key, digest[5:]) and int(count) > 0 for key, count in records)
    except (URLError, TimeoutError, ValueError) as error:
        raise RuntimeError('Password screening unavailable') from error


JSON_PATHS = frozenset({
    '/api/login', '/api/register', '/api/forgot-password', '/api/reset-password', '/api/data',
    '/api/mfa/setup', '/api/mfa/enable', '/api/mfa/disable', '/api/account/delete',
})


class RequestSecurity:
    def __init__(self, app, origin, secure):
        self.app = app
        self.origin = origin
        self.headers = {
            b'cache-control': b'no-store',
            b'x-content-type-options': b'nosniff',
            b'x-frame-options': b'DENY',
            b'referrer-policy': b'no-referrer',
            b'permissions-policy': b'camera=(), microphone=(), geolocation=(), payment=()',
            b'content-security-policy': (
                b"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                b"font-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; "
                b"form-action 'self'; frame-ancestors 'none'; object-src 'none'"
            ),
        }
        if secure:
            self.headers[b'strict-transport-security'] = b'max-age=31536000'

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            return await self.app(scope, receive, send)

        async def secure_send(message):
            if message['type'] == 'http.response.start':
                message['headers'] = [
                    (name, value) for name, value in message['headers']
                    if name.lower() not in self.headers
                ] + list(self.headers.items())
            await send(message)

        async def reject(code):
            response = JSONResponse({'detail': 'Requisição recusada.'}, status_code=code)
            await response(scope, receive, secure_send)

        request = Request(scope)
        if request.method in {'GET', 'HEAD', 'OPTIONS'}:
            return await self.app(scope, receive, secure_send)
        allowed = self.origin or str(request.base_url).rstrip('/')
        if request.headers.get('origin') != allowed:
            return await reject(403)
        path = scope['path']
        limit = 2_000_000 if path == '/api/data' else 4096
        if path in JSON_PATHS:
            media_type = request.headers.get('content-type', '').partition(';')[0].strip().lower()
            if media_type != 'application/json':
                return await reject(415)
        try:
            declared = int(request.headers.get('content-length', '0'))
        except ValueError:
            return await reject(400)
        if declared < 0:
            return await reject(400)
        if declared > limit:
            return await reject(413)

        body = bytearray()
        while True:
            message = await receive()
            if message['type'] == 'http.disconnect':
                return
            chunk = message.get('body', b'')
            if len(body) + len(chunk) > limit:
                return await reject(413)
            body.extend(chunk)
            if not message.get('more_body', False):
                break

        async def buffered_receive():
            nonlocal body
            if body is None:
                return await receive()
            message = {'type': 'http.request', 'body': bytes(body), 'more_body': False}
            body = None
            return message

        await self.app(scope, buffered_receive, secure_send)
