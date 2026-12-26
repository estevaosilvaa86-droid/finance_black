"""Teste de ponta a ponta: sobe o servidor com HTTPS e um banco descartável e usa
o Microsoft Edge (ou o navegador de TEST_BROWSER) como uma pessoa usaria.

Sem argumentos, roda tudo em sequência. Com o nome de uma parte (financas,
planejamento, recuperacao ou conta), roda o acesso e só ela: cada processo tem
servidor e banco próprios, então as partes podem rodar ao mesmo tempo."""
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
from planning_flows import check_planning
from recovery_flows import check_recovery


def check_security_and_privacy(tab, login):
    """2FA pela interface, login com código, exportação e exclusão da conta."""
    import json, pyotp
    tab.set_viewport_size({'width': 1366, 'height': 900})
    tab.get_by_role('button', name='Segurança e dados').click()
    expect(tab.locator('#modal')).to_contain_text('Desativada')
    tab.get_by_role('button', name='Ativar verificação em duas etapas').click()
    tab.get_by_label('Senha atual').fill('new-fictional-password')
    tab.get_by_role('button', name='Continuar').click()
    expect(tab.locator('.qr svg')).to_be_visible()
    totp = pyotp.TOTP(tab.locator('.secret-key').inner_text().strip())
    tab.get_by_label('Código de 6 dígitos').fill(totp.now())
    tab.get_by_role('button', name='Ativar', exact=True).click()
    expect(tab.locator('.recovery-codes li')).to_have_count(8)
    recovery = tab.locator('.recovery-codes li').first.inner_text().strip()
    tab.get_by_role('button', name='Já guardei os códigos').click()
    expect(tab.locator('#modal')).to_contain_text('Ativa')
    tab.locator('[data-modal-close]').click()
    tab.get_by_role('button', name='Sair da conta').click()
    expect(tab.locator('#login')).to_be_visible()
    tab.get_by_label('E-mail').fill('test@example.test')
    tab.locator('#auth-password').fill('new-fictional-password')
    tab.get_by_role('button', name='Entrar', exact=True).click()
    expect(tab.locator('#mfa-field')).to_be_visible()
    expect(tab.locator('#message')).to_contain_text('autenticador')
    tab.locator('#mfa-field input').fill(totp.at(time.time() + 30))
    tab.get_by_role('button', name='Entrar', exact=True).click()
    expect(tab.locator('#app')).to_be_visible()
    tab.get_by_role('button', name='Segurança e dados').click()
    with tab.expect_download() as download:
        tab.get_by_role('button', name='Exportar meus dados').click()
    exported = json.loads(Path(download.value.path()).read_text(encoding='utf-8'))
    assert exported['conta']['email'] == 'test@example.test'
    assert exported['dados'] and exported['historico']
    tab.get_by_role('button', name='Excluir minha conta').click()
    tab.get_by_label('Senha atual').fill('new-fictional-password')
    tab.locator('#modal').get_by_label('Código de verificação').fill(recovery)
    tab.get_by_role('button', name='Excluir conta definitivamente').click()
    tab.locator('#confirm-ok').click()
    expect(tab.locator('#message')).to_contain_text('Conta excluída')
    assert tab.request.get(tab.url.split('#')[0] + 'api/data').status == 401

def test_certificate(directory):
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'Finance DevCore localhost test')])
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


PARTS = {
    'financas': lambda tab, origin, login: check_finances(tab, origin),
    'planejamento': lambda tab, origin, login: check_planning(tab, origin),
    'recuperacao': lambda tab, origin, login: check_recovery(tab, origin),
    'conta': lambda tab, origin, login: check_security_and_privacy(tab, login),
}
chosen = sys.argv[1:] or list(PARTS)
if not set(chosen) <= set(PARTS):
    sys.exit('Partes disponíveis: ' + ', '.join(PARTS))

# Com o computador ocupado, o servidor local chega a pausar por alguns segundos.
expect.set_options(timeout=15000)

with tempfile.TemporaryDirectory() as tmp:
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    origin = f'https://127.0.0.1:{port}'
    cert, key = test_certificate(tmp)
    tls = ssl.create_default_context(cafile=str(cert))
    path = Path(tmp, 'test.db').as_posix()
    env = dict(os.environ, DATABASE_URL=f'sqlite:///{path}', APP_ORIGIN=origin, COOKIE_SECURE='true', APP_ENV='development', SCREEN_PASSWORDS='false')
    inbox = Path(tmp, 'reset-link.txt')
    env.update(RESEND_API_KEY='fake', RESET_EMAIL_FROM='test@example.test', TEST_INBOX=str(inbox))
    from cryptography.fernet import Fernet
    env.update(TOTP_ENCRYPTION_KEY=Fernet.generate_key().decode())
    # Troca só o envio do e-mail: o navegador usa as rotas reais de recuperação.
    server_code = """
import os, sys, threading, uvicorn, main
from app import auth, config
from pathlib import Path
def capture(email, token):
    assert email == 'test@example.test'
    Path(os.environ['TEST_INBOX']).write_text(config.configured_origin + '/#reset=' + token)
auth.send_reset_email = capture
threading.Thread(target=lambda: (sys.stdin.read(), os._exit(0)), daemon=True).start()
uvicorn.run(main.app, port=int(sys.argv[1]), log_level='error', ssl_certfile=sys.argv[2], ssl_keyfile=sys.argv[3])
"""
    server = subprocess.Popen([sys.executable, '-c', server_code, str(port), str(cert), str(key)],
                              env=env, stdin=subprocess.PIPE)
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
            raise RuntimeError('O servidor de teste não iniciou')
        with sync_playwright() as p:
            browser = p.chromium.launch(channel=os.getenv('TEST_BROWSER', 'msedge'))
            tab = browser.new_page(ignore_https_errors=True, viewport={'width':1366,'height':880})
            errors = []
            tab.on('pageerror', lambda error: errors.append(str(error)))
            tab.on('console', lambda message: errors.append(message.text) if 'Content Security Policy' in message.text else None)
            tab.goto(origin)
            def login(password='new-fictional-password'):
                tab.get_by_label('E-mail').fill('test@example.test')
                tab.locator('#auth-password').fill(password)
                tab.get_by_role('button', name='Entrar', exact=True).click()
                expect(tab.locator('#app')).to_be_visible()
            tab.get_by_role('button', name='Criar conta').click()
            expect(tab.locator('#auth-password')).to_have_attribute('minlength', '15')
            tab.get_by_label('E-mail').fill('test@example.test')
            tab.locator('#auth-password').fill('fictional-password')
            tab.get_by_role('button', name='Confirmar cadastro').click()
            expect(tab.locator('#message')).to_contain_text('Solicitação recebida')
            tab.locator('#recovery').click()
            tab.locator('[name="address"]').fill('test@example.test')
            tab.locator('#recover-submit').click()
            expect(tab.locator('#message')).to_contain_text('15 minutos')
            for _ in range(50):
                if inbox.exists() and inbox.stat().st_size:
                    break
                time.sleep(.1)
            tab.goto('about:blank')
            tab.goto(inbox.read_text())
            expect(tab.locator('#new-secret')).to_be_visible()
            assert '#' not in tab.url
            tab.locator('[name="replacement"]').fill('new-fictional-password')
            tab.locator('[name="repeat"]').fill('another-fictional-password')
            tab.locator('#recover-submit').click()
            expect(tab.locator('#message')).to_contain_text('iguais')
            tab.locator('[name="repeat"]').fill('new-fictional-password')
            tab.locator('#recover-submit').click()
            expect(tab.locator('#message')).to_contain_text('Senha atualizada')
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
            for name in chosen:
                PARTS[name](tab, origin, login)
            assert not errors, errors
            browser.close()
        print('Navegador: cadastro, login, inclusão, busca, filtro, edição, saída, novo login, texto literal, celular, TLS e HSTS passaram.')
    finally:
        # Num venv do Windows, terminate() encerra só o iniciador e o test.db segue em uso.
        # Fechar a entrada faz o próprio servidor sair, e wait() espera por ele.
        server.stdin.close()
        server.wait(timeout=10)
