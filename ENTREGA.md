# Entrega do Finance Dev Core

A aplicação serve o painel e a API no mesmo domínio. Para a entrega, configure uma hospedagem para Python/ASGI, um PostgreSQL acessível a partir da aplicação e um domínio com HTTPS.

## Configuração

Preencha as variáveis no painel de segredos da hospedagem:

```dotenv
APP_ENV=production
APP_ORIGIN=https://finance.exemplo.com
COOKIE_SECURE=true
DATABASE_URL=postgresql://finance_black_app:SENHA@HOST:5432/finance_black
```

Use as opções de TLS fornecidas pelo provedor do PostgreSQL. Crie um banco e um usuário próprios para a aplicação. O usuário precisa criar as tabelas iniciais e ler e gravar nessas tabelas. Use uma credencial de produção própria.

Instale as dependências com `python -m pip install -r requirements.txt`. Inicie o processo com `python -m uvicorn main:app --host 0.0.0.0 --port 8000`, ajustando a porta conforme a hospedagem. Configure o proxy para atender por HTTPS, encaminhar para a aplicação e limitar o corpo das requisições a 2 MB. Aplique limitação de tentativas ao endpoint `POST /api/login` no proxy. Use `GET /api/health` para verificar se a aplicação alcança o banco.

## Publicação no Render

Use `render.original.yaml` para a branch `main` e informe `DATABASE_URL` no painel. O arquivo `render.yaml` é exclusivo da demonstração. Para um serviço existente, configure `REGISTRATION_ENABLED=true` para permitir cadastro público. Se a variável for omitida, o cadastro em produção fica fechado. O cadastro cria uma conta vazia e não transfere dados. Mantenha a verificação de senhas disponível.

1. Envie somente o código para um repositório privado e autorize o Render a acessá-lo. Confira a lista de arquivos antes do primeiro commit.
2. Crie um Render Postgres e um **Web Service** Python na mesma região. Para dados reais, use um plano de banco com backup e recuperação.
3. No Web Service, use `pip install -r requirements.txt` em **Build Command** e `uvicorn main:app --host 0.0.0.0 --port $PORT` em **Start Command**. Configure **Health Check Path** como `/api/health`.
4. Nas variáveis do serviço, use a **Internal Database URL** do Render Postgres como `DATABASE_URL`, a URL HTTPS do Web Service como `APP_ORIGIN`, `APP_ENV=production` e `COOKIE_SECURE=true`.
5. Valide o serviço com dados fictícios antes de transferir a conta. Para preservar a conta e os registros que já estão no PostgreSQL local, use exportação e restauração em um banco de destino vazio. Mantenha o backup fora do Git e teste a restauração antes de enviar o link.

- [Publicar FastAPI no Render](https://render.com/docs/deploy-fastapi)
- [Backups e recuperação no Render](https://render.com/docs/postgresql-backups)

## Conta do cliente e entrega

1. Se o PostgreSQL de destino está vazio, crie a conta com `python create_account.py EMAIL_DO_CLIENTE` usando o terminal da hospedagem. O comando pede a senha sem exibi-la. Se a conta já existe no ambiente que será transferido, restaure o backup nesse destino para preservar a senha e os dados. Entregue a credencial por um canal privado.
2. Configure backups automáticos do PostgreSQL e confira uma restauração em um banco separado. O backup contém dados financeiros e deve ter acesso restrito.
3. No endereço HTTPS da hospedagem, teste entrar e sair, registrar e editar um lançamento, recarregar a página e conferir a persistência, alternar meses no resumo de salário e abrir o dashboard em uma tela de celular. Use uma conta de teste antes de entregar o acesso ao cliente.
4. Combine com o cliente quem recebe erros da aplicação e pedidos de recuperação de acesso. Esta versão ainda não inclui recuperação de senha por e-mail.

- [HTTPS no FastAPI](https://fastapi.tiangolo.com/pt/deployment/https/)
- [Backup e restauração no PostgreSQL](https://www.postgresql.org/docs/current/backup.html)
