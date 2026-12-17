# Domínio próprio, hospedagem sem hibernar e banco no Supabase

Passo a passo para levar o Finance Dev Core de `finance-black-app.onrender.com` (plano grátis) para um endereço como `https://financedevcore.com.br`, com o servidor sempre ligado e o banco no Supabase.

**Custo mensal estimado:** domínio ~R$ 40/ano, Render Starter US$ 7/mês, Supabase Pro US$ 25/mês. Confira os preços atuais nos sites antes de assinar.

> **Por que pagar?** No plano grátis, o Render desliga o servidor após 15 minutos sem acesso, e a primeira visita seguinte demora cerca de 1 minuto. O Supabase grátis pausa o projeto após 7 dias sem uso e não faz backup automático. Para guardar dados financeiros de verdade, o banco precisa de backup: por isso o Supabase **Pro** (backup diário guardado por 7 dias).

---

## Etapa 1: comprar o domínio (Registro.br)

1. Acesse https://registro.br e pesquise o nome desejado (ex.: `financedevcore.com.br`).
2. Se estiver livre, clique em **Registrar**. Crie a conta com seu CPF; o domínio fica no seu nome.
3. Pague o boleto ou o Pix (cerca de R$ 40 por ano). Escolha 2 a 5 anos se quiser evitar esquecer a renovação.
4. Na tela do domínio, deixe o DNS como **"Utilizar os servidores DNS do Registro.br"** e ative o **modo avançado**. É ali que você vai cadastrar os apontamentos da Etapa 4.
5. Ative a renovação automática e confirme o seu e-mail de contato: domínio vencido tira o sistema do ar.

## Etapa 2: criar o banco no Supabase

1. Crie a conta em https://supabase.com e clique em **New project**.
2. **Region:** escolha **East US (North Virginia)**. Seu serviço do Render está em Virginia; banco e servidor na mesma região deixam cada tela mais rápida. (São Paulo ficaria longe do servidor e deixaria tudo mais lento.)
3. **Database password:** gere uma senha forte e guarde-a no seu arquivo de segredos, fora do OneDrive e fora do Git.
4. Assine o plano **Pro** em *Organization > Billing* antes de colocar dados reais.
5. **Desligue a API automática:** em *Project Settings > Data API*, desative a Data API. O Finance Dev Core conversa direto com o PostgreSQL e não usa essa API. Ligada, ela expõe as tabelas do esquema `public` pela internet (o passo 3 da Etapa 3 fecha isso mesmo se ela continuar ligada).

## Etapa 3: preparar as tabelas e o usuário restrito

1. Em **Connect** (botão no topo do projeto), copie a string de conexão do **Session pooler** (porta **5432**). Use essa opção, e não a "Direct connection" (o Render só tem IPv4, e a conexão direta do Supabase é IPv6) nem o "Transaction pooler" na porta 6543 (ele não aceita os comandos preparados que o driver do app usa).
   O formato é: `postgresql://postgres.SEU_PROJETO:SENHA@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require`
2. Crie as tabelas pela sua máquina, com a URL do dono (`postgres`):
   ```bash
   MIGRATION_DATABASE_URL="<URL do session pooler com o usuário postgres>" python migrate_schema.py
   MIGRATION_DATABASE_URL="<mesma URL>" python migrate_schema.py --apply
   ```
3. No **SQL Editor** do Supabase, rode o SQL abaixo. Troque a senha só na hora de colar (gere com `python -c "import secrets; print(secrets.token_urlsafe(32))"`) e não a salve em nenhum arquivo. É o mesmo usuário de privilégio mínimo de `sql/usuario_restrito.sql`, adaptado ao Supabase, cujo banco se chama `postgres`:
   ```sql
   CREATE ROLE finance_app LOGIN PASSWORD 'TROQUE_PELA_SENHA_GERADA'
     NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
   GRANT CONNECT ON DATABASE postgres TO finance_app;
   GRANT USAGE ON SCHEMA public TO finance_app;
   GRANT SELECT, INSERT, UPDATE, DELETE
     ON accounts, sessions, password_resets, auth_attempts, audit_log TO finance_app;
   GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO finance_app;

   -- Fecha as tabelas para os papéis da API pública do Supabase.
   REVOKE ALL ON accounts, sessions, password_resets, auth_attempts, audit_log FROM anon, authenticated;

   -- Liga o RLS (o Supabase alerta quando ele está desligado) e libera só o app.
   DO $$
   DECLARE t text;
   BEGIN
     FOREACH t IN ARRAY ARRAY['accounts','sessions','password_resets','auth_attempts','audit_log'] LOOP
       EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
       EXECUTE format('CREATE POLICY app_only ON %I TO finance_app USING (true) WITH CHECK (true)', t);
     END LOOP;
   END $$;
   ```
4. A URL que a aplicação vai usar é a mesma do pooler, mas com o usuário `finance_app.SEU_PROJETO` e a senha nova:
   `postgresql://finance_app.SEU_PROJETO:SENHA_NOVA@aws-0-us-east-1.pooler.supabase.com:5432/postgres?sslmode=require`

## Etapa 4: copiar os dados do Neon para o Supabase

Faça num horário sem uso, para ninguém gravar no Neon durante a cópia.

1. **Backup de segurança antes de tudo:** `python backup_postgres.py backup` (como já descrito em AUDITORIA_SEGURANCA.md) e confira o arquivo gerado.
2. Exporte só os dados do Neon (as tabelas já existem no Supabase) com a URL do `neondb_owner`:
   ```bash
   pg_dump "<URL do neondb_owner>" --data-only --no-owner --no-privileges \
     -t accounts -t audit_log -t password_resets -f dados.sql
   ```
   Sessões e tentativas de login não precisam ir: todos só vão entrar de novo.
3. Importe no Supabase com a URL do `postgres`:
   ```bash
   psql "<URL do session pooler com o usuário postgres>" -f dados.sql
   ```
4. Confira as contagens nos dois bancos com `SELECT count(*) FROM accounts;` e `SELECT count(*) FROM audit_log;`.
5. Apague `dados.sql` depois de conferir: ele contém dados financeiros sem cifra.
6. Ajuste o contador do log: `SELECT setval(pg_get_serial_sequence('audit_log','id'), (SELECT max(id) FROM audit_log));`

## Etapa 5: Render sempre ligado e apontando para o Supabase

1. No painel do Render, abra o serviço **finance-black-app** > *Settings* > *Instance Type* e escolha **Starter**. A URL não muda e o servidor para de hibernar.
2. Em *Environment*, troque `DATABASE_URL` pela URL do `finance_app` da Etapa 3, passo 4. Mantenha `TOTP_ENCRYPTION_KEY` **igual**: se ela mudar, quem tem 2FA ativo só entra com código de recuperação.
3. Salve. O Render faz o deploy sozinho. Abra `https://finance-black-app.onrender.com/api/health`: deve aparecer `{"ok":true}`.
4. Entre com sua conta e confira se os lançamentos estão lá.

## Etapa 6: ligar o domínio ao Render

1. No Render: *Settings > Custom Domains > Add Custom Domain*. Cadastre `financedevcore.com.br` e depois `www.financedevcore.com.br`. O Render mostra os registros que você precisa criar.
2. No Registro.br (DNS em modo avançado), crie:
   | Tipo | Nome | Valor |
   |---|---|---|
   | A | *(vazio, o próprio domínio)* | o IP que o Render mostrar |
   | CNAME | www | `finance-black-app.onrender.com` |
3. Aguarde de alguns minutos a algumas horas. Quando o Render mostrar **Verified** e **Certificate issued**, o HTTPS está pronto.
4. Em *Environment*, troque `APP_ORIGIN` para `https://financedevcore.com.br` (sem barra no final). **Esse passo é obrigatório:** o app recusa requisições vindas de outra origem, então login e gravação só funcionam no endereço que estiver em `APP_ORIGIN`.
5. Teste no celular e no computador: entrar, salvar um lançamento, recarregar a página e sair.

## Etapa 7: e-mail de recuperação com o domínio novo (opcional)

1. No Resend, em *Domains*, adicione `financedevcore.com.br` e crie no Registro.br os registros TXT/MX que ele pedir.
2. Depois de verificado, troque `RESET_EMAIL_FROM` para algo como `acesso@financedevcore.com.br`.
3. Teste "Esqueci minha senha" com a sua conta e confira também a caixa de spam.

## Etapa 8: desligar o Neon (depois de uma semana)

Use o sistema por uma semana no Supabase. Se tudo estiver certo, faça um último backup do Neon, guarde-o na pasta de segredos e só então apague o projeto do Neon.

---

### Checklist final
- [ ] Domínio registrado com renovação automática
- [ ] Supabase Pro, região East US, Data API desligada
- [ ] Tabelas criadas, usuário `finance_app` com RLS e acesso só às 5 tabelas
- [ ] Dados copiados e contagens conferidas; `dados.sql` apagado
- [ ] Render no Starter, `DATABASE_URL` nova, `TOTP_ENCRYPTION_KEY` mantida
- [ ] Domínio verificado com HTTPS e `APP_ORIGIN` atualizado
- [ ] Backup diário visível em *Supabase > Database > Backups*
