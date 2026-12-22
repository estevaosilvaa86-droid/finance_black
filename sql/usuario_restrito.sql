-- Usuário de privilégio mínimo para a aplicação Finance Dev Core.
--
-- Rode este arquivo UMA vez, conectado como o dono do banco (neondb_owner),
-- DEPOIS que a aplicação já tiver criado as tabelas (ou depois de rodar
-- `python -m scripts.migrate_schema`).
--
-- Antes de rodar, troque TROQUE_PELA_SENHA_GERADA por uma senha gerada com:
--   python -c "import secrets; print(secrets.token_urlsafe(32))"
-- Não salve a senha neste arquivo nem no Git.
--
-- O que este usuário PODE: ler, incluir, alterar e excluir linhas nas 5
-- tabelas do sistema.
-- O que ele NÃO PODE: criar, alterar ou apagar tabelas, criar outros
-- usuários ou acessar outros bancos.

CREATE ROLE finance_app LOGIN PASSWORD 'TROQUE_PELA_SENHA_GERADA'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;

GRANT CONNECT ON DATABASE neondb TO finance_app;
GRANT USAGE ON SCHEMA public TO finance_app;
REVOKE CREATE ON SCHEMA public FROM finance_app;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON accounts, sessions, password_resets, auth_attempts, audit_log
  TO finance_app;
