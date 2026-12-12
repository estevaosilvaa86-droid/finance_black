import asyncio
import hashlib
import importlib
import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import text

from security import RequestSecurity, password_is_breached, password_slot


ORIGIN = 'https://finance.test'
HEADERS = {'Origin': ORIGIN}
PASSWORD = 'a fictional testing passphrase'
EMAIL = 'owner@example.test'


class SecurityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory()
        path = Path(cls.directory.name, 'security.db').as_posix()
        with patch.dict(os.environ, {
            'DATABASE_URL': f'sqlite:///{path}', 'APP_ENV': 'development',
            'APP_ORIGIN': ORIGIN, 'COOKIE_SECURE': 'true', 'SCREEN_PASSWORDS': 'true',
        }):
            cls.main = importlib.import_module('main')

    @classmethod
    def tearDownClass(cls):
        cls.main.engine.dispose()
        cls.directory.cleanup()

    def setUp(self):
        with self.main.engine.begin() as conn:
            for table in ('auth_attempts', 'sessions', 'accounts'):
                conn.execute(text(f'DELETE FROM {table}'))
        self.client = self.make_client()
        self.enterContext(patch.object(self.main, 'password_is_breached', return_value=False))
        self.enterContext(patch.object(self.main, 'time', return_value=18000))

    def make_client(self):
        client = TestClient(self.main.app, base_url=ORIGIN)
        self.addCleanup(client.close)
        return client

    def post(self, path, data=None, client=None):
        return (client or self.client).post('/api/' + path, json=data, headers=HEADERS)

    def register(self, email=EMAIL):
        return self.post('register', {'email': email, 'password': PASSWORD})

    def login(self, email=EMAIL, client=None):
        return self.post('login', {'email': email, 'password': PASSWORD}, client)

    def test_debug_and_unused_interfaces_are_disabled(self):
        self.assertFalse(self.main.app.debug)
        for path in ('/docs', '/redoc', '/openapi.json'):
            self.assertEqual(self.client.get(path).status_code, 404)
        routes = {route.path for route in self.main.app.routes}
        self.assertEqual(routes, {'/api/config', '/api/health', '/api/register', '/api/login', '/api/logout', '/api/data', ''})

    def test_sql_preserves_ordinary_apostrophes(self):
        email = "d'oliveira@example.test"
        self.assertEqual(self.register(email).status_code, 200)
        self.assertEqual(self.login(email).status_code, 200)
        version = self.client.get('/api/data').headers['etag']
        dashboard = {'Metas': [{'Objetivo': "Reserva d'Água", 'Valor alvo':100, 'Valor guardado':0}]}
        response = self.client.put('/api/data', json=dashboard, headers={**HEADERS, 'If-Match':version})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get('/api/data').json(), dashboard)

    def test_headers_on_public_and_rejected_requests(self):
        for response in (self.client.get('/'), self.client.post('/api/login', json={})):
            self.assertEqual(response.headers['cache-control'], 'no-store')
            self.assertIn("frame-ancestors 'none'", response.headers['content-security-policy'])
            self.assertIn("script-src 'self';", response.headers['content-security-policy'])
            self.assertEqual(response.headers['x-content-type-options'], 'nosniff')
            self.assertEqual(response.headers['referrer-policy'], 'no-referrer')
            self.assertIn('camera=()', response.headers['permissions-policy'])
            self.assertIn('max-age=', response.headers['strict-transport-security'])
            self.assertNotIn('access-control-allow-origin', response.headers)
        self.assertIn('method="post" action="/api/login"', self.client.get('/').text)

    def test_origin_and_content_type(self):
        for origin in (None, 'https://other.example.test'):
            headers = {'Origin': origin} if origin else {}
            response = self.client.post('/api/login', json={}, headers=headers)
            self.assertEqual(response.status_code, 403)
        response = self.client.post('/api/login', data={'email': EMAIL}, headers=HEADERS)
        self.assertEqual(response.status_code, 415)

    def test_streaming_limit_without_content_length(self):
        messages = iter([
            {'type': 'http.request', 'body': bytes(3000), 'more_body': True},
            {'type': 'http.request', 'body': bytes(1100), 'more_body': False},
        ])
        responses = []

        async def receive():
            return next(messages)

        async def send(message):
            responses.append(message)

        async def unexpected_app(*args):
            self.fail('Oversized body reached the application')

        scope = {
            'type': 'http', 'method': 'POST', 'path': '/api/login',
            'headers': [(b'origin', ORIGIN.encode()), (b'content-type', b'application/json')],
        }
        asyncio.run(RequestSecurity(unexpected_app, ORIGIN, True)(scope, receive, send))
        self.assertEqual(responses[0]['status'], 413)
        response = self.client.post(
            '/api/login', content=b' ' * 4097,
            headers={**HEADERS, 'Content-Type': 'application/json'},
        )
        self.assertEqual(response.status_code, 413)

    def test_validation_errors_do_not_echo_credentials(self):
        response = self.post('login', {'email': EMAIL, 'password': 'secret-marker'})
        self.assertEqual(response.status_code, 401)
        response = self.post('login', {'email': EMAIL, 'password': ['secret-marker']})
        self.assertEqual(response.status_code, 422)
        self.assertNotIn('secret-marker', response.text)

    def test_generic_registration_and_login(self):
        first = self.register()
        again = self.register()
        self.assertEqual(first.json(), again.json())
        self.assertEqual(first.status_code, again.status_code)
        missing = self.login('absent@example.test')
        wrong = self.post('login', {'email': EMAIL, 'password': PASSWORD + '!'})
        self.assertEqual((missing.status_code, missing.json()), (wrong.status_code, wrong.json()))
        with self.main.engine.connect() as conn:
            self.assertTrue(conn.execute(text('SELECT password FROM accounts')).scalar_one().startswith('$argon2id$'))

    def test_password_length_and_breach_fail_closed(self):
        response = self.post('register', {'email': EMAIL, 'password': 'too-short'})
        self.assertEqual(response.status_code, 422)
        self.main.password_is_breached.return_value = True
        self.assertEqual(self.register().status_code, 422)
        self.main.password_is_breached.side_effect = RuntimeError()
        self.assertEqual(self.register().status_code, 503)
        with self.main.engine.connect() as conn:
            self.assertEqual(conn.execute(text('SELECT COUNT(*) FROM accounts')).scalar_one(), 0)

    def test_breach_request_sends_only_padded_range_prefix(self):
        digest = hashlib.sha1(PASSWORD.encode(), usedforsecurity=False).hexdigest().upper()
        with patch('security.urlopen', return_value=io.BytesIO((digest[5:] + ':2\n').encode())) as opener:
            self.assertTrue(password_is_breached(PASSWORD))
        request = opener.call_args.args[0]
        self.assertEqual(request.full_url.rsplit('/', 1)[1], digest[:5])
        self.assertEqual(request.get_header('Add-padding'), 'true')
        with patch('security.urlopen', return_value=io.BytesIO((digest[5:] + ':0\n').encode())):
            self.assertFalse(password_is_breached(PASSWORD))

    def test_legacy_login_rehashes_and_keeps_the_account(self):
        salt = bytes(range(16))
        old = hashlib.scrypt(PASSWORD.encode(), salt=salt, n=16384, r=8, p=1).hex()
        with self.main.engine.begin() as conn:
            conn.execute(
                text('INSERT INTO accounts(email,password,data) VALUES (:e,:p,:d)'),
                {'e': EMAIL, 'p': salt.hex() + ':' + old, 'd': '{"Metas":[]}'},
            )
        self.assertEqual(self.login().status_code, 200)
        self.assertEqual(self.client.get('/api/data').json(), {'Metas': []})
        with self.main.engine.connect() as conn:
            self.assertTrue(conn.execute(text('SELECT password FROM accounts')).scalar_one().startswith('$argon2id$'))

    def test_authentication_rejects_excess_concurrent_hashing(self):
        with password_slot(), password_slot():
            self.assertEqual(self.login().status_code, 503)
        self.assertEqual(self.login().status_code, 401)

    def test_rate_limits_account_and_network(self):
        for _ in range(10):
            self.assertEqual(self.login().status_code, 401)
        limited = self.login()
        self.assertEqual(limited.status_code, 429)
        self.assertGreater(int(limited.headers['Retry-After']), 0)
        self.assertEqual(self.login('other@example.test').status_code, 401)
        network = self.main.digest('login_network:testclient')
        with self.main.engine.begin() as conn:
            conn.execute(text('UPDATE auth_attempts SET attempts=120 WHERE attempt_key=:key'), {'key': network})
        self.assertEqual(self.login('different@example.test').status_code, 429)
        self.main.time.return_value += self.main.rate_window
        self.assertEqual(self.login().status_code, 401)

    def test_production_registration_is_private(self):
        with patch.object(self.main, 'registration_enabled', False):
            self.assertEqual(self.client.get('/api/config').json(), {'registration_enabled': False})
            self.assertEqual(self.register().status_code, 403)
            self.main.create_account(self.main.Credentials(email=EMAIL, password=PASSWORD), private=True)
            self.assertEqual(self.login().status_code, 200)

    def test_authentication_logs_exclude_credentials(self):
        self.register()
        with self.assertLogs(self.main.logger, level='INFO') as captured:
            self.assertEqual(self.login('absent@example.test').status_code, 401)
            self.assertEqual(self.login().status_code, 200)
        output = ' '.join(captured.output)
        self.assertIn('login_failed', output)
        self.assertIn('login_succeeded', output)
        self.assertNotIn(PASSWORD, output)
        self.assertNotIn(EMAIL, output)
        self.assertNotIn(self.client.cookies['fb_session'], output)

    def test_registration_rate_limit(self):
        with self.main.engine.begin() as conn:
            conn.execute(text(
                'INSERT INTO auth_attempts(attempt_key,window_start,attempts) VALUES(:key,18000,20)'
            ), {'key': self.main.digest('registration_network:testclient')})
        self.assertEqual(self.register().status_code, 429)
        with self.main.engine.connect() as conn:
            self.assertEqual(conn.execute(text('SELECT COUNT(*) FROM accounts')).scalar_one(), 0)

    def test_session_cookie_rotation_logout_and_expiry(self):
        self.register()
        first = self.login()
        cookie = first.headers['Set-Cookie']
        for attribute in ('HttpOnly', 'Secure', 'SameSite=strict', 'Max-Age=43200'):
            self.assertIn(attribute, cookie)
        old = self.client.cookies['fb_session']
        self.assertEqual(self.login().status_code, 200)
        renewed = self.client.cookies['fb_session']
        self.assertNotEqual(old, renewed)
        other = self.make_client()
        self.assertEqual(other.get('/api/data', headers={'Cookie': 'fb_session=' + old}).status_code, 401)
        self.assertEqual(self.post('logout').status_code, 200)
        self.assertEqual(other.get('/api/data', headers={'Cookie': 'fb_session=' + renewed}).status_code, 401)
        self.login()
        with self.main.engine.begin() as conn:
            conn.execute(text("UPDATE sessions SET expires='2000-01-01T00:00:00+00:00'"))
        self.assertEqual(self.client.get('/api/data').status_code, 401)

    def test_data_isolation_allowlist_and_write_precondition(self):
        self.assertEqual(self.client.get('/api/data').status_code, 401)
        self.register()
        self.register('other@example.test')
        other = self.make_client()
        self.login()
        self.login('other@example.test', other)
        version = self.client.get('/api/data').headers['etag']
        record = {'Metas': [{'Objetivo': 'Reserva', 'Valor alvo': 100, 'Valor guardado': 3}]}
        def save(payload, match=None):
            headers = {**HEADERS, 'If-Match': match} if match else HEADERS
            return self.client.put('/api/data', json=payload, headers=headers)
        self.assertEqual(save(record).status_code, 428)
        self.assertEqual(save({'email': 'other@example.test'}, version).status_code, 422)
        self.assertEqual(save({'Metas': [{'Objetivo':'Reserva','Valor alvo':True,'Valor guardado':0}]}, version).status_code, 422)
        self.assertEqual(save(record, version).status_code, 200)
        self.assertEqual(save({}, version).status_code, 412)
        self.assertEqual(self.client.get('/api/data').json(), record)
        self.assertEqual(other.get('/api/data').json(), {})


if __name__ == '__main__':
    unittest.main()
