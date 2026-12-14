import ipaddress
import os, socket, ssl, subprocess, sys, tempfile, time
from datetime import datetime, timedelta, timezone
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen
from playwright.sync_api import sync_playwright, expect
from financial_flows import check_finances

def test_certificate(directory):
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'Finance Black localhost test')])
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name).issuer_name(name).public_key(private.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(minutes=1)).not_valid_after(now + timedelta(hours=1))
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]), critical=False)
        .sign(private, hashes.SHA256())
    )
    pem = Path(directory, 'localhost.pem')
    key = Path(directory, 'localhost-key.pem')
    pem.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key.write_bytes(private.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
    ))
    return pem, key


with tempfile.TemporaryDirectory() as tmp:
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    origin = f'https://127.0.0.1:{port}'
    cert, key = test_certificate(tmp)
    tls = ssl.create_default_context(cafile=str(cert))
    path = Path(tmp, 'test.db').as_posix()
    env = dict(os.environ, DATABASE_URL=f'sqlite:///{path}', APP_ORIGIN=origin, COOKIE_SECURE='true', APP_ENV='development', SCREEN_PASSWORDS='false')
    server = subprocess.Popen([sys.executable, '-m', 'uvicorn', 'main:app', '--port', str(port), '--log-level', 'error', '--ssl-certfile', str(cert), '--ssl-keyfile', str(key)], env=env)
    try:
        for _ in range(50):
            try:
                with urlopen(origin, timeout=2, context=tls) as response:
                    assert 'max-age=' in response.headers['Strict-Transport-Security']
                    assert "script-src 'self'" in response.headers['Content-Security-Policy']
                break
            except URLError:
                time.sleep(.15)
        else:
            raise RuntimeError('API startup failed')
        with sync_playwright() as p:
            browser = p.chromium.launch(channel=os.getenv('TEST_BROWSER', 'msedge'))
            tab = browser.new_page(ignore_https_errors=True, viewport={'width':1366,'height':880})
            errors = []
            tab.on('pageerror', lambda error: errors.append(str(error)))
            tab.on('console', lambda message: errors.append(message.text) if 'Content Security Policy' in message.text else None)
            tab.goto(origin)
            def login():
                tab.get_by_label('E-mail').fill('test@example.test')
                tab.locator('#auth-password').fill('fictional-password')
                tab.get_by_role('button', name='Entrar', exact=True).click()
                expect(tab.locator('#app')).to_be_visible()
            tab.get_by_role('button', name='Criar conta').click()
            expect(tab.locator('#auth-password')).to_have_attribute('minlength', '15')
            tab.get_by_label('E-mail').fill('test@example.test')
            tab.locator('#auth-password').fill('fictional-password')
            tab.get_by_role('button', name='Confirmar cadastro').click()
            expect(tab.locator('#message')).to_contain_text('Solicitação recebida')
            login()
            tab.locator('[data-page="Movimentações"]').click()
            tab.locator('[name="Descrição"]').fill('Café')
            tab.locator('[name="Categoria"]').fill('Compras')
            tab.locator('[name="Data"]').fill('2026-12-11')
            tab.locator('[name="Valor"]').fill('20')
            tab.get_by_role('button', name='Adicionar', exact=True).click()
            expect(tab.locator('#save-status')).to_have_text('Alterações salvas.')
            tab.locator('#record-search').fill('cafe')
            expect(tab.locator('tr[data-record="0"]')).to_be_visible()
            tab.locator('#record-filter').select_option('Despesa')
            expect(tab.locator('#record-count')).to_have_text('Nenhum registro encontrado.')
            tab.locator('#record-filter').select_option('')
            tab.get_by_role('button', name='Editar', exact=True).click()
            expect(tab.locator('[name="Descrição"]')).to_be_focused()
            tab.locator('[name="Descrição"]').fill('Café <em>especial</em>')
            tab.get_by_role('button', name='Salvar alterações', exact=True).click()
            expect(tab.locator('#save-status')).to_have_text('Alterações salvas.')
            expect(tab.locator('tr[data-record="0"]')).to_contain_text('Café <em>especial</em>')
            expect(tab.locator('tr[data-record="0"] em')).to_have_count(0)
            tab.get_by_role('button', name='Sair da conta').click()
            expect(tab.locator('#login')).to_be_visible()
            assert tab.request.get(origin+'/api/data').status == 401
            login()
            tab.locator('[data-page="Movimentações"]').click()
            expect(tab.locator('tr[data-record="0"]')).to_contain_text('Café <em>especial</em>')
            expect(tab.locator('tr[data-record="0"] em')).to_have_count(0)
            tab.set_viewport_size({'width':390,'height':844})
            assert tab.evaluate('document.documentElement.scrollWidth === innerWidth')
            expect(tab.get_by_role('button', name='Sair da conta')).to_be_visible()
            check_finances(tab, origin)
            assert not errors, errors
            browser.close()
        print('Browser checks passed: register, log in, add, search, filter, edit, sign out, log in again, literal markup, mobile width, TLS and HSTS.')
    finally:
        server.terminate()
        server.wait(timeout=10)
