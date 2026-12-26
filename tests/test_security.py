"""Rotas da API, sessões, limites, 2FA, LGPD e proteções, com um SQLite descartável."""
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

from app.security import RequestSecurity, password_is_breached, password_slot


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
        from app import auth, config, core
        cls.auth, cls.config, cls.core = auth, config, core

    @classmethod
    def tearDownClass(cls):
        cls.config.engine.dispose()
        cls.directory.cleanup()

    def setUp(self):
        with self.config.engine.begin() as conn:
            for table in ('audit_log', 'password_resets', 'auth_attempts', 'sessions', 'accounts'):
                conn.execute(text(f'DELETE FROM {table}'))
        self.client = self.make_client()
        self.enterContext(patch.object(self.core, 'password_is_breached', return_value=False))
        # O relógio é lido nos limites de tentativa (core) e nos links de recuperação (auth).
        self.enterContext(patch.object(self.core, 'time', return_value=18000))
        self.enterContext(patch.object(self.auth, 'time', return_value=18000))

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
        # O FastAPI guarda cada include_router como um nó; abre-se o router original.
        routes = set()
        for route in self.main.app.routes:
            included = getattr(route, 'original_router', None)
            routes |= {r.path for r in included.routes} if included else {route.path}
        self.assertEqual(routes, {
            '/api/config', '/api/health', '/api/register', '/api/login', '/api/logout', '/api/data',
            '/api/forgot-password', '/api/reset-password', '/api/account', '/api/mfa/setup',
            '/api/mfa/enable', '/api/mfa/disable', '/api/export', '/api/account/delete', '',
        })

    @patch.dict(os.environ, RESEND_API_KEY='fake', RESET_EMAIL_FROM='test@example.test')
    def test_reset_flow(self):
        import json
        self.register()
        self.login()
        with patch.object(self.auth, 'HTTPSConnection') as client:
            client.return_value.getresponse.return_value.status = 200
            def request_link():
                result = self.post('forgot-password', {'email': EMAIL})
                self.assertEqual(result.status_code, 202)
                payload = json.loads(client.return_value.request.call_args.kwargs['body'])
                self.assertEqual(payload['to'], [EMAIL])
                return payload['text'].split(ORIGIN + '/#reset=')[1].split()[0]
            unknown = self.post('forgot-password', {'email': 'other@example.test'})
            self.assertEqual(unknown.status_code, 202)
            client.return_value.request.assert_not_called()
            first = request_link()
            token = request_link()
            with self.config.engine.connect() as conn:
                keys = conn.execute(text('SELECT token_hash FROM password_resets')).scalars().all()
                self.assertIn(self.core.digest(token), keys)
                self.assertNotIn(token, keys)
            data = {'token': token, 'password': 'replacement fictional passphrase'}
            with patch.object(self.auth, 'time', return_value=18900), patch.object(self.core, 'time', return_value=18900):
                self.assertEqual(self.post('reset-password', data).status_code, 400)
            self.assertEqual(self.post('reset-password', dict(data, password='short')).status_code, 422)
            self.assertEqual(self.post('reset-password', data, self.make_client()).status_code, 200)
            self.assertEqual(self.client.get('/api/data').status_code, 401)
            for used in (first, token):
                self.assertEqual(self.post('reset-password', dict(data, token=used)).status_code, 400)
            self.assertEqual(self.login().status_code, 401)
            self.assertEqual(self.post('login', {'email':EMAIL, 'password':data['password']}).status_code, 200)

    def test_forgot_password_hidden_without_email_service(self):
        with patch.dict(os.environ, RESEND_API_KEY='', RESET_EMAIL_FROM=''):
            self.assertIs(self.client.get('/api/config').json()['password_recovery'], False)
        with patch.dict(os.environ, RESEND_API_KEY='fake', RESET_EMAIL_FROM='test@example.test'):
            self.assertIs(self.client.get('/api/config').json()['password_recovery'], True)
        self.assertIn('id="recovery" class="link" hidden', self.client.get('/').text)

    def test_reset_delivery_failure(self):
        self.register()
        with patch.dict(os.environ, RESEND_API_KEY=''):
            self.assertEqual(self.post('forgot-password', {'email':EMAIL}).status_code, 503)
        with patch.dict(os.environ, RESEND_API_KEY='fake', RESET_EMAIL_FROM='test@example.test'), \
                patch.object(self.auth, 'send_reset_email', side_effect=OSError()):
            for _ in range(3):
                self.assertEqual(self.post('forgot-password', {'email':EMAIL}).status_code, 202)
            self.assertEqual(self.post('forgot-password', {'email':EMAIL}).status_code, 429)
            with self.config.engine.connect() as conn:
                self.assertEqual(conn.execute(text('SELECT count(*) FROM password_resets')).scalar(), 0)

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
            self.assertIn("manifest-src 'self';", response.headers['content-security-policy'])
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
        with self.config.engine.connect() as conn:
            self.assertTrue(conn.execute(text('SELECT password FROM accounts')).scalar_one().startswith('$argon2id$'))

    def test_password_length_and_breach_fail_closed(self):
        response = self.post('register', {'email': EMAIL, 'password': 'too-short'})
        self.assertEqual(response.status_code, 422)
        self.core.password_is_breached.return_value = True
        self.assertEqual(self.register().status_code, 422)
        self.core.password_is_breached.side_effect = RuntimeError()
        self.assertEqual(self.register().status_code, 503)
        with self.config.engine.connect() as conn:
            self.assertEqual(conn.execute(text('SELECT COUNT(*) FROM accounts')).scalar_one(), 0)

    def test_breach_request_sends_only_padded_range_prefix(self):
        digest = hashlib.sha1(PASSWORD.encode(), usedforsecurity=False).hexdigest().upper()
        with patch('app.security.urlopen', return_value=io.BytesIO((digest[5:] + ':2\n').encode())) as opener:
            self.assertTrue(password_is_breached(PASSWORD))
        request = opener.call_args.args[0]
        self.assertEqual(request.full_url.rsplit('/', 1)[1], digest[:5])
        self.assertEqual(request.get_header('Add-padding'), 'true')
        with patch('app.security.urlopen', return_value=io.BytesIO((digest[5:] + ':0\n').encode())):
            self.assertFalse(password_is_breached(PASSWORD))

    def test_legacy_login_rehashes_and_keeps_the_account(self):
        salt = bytes(range(16))
        old = hashlib.scrypt(PASSWORD.encode(), salt=salt, n=16384, r=8, p=1).hex()
        with self.config.engine.begin() as conn:
            conn.execute(
                text('INSERT INTO accounts(email,password,data) VALUES (:e,:p,:d)'),
                {'e': EMAIL, 'p': salt.hex() + ':' + old, 'd': '{"Metas":[]}'},
            )
        self.assertEqual(self.login().status_code, 200)
        self.assertEqual(self.client.get('/api/data').json(), {'Metas': []})
        with self.config.engine.connect() as conn:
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
        network = self.core.digest('login_network:testclient')
        with self.config.engine.begin() as conn:
            conn.execute(text('UPDATE auth_attempts SET attempts=120 WHERE attempt_key=:key'), {'key': network})
        self.assertEqual(self.login('different@example.test').status_code, 429)
        self.core.time.return_value += self.config.rate_window
        self.assertEqual(self.login().status_code, 401)

    def test_production_registration_is_private(self):
        with patch.object(self.config, 'registration_enabled', False):
            self.assertEqual(self.client.get('/api/config').json()['registration_enabled'], False)
            self.assertEqual(self.register().status_code, 403)
            self.auth.create_account(self.auth.Credentials(email=EMAIL, password=PASSWORD), private=True)
            self.assertEqual(self.login().status_code, 200)

    def test_authentication_logs_exclude_credentials(self):
        self.register()
        with self.assertLogs(self.config.logger, level='INFO') as captured:
            self.assertEqual(self.login('absent@example.test').status_code, 401)
            self.assertEqual(self.login().status_code, 200)
        output = ' '.join(captured.output)
        self.assertIn('login_failed', output)
        self.assertIn('login_succeeded', output)
        self.assertNotIn(PASSWORD, output)
        self.assertNotIn(EMAIL, output)
        self.assertNotIn(self.client.cookies['fb_session'], output)

    def test_registration_rate_limit(self):
        with self.config.engine.begin() as conn:
            conn.execute(text(
                'INSERT INTO auth_attempts(attempt_key,window_start,attempts) VALUES(:key,18000,20)'
            ), {'key': self.core.digest('registration_network:testclient')})
        self.assertEqual(self.register().status_code, 429)
        with self.config.engine.connect() as conn:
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
        with self.config.engine.begin() as conn:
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

    # ---- Correções da auditoria ------------------------------------------

    def save_dashboard(self, payload, client=None):
        client = client or self.client
        version = client.get('/api/data').headers['etag']
        return client.put('/api/data', json=payload, headers={**HEADERS, 'If-Match': version})

    def test_attacker_cannot_lock_out_the_owner(self):
        self.register()
        with patch.object(self.config, 'client_ip_header', 'True-Client-IP'):
            attacker = {**HEADERS, 'True-Client-IP': '203.0.113.9'}
            owner = {**HEADERS, 'True-Client-IP': '198.51.100.7'}
            wrong = {'email': EMAIL, 'password': 'wrong fictional passphrase'}
            for _ in range(10):
                self.assertEqual(self.client.post('/api/login', json=wrong, headers=attacker).status_code, 401)
            self.assertEqual(self.client.post('/api/login', json=wrong, headers=attacker).status_code, 429)
            right = {'email': EMAIL, 'password': PASSWORD}
            self.assertEqual(self.client.post('/api/login', json=right, headers=owner).status_code, 200)
            forged = {**HEADERS, 'True-Client-IP': 'not-an-ip'}
            self.assertEqual(self.client.post('/api/login', json=wrong, headers=forged).status_code, 401)

    def test_idle_session_expires_but_activity_keeps_it(self):
        self.register()
        self.login()
        self.assertEqual(self.client.get('/api/data').status_code, 200)
        idle = self.core.utc_now() - self.core.timedelta(seconds=self.config.session_idle_seconds + 1)
        with self.config.engine.begin() as conn:
            conn.execute(text('UPDATE sessions SET last_seen=:t'), {'t': idle.isoformat()})
        self.assertEqual(self.client.get('/api/data').status_code, 401)
        with self.config.engine.connect() as conn:
            self.assertEqual(conn.execute(text('SELECT COUNT(*) FROM sessions')).scalar_one(), 0)

    def test_money_rejects_fractions_of_cents(self):
        self.register()
        self.login()
        goal = lambda value: {'Metas': [{'Objetivo': 'Reserva', 'Valor alvo': value, 'Valor guardado': '0'}]}
        for value in ('10.123', 10.001, '1e-3'):
            self.assertEqual(self.save_dashboard(goal(value)).status_code, 422, value)
        detail = self.save_dashboard(goal('10.123')).json()['detail']
        self.assertEqual(detail, 'Metas, registro 1, campo Valor alvo: use no máximo 2 casas decimais.')
        self.assertNotIn('10.123', detail)
        for value in ('10.50', '10', 7, '1e3', 10.5):
            self.assertEqual(self.save_dashboard(goal(value)).status_code, 200, value)

    def test_recurring_bills_and_budgets(self):
        self.register()
        self.login()
        bill = lambda **extra: {'Contas fixas': [dict({'Descrição': 'Luz', 'Vencimento': '2026-12-10', 'Valor': '90'}, **extra)]}
        self.assertEqual(self.save_dashboard(bill()).status_code, 200)  # contas antigas, sem o campo
        self.assertEqual(self.save_dashboard(bill(Recorrente='Sim')).status_code, 200)
        self.assertEqual(self.save_dashboard(bill(Recorrente='Talvez')).status_code, 422)
        budget = lambda value: {'Orçamentos': [{'Categoria': 'Alimentação', 'Valor limite': value}]}
        self.assertEqual(self.save_dashboard(budget('800')).status_code, 200)
        for value in ('-1', '10.001', 'muito'):
            self.assertEqual(self.save_dashboard(budget(value)).status_code, 422, value)
        self.assertEqual(self.save_dashboard({'Orçamentos': [{'Categoria': 'X'}]}).status_code, 422)

    def test_goal_deadline_is_optional_and_validated(self):
        self.register()
        self.login()
        goal = lambda **extra: {'Metas': [dict({'Objetivo': 'Reserva', 'Valor alvo': '1000', 'Valor guardado': '0'}, **extra)]}
        self.assertEqual(self.save_dashboard(goal()).status_code, 200)  # metas antigas, sem prazo
        self.assertEqual(self.save_dashboard(goal(Prazo='2027-06-30')).status_code, 200)
        for value in ('30/06/2027', 'amanhã', '2027-02-30'):
            self.assertEqual(self.save_dashboard(goal(Prazo=value)).status_code, 422, value)

    def test_audit_log_records_who_when_what_without_values(self):
        self.register()
        self.login()
        first = {'Movimentações': [
            {'Descrição': 'Mercado secreto', 'Tipo': 'Despesa', 'Categoria': 'Casa', 'Data': '2026-01-02', 'Valor': '321.09'},
        ]}
        self.assertEqual(self.save_dashboard(first).status_code, 200)
        edited = {'Movimentações': [dict(first['Movimentações'][0], Valor='400.00')]}
        self.assertEqual(self.save_dashboard(edited).status_code, 200)
        self.assertEqual(self.save_dashboard({'Movimentações': []}).status_code, 200)
        self.post('logout')
        with self.config.engine.connect() as conn:
            rows = conn.execute(text('SELECT email, at, action, details FROM audit_log ORDER BY id')).all()
        self.assertEqual([r.action for r in rows], ['login', 'dados_alterados', 'dados_alterados', 'dados_alterados', 'logout'])
        self.assertTrue(all(r.email == EMAIL and r.at for r in rows))
        self.assertIn('"incluidos": 1', rows[1].details)
        self.assertIn('"alterados": 1', rows[2].details)
        self.assertIn('"excluidos": 1', rows[3].details)
        joined = ' '.join(r.details for r in rows)
        for secret in ('Mercado secreto', '321.09', '400.00', PASSWORD):
            self.assertNotIn(secret, joined)

    def test_export_and_account_deletion(self):
        self.register()
        self.register('other@example.test')
        self.login()
        record = {'Metas': [{'Objetivo': 'Reserva', 'Valor alvo': '100', 'Valor guardado': '3'}]}
        self.assertEqual(self.save_dashboard(record).status_code, 200)
        exported = self.client.get('/api/export')
        self.assertEqual(exported.status_code, 200)
        self.assertIn('attachment', exported.headers['content-disposition'])
        body = exported.json()
        self.assertEqual(body['conta']['email'], EMAIL)
        self.assertEqual(body['dados'], record)
        self.assertIn('login', [h['acao'] for h in body['historico']])
        self.assertNotIn('password', exported.text)
        self.assertEqual(self.post('account/delete', {'password': 'wrong fictional passphrase'}).status_code, 403)
        self.assertEqual(self.post('account/delete', {'password': PASSWORD}).status_code, 200)
        self.assertEqual(self.client.get('/api/data').status_code, 401)
        self.assertEqual(self.login().status_code, 401)
        with self.config.engine.connect() as conn:
            self.assertEqual(conn.execute(text('SELECT email FROM accounts')).scalars().all(), ['other@example.test'])
            self.assertEqual(conn.execute(text('SELECT COUNT(*) FROM audit_log WHERE email=:e'), {'e': EMAIL}).scalar_one(), 0)

    def test_password_changed_during_confirmation_is_refused(self):
        """A senha é conferida fora da transação; se ela mudar nesse intervalo, nada é alterado."""
        from cryptography.fernet import Fernet
        from app.security import verify_password
        self.enterContext(patch.dict(os.environ, TOTP_ENCRYPTION_KEY=Fernet.generate_key().decode()))
        self.register()
        self.login()
        with self.config.engine.connect() as conn:
            original = conn.execute(text('SELECT password FROM accounts')).scalar_one()

        def verify_then_reset(password, stored):
            result = verify_password(password, stored)
            with self.config.engine.begin() as conn:  # redefinição concluída por outra requisição
                conn.execute(text("UPDATE accounts SET password='redefinida' WHERE email=:e"), {'e': EMAIL})
            return result

        for path in ('account/delete', 'mfa/setup', 'mfa/disable'):
            with self.config.engine.begin() as conn:
                conn.execute(text('UPDATE accounts SET password=:p'), {'p': original})
            with patch.object(self.core, 'verify_password', side_effect=verify_then_reset):
                self.assertEqual(self.post(path, {'password': PASSWORD}).status_code, 409, path)
        with self.config.engine.connect() as conn:
            row = conn.execute(text('SELECT totp_pending FROM accounts WHERE email=:e'), {'e': EMAIL}).one()
        self.assertIsNone(row.totp_pending)

    def test_two_factor_authentication(self):
        import pyotp
        from cryptography.fernet import Fernet
        self.enterContext(patch.dict(os.environ, TOTP_ENCRYPTION_KEY=Fernet.generate_key().decode()))
        moment = 1_800_000_000  # relógio fixo: o teste não depende da virada de 30 s
        self.enterContext(patch('app.mfa.time', return_value=moment))
        self.register()
        self.login()
        self.assertEqual(self.client.get('/api/account').json()['mfa_enabled'], False)
        self.assertEqual(self.post('mfa/setup', {'password': 'wrong fictional passphrase'}).status_code, 403)
        setup = self.post('mfa/setup', {'password': PASSWORD})
        self.assertEqual(setup.status_code, 200)
        self.assertTrue(setup.json()['qr'].startswith('<svg'))
        secret = setup.json()['secret']
        with self.config.engine.connect() as conn:
            stored = conn.execute(text('SELECT totp_pending FROM accounts WHERE email=:e'), {'e': EMAIL}).scalar_one()
        self.assertNotIn(secret, stored)
        self.assertEqual(self.post('mfa/enable', {'code': '000000'}).status_code, 422)
        totp = pyotp.TOTP(secret)
        enabled = self.post('mfa/enable', {'code': totp.at(moment)})
        self.assertEqual(enabled.status_code, 200)
        recovery = enabled.json()['recovery_codes']
        self.assertEqual(len(recovery), 8)

        fresh = self.make_client()
        missing = self.login(client=fresh)
        self.assertEqual((missing.status_code, missing.headers.get('x-mfa-required')), (401, 'true'))
        bad = self.post('login', {'email': EMAIL, 'password': PASSWORD, 'code': '123456'}, fresh)
        self.assertEqual(bad.status_code, 401)
        wrong_password = self.post('login', {'email': EMAIL, 'password': 'wrong fictional passphrase', 'code': totp.at(moment + 30)}, fresh)
        self.assertEqual((wrong_password.status_code, wrong_password.headers.get('x-mfa-required')), (401, None))
        # O código já usado na ativação não pode ser reaproveitado.
        replay = self.post('login', {'email': EMAIL, 'password': PASSWORD, 'code': totp.at(moment)}, fresh)
        self.assertEqual(replay.status_code, 401)
        later = totp.at(moment + 30)
        self.assertEqual(self.post('login', {'email': EMAIL, 'password': PASSWORD, 'code': later}, fresh).status_code, 200)
        recovered = self.make_client()
        self.assertEqual(self.post('login', {'email': EMAIL, 'password': PASSWORD, 'code': recovery[0]}, recovered).status_code, 200)
        self.assertEqual(self.post('login', {'email': EMAIL, 'password': PASSWORD, 'code': recovery[0]}, self.make_client()).status_code, 401)

        # Chave perdida: TOTP fica indisponível, mas o código de recuperação ainda entra.
        with patch.dict(os.environ, TOTP_ENCRYPTION_KEY=''):
            self.assertEqual(self.post('login', {'email': EMAIL, 'password': PASSWORD, 'code': totp.at(moment + 30)}, self.make_client()).status_code, 503)
            self.assertEqual(self.post('login', {'email': EMAIL, 'password': PASSWORD, 'code': recovery[2]}, self.make_client()).status_code, 200)
        self.assertEqual(self.post('mfa/disable', {'password': PASSWORD}).status_code, 401)
        self.assertEqual(self.post('mfa/disable', {'password': PASSWORD, 'code': recovery[1]}).status_code, 200)
        with self.config.engine.begin() as conn:  # o teste já passou de 10 logins da mesma origem
            conn.execute(text('DELETE FROM auth_attempts'))
        self.assertEqual(self.login(client=self.make_client()).status_code, 200)
        with self.config.engine.connect() as conn:
            actions = conn.execute(text('SELECT action FROM audit_log')).scalars().all()
        for action in ('2fa_ativado', 'codigo_recuperacao_usado', '2fa_desativado'):
            self.assertIn(action, actions)

    def test_two_factor_unavailable_without_key(self):
        self.enterContext(patch.dict(os.environ, TOTP_ENCRYPTION_KEY=''))
        self.register()
        self.login()
        self.assertEqual(self.client.get('/api/account').json()['mfa_available'], False)
        self.assertEqual(self.post('mfa/setup', {'password': PASSWORD}).status_code, 503)


if __name__ == '__main__':
    unittest.main()
