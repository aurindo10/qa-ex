# QA Story Capture

Extensão simples de Chrome/Brave para QAs capturarem o dashboard completo passo a passo, salvando screenshots em uma pasta organizada com as descrições do fluxo.

## Como instalar

1. Abra `chrome://extensions` (ou `brave://extensions`).
2. Ative o **Modo desenvolvedor** no canto superior direito.
3. Clique em **Carregar sem compactação** e selecione a pasta `extension` deste repositório.
4. Fixe o ícone da extensão na barra para facilitar o acesso.

## Como usar

1. Abra o dashboard que deseja testar e clique no ícone da extensão.
2. Se quiser manter os controles sempre visíveis, clique em **Abrir painel flutuante**. Um painel ficará preso no canto do dashboard, pode ser arrastado pelo cabeçalho e não fecha enquanto você navega.
3. Defina (ou importe) um cenário:
   - Para começar do zero, informe um nome (ex.: `dashboard-qa-12-04`) e clique em **Salvar**. A extensão cria/usa a pasta `Downloads/<nome>`.
   - Para retomar um fluxo existente (até em outro navegador), clique em **Importar JSON** e selecione o arquivo `cenario-<nome>.json` da pasta do cenário. As anotações e referências às imagens são carregadas automaticamente.
4. Descreva o que está fazendo e clique em **Capturar passo completo**.
   - Após importar o `cenario-<nome>.json` usando o seletor nativo (botão **Importar JSON**), a extensão guarda a referência ao arquivo e lê o conteúdo automaticamente antes de cada captura, garantindo a numeração correta mesmo que outro navegador tenha atualizado o fluxo. Se o navegador não suportar o seletor nativo, será necessário reimportar manualmente quando quiser sincronizar.
   - A captura é **full page**: o script percorre a página toda sozinho, junta os trechos e baixa um único PNG em `Downloads/<nome>/step-XX.png`.
   - Enquanto captura, o painel flutuante é ocultado automaticamente para não aparecer no print.
5. Repita sempre que precisar registrar outro momento do fluxo. A cada captura, o JSON `cenario-<nome>.json` é sobrescrito (nunca cria cópias) com as notas e com o nome do arquivo correspondente, facilitando o compartilhamento entre navegadores.
6. Ao concluir, clique em **Exportar resumo**. É gerado um arquivo `relatorio-<nome>.doc` (HTML compatível com Word) na mesma pasta; ele já vem com cada screenshot anexado e com o texto/anotação correspondente logo abaixo.
7. Use **Reiniciar cenário** para limpar tudo e começar uma nova pasta (ele apaga automaticamente imagens, JSON e relatórios do cenário atual antes de zerar o estado).

## Recursos principais

- Captura automática da página inteira (sem rolagem manual) usando a própria API do Chrome.
- Organização por cenário/pasta com numeração sequencial de screenshots (`step-01.png`, `step-02.png`, ...).
- Timeline textual das ações + inserção automática das imagens num relatório compatível com Word.
- Persistência automática (sem duplicar) de um `cenario-<nome>.json` com as anotações/ref. de imagens para retomar o fluxo em qualquer navegador (via **Importar JSON**). Ao usar o seletor nativo, a extensão rele o arquivo automaticamente antes das capturas.
- Painel flutuante arrastável no dashboard para anotar, capturar, exportar e reiniciar sem depender do popup.
- Funciona em múltiplos navegadores Chromium locais: basta carregar a extensão em cada um e usar o mesmo nome de pasta para agrupar os arquivos.

## Limitações

- A captura funciona apenas em páginas onde as extensões podem injetar scripts (não funciona em `chrome://`, Chrome Web Store ou PDFs protegidos).
- Páginas extremamente longas podem gerar arquivos grandes; aguarde o término antes de interagir com a aba.
- Os arquivos são salvos na pasta padrão de downloads do navegador; mantenha-a sincronizada caso precise compartilhar entre máquinas.
- Se o Chrome mostrar "Receiving end does not exist", recarregue a aba e certifique-se de que o dashboard está em uma URL HTTP/HTTPS.
