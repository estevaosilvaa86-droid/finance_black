# Como publicar o Finance DevCore

O mesmo servidor entrega o site e a API. Você precisa de uma hospedagem para Python, um PostgreSQL e um endereço com HTTPS. Os exemplos usam o [Render](https://render.com/docs/deploy-fastapi).

## 1. Banco

1. Crie um PostgreSQL com backup automático, de preferência na mesma região do servidor.
2. Crie as tabelas com a URL do **dono** do banco:
   ```bash
   MIGRATION_DATABASE_URL="<URL do dono>" python -m scripts.migrate_schema           # mostra o que falta
   MIGRATION_DATABASE_URL="<URL do dono>" python -m scripts.migrate_schema --apply   # cria
   ```
3. Crie o usuário restrito com [sql/usuario_restrito.sql](../sql/usuario_restrito.sql), trocando a senha e o nome do banco. O app usa esse usuário, que não consegue criar nem apagar tabelas.

## 2. Servidor

- **Instalação:** `pip install -r requirements.txt`
- **Início:** `uvicorn main:app --host 0.0.0.0 --port $PORT --no-access-log`
- **Verificação de saúde:** `/api/health`

| Variável | Valor em produção |
|---|---|
| `APP_ENV` | `production` |
| `APP_ORIGIN` | Endereço exato do site, com `https://` e sem barra no fim |
| `COOKIE_SECURE` | `true` |
| `DATABASE_URL` | URL do usuário restrito, com as opções de TLS do provedor |
| `REGISTRATION_ENABLED` | `false`: contas novas só pelo terminal |
| `TOTP_ENCRYPTION_KEY` | Chave do 2FA. O comando para gerar está em [.env.example](../.env.example) |
| `CLIENT_IP_HEADER` | `True-Client-IP` no Render |
| `SESSION_IDLE_MINUTES` | `30` |

Guarde `TOTP_ENCRYPTION_KEY` com os outros segredos. Se ela for perdida ou trocada, quem usa 2FA só entra com um código de recuperação.

### Arquivos do Render

- `render.original.yaml` é o da **produção**, na branch `main`.
- `render.yaml` é o da **demonstração**, na branch `demo-stable`, hoje suspensa.

Um [Blueprint do Render](https://render.com/docs/infrastructure-as-code) procura `render.yaml`, a menos que outro caminho tenha sido escolhido. Antes de renomear qualquer um dos dois, veja no painel se existe um Blueprint e qual arquivo ele usa. Para desativar um serviço ligado a um Blueprint, desligue o Blueprint primeiro: se só o serviço for apagado, a próxima sincronização o recria.

## 3. Contas

```bash
python create_account.py pessoa@exemplo.com
```

O comando pede a senha sem mostrá-la. Rode num terminal com a `DATABASE_URL` de produção.

## 4. Recuperação de senha por e-mail

O link "Esqueci minha senha" só aparece quando o envio está configurado:

1. No [Resend](https://resend.com/domains), verifique o domínio do remetente e desative o rastreamento de cliques.
2. Crie uma chave que só possa enviar por esse domínio.
3. Configure `RESEND_API_KEY` e `RESET_EMAIL_FROM` (por exemplo, `acesso@seudominio.com.br`).
4. Teste com a sua conta. Se o e-mail não chegar, procure `reset_delivery_failed` nos logs.

## 5. Backup

Defina `BACKUP_DATABASE_URL`, `BACKUP_RESTORE_URL` e `BACKUP_ENCRYPTION_KEY` fora do Git. Conexões remotas exigem `sslmode=verify-full`.

```bash
mkdir -p backups
python -m scripts.backup_postgres backup backups/finance.backup
python -m scripts.backup_postgres restore backups/finance.backup   # só aceita um banco vazio e separado
```

Guarde o arquivo e a chave em lugares diferentes e teste a restauração de tempos em tempos.

## 6. Conferência final

- [ ] `/api/health` responde `{"ok":true}`
- [ ] Entrar, salvar um lançamento, recarregar e sair, no computador e no celular
- [ ] Ativar o 2FA e entrar com o código
- [ ] Fazer um backup e restaurá-lo em outro banco
- [ ] Ativar o segundo fator nas contas do GitHub, da hospedagem e do banco

Para usar domínio próprio e o Supabase, siga [PUBLICAR_DOMINIO_SUPABASE.md](PUBLICAR_DOMINIO_SUPABASE.md).
