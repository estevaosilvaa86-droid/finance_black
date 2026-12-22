# Guia do código

O que cada arquivo faz, suas principais funções e com quem ele se comunica. Para a visão geral do projeto, comece pelo [README](../README.md).

## O caminho de um lançamento

1. A pessoa preenche o formulário. `telas.js` monta o registro e o coloca no estado da tela (`estado.js`).
2. `api.js` envia todos os dados da conta para `PUT /api/data`, junto com a versão que tinha recebido (ETag).
3. `app/security.py` confere a origem, o tipo e o tamanho da requisição.
4. `app/data.py` identifica a conta pela sessão e chama `app/validation.py` para conferir cada campo.
5. Se a versão ainda é a do banco, os dados são gravados e o histórico registra quantos registros mudaram. Se outra sessão gravou antes, a resposta é 412 e a tela oferece reaplicar as alterações.

## Raiz

| Arquivo | Para que serve |
|---|---|
| [main.py](../main.py) | Ponto de entrada (`uvicorn main:app`). Junta as rotas de `app/`, define as respostas de erro, a rota `/api/health` e entrega os arquivos de `static/`. |
| [create_account.py](../create_account.py) | Cria uma conta pelo terminal, mesmo com o cadastro público fechado. Usa `create_account` de `app/auth.py`. |
| [.env.example](../.env.example) | Modelo das variáveis de ambiente. Copie para `.env`, que nunca vai para o Git. |
| [requirements.txt](../requirements.txt) | Dependências para rodar. `requirements-ops.txt` é usado nos scripts e `requirements-test.txt` acrescenta as dos testes. |
| [render.original.yaml](../render.original.yaml) | Configuração da **produção** no Render. |
| [render.yaml](../render.yaml) | Configuração da **demonstração**, hoje suspensa. |

## Back-end: `app/`

| Arquivo | Para que serve | Principais funções | Comunica-se com |
|---|---|---|---|
| [__init__.py](../app/__init__.py) | Marca `app/` como pacote Python. | – | – |
| [config.py](../app/config.py) | Lê as variáveis de ambiente, recusa uma produção mal configurada e abre o banco. | – | `database`; lido por todas as rotas |
| [core.py](../app/core.py) | Regras que as rotas compartilham: sessão, limites, histórico, senha e segundo fator. | `user`, `limit_attempts`, `audit`, `confirm_password`, `require_same_password`, `check_second_factor` | `config`, `security`, `mfa` |
| [auth.py](../app/auth.py) | Rotas de acesso: cadastro, login, saída e recuperação de senha. | `register`, `login`, `logout`, `forgot_password`, `reset_password` | `core`, `security`, API de e-mail Resend |
| [data.py](../app/data.py) | Rotas para ler e gravar os lançamentos. | `get_data`, `put_data`, `summarize_changes` | `core`, `validation` |
| [validation.py](../app/validation.py) | Confere seções, campos, valores e datas. O erro diz onde está o problema sem repetir o valor. | `validate_dashboard`, `field_problem` | chamado por `data` |
| [account.py](../app/account.py) | Rotas da conta: ativar e desativar o 2FA, exportar os dados e excluir a conta. | `mfa_setup`, `mfa_enable`, `mfa_disable`, `export_data`, `delete_account` | `core`, `mfa` |
| [mfa.py](../app/mfa.py) | Cálculos do 2FA: segredo cifrado, códigos, QR code e códigos de recuperação. | `seal`, `unseal`, `matching_step`, `provisioning`, `use_recovery_code` | `core` e `account` |
| [security.py](../app/security.py) | Senhas (Argon2 e consulta a vazamentos) e proteção de todas as requisições. | `hash_password`, `verify_password`, `password_is_breached`, `RequestSecurity` | `main`, `core`, `auth`, API Pwned Passwords |
| [database.py](../app/database.py) | Conecta ao banco e cria tabelas ou colunas que faltam, sem apagar nada. | `make_engine`, `pending_migrations`, `initialize_database` | `config` e `scripts/` |

### Tabelas do banco

| Tabela | Conteúdo |
|---|---|
| `accounts` | E-mail, hash da senha, dados do 2FA e o JSON com os lançamentos (`data`) |
| `sessions` | Hash do token de sessão, validade e último uso |
| `password_resets` | Hash e validade dos links de recuperação |
| `auth_attempts` | Contadores do limite de tentativas |
| `audit_log` | Quem fez o quê e quando, sem valores financeiros |

## Front-end: `static/`

[index.html](../static/index.html) traz a estrutura das telas e [style.css](../static/style.css), o visual. O navegador carrega os módulos direto, sem etapa de build.

| Módulo | Para que serve | Principais funções | Comunica-se com |
|---|---|---|---|
| [main.js](../static/js/main.js) | Liga os eventos e decide a primeira tela. É o único que age ao carregar. | `enterApp` | todos |
| [estado.js](../static/js/estado.js) | Dados da tela e regras sobre os lançamentos, sem mexer na página. | `state`, `ledger`, `totals`, `splitInstallments`, `rebase` | `util` |
| [api.js](../static/js/api.js) | Carrega e salva em fila. Trata sessão expirada e conflito sem perder o que foi digitado. | `fetchData`, `save`, `openConflict`, `hasUnsaved` | `/api/data`, `estado`, `telas`, `seguranca` |
| [telas.js](../static/js/telas.js) | Desenha as páginas e trata cliques e formulários. | `render`, `navigate`, `bindScreens` | `estado`, `api`, `graficos`, `importacao` |
| [graficos.js](../static/js/graficos.js) | Gráficos em SVG e CSS, sem biblioteca. | `balanceChart`, `breakdown`, `flowChart`, `countUp` | `estado` |
| [importacao.js](../static/js/importacao.js) | Lê extratos OFX e CSV, sugere categorias e importa dados da primeira versão. | `importStatement`, `parseAmount`, `parseDate` | `estado`, `api`, `telas` |
| [seguranca.js](../static/js/seguranca.js) | Login, cadastro, recuperação, saída, 2FA, exportação e exclusão. | `openRelogin`, `showRecovery`, `leaveApp` | `/api/login`, `/api/mfa/*`, `/api/account` e outras |
| [interface.js](../static/js/interface.js) | Peças comuns: janela, avisos, confirmação e animações. | `modalCard`, `toast`, `askConfirm`, `showSaveStatus`, `busy` | `util` |
| [util.js](../static/js/util.js) | Formatação de dinheiro e datas, texto seguro e ícones. | `money`, `esc`, `cents`, `addMonths` | nenhum |

A fonte [Manrope](../static/manrope.woff2) fica no projeto, com a [licença dela](../static/manrope-OFL.txt). O ícone é [devcore.svg](../static/devcore.svg).

## Scripts: `scripts/`

Rode a partir da raiz, com `python -m scripts.<nome>`.

| Arquivo | Para que serve |
|---|---|
| [backup_postgres.py](../scripts/backup_postgres.py) | Gera um backup cifrado e restaura num banco vazio. |
| [migrate_schema.py](../scripts/migrate_schema.py) | Mostra o que falta na estrutura do banco e, com `--apply`, cria. |
| [migrate_to_postgres.py](../scripts/migrate_to_postgres.py) | Copia contas de um SQLite antigo para o PostgreSQL. |
| [audit_secrets.py](../scripts/audit_secrets.py) | Procura senhas e chaves nos arquivos e no histórico do Git. |

[sql/usuario_restrito.sql](../sql/usuario_restrito.sql) cria o usuário do banco que só lê e grava linhas.

## Testes: `tests/`

| Arquivo | O que confere |
|---|---|
| [test_security.py](../tests/test_security.py) | API: login, sessões, limites, 2FA, LGPD, conflito e cabeçalhos. |
| [test_validation.py](../tests/test_validation.py) | Regras dos lançamentos e mensagens de erro. |
| [browser_security.py](../tests/browser_security.py) | Uso real no navegador. Chama os dois arquivos abaixo. |
| [financial_flows.py](../tests/financial_flows.py) | Totais, parcelas, orçamentos, importação e larguras de tela. |
| [recovery_flows.py](../tests/recovery_flows.py) | Conflito, sessão expirada, resposta perdida e limite de 2 MB. |
| [postgres_backup_check.py](../tests/postgres_backup_check.py) | Backup, restauração e inicialização num PostgreSQL temporário. |

O GitHub roda os dois primeiros a cada pull request ([testes.yml](../.github/workflows/testes.yml)).
