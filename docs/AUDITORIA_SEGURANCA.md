# Segurança do Finance DevCore

O que protege o sistema, como cada proteção é testada e o que ainda é limitação. As referências foram o [OWASP Top 10:2025](https://top10.owasp.org/), o [OWASP ASVS 5.0.0](https://asvs.owasp.org/) e o guia [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).

Esta é uma revisão do próprio autor, feita em dezembro de 2026. Ela não substitui um teste de invasão independente.

## Dados guardados

O banco guarda e-mail, hash da senha, hashes de sessão e de links de recuperação, segredo do 2FA cifrado, histórico de ações e os lançamentos. O sistema não pede CPF nem número de cartão, não processa pagamentos e não se conecta a bancos. O extrato importado é lido no navegador; só os lançamentos confirmados vão para o servidor.

## Rotas

| Rota | Quem acessa |
|---|---|
| `GET /` e arquivos de `static/` | Público |
| `GET /api/config`, `GET /api/health` | Público, sem dados sensíveis |
| `POST /api/register` | Público só com `REGISTRATION_ENABLED=true`. A configuração de produção deixa fechado |
| `POST /api/login` | Público, com limite por conta e por rede |
| `POST /api/forgot-password`, `POST /api/reset-password` | Público, com limite, resposta genérica e link de uso único |
| `POST /api/logout` | Encerra a sessão do cookie recebido |
| `GET` e `PUT /api/data` | Sessão válida. A conta vem da sessão, nunca do pedido |
| `GET /api/account`, `GET /api/export` | Sessão válida |
| `POST /api/mfa/setup`, `POST /api/mfa/disable`, `POST /api/account/delete` | Sessão válida e senha; código, se o 2FA estiver ativo |
| `POST /api/mfa/enable` | Sessão válida e código do aplicativo autenticador |

## Proteções

| Risco | Proteção |
|---|---|
| Senha fraca ou vazada | Argon2id, mínimo de 15 caracteres e consulta ao [Pwned Passwords](https://haveibeenpwned.com/API/v3), que recebe só 5 caracteres do hash |
| Adivinhar a senha | 10 tentativas por conta e origem a cada 15 minutos, com teto de 100 por conta. Quem ataca não bloqueia o dono |
| Descobrir quem tem conta | Login, cadastro e recuperação respondem igual para contas existentes ou não |
| Roubo de sessão | Cookie `HttpOnly`, `Secure` e `SameSite=Strict`, só o hash no banco, fim após 30 minutos sem uso ou 12 horas |
| Senha descoberta por outra pessoa | 2FA opcional (TOTP) com segredo cifrado, sem reuso de código e com 8 códigos de recuperação |
| Esquecer a senha | Link por e-mail, válido por 15 minutos e uma única vez. A troca encerra todas as sessões |
| Ver dados de outra conta | Toda consulta usa o e-mail da sessão |
| Injeção de SQL | Valores sempre enviados como parâmetros |
| Script malicioso em textos (XSS) | Texto escapado antes de ir para a página e CSP que só aceita scripts do próprio site |
| Requisição forjada por outro site (CSRF) | Conferência de `Origin` em toda escrita, além do `SameSite` |
| Requisição gigante | Limite de 2 MB nos lançamentos e 4 KB nas demais, contado nos bytes recebidos |
| Duas sessões gravando ao mesmo tempo | ETag e `If-Match`: a segunda recebe 412 em vez de sobrescrever |
| Senha trocada no meio de uma operação | A operação trava a conta, confere de novo e recusa com 409 |
| Vazamento por mensagens ou logs | Erros não repetem o que foi enviado. Logs e histórico não guardam senhas nem valores |

Em produção, o sistema não inicia sem HTTPS, cookie seguro e PostgreSQL.

## Como conferir

```bash
pip install -r requirements-test.txt
python -m unittest tests.test_security tests.test_validation   # 33 testes
python tests/browser_security.py                               # uso real no Microsoft Edge
python -m scripts.audit_secrets                                # segredos nos arquivos e commits
```

Backup e restauração são testados num PostgreSQL temporário. No PowerShell:

```powershell
$env:PG_BIN_DIR = 'C:\Program Files\PostgreSQL\18\bin'   # ajuste para a sua versão
$env:PYTHONPATH = (Get-Location).Path
python tests/postgres_backup_check.py
```

Os testes não acessam a produção. A consulta de senhas vazadas e o envio de e-mail são simulados.

## Limitações conhecidas

- **Isolamento feito pela API:** o banco não usa regras por linha (RLS).
- **CSP com estilos inline:** os gráficos dependem deles. Scripts inline continuam proibidos.
- **Dependências:** as versões são fixas, mas sem conferência de hash na instalação.
- **Operação:** alertas, retenção de backups e proteção contra ataques de volume dependem de quem hospeda.
- **LGPD:** exportação e exclusão existem. Quem publicar o sistema para outras pessoas ainda precisa definir política de privacidade, retenção e canal de atendimento.
