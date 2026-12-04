# Ponte do PS5 (sala3d-ps5.exe)

O Remote Play do PS5 dentro da sala, sem a janela do chiaki-ng. O ajudante do Windows (1.16+) abre
este programa quando alguém clica em **PS5 direto** (Ajustes, menu "Suas telas" ou `/ps5`). Ele fala
com o PS5 pela biblioteca do [chiaki-ng](https://github.com/streetpea/chiaki-ng) e entrega à página
da sala, por um WebSocket em `127.0.0.1` com um token aleatório:

- o vídeo H.264 **do jeito que o PS5 mandou** (a sala repassa os mesmos quadros a quem joga, no turbo);
- o som em Opus (idem);
- e recebe o controle de quem joga, que chega no PS5 como um controle de PS5 (sem ViGEmBus).

Antes: PS5 → codifica → chiaki-ng decodifica → janela → a sala captura → codifica de novo → quem joga.
Agora: PS5 → codifica → ponte → quem joga decodifica.

## Recodificação na placa (1.2)

Quando a imagem do PS5 não pode ir como chegou (H.265 para quem só decodifica H.264, 720p pedido, rede
que não leva a banda da sessão), a ponte decodifica no NVDEC e codifica de novo no NVENC (`recod.c`),
no lugar do codificador do Chrome. Para a página é uma fonte como a do PC direto: a banda e o tamanho
mudam aqui. Sem placa NVIDIA ou com ponte antiga, a página volta a codificar no Chrome sozinha.

Medido em 2026-12-04 (RTX 3060 Ti, H.265 1080p60 → H.264): ~5 ms da chegada do quadro à saída
(codificar ~2 ms), a banda pedida entregue (5,8 de 6 Mbps), troca de tamanho sem esperar quadro-chave do
PS5. O Chrome levava 11,5 ms só para codificar (mediana; 38 nos piores) e entregava ~65% da banda.

Teste sem PS5: `sala3d-ps5.exe --teste-recod entrada.h265 h265 720 6000 saida.h264 [540]` (o último
troca o tamanho no quadro 300; log em `ps5-recod-teste.log`, na pasta de onde rodou).

## Arquivos

- `ponte.c`: o programa (WebSocket, registro, descoberta, sessão). Protocolo no cabeçalho.
- `recod.c`: a recodificação na placa (incluído em `ponte.c`).
- `compilar.sh`: compila no MSYS2 (UCRT64) num `.exe` só, sem DLLs.
- `sala3d-ps5.exe`: o compilado (vai no repositório: o PC do PS5 não precisa compilar nada).

Os consoles registrados ficam em `%LOCALAPPDATA%\Sala3d\ps5.txt` e o log em `ps5-ponte.log`, na
mesma pasta. Na primeira vez, sem nenhum console, a ponte traz os registros do chiaki-ng deste PC
(registro do Windows, `HKCU\Software\Chiaki\Chiaki\registered_hosts`).

## Compilar a ponte

1. MSYS2 (instala sem administrador): `msys2-x86_64-latest.sfx.exe -y -oC:\Users\<você>\`.
2. No MSYS2: `pacman -S mingw-w64-ucrt-x86_64-{gcc,cmake,ninja,openssl,protobuf,python,python-protobuf,python-setuptools,json-c,miniupnpc,libevent,pkgconf,ffnvcodec-headers}`.
3. `git clone --recurse-submodules https://github.com/streetpea/chiaki-ng.git` (testado no commit `43728af`, 2026-11-03).
4. `C:\Users\<você>\msys64\usr\bin\bash.exe -l extensao/nativo/ps5/compilar.sh /c/caminho/chiaki-ng`

## Licença

A libchiaki é AGPL-3.0 (com exceção para o OpenSSL), e a ponte, ligada a ela, também: o código está
aqui (`ponte.c`, `compilar.sh`) e o do chiaki-ng no link acima. O resto da sala não é ligado à
biblioteca (fala com a ponte por WebSocket, como com qualquer outro programa).
