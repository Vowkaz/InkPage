# InkPage

Editor de documentos local, em que a pessoa escreve à mão ou pede ao Claude e confere o que mudou. O visual é o mesmo do InkCell: quando uma regra daqui mudar, veja se ela também vale lá.

## A ideia: três vias

A interface funciona como um talão de formulário com vias coloridas. Cada cor de papel diz de quem é aquele espaço.

- **Via branca (`sheet`)**: a folha. Fica neutra para que o texto e as cores do próprio documento apareçam.
- **Bloco de notas (`note`)**: a conversa com o Claude, em amarelo bem claro, inclusive o campo de escrever. Nenhuma outra parte usa esta cor.
- **Via amarela (`canary`)**: o que o último pedido mudou. É um amarelo forte: texto nessa cor é novo. `[-]` marca onde um trecho saiu e o mostra ao clicar, e uma faixa ao lado marca o parágrafo que só mudou de formato ou de lugar.
- **Azul-carbono (`carbon`)**: a mão da pessoa. É a cor da seleção, do foco, do botão principal e do pedido que ela escreveu.

A conversa flutua sobre a folha e tem uma linha perfurada no topo, como a de um bloco. Ela só aparece nesse lugar.

## Cores

- Use `ink` para textos e `ink-soft` para apoio, sobre `sheet`, `frame` e `note`. Sobre `canary` e `carbon-wash`, use só `ink`.
- `canary` significa "mudou agora". Não use em botões, avisos ou destaques de texto.
- `alert` vem sempre com uma frase que explica o erro. A cor sozinha não basta.
- O tema segue o aparelho, e `[ Theme: auto ]` alterna entre automático, claro e escuro. No código, leia `dark` de `web/src/theme.ts`, nunca `prefers-color-scheme`.
- No tema escuro, as cores do documento são convertidas só na tela (`shared/shade.ts`): o tom fica, fundos claros escurecem e o texto mantém contraste de 4,5. O arquivo guarda as cores originais.
- `person-1` a `person-6` são as outras pessoas: o nome no topo e o cursor delas no texto, sempre com o nome escrito. A própria pessoa continua `carbon`.
- `qr-ink` e `qr-paper` são só do QR code e não mudam com o tema.
- `rule` é só para divisórias. Campos e botões usam `edge`, que tem contraste suficiente para mostrar o controle.

## Tipografia

A interface inteira usa a monoespaçada (`font-mono`). Só o documento foge disso: usa as fontes do arquivo, e a Archivo nos documentos novos. Números usam algarismos tabulares em qualquer lugar onde possam ser comparados. Nada fica abaixo de 13px. Rótulos em caixa normal, nunca só em maiúsculas.

## Forma e espaço

- Tudo tem canto reto. O que flutua tem borda `ink` e a sombra dura `shadow-float`. Nada mais tem sombra.
- A folha tem a largura e as margens do arquivo, e rola sem cortes: as páginas exatas só existem no PDF. Uma quebra de página pedida aparece como uma linha tracejada.
- Fora da tela estreita, a folha abre espaço para a conversa enquanto ela estiver no canto de origem. Até 1180px, a folha perde as margens largas para isso.
- Até 860px, aparece o documento ou a conversa, um por vez, a folha perde as margens largas e a barra de formatação desliza. Botões têm 32px de altura e campos, 16px de letra, porque o celular dá zoom em campos menores.
- A conversa é folgada (`space-6` entre pedidos).

## Barra de formatação

- Tem abas: Início, Inserir, Tabela e, com uma imagem selecionada, Imagem, que abre sozinha e devolve a aba de antes. Fora de uma tabela, a aba Tabela insere uma e diz como chegar às outras funções. Desfazer, Refazer e Localizar ficam ao lado delas, em qualquer aba.
- Uma escolha rápida é uma lista (`pick`); o que pede números ou nomes abre um diálogo.
- Usa os mesmos botões do resto do app: `[ B ]`, `[ 1. ]`, `[ Link ]`. O que está ligado no texto fica em `carbon-wash`.
- Um botão com símbolo tem sempre nome acessível e dica. A dica mostra o atalho, se houver (`web/src/keys.ts`).
- A barra não muda de altura sozinha: a página não pode pular quando a pessoa clica numa imagem.
- `Alt+F10` leva do texto à barra.
- Clicar nela nunca tira a seleção do texto.

## Menu do botão direito

- Abre com o botão direito, `Shift+F10` ou a tecla de menu, sobre imagem, tabela, link ou texto selecionado (`web/src/ContextMenu.vue`). Tudo que está nele também está na barra ou tem atalho.
- Com o cursor solto no texto fica o menu do navegador, que corrige a ortografia. `Shift` + botão direito abre o do navegador em qualquer lugar.
- As setas andam, `Enter` escolhe e `Esc` volta ao texto. O que não serve ali fica apagado e diz por quê.

## Imagens

- Têm uma alça em cada canto e sete posições: na linha, à esquerda ou à direita com texto ao redor, e os quatro cantos da página, dentro das margens.
- Um canto só é desenhado no lugar quando é, por estimativa, o da primeira página. Nas outras, a imagem fica ao lado do parágrafo com uma etiqueta que diz para onde ela vai no Word e no PDF.
- Em tabela, cabeçalho e rodapé não há cantos: ali, esquerda e direita já resolvem.

## O que o app não edita

Um sumário, uma equação ou uma forma fica numa caixa tracejada, com o texto que tiver, e continua igual no arquivo. Nada some sem explicação.

## Arte em pixels

A arte aparece onde a pessoa chega ou espera, nunca sobre o texto.

- **Paisagem** (tela inicial): pixels de 3px, seis cores chapadas e tons simulados por pontos (dithering de Bayer). É uma cidade à beira de um lago, e as janelas são células: discretas de dia, acesas aos poucos à noite. O céu segue o horário local, em qualquer tema: o sol cruza das 6h às 18h e a lua, das 18h às 6h.
- **Planilha 3D em ASCII** (etapas do Claude): caracteres densos fazem a sombra. O amarelo marca o que está sendo conferido.
- **Desenhos pequenos**: a folha que espera um pedido, o símbolo do app, o visto e o xis.

## Interface em ASCII

Tudo em volta do documento parece texto num terminal. A folha fica limpa.

- **Colchetes** `[ ]`: um botão ou a seleção que vai com o pedido. Sob o mouse, o botão inverte as cores.
- **Título com traços** `-- Chat -----` (`rule`): começo de um painel, de uma lista ou de um diálogo.
- **Caixa** `+- - -+` (`box`): onde a pessoa escreve.
- **`>`**: o que a pessoa pediu ou pode abrir. **`├─ └─`**: o que saiu do pedido. **`[+] [-]`**: abre e fecha. **`[ ] [x]`**: liga e desliga.
- **Barra** `[####....]`: a etapa do pedido, ao lado da frase que diz qual é. Mostra etapas, não porcentagem.

Os sinais vêm do CSS com texto alternativo vazio, para o leitor de tela não os ler.

A arte é decoração: o que ela quer dizer está sempre escrito ao lado. Não use fonte de pixels em textos ou botões.

## Movimento

O que mudou aparece amarelo de imediato, sem piscar. Só a arte em pixels se move, e ela fica parada quando a pessoa pede menos movimento.

## Texto da interface

A interface fala cinco idiomas, com trocadilhos próprios em cada um; o Claude responde na língua de quem pede. A graça fica nas frases de apoio. Botões, avisos de perda e erros dizem primeiro o que importa.

- Diga o que aconteceu e onde: "Rewrote 2 paragraphs", não "Operation completed".
- O botão tem o mesmo nome do começo ao fim: "Undo" gera "Undid: …" no histórico.
- Um erro diz o que fazer: "That code did not work. Sign in again to get a new one."
- Uma tela vazia convida a agir, com um exemplo de pedido real.

## Iconografia e logotipo

Não há logotipo: o nome aparece em pixels, na paisagem. Os controles usam palavras. Um ícone só entra onde a palavra não cabe, e sempre com nome acessível.
