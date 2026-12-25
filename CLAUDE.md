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
- `server/docs.ts`: pedidos em andamento, revisões, salvar e desfazer. `store.ts`: banco. `app.ts`: rotas. `pdf.ts`: LibreOffice
- `web/src/Doc.vue`: a tela do documento e o salvamento. `Editor.vue`: um editor (corpo, cabeçalho ou rodapé). `editing.ts`: listas, estilos, ids e tudo que é desenhado sobre o texto. `Toolbar.vue` (as abas), `ContextMenu.vue` (botão direito), `Dialogs.vue` (tabela, espaçamento, assinaturas), `FindBar.vue`, `Chat.vue`, `Home.vue`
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
- Leitura ou gravação: ida e volta em `test/docx.test.ts`. Função dos scripts: `test/sandbox.test.ts` e o `API_DOC`. Pedido, salvar e desfazer: `test/app.test.ts`. Comandos do editor: `test/editing.test.ts`.

## Commits

Formato `<branch> <tipo>: <descrição>`, com tipos feat, fix, refactor, test, docs, chore, perf e style. Sem linhas de atribuição.
