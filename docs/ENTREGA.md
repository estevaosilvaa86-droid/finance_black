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

## Recuperação de senha por e-mail

No [Resend](https://resend.com/domains), verifique o domínio do remetente. Crie uma chave com permissão de envio limitada ao domínio. Desative o rastreamento de cliques para preservar o link de recuperação.

Configure no ambiente do serviço web do Render ou no arquivo local `.env` e reinicie o processo.

- `RESEND_API_KEY` recebe a chave secreta de envio. Não a salve no Git.
- `RESET_EMAIL_FROM` recebe um endereço do domínio verificado, como `acesso@seudominio.com.br`.
- `APP_ORIGIN` deve ser a origem exata do painel, em HTTPS em produção. Um endereço localhost só serve para testes na própria máquina.

O servidor cria a tabela password_resets ao iniciar. Sem configuração, o pedido retorna 503. Com a configuração presente, a resposta é genérica e o envio ocorre em segundo plano. Em caso de falha, procure reset_delivery_failed nos logs e confira os eventos no Resend. Teste com uma conta própria, confira o spam e confirme o acesso com a nova senha. O link vale 15 minutos e a troca encerra todas as sessões da conta.

## Atualização de segurança (migração, usuário restrito e 2FA)

Faça nesta ordem. Nenhum passo apaga dados.

1. **Backup.** Com a URL do dono do banco, rode `python backup_postgres.py backup` (veja AUDITORIA_SEGURANCA.md, seção 1) e confira que o arquivo cifrado foi gerado.
2. **Migração.** `MIGRATION_DATABASE_URL=<URL do dono> python migrate_schema.py` mostra o que falta. Depois rode o mesmo comando com `--apply`.
3. **Usuário restrito.** Gere uma senha com `python -c "import secrets; print(secrets.token_urlsafe(32))"`, troque o marcador em `sql/usuario_restrito.sql` só na hora de colar (não salve) e rode o SQL no SQL Editor do Neon, conectado como `neondb_owner`.
4. **Render, em Environment:**
   - `DATABASE_URL`: troque usuário e senha por `finance_app` e pela senha nova, e mantenha host, banco, `sslmode=require` e `channel_binding=require`. O `channel_binding` amarra a autenticação ao certificado do servidor e impede interceptação. Não use `sslrootcert=system`: no Windows ele não encontrou a CA do Neon, e no Render pode derrubar a conexão.
   - `TOTP_ENCRYPTION_KEY`: gere com `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`.
   - `CLIENT_IP_HEADER=True-Client-IP` e `SESSION_IDLE_MINUTES=30`.
5. **Deploy e teste.** Entre, salve um lançamento, ative 2FA em "Segurança e dados", saia e entre de novo com o código.
6. **Troque a senha do `neondb_owner`** no painel do Neon (Roles > Reset password) e atualize-a onde você guarda a URL de administração.

Observação sobre o backup do Neon: o dump traz a opção `pg_attver`, que só o Neon entende. A restauração no próprio Neon funciona direto. Para restaurar num PostgreSQL comum (teste de restauração), gere o SQL com `pg_restore -f -`, remova as linhas com `pg_attver` e aplique com `psql`. Em 15/12/2026 o backup de produção foi restaurado assim, e as 3 contas conferiram idênticas.
