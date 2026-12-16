# Finance DevCore

Painel de finanças pessoais: saldo, receitas e despesas do mês, cartões, contas fixas, dívidas, metas e investimentos. O foco é a segurança: login com verificação em duas etapas, sessões que expiram, log de auditoria e dados isolados por conta.

![Painel](docs/finance-painel.png)

| Login | No celular |
|---|---|
| ![Login](docs/finance-login.png) | <img src="docs/finance-celular.png" width="260" alt="Painel no celular"> |

> Os valores das imagens são fictícios.

## O que o sistema faz
- **Visão geral:** saldo, receitas e despesas do mês, saldo dos últimos 6 meses e gastos por categoria.
- **Lançamentos:** movimentações, salário, cartões, parcelas e contas fixas recorrentes.
- **Planejamento:** orçamentos por categoria, metas, dívidas e investimentos, com resumo anual.
- **Importação:** traz dados antigos de outro controle.
- **Privacidade (LGPD):** exportação dos próprios dados e exclusão da conta. Um botão esconde os valores na tela.

## Segurança
- Senhas com **Argon2** e consulta a senhas vazadas sem enviar a senha (só um prefixo do hash).
- **Verificação em duas etapas (TOTP)** com QR Code e códigos de recuperação; o segredo fica cifrado no banco.
- Sessão por cookie seguro, com troca a cada login, limite de 12 h e expiração por inatividade.
- Limite de tentativas por conta e por rede, sem deixar um atacante bloquear o dono da conta.
- Conferência de origem e tipo de conteúdo, limite de tamanho das requisições e cabeçalhos de segurança.
- **Log de auditoria** (quem, quando e o quê) sem gravar valores nem credenciais.
- Recuperação de senha por e-mail (Resend), com link de 15 minutos.
- Backup cifrado do PostgreSQL e usuário de banco com permissões restritas ([sql/usuario_restrito.sql](sql/usuario_restrito.sql)).

Detalhes em [AUDITORIA_SEGURANCA.md](AUDITORIA_SEGURANCA.md).

## Tecnologias
- **Back-end:** Python 3.13, FastAPI, SQLAlchemy 2 e PostgreSQL (SQLite para rodar na sua máquina).
- **Segurança:** argon2-cffi, pyotp, segno (QR Code) e cryptography.
- **Front-end:** HTML, CSS e JavaScript sem framework ([static](static)).
- **Testes:** unittest (28 testes de segurança e regras) e Playwright (fluxos no navegador).

## Como rodar
```bash
python -m venv .venv
# Windows: .venv\Scripts\activate    Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python -m uvicorn main:app --reload
```

Abra http://localhost:8000 e crie uma conta. Sem `DATABASE_URL`, o app usa um arquivo SQLite local.

## Testes
```bash
pip install -r requirements-test.txt
python -m unittest tests.test_security
```

## Publicação
O passo a passo para hospedar (Render, PostgreSQL, HTTPS, backups e 2FA) está em [ENTREGA.md](ENTREGA.md).

---
Projeto de estudo de [Estevão Silva](https://github.com/estevaosilvaa86-droid), estudante de Análise e Desenvolvimento de Sistemas.
