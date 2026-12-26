# Finance DevCore

Painel de finanças pessoais com login, 2FA e dados separados por conta. O mesmo servidor entrega o site e a API.

## Stack
- Python 3.13, FastAPI e SQLAlchemy 2
- PostgreSQL em produção, SQLite na máquina local
- HTML, CSS e JavaScript em módulos nativos, sem framework nem etapa de build

## Comandos
- Instalar: `pip install -r requirements-test.txt`
- Rodar: `python -m uvicorn main:app --reload`
- Testes da API: `python -m unittest tests.test_security tests.test_validation`
- Teste no navegador (usa o Edge, cerca de 1 minuto): `python tests/browser_security.py`
- Só uma parte dele: acrescente `financas`, `planejamento`, `recuperacao` ou `conta`. As partes podem rodar ao mesmo tempo
- Backup no PostgreSQL: `python tests/postgres_backup_check.py`, com `PYTHONPATH=.` e `PG_BIN_DIR` apontando para a pasta `bin` do PostgreSQL
- Busca por segredos: `python -m scripts.audit_secrets`
- Sintaxe: `python -m compileall -q main.py create_account.py app scripts tests` e `node --check` nos arquivos de `static/js/`

## Estrutura
`app/` é o back-end, `static/` o site, `scripts/` a operação e `tests/` os testes. O que cada arquivo faz está em [docs/CODIGO.md](docs/CODIGO.md): atualize-o ao criar, mover ou apagar um arquivo.

## Convenções
- Português do Brasil, com acentos, em textos, comentários, documentos, commits e pull requests. Nomes de branch em português, sem acento.
- Não traduza rotas, funções, variáveis, campos do banco nem comandos.
- Comente só o porquê do que não é óbvio.
- Todo texto vindo dos dados passa por `esc()` antes de entrar em `innerHTML`.
- Some dinheiro em centavos inteiros (`cents`, `sumReais`).
- Conta ou regra de planejamento fica em `static/js/planejamento.js`, sem DOM. O HTML dos painéis fica em `static/js/paineis.js`.
- Um campo novo de lançamento entra em `app/validation.py` e em `static/js/estado.js`.
- Todo valor em dinheiro na tela precisa sumir com "Ocultar valores" (classe `amount` ou regra `.private` no CSS).
- Mudança de comportamento vem com teste. Não adicione dependência sem perguntar.

## Não mexer sem autorização
- Não abra nem publique `.env`, bancos `*.db` ou backups. Nunca mostre um segredo: diga só o arquivo e a linha.
- Mantenha as proteções: Argon2, 2FA, CSP, conferência de origem, limite de tentativas, ETag/`If-Match` e histórico.
- Não reescreva o histórico do Git.
- Push, merge, deploy e mudanças na hospedagem ou no banco só quando pedidos.

## Publicação
- Todo merge na `main` publica em produção automaticamente. Trabalhe em uma branch e abra um pull request.
- As variáveis de produção são mudadas no painel do Render. O `render.original.yaml` não está ligado a um Blueprint; mantenha os dois iguais.
- O nome do serviço no painel (`finance-devcore-app`) é diferente do endereço do site.

## Armadilhas
- Importar `main` sem `DATABASE_URL` cria um `finance.db` na raiz.
- `ConnectionResetError` na saída do teste de navegador, no Windows, é ruído. O que vale são as linhas "passaram" e o código de saída.
