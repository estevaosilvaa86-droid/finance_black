# Auditoria de segurança do Finance Dev Core

Data da revisão: 12 de dezembro de 2026, America/Manaus.

Referências: [OWASP Top 10:2025](https://top10.owasp.org/), [OWASP ASVS 5.0.0](https://asvs.owasp.org/) e [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). A revisão cobre o código e as configurações locais. A operação das contas de hospedagem requer verificação separada.

## Contexto e superfície

- Aplicação de gestão financeira pessoal com salários, movimentações, cartões, contas, dívidas, metas e investimentos. O navegador usa HTML, CSS e JavaScript, com API de mesma origem servida pelo FastAPI. SQLite em desenvolvimento. O ambiente original usa Render com Neon PostgreSQL e a demo usa Render com banco próprio.
- Visitantes acessam a tela de acesso e a configuração pública. Usuários autenticados consultam e editam seu próprio dashboard. Operadores provisionam contas pelo terminal e administram os provedores. O aplicativo não tem painel administrativo nem papéis privilegiados de usuário.
- O esquema guarda e-mail, hash de senha, hash de sessão, hash e validade de links de recuperação e dados financeiros do dashboard. Campos livres podem conter dados adicionais informados pelo usuário. O esquema não solicita CPF, dados de saúde ou número completo de cartão.
- Não há processamento de pagamentos, IA, uploads de arquivos, webhooks, JWT ou conexões bancárias ativas. A importação de dados antigos usa o armazenamento local do navegador e envia JSON à API. As rotinas de provisionamento e migração são executadas no terminal.

| Entrada | Autorização e dados |
| --- | --- |
| `GET /`, `/index.html`, `/style.css`, `/script.js` | Público. Arquivos da pasta `static`. |
| `GET /api/config` | Público. Indica se o cadastro está aberto. |
| `GET /api/health` | Público. Sucesso ou falha da conexão ao banco, sem credenciais. |
| `POST /api/register` | Público quando habilitado. Recusado em produção. |
| `POST /api/forgot-password` | Resposta genérica. Resend recebe endereço e link de uso único. Limite por rede e e-mail. |
| `POST /api/reset-password` | Token válido por 15 minutos e nova senha. Invalida links e sessões da conta. |
| `POST /api/login` | E-mail e senha. Limites por e-mail e por endereço de rede. |
| `POST /api/logout` | Revogação do token apresentado e limpeza do cookie. |
| `GET /api/data` e `PUT /api/data` | Sessão válida. A conta vem da sessão. A escrita exige a versão obtida por ETag. |
| `create_account.py` e `migrate_to_postgres.py` | Terminal e credenciais do banco. Sem rota pública. |

## Achados antes da correção

| Gravidade | Achado | Tratamento |
| --- | --- | --- |
| Crítica | Credenciais de banco local e de hospedagem apareceram no contexto compartilhado durante a configuração. A credencial do Neon tem privilégios de proprietário. Não foi observado uso indevido. | Rotação coordenada pendente de autorização. Não foram alterados segredos de produção. |
| Alta | Login sem limitação de tentativas e cadastro público da demo sem contenção. | Contadores persistidos, com janela de 15 minutos e limites separados para conta, rede e cadastro. Limite de duas operações de hash concorrentes por processo. |
| Alta | O formulário sem JavaScript tinha envio GET por padrão, e a validação padrão podia refletir valores do corpo. | Formulário POST, API exige JSON, respostas de validação genéricas. O comando de deploy desativa o log de acesso com a URL. |
| Alta | O limite dependia do tamanho declarado pelo cliente. | Limite aplicado também aos bytes recebidos. 2 MB no dashboard e 4 KiB nas demais escritas. |
| Alta | Sem evidência de MFA nas contas operacionais, restauração testada dos backups ou separação entre credencial proprietária e aplicação. | Configuração e verificação nos provedores pendentes. |
| Média | Scrypt legado abaixo do perfil de referência nesta avaliação, cadastro com senhas curtas e sem consulta de senhas vazadas. | Argon2id para contas novas e após login válido da conta antiga, mínimo de 15 caracteres no cadastro e consulta por prefixo ao Pwned Passwords. A consulta é obrigatória em produção. |
| Média | Faltavam CSP, Permissions-Policy e HSTS por configuração segura. Cadastro público revelava se a conta existia. | Cabeçalhos acrescentados e resposta pública de cadastro uniforme. |
| Média | Escritas sem If-Match eram aceitas e não havia eventos suficientes de autenticação. | Precondição obrigatória e eventos de login, bloqueio, falha de banco e provisionamento sem registrar credenciais. |
| Baixa | Dependências diretas sem versões fixadas e aviso de depreciação do cliente de testes HTTP. | Dependências diretas fixadas e auditadas. Migração do cliente de testes pendente. |

## Situação e evidência

Rode `python -m pip install -r requirements-test.txt` e `python -m unittest discover -s tests -v`. A suíte padrão usa um SQLite descartável e dados fictícios. Nenhum teste foi executado contra os sites ou bancos de produção.

| Item | Situação | Como foi testado ou o que falta |
| --- | --- | --- |
| Argon2id e compatibilidade com scrypt | Feito | Login válido atualiza o hash e conserva o dashboard. Senha incorreta é recusada. |
| Senhas fortes e bloqueio de vazadas | Feito | Senha curta ou presente na lista é recusada. Serviço indisponível impede cadastro. HTTP simulado valida envio de cinco caracteres do hash e resposta com preenchimento. |
| MFA de administradores | Pendente | Configurar e comprovar MFA no GitHub, Render, Neon e acesso operacional. |
| Limite de login e cadastro | Feito | Retorno 429, recuperação após a janela e limite de capacidade. Cadastro usa limite de rede. |
| Recuperação de senha com token | Pendente | Falta canal verificado de entrega e fluxo de token de uso único. |
| Mensagem sem enumeração | Feito | Login inexistente e senha errada retornam a mesma resposta. Cadastro público novo ou repetido retorna o mesmo resultado. Latência e outros canais laterais não foram medidos. |
| Cookies e ciclo de sessão | Feito | HttpOnly, Secure na configuração HTTPS, SameSite=Strict, expiração absoluta de 12 horas, rotação em novo login e logout com revogação imediata. Renovação silenciosa não foi implementada. |
| Permissões e isolamento na API | Feito | Administração não é pública. Suíte confirma que uma segunda conta não lê ou altera o dashboard da primeira pela API. |
| Menor privilégio no banco e RLS | Pendente | PostgreSQL suporta RLS. O isolamento atual é na API. Separar proprietário de migrações e função de execução e definir políticas com teste de duas contas no banco. |
| Esquema, SQL parametrizado, XSS e CSRF | Feito | Lista de campos e regras de valor são aplicadas no servidor, testes recusam campo de identidade, booleano em dinheiro e origem divergente. CSP ativa e fluxo de edição validado no Edge. Revisão estática verificou parâmetros SQL e saídas dinâmicas do dashboard. |
| SSRF, injeção de comandos, caminho e redirecionamento | Não se aplica | Rotas públicas não aceitam URL remota, comando, destino de redirecionamento nem caminho de arquivo fornecido pelo usuário. Arquivos públicos servidos pelo StaticFiles. Consulta de senhas usa destino fixo. |
| Upload, JWT, webhooks, IA, preços e pagamentos | Não se aplica | O aplicativo não tem essas superfícies. Valores e estados do painel são dados editáveis pelo próprio titular dentro dos limites do esquema. |
| HTTPS e cabeçalhos | Feito | Teste local valida HSTS na configuração segura, CSP, anti-frame, nosniff, Referrer-Policy, Permissions-Policy e cache no-store, inclusive em recusas. Conferência após publicação pendente. CSP permite estilos inline para os gráficos. |
| CORS | Feito | API de mesma origem, sem habilitar CORS. Testes confirmam ausência de autorização para outra origem. |
| Limite de corpo e concorrência de escrita | Feito | Corpo grande é recusado com e sem Content-Length. Escritas sem If-Match ou com ETag antigo são recusadas. |
| WAF, proteção contra bots e DDoS | Pendente | Há limites na aplicação. Validar proxy, IP efetivo, limites, políticas de rede, recursos e alertas antes de publicar. |
| Segredos no código, Git e respostas | Feito | Busca local por padrões e pelas credenciais conhecidas nos commits alcançáveis não sinalizou ocorrência. Testes confirmam que corpo inválido e eventos de autenticação não mostram senhas ou cookies. A busca não substitui um scanner contínuo. |
| Rotação e segurança do transporte ao banco | Pendente | Trocar as credenciais expostas com autorização. Verificar validação de certificado e hostname em cada conexão implantada. |
| Repouso, backup e restauração | Pendente | Confirmar configuração dos provedores. Proteger cópias, definir retenção, configurar backup recorrente e executar restauração com dados fictícios em banco isolado. |
| Ambientes e debug | Feito | Código desabilita debug. Configurações versionadas separam a demo da versão original. A suíte não usa a configuração produtiva. Firewall e portas efetivas devem ser conferidos no provedor. |
| Dependências | Feito | Fixadas versões diretas e auditada a resolução das dependências de execução com pip-audit, sem achados conhecidos na consulta. Dependências transitivas ainda não têm lock com hashes. |
| Logs e incidentes | Pendente | Eventos e sanitização testados. Falta centralizar logs, configurar alertas, confirmar logs do proxy e registrar ações administrativas feitas diretamente nos provedores. |
| LGPD | Pendente | Definir controlador, finalidade, retenção, canal para direitos e procedimento de incidentes. |

## Configuração manual e riscos remanescentes

1. Autorizar e coordenar a rotação da credencial do Neon e da senha PostgreSQL local que apareceram no contexto compartilhado. Atualizar o segredo no Render e verificar a saúde antes de revogar a credencial anterior. Conferir logs de acesso dos provedores.
2. Ativar MFA nas contas operacionais e revisar acessos e privilégios no GitHub, Render e Neon. Limitar o acesso externo ao banco conforme o provedor permitir. Configurar papel dedicado para a execução, com separação de privilégios de migração. Validar RLS em ambiente de homologação antes de ativar.
3. Configurar backup criptografado recorrente, retenção e teste de recuperação. O plano gratuito tem limites de disponibilidade. Documentar o tempo de recuperação e a perda máxima aceitável.
4. Publicar somente depois de uma revisão de configuração e teste em homologação. Validar HTTPS e confiança do proxy, encaminhamento do IP, limites no perímetro, criação da tabela nova `auth_attempts`, rehash de um usuário fictício e reversão do deploy. Configurar alertas para 429, falhas de banco e atividade operacional.
5. Escolher canal de recuperação de senha verificável. Definir política de privacidade e canal autenticado de consulta, correção e exclusão, com política de retenção e tratamento das cópias. Preparar o fluxo de incidente com o controlador. [Direitos do titular](https://www.gov.br/anpd/pt-br/assuntos/titular-de-dados-1/direito-dos-titulares) · [Comunicação de incidentes à ANPD](https://www.gov.br/anpd/pt-br/canais_atendimento/agente-de-tratamento/comunicado-de-incidente-de-seguranca-cis)

O hash legado permanece até o próximo login válido de cada conta. A verificação de vazamentos usa [Pwned Passwords](https://haveibeenpwned.com/API/v3) para novos cadastros. Um bloqueio por conta pode impedir temporariamente um login legítimo após muitas tentativas. A base de dados continua dependendo do isolamento por sessão na API enquanto o RLS não estiver implantado.

## Evidências complementares

| Item | Situação | Teste e resultado |
| --- | --- | --- |
| SQL Injection | Feito no escopo da aplicação | Revisão estática das consultas em `main.py` e `database.py`. Entradas são passadas como parâmetros SQL. A suíte cadastrou um e-mail e salvou uma descrição fictícia com apóstrofo, leu os valores literais e confirmou o isolamento entre contas. Não é um pentest exaustivo. |
| NoSQL Injection | Não se aplica | A leitura do código e do manifesto encontrou SQLite e PostgreSQL, sem banco NoSQL na aplicação. |
| XSS | Feito no fluxo testado | Edge real com a API em localhost, banco fictício e CSP ativa. Edição e reabertura de texto com marcação inofensiva renderizaram a string literal, sem criar um elemento no DOM. A CSP mantém scripts restritos à mesma origem e permite CSS inline dos gráficos. |
| CSRF | Feito | A API de teste recusou POST sem `Origin` e de origem diferente com 403. O POST autorizado passou. O cookie foi verificado com SameSite=Strict e os testes confirmaram ausência de permissão CORS. |
| Segredos no código e no Git | Feito para a varredura executada | `python audit_secrets.py` inspeciona a árvore de trabalho excluindo arquivos ignorados e os commits alcançáveis. Compara os valores conhecidos do `.env` e padrões de token sem mostrá-los. Três commits e zero ocorrências. Credenciais apareceram no contexto compartilhado fora do Git. Rotação pendente. |
| HTTPS/HSTS | Feito na aplicação. Validação desta versão no Render pendente | TestClient simulou origem HTTPS e conferiu HSTS, CSP e Secure. O navegador e o cliente Python também usaram TLS real em localhost, com certificado descartável; HSTS foi confirmado. A implantação anterior respondeu por HTTPS no teste de publicação. Os cabeçalhos da revisão atual ainda não estão publicados. |
| Debug em produção | Feito no código | Teste assertou `app.debug == False` e retornos 404 para OpenAPI, Swagger e ReDoc. O flag é fixo e vale também na configuração de produção. Configuração efetiva da implantação ainda não foi inspecionada. |
| Logs com dados sensíveis | Feito para eventos da aplicação. Provedor pendente | Logs do teste de sucesso e falha não continham e-mail, senha nem token da sessão. Corpo inválido não teve eco. Os arquivos de deploy desativam o log de URL do Uvicorn. Logs do proxy e do banco em produção não foram auditados. |
| Uploads | Não se aplica | Rotas e HTML revisados e inventário de rotas conferido por teste. Não há endpoint multipart ou input de arquivo. O Finance Dev Core importa JSON antigo do navegador por API com limite de corpo. |
| Dependências front-end | Não se aplica a bibliotecas de terceiros | HTML e inventário do Git mostram JavaScript e CSS próprios, sem pacotes npm, scripts externos ou CDN de dependências. Auditoria Python se aplica ao servidor. |

### Repetição no PowerShell

```powershell
python -m pip install -r requirements-test.txt
python -m unittest discover -s tests -v
python audit_secrets.py
git ls-files
rg -n '<script|<link|type="file"' static/index.html
python -m pip install pip-audit==2.10.1
python -m pip_audit -r requirements.txt --progress-spinner off
python -m pip install -r requirements-ops.txt
python -m pip install playwright==1.66.0
python tests/browser_security.py
```

O teste do navegador espera o Microsoft Edge instalado. Os testes de HTTP usam TestClient com SQLite real e servidor simulado no processo. As respostas do Pwned Passwords, o relógio da janela de limitação e o esquema HTTPS do TestClient são simulados. O navegador e a API em localhost usam processos reais e dados fictícios. A inspeção da árvore Git usa arquivos e commits reais. Esta revisão não fez requisições à produção. As verificações históricas da implantação anterior foram consultas de disponibilidade.

## 1. Backup criptografado e restauração

A rotina `backup_postgres.py` usa `pg_dump` e `pg_restore`. O backup inclui as tabelas de aplicação em `public`. Exclui o conteúdo de sessões, contadores de login e tokens de recuperação. A cópia recebe criptografia autenticada com Fernet em memória e o arquivo só é publicado quando a gravação termina. O utilitário aceita arquivos de até 64 MiB antes da criptografia e requer um diretório que aceite hard links. Se crescer além desse limite, use uma ferramenta de criptografia de fluxo e valide uma restauração novamente. A restauração exige um destino separado e vazio, usa uma transação e não usa opções de limpeza ou sobrescrita.

No Windows com PostgreSQL 19 instalado no caminho padrão:

```powershell
python -m pip install -r requirements-test.txt
python -m pip install -r requirements-ops.txt
$env:PG_BIN_DIR = 'C:\Program Files\PostgreSQL\19\bin'
$env:PYTHONPATH = (Get-Location).Path
python tests/postgres_backup_check.py
```

O teste sobe um cluster PostgreSQL descartável, cria dois bancos fictícios, compara a conta e os dados recuperados e confirma a recusa com chave errada, arquivo alterado, destino protegido e banco já preenchido. A instância temporária é encerrada no final. Nenhuma configuração do `.env` de produção é usada pelo teste.

Para uma operação autorizada, defina `BACKUP_DATABASE_URL`, `BACKUP_RESTORE_URL` e `BACKUP_ENCRYPTION_KEY` por um gerenciador de segredos. Para conexões remotas, use `sslmode=verify-full` e a CA confiável apropriada. Use um usuário de backup dedicado e um usuário separado com permissão de criação no banco de teste. Guarde a chave de criptografia e o arquivo de backup em locais separados, com acesso restrito. Gere a chave com `Fernet.generate_key()` em uma sessão privada e armazene-a sem registrar no terminal compartilhado. Depois da aprovação, configure o agendamento, monitoramento de falhas, retenção e um local independente para armazenar a cópia.

```powershell
python backup_postgres.py backup 'backups/finance-dev-core-2026-12-12.backup'
python backup_postgres.py restore 'backups/finance-dev-core-2026-12-12.backup'
```

Crie a pasta de saída antes de executar o backup. Use apenas arquivos produzidos por esta rotina e de origem conhecida. [pg_restore](https://www.postgresql.org/docs/current/app-pgrestore.html) · [Fernet](https://cryptography.io/en/latest/fernet/)

## 2. MFA do administrador

O administrador deste sistema opera o GitHub, o Render e o Neon. O aplicativo não tem conta administrativa online. Ative MFA no GitHub e na identidade usada para acessar o Neon. No Render, ative 2FA na sua conta, valide o acesso com um segundo fator em outra sessão e só depois considere exigir 2FA do workspace. Confirme antes quais pessoas e chaves são afetadas pela exigência do workspace. Guarde códigos de recuperação fora do repositório e fora do chat. Etapa pendente de autorização e acesso do administrador. [Configuração de 2FA no GitHub](https://docs.github.com/en/authentication/securing-your-account-with-two-factor-authentication-2fa/configuring-two-factor-authentication) · [Configuração de login no Render](https://render.com/docs/login-settings)

## 3. Recuperação de senha

Pendente após o MFA administrativo. A implementação terá confirmação genérica, entrega por e-mail verificado, token de uso único com validade curta armazenado como hash, limite de solicitações e revogação das sessões antigas quando a senha for redefinida. Os testes usarão um destino de e-mail local e contas fictícias.

## 4. Auditoria de dezembro de 2026 e correções

Pilha confirmada: Python 3.13, FastAPI, Uvicorn, SQLAlchemy 2, PostgreSQL (Neon, sa-east-1) em produção e SQLite no desenvolvimento, front-end em JavaScript puro, hospedagem no Render e e-mail pelo Resend. `pip-audit` não encontrou vulnerabilidades conhecidas nas dependências fixadas.

| Gravidade | Achado | Correção |
|---|---|---|
| Alta | A produção usa o usuário dono do banco (`neondb_owner`) | `sql/usuario_restrito.sql` cria o `finance_app` só com SELECT, INSERT, UPDATE e DELETE nas 5 tabelas, testado em PostgreSQL 18: DROP, ALTER, CREATE e TRUNCATE são recusados. A estrutura só é criada quando falta, então a aplicação roda sem permissão de DDL. |
| Alta (provável) | Atrás do proxy do Render, todos os visitantes podem compartilhar o mesmo IP no limite de tentativas | `CLIENT_IP_HEADER=True-Client-IP` faz o limite usar o IP real, validado como endereço IP. Sem a variável, vale o IP da conexão. |
| Média | Quem errasse 10 vezes a senha de outra pessoa bloqueava o dono da conta | O limite passou a ser de 10 tentativas por conta e origem, mais um teto de 100 por conta. |
| Média | Sessão sem expiração por inatividade | Coluna `sessions.last_seen`, expiração após `SESSION_IDLE_MINUTES` (padrão 30) e limite absoluto de 12 h mantido. |
| Média | Sem histórico de alterações | Tabela `audit_log` com quem, quando e o quê (login, logout, senha redefinida, dados alterados, 2FA, exportação). Guarda só contagens por seção, nunca valores, descrições, senhas ou tokens, e é gravada na mesma transação da alteração. |
| Média | Valores com frações de centavo aceitos e somas em ponto flutuante | O servidor recusa mais de 2 casas decimais, e o front-end soma em centavos inteiros. |
| Média | Sem exportação nem exclusão de conta (LGPD) | `GET /api/export` gera um JSON com dados e histórico. `POST /api/account/delete` exige a senha e, se houver 2FA, o código. As duas ações ficam em "Segurança e dados". |
| Média | Sem 2FA | TOTP opcional com `pyotp`, segredo cifrado com Fernet (`TOTP_ENCRYPTION_KEY`), proteção contra reuso do mesmo código, QR gerado localmente com `segno` e 8 códigos de recuperação de uso único guardados como hash. |
| Média | Segredos e `finance.db` em pasta sincronizada pelo OneDrive | Fora do Git (confirmado em todos os commits). Recomendado mover o projeto para fora do OneDrive. |
| Baixa | Até 2 cálculos de senha simultâneos, com recusa imediata | Espera de até 2 s por uma vaga antes de responder 503. |
| Baixa | CSP com `style-src 'unsafe-inline'` | Mantido: os gráficos usam `style` inline, e removê-lo mudaria o visual. |

Migração: só acrescenta estrutura (tabela `audit_log` e colunas que aceitam vazio), não altera nem apaga dados e é idempotente. Foi testada numa cópia do SQLite antigo e num PostgreSQL com o esquema anterior. Aplique com `migrate_schema.py` depois do backup.

Testes: `python -m unittest tests.test_security` (26 testes), `python tests/browser_security.py` (fluxo completo no navegador, incluindo 2FA, exportação e exclusão) e `tests/postgres_backup_check.py` (backup e restauração reais).
