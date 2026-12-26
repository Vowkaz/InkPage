# InkPage

Editor de documentos `.docx` local, escrito à mão ou pelo Claude: a pessoa pede no chat, o Claude escreve um script, o app executa e o Claude confere. O que muda fica amarelo, e tudo pode ser desfeito. É irmão do InkCell (planilhas), de onde vieram o fluxo do pedido e o visual.

## Os dois passos de um pedido

1. **Escrever:** o Claude recebe o pedido e o documento (`server/context.ts`) e responde só com um script.
2. **Conferir:** o app roda o script numa cópia, isolado, e devolve o antes e o depois, os números, datas e nomes que sumiram e o que mudou fora da seleção. O Claude responde `OK` ou manda o script corrigido, que roda de novo a partir do original, até 4 vezes.

A resposta é "Done." com a lista do que mudou, montada pelo app. O Claude só escreve texto (`reply`) quando o pedido não muda nada, como uma pergunta.

## O documento e o arquivo

- O `.docx` de origem fica guardado inteiro (`docs.base`) e nunca muda. Uma versão (`Snapshot`) é só o JSON do corpo, do cabeçalho e do rodapé; exportar é aplicar esse JSON sobre o original.
- **Bloco que não mudou volta byte a byte igual.** O id que o leitor dá (`p12`, `t3`, `k1`, `hp1`, `fp1`) é a chave do elemento original, e `canon` diz se ele mudou. Bloco novo tem id `x…`. Quem mexe em id, `canon` ou atributos do esquema tem que manter isso.
- O que o app não entende fica como XML junto do pedaço (`ppr`, `xml`, `tpr`…) e volta ao arquivo. O que não dá para editar vira bloco travado (`locked`) ou peça travada na linha (`raw`), nunca some calado.
- Parágrafos são planos, como no Word: a lista é um atributo (`num`, `level`), não um aninhamento. Por isso as listas são código nosso, e não a extensão do Tiptap.
- Sumário e número de página só o Word atualiza.

## Várias pessoas no mesmo documento

- Isto é o modo pessoal; no modo equipe não há convidados, e cada um entra com a própria conta (`docs/team.md`).
- O dono cria um link por documento, para ler ou para editar. Os convidados entram por uma segunda porta (`PORT` + 1), que só existe enquanto há link, e só alcançam as rotas de `GUEST_ROUTES`.
- O que se digita vai como passos do ProseMirror (`POST /steps`). O servidor põe em ordem (`Live`), arruma ids e tabelas e manda a todos por SSE. A gravação vem depois, numa revisão com os autores.
- `epoch` muda quando os passos antigos não servem mais, e a tela então abre o documento de novo.
- A tela não conserta tabela nem id do que veio dos outros: se cada uma consertasse, uma desfaria a outra.

## O que usar

| Para | Use |
| --- | --- |
| Ambiente | Node 22+, npm, módulos ES, TypeScript (rodado com `tsx`) |
| Servidor | Fastify 5, com `@fastify/static` e `@fastify/multipart` |
| Claude | o comando `claude` instalado, com o login da própria pessoa |
| Editor | Tiptap 3, só o núcleo e as extensões MIT. Nada dos recursos pagos |
| Arquivos `.docx` | código próprio, com `jszip` e `@xmldom/xmldom` |
| PDF | o LibreOffice da pessoa (`soffice`), se existir |
| Execução dos scripts | `quickjs-emscripten`, dentro de um worker |
| Validação das rotas | `zod` |
| Banco | SQLite com `better-sqlite3` |
| Interface | Vue 3 com `<script setup lang="ts">` e Vite, sem biblioteca de componentes |
| Testes | `vitest` |

O projeto é GPL-3.0-only. Dependência nova precisa de licença compatível (MIT, BSD, ISC, Apache-2.0, OFL para fontes). O repositório é para ser público: nada de documentos reais, credenciais, e-mails ou caminhos pessoais em código, testes ou commits.

## Comandos

- `npm run dev`: compila a interface e abre o servidor em http://localhost:4690
- `npm test` e `npm run typecheck`: rode os dois antes de dar algo por pronto
- `npx tsx scripts/roundtrip.ts PASTA`: abre e regrava todos os `.docx` de uma pasta e mostra o que se perdeu. Rode depois de mexer na leitura ou na gravação
- `npm run team`: mostra o estado do modo equipe. `on NOME`, `invite NOME` e `off` fazem o mesmo que os botões do app, e são a saída quando ninguém da administração lembra a senha
- `npm run probe`: confere se o `claude` real escreve um documento. Gasta um pouco do plano.
- `npx tsx scripts/tokens.ts`: gera `web/src/tokens.css` e `docs/tokens.css`; rode depois de mudar `tokens.json`

## Onde fica cada coisa

- `shared/schema.ts`: os tipos de bloco e de formatação, usados pelo editor e pelo servidor
- `shared/look.ts`: do XML do Word para o que aparece na tela, os estilos prontos e a contagem das listas
- `shared/image.ts`: a posição da imagem. `place` vazio quer dizer "onde o arquivo diz", então leia sempre com `placeOf`
- `shared/para.ts`, `table.ts`, `pieces.ts`: espaço e recuo, bordas e células mescladas, e as peças prontas (número de página, linha, assinaturas). O editor e os scripts usam as mesmas funções
- `server/docx-xml.ts`, `docx-read.ts`, `docx-write.ts`: o pacote, a leitura e a gravação. `template.ts` faz o documento em branco
- `server/document.ts`: as operações dos scripts sobre o documento (`Paper`) e a validação do que chega (`tidy`)
- `server/diff.ts`: o que mudou entre duas versões, palavra por palavra
- `server/agent.ts`, `context.ts`, `script-api.ts`, `sandbox.ts`, `sandbox-worker.ts`: o pedido, como o documento é descrito, a API dos scripts e a execução isolada
- `server/claude.ts`, `login.ts`, `search.ts`: o comando `claude`, o login pelo app e a busca na web
- `server/live.ts` e `web/src/live.ts`: a escrita simultânea, no servidor e na tela. `shared/ids.ts`: os ids dos blocos, nos dois lados. `server/values.ts`: os valores que um passo pode trazer
- `server/share.ts`: o link, a segunda porta e quem entrou por ela. `own-claude.ts`: a conta do Claude de cada convidado e de cada pessoa da equipe
- `server/accounts.ts`: modo equipe, com contas, convites, sessões, chaves de agentes e limite de tentativas. `access.ts`: quem lê, edita ou administra cada documento, e o link de cada um. `log.ts`: o registro de acessos, guardado por um ano. `team.ts`: o comando. `docs/team.md` é o guia de quem instala
- `server/docs.ts`: pedidos em andamento, revisões, salvar e desfazer. `store.ts`: banco. `app.ts`: rotas. `pdf.ts`: LibreOffice
- `web/src/Doc.vue`: a tela do documento e o salvamento. `Editor.vue`: um editor (corpo, cabeçalho ou rodapé). `editing.ts`: listas, estilos, ids e tudo que é desenhado sobre o texto. `Toolbar.vue` (as abas), `ContextMenu.vue` (botão direito), `Dialogs.vue` (tabela, espaçamento, assinaturas), `FindBar.vue`, `Chat.vue`, `Home.vue`
- `web/src/me.ts`: o nome e a identidade de quem usa. `ShareDialog.vue`, `People.vue`, `NameDialog.vue`: compartilhar, quem está aqui e o nome
- `web/src/session.ts`: a conta desta aba no modo equipe. `Enter.vue` é a entrada e o convite, `TeamButton.vue` liga o modo, `Team.vue` tem as contas, o registro e o botão de desligar, `AccessDialog.vue` diz quem abre o documento e `MyAccount.vue` troca a senha
- `design-system/project/`: tokens, CSS dos componentes e regras visuais
- `docs/index.html`: a página do projeto no GitHub Pages, em português. Os outros idiomas ficam em `docs/texts.js`, e um texto novo vai nos dois

O worker roda os arquivos `.ts` direto no Node, que só apaga os tipos: nada de `constructor(private x)`, `enum` ou `namespace` no que ele importa.

## Regras que não podem quebrar

- **Assinatura, não API:** nunca use chave de API nem o SDK da Anthropic. `claudeEnv` tira `ANTHROPIC_*` do processo. Não use `--bare`, que ignora o login.
- **O login é do Claude Code:** `server/login.ts` só abre `claude auth login`, mostra o link e repassa o código. Só funciona no próprio computador (`isHere`).
- **O Claude que vê o documento não tem ferramenta nenhuma:** mantenha `--tools ""`, `--strict-mcp-config`, `--setting-sources ""` e `--disable-slash-commands`.
- **A busca na web roda separada**, recebe só as perguntas e nunca o documento, com `Web` ligado e uma vez por pedido.
- **Script nunca roda fora do QuickJS:** nada de `eval`, `Function` ou `node:vm`. A única porta é `__host`, e toda função dela valida o que recebe.
- **Pedido inteiro ou nada:** o documento só muda depois do `OK`.
- **Toda mudança vira revisão**, inclusive a manual e o próprio desfazer. O que se digita dentro de um minuto continua na mesma.
- **Quem salva diz sobre qual versão escreveu** (`version`). Versão velha é recusada com 409, para uma janela não apagar o que outra fez.
- **Nada do documento vai para fora ao abrir:** imagem de endereço externo não é buscada, link só com `http`, `https` ou `mailto`, e o que é colado só mantém ids e XML se veio do mesmo documento (`data-ink`).
- **A página não roda script escrito nela:** a política em `app.ts` só aceita arquivos deste servidor. Script do `index.html` vai em `web/public/`.
- **Convidado só alcança o documento do link:** rota nova é do dono, a não ser que entre em `GUEST_ROUTES`. Compartilhar, renomear e apagar são só do dono, no próprio computador.
- **Modo equipe exige identidade em toda rota `/api/`**, inclusive em `localhost`. As exceções estão em `NO_ACCOUNT`, e o que uma conta comum pode fazer, em `MEMBER_ROUTES` e, com o papel exigido no documento, em `DOC_ROUTES`, em `server/app.ts`. Rota nova nasce só da administração. O autor vem da conta, nunca do pedido.
- **O modo equipe só muda no próprio computador** (`isHere`), pelo comando ou pelos botões, nunca por um convidado. Desligar pela página pede de novo a senha de quem administra. Se já houve equipe, ligar pela página exige a senha de alguém da administração. O estado é lido do banco a cada pedido, porque o comando é outro processo. Cada mudança soma um em `era`, apaga os links do modo pessoal, e nada que entrou antes dela continua valendo. O acesso é conferido de novo depois do corpo do pedido (`recheck`): rota que lê o envio por conta própria precisa chamá-lo depois de ler.
- **Senha, convite, chave e sessão só ficam no banco como hash.** O que é secreto aparece uma vez, na resposta que o criou. As exceções são os links (`links` e `team_links`): quem os criou precisa vê-los de novo.
- **Quem não tem acesso a um documento recebe a mesma resposta de um que não existe.** Quem cria administra, a administração geral abre todos, e só ela apaga. "Toda a equipe" não inclui agentes, e um agente nunca administra nem pede ao Claude: um texto que ele lê poderia mandá-lo abrir o documento a outros.
- **O link do modo equipe é de quem administra o documento:** dá leitura ou edição só daquele, cria conta para quem não tem e nunca diminui um acesso. Remover o link não tira quem já entrou. O código vai depois do `#`, que o navegador não manda ao servidor.
- **O registro de acessos nunca guarda** senhas, chaves, texto dos documentos nem o nome digitado numa entrada que falhou, se não for o de uma conta.
- **O modo equipe recusa outros computadores sem HTTPS** (`isExposed`).
- **A tela só esconde o que a conta não pode fazer:** quem decide é sempre o servidor.
- **Atributo novo no esquema precisa de regra em `server/values.ts`** se não for só texto. Sem ela, um convidado poderia mandar um valor que quebra a tela ou o arquivo de todos.
- **O pedido de um não aparece para os outros:** no histórico eles veem só "A request to Claude".
- **O convidado usa a própria conta do Claude** (`CLAUDE_CONFIG_DIR` à parte) e tem a própria conversa. Nunca a do dono. Perdeu o acesso, o login é apagado. No modo equipe vale o mesmo para cada pessoa, a administração também (`account-N`). Quem perde a edição tem o pedido parado, e conta cancelada tem o login do Claude apagado.
- **Desfazer com o teclado nunca tira o que outra pessoa escreveu.** Pelo histórico pode, e a tela pergunta antes.
- **Só este computador, por padrão:** o servidor escuta em `127.0.0.1`, e a checagem de `Host` e `Origin` vale sempre.
- Um pedido por documento de cada vez.

## Interface

- Leia `design-system/project/README.md` antes de mexer na tela. Use os tokens, nunca cores soltas no CSS.
- Amarelo-claro (`note`) é só da conversa, amarelo forte (`canary`) só do que mudou agora, azul-carbono da seleção e das ações.
- Textos só em `web/src/texts.ts`, em cinco idiomas, cada um com as suas brincadeiras. A piada nunca esconde o que o botão faz, o que será perdido ou como resolver um erro. O português é o que importa mais.
- O servidor escreve em inglês. Mensagem nova precisa de uma regra em `texts.ts`; o teste acha as que faltam.
- O tema vem de `web/src/theme.ts`, nunca de `prefers-color-scheme` direto. A arte em pixels para com `prefers-reduced-motion`.
- Confira nos temas claro e escuro e em tela estreita. `web/src/tokens.css` é gerado.

## Testes

- `test/fake-claude.mjs` faz o papel do `claude`; os testes não gastam o plano. `test/docx-files.ts` monta arquivos fictícios.
- Leitura ou gravação: ida e volta em `test/docx.test.ts`. Função dos scripts: `test/sandbox.test.ts` e o `API_DOC`. Pedido, salvar e desfazer: `test/app.test.ts`. Comandos do editor: `test/editing.test.ts`. Escrita simultânea: `test/live.test.ts`, `live-client.test.ts` e `together.test.ts`. Link e convidados: `test/share.test.ts`. Modo equipe: `test/accounts.test.ts`, `team-mode.test.ts`, `access.test.ts` e `links.test.ts`, com `team-kit.ts`.

## Commits

Formato `<branch> <tipo>: <descrição>`, com tipos feat, fix, refactor, test, docs, chore, perf e style. Sem linhas de atribuição.
