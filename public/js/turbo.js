// Modo turbo (experimental): a imagem do jogo sem o buffer do navegador.
//
// No vídeo normal da conexão, o navegador de quem joga guarda quadros antes de mostrar (o jitter
// buffer: 80–140 ms no iPhone, medido nos relatórios) para a imagem não engasgar. Para jogar, isso é
// atraso puro. No turbo a imagem vai por fora:
//   quem compartilha: a trilha da tela → MediaStreamTrackProcessor (cada quadro) → VideoEncoder
//     (H.264 na placa, modo "realtime") → pedaços de PEDACO bytes no canal "turbo" da conexão;
//   quem joga: junta os pedaços → VideoDecoder (optimizeForLatency) → desenha no <canvas> por cima
//     do vídeo assim que sai do decodificador. Nenhum quadro espera.
// O vídeo da conexão para essa pessoa fica desligado enquanto o turbo funciona (rtc.turboPara): não
// disputa a banda do Wi-Fi.
// O som também vai por fora (2026-11-03): no WebRTC ele tinha o buffer do navegador e chegava depois
// da imagem do turbo, que não espera nada. Quem compartilha: a trilha de som da tela →
// MediaStreamTrackProcessor → AudioEncoder (Opus, quadros de SOM_QUADRO_US) → canal "turbo-som", sem
// ordem e com vida curta (um pacote de som não espera atrás de um pedaço de imagem nem de outro
// perdido). Quem joga: AudioDecoder → AudioWorklet (SOM_WORKLET) com um buffer curto que cresce só
// quando falta som. O som do WebRTC continua vindo (é a reserva) e só fica calado enquanto o do
// turbo está tocando de verdade (TurboRecebe.vigiarSom).
//
// Canal "turbo" (quem joga abre, rtc.abrirTurbo): ordenado e com vida curta (TTL_MS) — um pedaço
// perdido no Wi-Fi é reenviado se ainda der tempo; se não der, o quadro se perde, quem joga para de
// decodificar até um quadro-chave novo e o pede ({chave:true}). Assim um engasgo vira uma imagem
// parada por um instante, e não atraso acumulado.
// A vida era 90 ms. Nos relatórios de 2026-11-05 (PC no Wi-Fi por um adaptador USB) o caminho parava
// de 100 a 350 ms de vez em quando: os pedaços venciam, o quadro se perdia e a imagem ficava parada
// de 170 a 820 ms (a travada + o pedido + o quadro-chave, que é grande). Com 250 ms a travada curta
// vira só atraso: os quadros chegam juntos depois, e o liso mostra o mais novo e alcança a hora.
// A vida vai na abertura do canal (TurboRecebe.vidaMs: os presets de teste trocam).
// Mensagens de texto (JSON): quem joga → {ligar: key, codecs, altura, versao}, {chave: true, desde},
// {desligar: true}, {ping: t} (a cada PING_MS; volta {pong: t, t: agora lá}: a ida e volta do próprio
// canal e a diferença entre os relógios dos dois aparelhos), {fila: {p90, base}} (a cada FILA_AVISO_MS:
// a viagem medida, ver ajustarBanda); quem compartilha → {cfg: {codec, w, h, description}}, {erro}. O
// H.264 vai no formato "avc" (tamanho na frente de cada NAL) com a descrição (avcC) que o codificador
// entrega: é o que todo VideoDecoder aceita (o Safari inclusive), sem depender do Annex B. Binário:
// cabeçalho (CAB bytes; CAB2 com a versao 2) + pedaço do quadro.
//
// O atraso que dá para tirar daqui (relatório de 2026-11-01, PC no Wi-Fi → iPhone): a fila de envio do
// canal ficava em 10–30 KB e chegava a 107 KB — a 6 Mbps, 15 a 140 ms de imagem esperando a vez, que a
// estimativa nem via (ela usava metade do ping). Por isso:
//   - a banda do codificador segue a fila que quem joga MEDE (ajustarBanda): a viagem de cada quadro
//     (fila + rede) menos a menor vista é o tempo de fila de verdade; crescendo, a banda desce; com
//     folga, volta. A 1ª versão (2026-11-02) media a fila pelo bufferedAmount aqui e errou feio no
//     Chrome de verdade: ele não desce aos poucos, atualiza aos trancos e atrasado — deu "caminho" de
//     2–4 Mbps num Wi-Fi que levava 9, esperas de segundos, um terço dos quadros pulados e a banda no
//     piso (relatório de 2026-11-03 02:10), com a viagem medida do outro lado em ~13 ms. Aqui o
//     bufferedAmount só serve de trava (FILA_QUADROS quadros na banda cheia);
//   - taxa constante (bitrateMode 'constant'): na NVIDIA, em 720p a 6 Mbps, a taxa variável dava
//     quadros de 15,7 KB em média (acima do alvo) e quadro-chave de 46 KB; a constante, 12,5 KB e
//     quadro-chave de 15 KB. Quadro grande é fila;
//   - sem quadro-chave de segurança a cada 5 s (era um pico na fila a cada 5 s): o canal é ordenado e
//     quem joga percebe quadro perdido e pede um;
//   - medida de verdade (versao 2): cada quadro leva a hora em que saiu da captura (relógio de quem
//     compartilha), e quem joga, com a diferença dos relógios pelo ping, mede quanto ele levou até
//     ser desenhado (pontaMs) e quanto ficou na fila + rede (viagemMs).
//
// A melhor banda, sozinha (2026-11-18, relatórios do lorrel: PC no Wi-Fi USB, o canal turbo até ele
// levando só 5–7 Mbps):
//   - começa pela banda que o WebRTC estimou até essa pessoa (rede: rtc.caminhoPara), não pela máxima;
//   - desce até bandaMinDe (o piso era 60% da máxima e a banda ficava presa nele com a fila cheia) e,
//     com a fila crescendo, vai direto para perto do que chegou lá (rx, que quem joga conta);
//   - PS5: repassa os quadros do PS5 só quando a rede leva a banda da sessão dele; senão (ou quando a
//     fila do repasse enche), codifica de novo aqui, na banda que a rede leva (vigiarRepasse);
//   - PC direto: a placa muda de banda (ponte) e de tamanho (pedirAltura: 720p pedido vira 720p na
//     ponte, sem decodificar e codificar de novo aqui).

import { Ritmo } from './ritmo.js';

const PEDACO = 15000; // bytes de quadro por mensagem (abaixo do limite de 16 KB de qualquer navegador)
const CAB = 20; // id do quadro (u32), pedaço (u16), total (u16), chave (u8), versão (u8: 0 ou 2), ms codificando ×10 (u16), tempo em µs (f64)
const CAB2 = 28; // versão 2: + saiu da captura (f64, ms no relógio de quem compartilha)
const VERSAO = 2;
export const TTL_MS = 250; // vida de cada pedaço no canal (era 90; ver o cabeçalho)
// Trava da fila de envio: com mais que tantos quadros da banda cheia esperando, o próximo é pulado.
// Só trava: o bufferedAmount do Chrome atualiza aos trancos (ver o cabeçalho); quem manda na banda é
// a fila medida do outro lado. Uma trava pela banda de agora e pelo TTL_MS (2/3 dele: 1080p de 75 a
// 45 KB) foi testada em 2026-11-03 no Wi-Fi simulado e não serviu: os pedaços vencidos eram os das
// travadas do Wi-Fi (nenhuma trava evita) e só sobravam mais quadros pulados.
const FILA_QUADROS = 4;
const FILA_MIN = 48 * 1024;
const FILA_AVISO_MS = 500; // de quanto em quanto quem joga conta a viagem medida (ajustarBanda)
const FILA_ALTA = 30; // ms de fila (viagem p90 − a menor) que fazem a banda descer...
// ...e abaixo disso, ela pode subir. Era 12: no Wi-Fi de casa a fila fica em ~17–25 ms mesmo com a
// banda cheia (relatório de 2026-11-03 02:24), e depois de um aperto no começo a banda ficou em 6,1 de
// 10 Mbps até o fim.
const FILA_BAIXA = 24;
const FILA_MUITO_ALTA = 150; // ms de fila: a banda desce 30% de uma vez (e não 15%)
// Fila alta só é falta de banda se chegou lá menos do que saiu daqui: com o que chegou nos últimos ~2 s
// acima desta fração do que saiu, a rede levou tudo e a fila foi um tranco do Wi-Fi (parou e mandou
// tudo de uma vez), que banda menor não evita. No relatório de 2026-11-19 13:18 (lokao → lokao16001,
// PS5 em 1080p) a fila pulava para 80–500 ms a 2,5 Mbps tanto quanto a 6; chegava lá 1,79 de 1,79 Mbps
// mandados, e cada tranco cortava a banda, que ficou no piso (2,5 de 10) a sessão inteira enquanto o
// vídeo normal, no mesmo Wi-Fi e na mesma hora, passava 9,6 Mbps.
const ENTREGA_OK = 0.85;
// O piso da banda (bps) de cada altura. Era 60% da banda do tamanho (6 Mbps em 1080p, 3,6 em 720p): no
// relatório de 2026-11-18 (lorrel, 12 min em 720p, PC no Wi-Fi de 2,4 GHz) a banda ficou presa nos 3,6
// com a fila cheia e 2.883 quadros pulados — a rede levava menos que o piso.
// O 540p era 800 kbps: no teste do Paulo (2026-12-05 18:51, Wi-Fi levando ~0,9 Mbps) o turbo pedia mais do que
// chegava, a fila não baixava no menor tamanho e ele desistiu 4× para um vídeo normal ainda pior (1–11 qps).
const bandaMinDe = (h) => (h >= 1000 ? 2_500_000 : h >= 700 ? 1_500_000 : BANDA_PISO_KBPS * 1000);
// PC direto: o piso da banda da ponte (kbps). Era 60% da máxima — 12 Mbps em 1080p a 60 qps, 18 a 120 —,
// e o caminho até o lorrel levava ~6: fila de 120–230 ms e um quadro-chave por segundo (2026-11-18).
const PONTE_MIN_KBPS = 2000;
// Um PS5 repassado só vai assim se a rede até quem joga leva a banda da sessão com esta folga (a estimativa
// do WebRTC); senão a imagem é codificada de novo aqui, na banda que a rede leva
const FOLGA_REPASSE = 1.15;
// A imagem do PS5 repassada é a original (sem a segunda compressão daqui): a mais nítida possível. Mas o
// repasse quase nunca acontecia fora de casa: a estimativa do WebRTC no começo da sessão é baixa (~6 Mbps,
// ela só cresce com tráfego) e o PS5 manda 10 — e quem joga (kazu, 2026-11-19) via 1080p recomprimido
// a ~6–10 Mbps "igual ao 720p". Agora, por caminho direto (sem TURN), o repasse é tentado; vigiarRepasse
// volta a codificar aqui se não couber, e a falha fica lembrada (lembrado: semRepasse).
// E a desistência era cedo demais: 3 avisos com a fila acima de FILA_ALTA (30 ms) — no iPhone da casa
// (2026-11-19 21:45) a fila estava em 32–39 ms, chegando tudo (rx 7 Mbps de 10), e o repasse caiu à toa.
// Agora: fila acima de FILA_REPASSE em REPASSE_AVISOS avisos seguidos (com a rede sem levar tudo), ou 3
// quadros pulados pela fila cheia em 2 s.
const FILA_REPASSE = 80;
const REPASSE_AVISOS = 8; // 4 s
// A falta de banda que a entrega não vê (2026-11-30 11:14, ArTucunaré, PS5 repassado a ~10 Mbps): o caminho passou a
// levar ~4 Mbps por 4 s. A entrega (o que chegou ÷ o que saiu daqui) ficou em 0,95–1,4, porque daqui também saía
// pouco (os quadros que não cabiam eram pulados), então a fila alta contava como tranco do Wi-Fi e o repasse não
// caiu: 15–23 qps por 4 s e 0,75 s parado esperando um quadro-chave do PS5. Agora a régua é o que o PS5 manda:
// chegando lá menos de REPASSE_FALTA dele nos últimos 1,5 s, com a fila acima de FILA_REPASSE em
// REPASSE_FALTA_AVISOS avisos seguidos, passa a codificar aqui (a imagem fica mais leve, mas anda).
const REPASSE_FALTA = 0.7;
const REPASSE_FALTA_AVISOS = 2;
const REPASSE_FALTA_MIN_KBPS = 2000; // o PS5 mandando quase nada (tela parada): a conta não serve
// Começo rápido (2026-11-19, PS5 do lokao no cabo → Borges): a sessão começava em 4,8 Mbps (80% da
// estimativa do WebRTC, que no começo é baixa) e levava ~1 min para chegar aos 20, subindo 10–15% a
// cada 2 s — e cada vez que ele entrava de novo no modo jogo, recomeçava de baixo, com a imagem
// borrada. Agora, até o primeiro corte da banda, ela sobe ARRANQUE_SOBE a cada ARRANQUE_AVISOS avisos
// com a fila baixa (4,8 → 20 em ~6 s); o primeiro corte acaba o arranque e daí vale o passo de sempre.
const ARRANQUE_SOBE = 1.3;
const ARRANQUE_AVISOS = 2;
// Um corte nos primeiros ARRANQUE_GRACA_MS não acaba o arranque: é a fila do quadro-chave inicial e do
// codificador começando. No teste do kazu (2026-11-19 22:15, direta, 1080p) a banda foi de 4,9 a 2,9
// no primeiro segundo, o arranque acabou ali e a subida levou ~50 s até 14,5 Mbps.
const ARRANQUE_GRACA_MS = 4000;
// A banda boa de cada pessoa fica lembrada por MEMORIA_MS: entrando de novo no modo jogo, começa em
// MEMORIA_FRACAO dela (e não na estimativa do começo); o repasse do PS5 que não coube não é tentado
// de novo nesse tempo (cada tentativa custava 2–4 s de imagem parada).
const MEMORIA_MS = 15 * 60_000;
const MEMORIA_FRACAO = 0.85;
// Quadros primeiro (2026-11-23, PS5 do lokao → notebook dele): chegavam 60 qps do PS5 e saíam ~47, com 0
// "pulados". Três coisas, cada uma com o seu conserto:
//   - os quadros do PS5 chegam em grupinhos (Wi-Fi) e a trilha guardava um só (maxBufferSize 1): os outros
//     sumiam sem conta. Agora guarda TRILHA_BUFFER, e o ritmo fixo de 60 só vale para fonte acima de
//     FONTE_RAPIDA qps (a tela do OBS a 120): com ele, quadro adiantado do grupo também era jogado fora;
//   - a banda subia até 20 Mbps com a rede levando 7–9 e só descia perdendo quadros. Agora um aviso com
//     quadros pulados já desce um degrau (QUEDA_PULO) e lembra o teto por TETO_MS; um tranco desce de leve
//     (QUEDA_TRANCO); e não sobe além de FOLGA_SUBIR vezes o que está chegando lá. Nos dois casos, o chão é
//     PISO_SUAVE do que a rede vinha levando: tranco do Wi-Fi não leva a banda ao piso (2026-11-19 13:18);
//   - a sessão começava pelo TURN (recodificando), virava direta segundos depois e continuava recodificando:
//     agora o repasse é tentado de novo (voltarAoRepasse). Uma falha do repasse valia 15 min; agora espera
//     REPASSE_VOLTA_MS, dobrando a cada falha.
const TRILHA_BUFFER = 3;
const FONTE_RAPIDA = 72;
const QUEDA_PULO = 0.88;
const QUEDA_TRANCO = 0.94;
const PISO_SUAVE = 0.6;
const FOLGA_SUBIR = 1.3;
const TETO_MS = 20_000;
const REPASSE_VOLTA_MS = 30_000;
// 2026-11-23 11:38 (/jogar): o repasse caiu nos primeiros 10 s (a conexão trocando de caminho) e de novo por um
// soluço só; a TV, com um soluço parecido, se recuperou repassando. Agora o começo não conta (a não ser que
// quase nada passe) e depois a falta de banda tem que durar ~4 s.
const REPASSE_GRACA_MS = 10_000;
const REPASSE_GRACA_PULOS = 45; // quadros pulados em 2 s no começo: aí não é acerto do caminho
const REPASSE_JANELA_MS = 4000;
const REPASSE_SEGUNDOS = 3; // segundos diferentes com pulos dentro da janela
const REPASSE_BOM_MS = 60_000; // um repasse que durou isto zera as quedas
// Codificar a imagem do PS5 acima do que ele manda não dá nitidez, só enche a rede: nas duas vezes em que ela
// parou por segundos (11:03 e 11:38) a banda tinha acabado de passar de ~10 Mbps
const TETO_RECOD = 0.8;
const TETO_RECOD_MIN = 4_000_000;
// O PS5 em H.265 codificado aqui em H.264 (quem joga não decodifica H.265): o H.264 precisa de uns 1,5–2× a banda
// do H.265 para a mesma nitidez, e 80% do PS5 (16 Mbps) ficava pouco. Relato do rodrigo (2026-11-30, GTX 650 Ti):
// rede direta a 24 ms sem perda nenhuma, teste da conexão sem limite até 20 Mbps, e a imagem chegava a ~10 Mbps
// comprimida duas vezes. Com o teste dizendo quanto o caminho leva (teto, ou livre), vai até a banda da altura.
const TETO_RECOD_H264 = 1;
// O codificador da NVIDIA na taxa constante entrega bem menos que o pedido: nas 57 sessões codificando aqui em
// 1080p de 25 a 30/11, o que saiu ficou em 0,6–0,8 do bitrate (mediana ~0,65, em H.264 e H.265). A banda que
// ajustarBanda decide virava ~2/3 dela na rede, e a nitidez ficava abaixo do que o caminho levava. Agora a banda
// (s.banda) é o que deve sair, e o codificador recebe banda ÷ s.saida, a fração medida da saída: a cada aviso,
// o que saiu nos últimos ~2 s ÷ o pedido, só com a cena mexendo (acima de SAIDA_CENA: menu parado sai bem menos
// sem ser a taxa) e sem quadros pulados nem fila alta. Nunca abaixo de SAIDA_MIN (o pedido vai no máximo a ~1,4×
// a banda: num pico de movimento o codificador chega ao pedido, p99 0,98, e a fila corta a banda como sempre).
const SAIDA_MIN = 0.7;
const SAIDA_CENA = 0.45;
const SAIDA_PESO = 0.25; // média móvel por aviso (~0,5 s)
const SAIDA_TROCA = 0.05; // só reconfigura o codificador com o pedido mudando mais que isto
const alvoCodificador = (s, banda) => Math.round(banda / Math.min(1, Math.max(SAIDA_MIN, s.saida || 1)));
// O canal parado (2026-11-25): no PS5 repassado para o notebook (ida e volta ~55 ms) o canal ficava ~1,5 s sem
// andar, o PC pulava ~100 quadros e quem joga desistia do turbo. vigiarRepasse não via: ele roda nos avisos
// de fila de quem joga, e com o canal parado não chega quadro lá nem aviso aqui. Agora quem manda mede sozinho
// quanto o canal andou (repasseParado) e passa a codificar aqui com PARADA_BANDA do que a rede levava.
const PARADA_MS = 700; // sem o canal andar nada
const PARADA_INICIO_MS = 1200; // nos primeiros REPASSE_GRACA_MS (a conexão ainda trocando de caminho)
const PARADA_BANDA = 0.6;
// a imagem verde de novo até este tempo depois do quadro-chave pedido: é o decodificador (TurboRecebe.telaVerde)
const VERDE_DE_NOVO_MS = 15_000;
// o menor pedido de banda depois de o canal parar (era 1500, o piso do 720p: acima do que a rede do Paulo levava)
const BANDA_PISO_KBPS = 500;
const PARADA_TETO_MS = 60_000; // por quanto tempo a banda não passa de PARADA_TETO do que ela era
const PARADA_TETO = 0.85;
const PARADA_ESPERA_MS = 2 * 60_000; // e o repasse não é tentado de novo (era 5 min: o resto fica com o teto, abaixo)
// O teto do caminho (2026-11-25, 16:52, notebook do lokao16001): acima de ~12 Mbps o caminho cortava tudo por
// ~1 s, e abaixo disso quase nunca. Sai do teste da conexão (turbo-teste.js, no pedido: teto) e do que o jogo
// aprende: um corte com mais de CORTE_MIN_KBPS lembra CORTE_FRACAO do que passava, por MEMORIA_MS. A banda daqui
// não passa dele; e o PS5 repassado que passar dele (a banda do PS5 é variável) vira codificado aqui ANTES do corte.
const CORTE_FRACAO = 0.8;
const CORTE_MIN_KBPS = 5000;
// O teto não é para sempre (2026-11-30, ArTucunaré no celular): a rede dele caiu ~20 s no meio do teste, o teto
// ficou em 1,6 Mbps e a sessão inteira foi nisso (540p/720p, imagem travando), com o caminho a 40 ms e sem
// perder nada depois. Agora, com a banda encostada no teto e a fila baixa por TETO_SOBE_AVISOS avisos seguidos,
// o teto sobe TETO_SOBE (decidirTeto); se a fila subir nos TETO_PROVA_MS seguintes, ele volta e a próxima
// tentativa espera o dobro. A banda continua só subindo até o que a rede mostra levar (FOLGA_SUBIR).
const TETO_SOBE_AVISOS = 20; // 10 s
const TETO_SOBE = 1.3;
const TETO_PROVA_MS = 10_000;
const TETO_ESPERA_MAX = TETO_SOBE_AVISOS * 16; // 160 s entre uma tentativa e outra, no máximo
const ACIMA = 1.15; // o PS5 repassado num segundo inteiro acima disto do teto...
const ACIMA_FORTE = 1.4; // ...ou meio segundo acima disto
const ACIMA_VOLTA = 0.8; // volta a repassar quando o PS5 passa 10 s sem passar disto do teto
const ACIMA_ESPERA_MS = 30_000; // e só depois disto (dobra a cada vez, até 4 min)
// longe, um pedaço perdido já custa isto para vir de novo: não é parada (a 260 ms os 700 disparavam à toa)
const paradaLonge = (rtt) => (rtt > 80 ? Math.min(3000, rtt * 4 + 300) : 0);
// Com a ida e volta acima disto, o repasse nem começa: o quadro-chave do PS5 leva ~1 s para chegar e a cadeia
// quebra antes (iPhone a ~280 ms, 2026-11-25: 7 tentativas e nenhum quadro)
const REPASSE_RTT_MAX = 150;
// o canal de quem está longe: um pedaço perdido precisa de tempo para ir de novo (a vida é 250 ms)
export const vidaDoCanal = (vida, rttMs) => (vida == null || !(rttMs > 0) ? vida : Math.max(vida, Math.min(1500, Math.round(rttMs * 3 + 150))));
const REPASSE_CALMA = 20; // avisos (10 s) seguidos sem fila nem pulo antes de tentar o repasse de novo
const caminhoDe = (rede) => (rede ? `${rede.local || ''}|${rede.remoto || ''}|${rede.relay ? 'relay' : ''}` : null);
const ESPERA_REDE_MS = 400; // quanto ligarSessao espera pela estimativa da rede antes de seguir sem ela
const PEDIR_CHAVE_MS = 250; // intervalo mínimo entre pedidos de quadro-chave
// Um quadro-chave que saiu há menos que isto e que quem joga ainda não viu está a caminho: outro
// pedido por ele é ignorado (ver TurboEnvio.pedidoDeChave). Nos picos do Wi-Fi a viagem chegou a 250 ms.
const CHAVE_A_CAMINHO_MS = 400;
// PS5 direto: com a fila de envio cheia, os quadros esperam aqui até tanto (ver quadroPs5)
const ESPERA_PS5_MS = 150;
const PING_MS = 500;
// O decodificador não dá conta (TV LG, 2026-11-23 02:16: o H.264 do PS5 no processador dela, ~10 qps, e a
// fila dele chegou a 2500 quadros — a imagem minutos atrasada): mais que isto esperando, joga a fila fora
// (reset) e recomeça no próximo quadro-chave. Melhor pular que atrasar.
const DEC_FILA_MAX = 8;
const DEC_RAPIDO_MS = 10; // quem decodifica em até isto...
const DEC_FILA_RAJADA = 36; // ...esvazia uma rajada deste tamanho em menos de 0,4 s
// O limite da fila pelo tempo que ela leva para esvaziar (limiteFilaDec), e não só 8 quadros. Relatórios de
// 2026-12-01: nos celulares todo descarte foi com a fila em 9 (~290 vezes), inclusive nos que decodificavam
// o 540p em 10–14 ms. O Wi-Fi do celular para 100–250 ms e entrega 9+ quadros juntos, que eles esvaziariam
// em ~120 ms; jogar fora custava a espera do quadro-chave (a ida e volta mais o quadro grande na rede
// apertada: meio segundo ou mais de imagem parada) — a travada curta virava longa.
const DEC_FILA_MS = 300;
const DEC_SEM_MEDIDA_MS = 20; // antes do primeiro quadro sair do decodificador
// O rápido também pelo tempo, até este teto (~1,25 s de jogo). 2026-12-05 13:40 (João vitor, iPhone a
// 6 ms por quadro): uma rajada de 37 quadros passou dos 36 e foi jogada fora — esvaziaria em ~220 ms, e a
// espera do quadro-chave, com a ida e volta de 140 ms dele, deixou a imagem parada bem mais que isso.
const DEC_FILA_TETO = 75;
export function limiteFilaDec(decMs) {
  if (decMs != null && decMs <= DEC_RAPIDO_MS) return Math.max(DEC_FILA_RAJADA, Math.min(DEC_FILA_TETO, Math.round(DEC_FILA_MS / Math.max(decMs, 4))));
  const ms = decMs > 0 ? decMs : DEC_SEM_MEDIDA_MS;
  return Math.max(DEC_FILA_MAX, Math.min(DEC_FILA_RAJADA, Math.round(DEC_FILA_MS / ms)));
}
const SEGURANDO = 3; // quadros dentro do decodificador depois de ele já ter soltado algum...
const SEGURANDO_QUADROS = 15; // ...em tantos quadros seguidos: ele está guardando (TurboRecebe.segurando)
const pct = (v, p) => {
  if (!v.length) return null;
  const o = [...v].sort((a, b) => a - b);
  return Math.round(o[Math.min(o.length - 1, Math.floor(o.length * p))] * 10) / 10;
};
const mediana = (v) => pct(v, 0.5);
const guardar = (lista, v, max = 120) => { lista.push(v); if (lista.length > max) lista.shift(); };
const SEM_IMAGEM_MS = 4000; // ligou e nenhum quadro apareceu: o turbo não serve aqui, volta ao normal
// A conexão não aguenta o turbo: volta ao vídeo normal (que baixa a resolução sozinho). No relatório de
// 2026-11-04 13:16 a conexão ia pelo servidor TURN (160 ms de ida e volta, contra 15 ms na direta): o
// canal não levava nem os 6 Mbps do piso da banda em 1080p, a fila foi a 3,4 s e a imagem ficou parada
// (0 qps) por 25 s sem o turbo desistir. O vídeo normal, no mesmo caminho, deu 27 qps em 720p.
const PAROU_MS = 2500; // já desenhou, e nenhum quadro novo há tanto tempo
const FILA_LENTA = 600; // ms de fila medida (viagem p90 − a menor)...
const FILA_LENTA_MS = 3000; // ...seguidos por tanto tempo
// No fundo do poço: a imagem já no menor tamanho (540p, 0,8 Mbps) e a fila ainda acima de FILA_FUNDO
// por FILA_FUNDO_MS — o canal do turbo não leva nem isso, e o vídeo normal vai melhor no mesmo caminho.
// Teste de 2026-11-19 22:09–22:11 (kazu, PC, TURN do lado dele): o turbo ficou em 540p a 0,8 Mbps com
// a fila em 150–260 ms e ~60 travadas por minuto; o vídeo normal, no mesmo caminho, deu 55 qps em 720p
// com ~16 travadas por minuto.
const FILA_FUNDO = 100;
const FILA_FUNDO_MS = 8000;
const ALTURA_FUNDO = 560;
const PARADA_GRACA_MS = 4000; // depois de a página do aparelho parar ou ficar lenta, não desiste por isso (vigiar)

// H.264 nos perfis High, Main e Baseline (nível 5.1: até 1080p acima de 60 qps). Quem joga diz quais
// decodifica; quem compartilha escolhe o primeiro que a placa dele codifica.
const CODECS = ['avc1.640033', 'avc1.4d0033', 'avc1.42e033', 'avc1.42001f'];
// H.265 (2026-11-05, presets de teste): a mesma imagem com uns 30–40% menos dados — menos fila no
// Wi-Fi, ou mais nitidez na mesma banda. Main, nível 4.1 (1080p a 60). Só vai na lista quando quem
// joga pede (TurboRecebe.h265) e o decodificador dele aceita; se a placa de quem compartilha não
// codificar, cai no H.264 da lista (o relatório mostra o codec usado).
const CODECS_HEVC = ['hvc1.1.6.L123.B0'];
const ehHevc = (c) => /^(hvc1|hev1)\./.test(String(c));

const QPS_TURBO = 60;
const HEVC_LENTO_MS = 20; // decodificação do H.265 (mediana por quadro) acima disto: volta ao H.264 (largarHevc)

// Turbo liso (2026-11-04): sem buffer nenhum, cada quadro ia para a tela na hora em que saía do
// decodificador. No Wi-Fi eles chegam com 10–30 ms de diferença entre si (relatório de 2026-11-04
// 23:51: viagem p90 − mediana ~15 ms), e na tela de 60 Hz isso vira quadro repetido seguido de quadro
// que nunca aparece: o vídeo normal, com 80–300 ms de buffer, parecia mais liso. Com o liso, cada
// quadro tem a hora certa de aparecer: a hora em que saiu da captura lá (o timestamp, em µs) + a
// diferença mínima vista (o caminho mais rápido) + uma folga (alvo) do tamanho do tremido medido —
// o p95 de quanto cada quadro chegou atrasado em relação ao mais rápido, entre LISO_MIN e LISO_MAX. A
// cada volta da tela (requestAnimationFrame) vai um quadro, o mais velho cuja hora chegou (ver volta).
// A folga sobe na hora e desce devagar. O que um quadro-chave atrasa (perda) não entra na conta:
// viraria folga à toa. Simulado com o tremido dos relatórios (captura a 55 qps, tela de 60 Hz): os
// quadros que nunca apareciam caíram de ~360 para ~25 por minuto e os trancos de 3 voltas pela
// metade, com ~27 ms a mais de atraso.
export const LISO_PCT = 0.95; // o tremido que a folga cobre
// lisoSoluco (só /tv e /jogar): um quadro que atrasou mais que a folga máxima não cabe nela de jeito nenhum, e
// contá-lo levava a folga a 45 ms por ~5 s a cada soluço do Wi-Fi (relatório de 2026-11-23 16:46: a imagem ia de
// 42 para 70 ms). Fica fora da conta até LISO_SOLUCO dos quadros; acima disso a rede é assim mesmo, e conta tudo.
const LISO_SOLUCO = 0.25;
const LISO_MIN = 4;
export const LISO_MAX = 45; // o Turbo rápido (jogo-opcoes.js) usa menos: TurboRecebe.lisoMax
const LISO_INICIO = 16;
const LISO_ATRAS = 2; // quadros na hora ao mesmo tempo antes de pular um para alcançar (ver volta)
const LISO_ALCANCAR = 8; // quadros seguidos mostrados uma volta atrasados antes de pular um para alcançar
const LISO_FILA = 5; // quadros decodificados esperando a vez, no máximo (o decodificador do iPhone tem poucos)
// caixa-preta: os últimos quadros, um por um (vai no relatório quando quem joga marca "engasgou")
const CAIXA = 240;
const CAIXA_MS = 3000;
export const temTurboEnvio = () => typeof MediaStreamTrackProcessor === 'function' && typeof VideoEncoder === 'function';
export const temTurboRecebe = () => typeof VideoDecoder === 'function' && typeof EncodedVideoChunk === 'function';

// ------------------------------------------------------------------ som
const SOM_QUADRO_US = 10_000; // 10 ms de som por pacote (o Opus aceita de 2,5 a 60)
// seq (u32), amostras/s (u32), canais (u8), livre (3), tempo em µs (f64), saiu do codificador (f64, relógio de lá)
const SOM_CAB = 28;
const SOM_FILA_MAX = 16 * 1024; // som esperando mais que isto no canal: o pacote novo fica de fora
const SOM_PARADO_MS = 600; // sem pacote de som há tanto tempo: o som do WebRTC volta
const temSomEnvio = () => typeof MediaStreamTrackProcessor === 'function' && typeof AudioEncoder === 'function';
const temSomRecebe = () => typeof AudioDecoder === 'function' && typeof EncodedAudioChunk === 'function'
  && typeof AudioWorkletNode === 'function' && typeof (window.AudioContext || window.webkitAudioContext) === 'function';

// O tocador de quem joga (roda no fio de áudio): um anel com o som que chegou e a leitura começando
// quando há `alvo` guardado. Faltou som (o Wi-Fi segurou): silêncio, enche de novo e o alvo cresce
// 10 ms (até 120). 10 s sem faltar: diminui 5 ms (até 20). Fora do alvo, a leitura anda até 1% mais
// rápida ou mais lenta (não se ouve) e acompanha a diferença entre os relógios dos dois aparelhos;
// muito acima dele (60 ms a mais), pula direto para o alvo. Também converte a taxa de amostras
// (o iPhone pode não abrir o AudioContext a 48 kHz).
const SOM_WORKLET = `
class TurboSom extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = 1 << 16;
    this.b = [new Float32Array(this.cap), new Float32Array(this.cap)];
    this.w = 0;
    this.r = 0;
    this.hz = sampleRate;
    // curto (só /tv e /jogar): guarda menos (até 80 ms), a falha longa (> 100 ms sem nada chegar) não aumenta o alvo
    // — nenhum buffer curto a cobre —, desce 5 ms a cada 6 s e a sobra acima do alvo sai logo. Com o de sempre, o
    // som ficava em 120–160 ms com a imagem em 42 (relatório de 2026-11-23 16:46). Simulado com 60 soluços em 5 min:
    // de ~116 para ~60 ms, com ~9 falhas curtas a mais
    this.curto = false;
    this.teto = 0.12;
    this.piso = 0.02;
    this.vazio = -1; // amostras desde que faltou som, até chegar o próximo pedaço (−1: não falta)
    this.alvo = 0.03;
    this.enchendo = true;
    this.faltas = 0;
    this.descartes = 0;
    this.semFalta = 0;
    this.aviso = 0;
    // { alvo }: o buffer inicial (s); o resto são os pedaços de som
    this.port.onmessage = (e) => {
      if (e.data.canais) return void this.chegou(e.data);
      if (e.data.curto) { this.curto = true; this.teto = 0.08; }
      if (e.data.alvo > 0) this.alvo = Math.min(this.teto, e.data.alvo);
    };
  }
  chegou({ canais, hz }) {
    this.hz = hz;
    if (this.vazio >= 0) {
      // falhou por pouco: aqui o buffer resolve, e o mínimo passa a ser 40 ms
      if (this.vazio < sampleRate * 0.1) { this.piso = 0.04; this.alvo = Math.min(this.teto, Math.max(this.piso, this.alvo + 0.01)); }
      this.vazio = -1;
    }
    const n = canais[0].length;
    const m = this.cap - 1;
    if (this.w - this.r + n > m - 256) { this.r = this.w - this.alvo * hz; this.descartes++; }
    const a = canais[0];
    const b = canais[1] || a;
    for (let i = 0; i < n; i++) {
      const k = (this.w + i) & m;
      this.b[0][k] = a[i];
      this.b[1][k] = b[i];
    }
    this.w += n;
  }
  process(_, outputs) {
    const L = outputs[0][0];
    const R = outputs[0][1] || L;
    const n = L.length;
    const hz = this.hz;
    const alvo = this.alvo * hz;
    let tem = this.w - this.r;
    if (this.enchendo && tem >= alvo) this.enchendo = false;
    if (this.enchendo) {
      if (this.vazio >= 0) this.vazio += n;
      L.fill(0);
      R.fill(0);
    } else {
      if (tem > alvo + (this.curto ? 0.045 : 0.06) * hz) { this.r = this.w - alvo; tem = alvo; this.descartes++; }
      let passo = hz / sampleRate;
      if (tem > (this.curto ? alvo + 0.012 * hz : alvo * 1.4 + 0.005 * hz)) passo *= 1.01;
      else if (tem < alvo * 0.6) passo *= 0.99;
      const m = this.cap - 1;
      const [x, y] = this.b;
      for (let i = 0; i < n; i++) {
        if (this.w - this.r < 2) {
          for (; i < n; i++) { L[i] = 0; R[i] = 0; }
          this.faltas++;
          this.enchendo = true;
          this.semFalta = 0;
          if (this.curto) this.vazio = 0;
          else this.alvo = Math.min(this.teto, this.alvo + 0.01);
          break;
        }
        const p = Math.floor(this.r);
        const f = this.r - p;
        const i0 = p & m;
        const i1 = (p + 1) & m;
        L[i] = x[i0] + (x[i1] - x[i0]) * f;
        R[i] = y[i0] + (y[i1] - y[i0]) * f;
        this.r += passo;
      }
      this.semFalta += n;
      if (this.semFalta > sampleRate * (this.curto ? 6 : 10) && this.alvo > this.piso) { this.alvo = Math.max(this.piso, this.alvo - 0.005); this.semFalta = 0; }
    }
    if ((this.aviso += n) >= sampleRate / 4) {
      this.aviso = 0;
      this.port.postMessage({ nivelMs: ((this.w - this.r) / hz) * 1000, alvoMs: this.alvo * 1000, faltas: this.faltas, descartes: this.descartes, tocando: !this.enchendo });
    }
    return true;
  }
}
registerProcessor('turbo-som', TurboSom);
`;
let urlWorklet = null;

// O mesmo tocador com buffer para outra fonte de som: o PS5 direto (ps5-nativo.js), que escrevia cada
// pacote decodificado direto numa trilha gerada, sem buffer — chegando em rajada, o som picotava.
export const temTocadorSom = () => typeof AudioWorkletNode === 'function' && typeof (window.AudioContext || window.webkitAudioContext) === 'function';
export async function criarTocadorSom(ctx) {
  urlWorklet ??= URL.createObjectURL(new Blob([SOM_WORKLET], { type: 'text/javascript' }));
  await ctx.audioWorklet.addModule(urlWorklet);
  return new AudioWorkletNode(ctx, 'turbo-som', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
}
// um AudioData decodificado para o tocador (e fecha o AudioData)
export function paraOTocador(no, data) {
  try {
    const n = data.numberOfFrames;
    const canais = [];
    for (let i = 0; i < Math.min(2, data.numberOfChannels); i++) {
      const p = new Float32Array(n);
      data.copyTo(p, { planeIndex: i, format: 'f32-planar' });
      canais.push(p);
    }
    no.port.postMessage({ canais, hz: data.sampleRate }, canais.map((p) => p.buffer));
  } finally {
    data.close();
  }
}

const par = (n) => Math.max(2, Math.round(n / 2) * 2);
// O teto da banda de cada altura. 1080p era 10 Mbps: em 2026-11-19 (PS5 do lokao → lokao16001) a banda
// ficou cravada nos 10 com a rede entregando tudo e a fila em ~15 ms, e a imagem do PS5 (que vem a 20)
// perdia nitidez na segunda compressão. Subir além do que a rede leva não acontece: a banda só sobe com
// a fila baixa e desce quando chega lá menos do que sai (ENTREGA_OK).
const bandaDe = (h) => (h >= 1000 ? 20_000_000 : h >= 700 ? 6_000_000 : 3_500_000);

// A banda em que uma sessão começa (as unidades de max/min, kbps ou bps): a mesma casa → a máxima; com a
// estimativa do WebRTC até quem joga (rede.saidaKbps, sempre em kbps; kbps: true quando max/min também
// são) → 80% dela; sem estimativa → desconhecida. Sempre entre min e max.
export function bandaInicial({ max, min, rede = null, desconhecida, kbps = true }) {
  let v = desconhecida ?? max * 0.8;
  if (rede?.lan) v = max;
  else if (Number(rede?.saidaKbps) > 0) v = Number(rede.saidaKbps) * (kbps ? 1 : 1000) * 0.8;
  return Math.round(Math.min(max, Math.max(min, v)));
}

// A banda nova pela fila que quem joga mediu (ajustarBanda), na unidade de atual/min/max. a: o estado do
// ajuste da sessão (altas, baixas: avisos seguidos acima/abaixo; rxs: o que chegou lá nos últimos avisos,
// em kbps — rxEscala converte para a unidade da banda). Fila acima de FILA_ALTA em 2 avisos (1 s):
// desce 15% (30% com a fila acima de FILA_MUITO_ALTA) e, com a fila crescendo, no máximo até 90% do
// maior que chegou lá nos últimos 2 s — o que chega é o que o caminho leva; nunca mais que a metade
// de uma vez (um Wi-Fi parado por um instante não é a banda). Abaixo de FILA_BAIXA em 4 avisos (2 s):
// sobe 10% (15% abaixo da metade da máxima: volta mais rápido depois de um aperto). Muda só de 3% para
// cima, ou para encostar no piso ou no teto.
// entrega (entregaDe): o que chegou ÷ o que saiu; com ela em ENTREGA_OK ou mais, a fila alta não desce
// a banda (tranco do Wi-Fi, ver ENTREGA_OK). Sem ela (quem joga numa versão sem rx), como antes.
// pulou: quadros ficaram de fora pela fila cheia desde o aviso anterior. agora: o relógio (ms), para o teto.
export function decidirBanda({ atual, min, max, fila, a, rxEscala = 1, entrega = null, pulou = false, agora = 0 }) {
  let nova = atual;
  const rxMax = a.rxs?.length ? Math.max(...a.rxs) * rxEscala : null;
  const chao = Math.max(min, rxMax ? Math.min(atual, rxMax * PISO_SUAVE) : min);
  const teto = a.teto && agora < a.teto.ate ? a.teto.v : Infinity;
  const tranco = a.altas >= 2 && entrega != null && entrega >= ENTREGA_OK;
  if (pulou && !(a.altas >= 2 && !tranco)) {
    // quadro perdido vale mais que nitidez: desce um degrau já, sem esperar a fila confirmar
    nova = Math.max(chao, Math.min(atual, atual * QUEDA_PULO));
    if (!a.graca) a.arranque = false;
    a.teto = { v: Math.max(chao, atual * 0.95), ate: agora + TETO_MS };
    a.baixas = 0;
    if (tranco) { a.altas = 0; a.trancos = (a.trancos || 0) + 1; }
  } else if (tranco) {
    a.altas = 0;
    a.trancos = (a.trancos || 0) + 1;
    nova = Math.max(chao, atual * QUEDA_TRANCO);
  } else if (a.altas >= 2) {
    if (!a.graca) a.arranque = false;
    nova = atual * (fila > FILA_MUITO_ALTA ? 0.7 : 0.85);
    const chegou = a.rxs?.length ? Math.max(...a.rxs) * rxEscala : null;
    if (chegou) nova = Math.min(nova, chegou * 0.9);
    nova = Math.max(nova, atual * 0.5);
    a.altas = 0;
  } else if (a.arranque && a.baixas >= ARRANQUE_AVISOS && atual < max) {
    nova = atual * ARRANQUE_SOBE;
    a.baixas = 0;
  } else if (a.baixas >= 4 && atual < max) {
    nova = atual * (atual < max * 0.5 ? 1.15 : 1.1);
    a.baixas = 0;
  }
  // subindo: nem além do que a rede mostrou levar (rx), nem acima de onde acabou de perder quadros
  if (nova > atual) nova = Math.max(atual, Math.min(nova, teto, rxMax ? rxMax * FOLGA_SUBIR : Infinity));
  nova = Math.min(max, Math.max(min, nova));
  const encosta = nova !== atual && (nova === max || nova === min);
  return encosta || Math.abs(nova - atual) >= atual * 0.03 ? Math.round(nova) : atual;
}

// O teto do caminho (kbps) pelo que a rede mostrou (ver TETO_SOBE): devolve o teto novo ou o mesmo. banda e max em
// bps (max: o teto da altura e da fonte, sem o do caminho); tranco: fila alta com a rede levando tudo (Wi-Fi), que
// não conta contra. a: o estado do ajuste (folgaTeto, tetoAntes, tetoSubiuEm, tetoEspera).
export function decidirTeto({ teto, banda, max, fila, pulou = false, tranco = false, a, agora }) {
  if (!(teto > 0)) return teto;
  const apertou = (fila > FILA_ALTA && !tranco) || pulou;
  // subiu há pouco e a rede não levou: volta, e a próxima tentativa espera o dobro
  if (a.tetoSubiuEm != null && agora - a.tetoSubiuEm < TETO_PROVA_MS && (a.altas || 0) >= 2 && !tranco) {
    const volta = a.tetoAntes;
    a.tetoEspera = Math.min(TETO_ESPERA_MAX, (a.tetoEspera || TETO_SOBE_AVISOS) * 2);
    a.tetoSubiuEm = null;
    a.folgaTeto = 0;
    return volta;
  }
  if (fila < FILA_BAIXA && !pulou && banda >= teto * 1000 * 0.9) a.folgaTeto = (a.folgaTeto || 0) + 1;
  else if (apertou) a.folgaTeto = 0;
  if ((a.folgaTeto || 0) < (a.tetoEspera || TETO_SOBE_AVISOS) || teto * 1000 >= max) return teto;
  a.folgaTeto = 0;
  a.tetoAntes = teto;
  a.tetoSubiuEm = agora;
  return Math.round(Math.min(max / 1000, teto * TETO_SOBE));
}

// O tamanho da imagem pela rede (só com o codificador daqui): com a banda no piso do tamanho e a rede
// ainda sem levar (2 cortes seguidos no piso), desce um degrau (1080 → 720 → 540) em vez de o turbo
// desistir; com a banda no teto do tamanho e a fila baixa por ALTURA_SUBIR avisos, sobe um degrau até o
// pedido (teto). No relatório de 2026-11-19 19:21 (lokao → lokao16001) a rede não levava nem os 2,5 Mbps
// do piso de 1080p, a fila foi a 500–750 ms e o turbo caiu para o vídeo normal duas vezes em 1 min.
// Devolve a altura nova ou null. a: o estado do ajuste (noPiso, noTeto, alturaEm).
export const ALTURAS = [1080, 720, 540];
const ALTURA_SUBIR = 16; // avisos (8 s) no teto com a fila baixa para subir um degrau
const ALTURA_ESPERA_MS = 5000; // entre uma troca de tamanho e outra
export function decidirAltura({ h, teto, banda, min, max, cortou, fila, tranco, a, agora }) {
  if (cortou && banda <= min * 1.05) a.noPiso = (a.noPiso || 0) + 1;
  else if (!cortou && fila < FILA_ALTA) a.noPiso = 0;
  if (fila < FILA_BAIXA && banda >= max * 0.95) a.noTeto = (a.noTeto || 0) + 1;
  else if (fila > FILA_ALTA && !tranco) a.noTeto = 0;
  if (agora - (a.alturaEm || -1e9) < ALTURA_ESPERA_MS) return null;
  let nova = null;
  if (a.noPiso >= 2) nova = ALTURAS.find((x) => x < h - 20) ?? null;
  else if (a.noTeto >= ALTURA_SUBIR && h < teto - 20) nova = [...ALTURAS].reverse().find((x) => x > h + 20 && x <= teto) ?? null;
  if (nova == null) return null;
  a.noPiso = 0;
  a.noTeto = 0;
  a.alturaEm = agora;
  return nova;
}

// O que chegou lá ÷ o que saiu daqui nos últimos avisos (a.par: [{ rx, tx }] em kbps), ou null sem conta
// que sirva (quem joga antigo não manda rx; quase nada saiu: tela parada).
export function entregaDe(par) {
  if (!par?.length) return null;
  let rx = 0;
  let tx = 0;
  for (const p of par) { rx += p.rx; tx += p.tx; }
  return tx >= 200 * par.length ? rx / tx : null;
}

// ------------------------------------------------------------------ SPS sem espera para reordenar
// O decodificador da placa no Chrome (medido: RTX 3060 Ti, Windows) segurava 5 quadros — 83 ms — em
// todos os perfis, quando o SPS vinha sem VUI: um dos dois codificadores da placa no Chrome manda assim
// (qual deles o Chrome usa variou de uma execução para outra), e sem o "max_num_reorder_frames" o
// decodificador guarda quadros para o caso de virem fora de ordem (nunca vêm: tempo real, sem quadro B).
// Aqui o SPS da descrição (avcC) ganha uma VUI só com essa restrição (reordenar 0): 0,3 ms, a mesma
// imagem pixel a pixel. Devolve a descrição nova, ou null se o SPS for de um jeito que não sei
// reescrever (matriz de escala) ou não precisar (já tem a restrição): aí, se ainda segurar, quem
// resolve é o decodificador do processador.
// Quem é quem (teste de 2026-11-18, Chrome 157, RTX 3060 Ti): o codificador D3D12 do Chrome manda o SPS
// sem VUI — a placa segurou 5 quadros, 83,7 ms; reescrito, 0,2 ms. O do Media Foundation manda a VUI
// com reordenar 0. No relatório de 2026-11-18 o decodificador AMD do lorrel segurou 85–88 ms toda vez
// que a imagem era codificada pelo Chrome daqui (720p): agora o SPS sai reescrito daqui
// (TurboEnvio.enviarQuadro) e é reescrito de novo lá ao configurar (quem compartilha numa versão antiga).
// Um SPS com VUI mas sem a restrição também ganha a restrição, no fim da VUI que ele tem.
class LerBits {
  constructor(b) { this.b = b; this.p = 0; }
  u(n) {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byte = this.b[this.p >> 3];
      if (byte === undefined) throw new Error('sps curto');
      v = v * 2 + ((byte >> (7 - (this.p & 7))) & 1);
      this.p++;
    }
    return v;
  }
  ue() {
    let z = 0;
    while (this.u(1) === 0) if (++z > 31) throw new Error('sps: ue');
    return z ? 2 ** z - 1 + this.u(z) : 0;
  }
  se() { const k = this.ue(); return k % 2 ? (k + 1) / 2 : -k / 2; }
}
const PERFIS_CROMA = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135];
function semEmulacao(nal) {
  const r = [];
  for (let i = 0; i < nal.length; i++) {
    if (i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0 && r.length >= 2 && r[r.length - 1] === 0 && r[r.length - 2] === 0) continue;
    r.push(nal[i]);
  }
  return Uint8Array.from(r);
}
function comEmulacao(rbsp) {
  const r = [];
  let zeros = 0;
  for (const b of rbsp) {
    if (zeros >= 2 && b <= 3) { r.push(3); zeros = 0; }
    r.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(r);
}
function spsSemReordenar(nal) {
  const rbsp = semEmulacao(nal);
  const L = new LerBits(rbsp);
  L.u(8); // cabeçalho da NAL
  const perfil = L.u(8);
  L.u(16); // restrições e nível
  L.ue(); // id
  if (PERFIS_CROMA.includes(perfil)) {
    if (L.ue() === 3) L.u(1);
    L.ue();
    L.ue();
    L.u(1);
    if (L.u(1)) return null; // matriz de escala
  }
  L.ue(); // log2_max_frame_num
  const poc = L.ue();
  if (poc === 0) L.ue();
  else if (poc === 1) {
    L.u(1);
    L.se();
    L.se();
    const n = L.ue();
    for (let i = 0; i < n; i++) L.se();
  }
  const refs = L.ue();
  L.u(1);
  L.ue();
  L.ue();
  if (!L.u(1)) L.u(1);
  L.u(1);
  if (L.u(1)) { L.ue(); L.ue(); L.ue(); L.ue(); }
  let ate = L.p; // aqui vem vui_parameters_present_flag
  const temVui = L.u(1);
  if (temVui) {
    // a VUI que já existe vai inteira até a bitstream_restriction_flag
    if (L.u(1) && L.u(8) === 255) { L.u(16); L.u(16); } // aspecto (255: largura e altura do pixel)
    if (L.u(1)) L.u(1); // overscan
    if (L.u(1)) { L.u(4); if (L.u(1)) L.u(24); } // sinal de vídeo (formato, faixa; cores)
    if (L.u(1)) { L.ue(); L.ue(); } // posição do croma
    if (L.u(1)) { L.u(32); L.u(32); L.u(1); } // tempo
    const hrd = () => {
      const n = L.ue() + 1;
      L.u(8);
      for (let i = 0; i < n; i++) { L.ue(); L.ue(); L.u(1); }
      L.u(20);
    };
    const nal = L.u(1);
    if (nal) hrd();
    const vcl = L.u(1);
    if (vcl) hrd();
    if (nal || vcl) L.u(1); // low_delay_hrd_flag
    L.u(1); // pic_struct
    ate = L.p; // aqui vem bitstream_restriction_flag
    if (L.u(1)) return null; // já tem a restrição: vale o que o codificador disse
  }
  const bits = [];
  for (let i = 0; i < ate; i++) bits.push((rbsp[i >> 3] >> (7 - (i & 7))) & 1);
  const u = (n, v) => { for (let i = n - 1; i >= 0; i--) bits.push(Math.floor(v / 2 ** i) % 2); };
  const ue = (v) => { const x = v + 1; const n = Math.floor(Math.log2(x)) + 1; u(n - 1, 0); u(n, x); };
  if (!temVui) {
    u(1, 1); // vui_parameters_present_flag
    u(5, 0); // aspecto, overscan, sinal de vídeo, croma, tempo: nada
    u(3, 0); // hrd nal, hrd vcl, pic_struct
  }
  u(1, 1); // bitstream_restriction_flag
  u(1, 1); // vetores de movimento passando da borda
  ue(2); // max_bytes_per_pic_denom (o padrão)
  ue(1); // max_bits_per_mb_denom (o padrão)
  ue(16); // log2 do vetor máximo, horizontal e vertical (o padrão)
  ue(16);
  ue(0); // max_num_reorder_frames: nenhum
  ue(Math.max(1, refs)); // max_dec_frame_buffering: só os de referência
  bits.push(1); // rbsp_trailing_bits
  while (bits.length % 8) bits.push(0);
  const novo = new Uint8Array(bits.length / 8);
  for (let i = 0; i < bits.length; i++) if (bits[i]) novo[i >> 3] |= 0x80 >> (i & 7);
  return comEmulacao(novo);
}
export function descricaoSemReordenar(desc) {
  try {
    const d = desc instanceof Uint8Array ? desc : new Uint8Array(desc);
    if (d[0] !== 1) return null;
    const nSps = d[5] & 0x1f;
    if (!nSps) return null;
    const partes = [d.subarray(0, 6)];
    let o = 6;
    for (let i = 0; i < nSps; i++) {
      const len = (d[o] << 8) | d[o + 1];
      const nal = d.subarray(o + 2, o + 2 + len);
      if (nal.length !== len) return null;
      const novo = spsSemReordenar(nal);
      if (!novo) return null;
      partes.push(Uint8Array.of(novo.length >> 8, novo.length & 0xff), novo);
      o += 2 + len;
    }
    partes.push(d.subarray(o)); // PPS e o resto, como vieram
    const r = new Uint8Array(partes.reduce((s, p) => s + p.length, 0));
    let k = 0;
    for (const p of partes) { r.set(p, k); k += p.length; }
    return r;
  } catch {
    return null;
  }
}

// ================================================================== a cor
// A tela inteira chega do Chrome em BT.601 (a janela, em BT.709), e o codificador da placa não escreve isso
// no H.264/H.265: quem joga decodificava tudo como BT.709 e as cores fortes mudavam (verde puro 255 → 216).
// A cor vai na configuração, e o decodificador a recebe. Só a da fonte etiquetada: a câmera virtual do OBS
// chega sem etiqueta, com a imagem em BT.709 (o padrão dele), mas o codificador do Chrome a anuncia como
// BT.601 — sem cor nenhuma, o decodificador usa BT.709, que é a certa. Medido em 2026-11-23 (RTX 3060 Ti).
const CORES_VALIDAS = {
  primaries: ['bt709', 'bt470bg', 'smpte170m'],
  transfer: ['bt709', 'smpte170m', 'iec61966-2-1'],
  matrix: ['rgb', 'bt709', 'bt470bg', 'smpte170m'],
};
// só o que todo VideoDecoder entende, até o do Chrome 94 das TVs (um valor desconhecido faria o configure falhar); sem matriz: null
export function corValida(c) {
  if (!c || !CORES_VALIDAS.matrix.includes(c.matrix)) return null;
  const r = { matrix: c.matrix, fullRange: !!c.fullRange };
  for (const k of ['primaries', 'transfer']) if (CORES_VALIDAS[k].includes(c[k])) r[k] = c[k];
  return r;
}
const mesmaCor = (a, b) => ['matrix', 'primaries', 'transfer', 'fullRange'].every((k) => (a?.[k] ?? null) === (b?.[k] ?? null));

// ================================================================== realce de nitidez
// Realce (2026-11-19): a imagem que chega foi comprimida (às vezes duas vezes: o PS5 e o PC de quem
// compartilha) e perde os contornos. Na placa de quem joga, cada quadro passa por um filtro de nitidez
// adaptativo (no jeito do CAS da AMD): cada ponto é puxado para longe da média dos 4 vizinhos, com o
// resultado preso entre o menor e o maior vizinho — os contornos ganham, sem halo nem ruído nas áreas
// lisas. Custa uma passada na placa por quadro (nada na rede, nada no atraso). Sem WebGL, ou se a placa
// não aceitar o quadro como textura, a tela volta ao desenho comum (2D).
const REALCE_VS = `attribute vec2 p; varying vec2 uv;
void main() { uv = vec2((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;
//
// Tratamento de imagem (2026-11-24): na mesma passada, o que o chiaki faz com o vídeo antes de mostrar
// (libplacebo: contra faixas + grão). O codificador troca os degradês (céu, sombra) por degraus e alisa a
// textura fraca; aqui cada ponto vira a média de 4 pontos sorteados em volta SÓ quando todos já são quase
// iguais (TRATAMENTO.faixas: o degrau de 8 bits; a textura de verdade passa disso e fica), e um grão fino, novo
// a cada quadro, desfaz o degrau que sobrou e tira o ar de "lavado" das áreas lisas. O grão some onde já há
// detalhe e no preto. Não recupera o que a compressão apagou.
const REALCE_FS = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 uv; uniform sampler2D img; uniform vec2 px; uniform float forca;
uniform float faixas; uniform float raio; uniform float grao; uniform float semente;
float sorte(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
void main() {
  vec3 c = texture2D(img, uv).rgb;
  if (forca <= 0.0 && faixas <= 0.0 && grao <= 0.0) { gl_FragColor = vec4(c, 1.0); return; }
  vec3 n = texture2D(img, uv - vec2(0.0, px.y)).rgb;
  vec3 s = texture2D(img, uv + vec2(0.0, px.y)).rgb;
  vec3 e = texture2D(img, uv + vec2(px.x, 0.0)).rgb;
  vec3 w = texture2D(img, uv - vec2(px.x, 0.0)).rgb;
  vec3 mn = min(c, min(min(n, s), min(e, w)));
  vec3 mx = max(c, max(max(n, s), max(e, w)));
  vec3 r = c;
  if (forca > 0.0) {
    // menos realce onde o contraste já é alto (CAS): evita halo nos contornos fortes
    vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 1e-4), 0.0, 1.0));
    r = clamp(c + forca * 2.5 * amp * (c - (n + s + e + w) * 0.25), mn, mx);
  }
  vec2 q = gl_FragCoord.xy + semente;
  if (faixas > 0.0) {
    float ang = sorte(q) * 6.2831853;
    vec2 d = vec2(cos(ang), sin(ang)) * (1.0 + raio * sorte(q.yx + 17.0));
    vec2 a = d * px;
    vec2 b = vec2(-d.y, d.x) * px;
    vec3 p1 = texture2D(img, uv + a).rgb;
    vec3 p2 = texture2D(img, uv - a).rgb;
    vec3 p3 = texture2D(img, uv + b).rgb;
    vec3 p4 = texture2D(img, uv - b).rgb;
    // cada um dos 4 (e os vizinhos) tem de ser quase igual: numa borda, só a média pode coincidir por acaso
    vec3 pior = max(max(abs(c - p1), abs(c - p2)), max(abs(c - p3), abs(c - p4)));
    pior = max(pior, mx - mn);
    float dif = max(pior.r, max(pior.g, pior.b));
    r = mix((p1 + p2 + p3 + p4 + c) * 0.2, r, smoothstep(faixas * 0.7, faixas, dif));
  }
  if (grao > 0.0) {
    vec3 v = mx - mn;
    float liso = 1.0 - smoothstep(0.02, 0.10, max(v.r, max(v.g, v.b)));
    float luz = dot(r, vec3(0.2126, 0.7152, 0.0722));
    float t = sorte(q + 71.0) + sorte(q.yx + 113.0) - 1.0; // triangular, média 0
    r += t * grao * liso * smoothstep(0.004, 0.04, luz) * (1.0 - smoothstep(0.85, 1.0, luz));
  }
  gl_FragColor = vec4(r, 1.0);
}`;
export const REALCE_FORCA = 0.8;
// faixas: até quanto os pontos em volta podem diferir para virarem a média (0 a 1 por canal);
// raio: até onde os pontos são sorteados (px da imagem); grao: o pico do grão (0 a 1)
export const TRATAMENTO = { faixas: 3.2 / 255, raio: 15, grao: 1.6 / 255 };
// A placa que leva mais que isto por quadro (mediana de GPU_AMOSTRAS medidas, uma a cada GPU_CADA quadros)
// fica sem o tratamento até recarregar a página: em 60 qps são 16,7 ms para tudo.
const GPU_LENTA_MS = 4;
// Imagem tratada no PC do jogo (2026-11-25): o PS5 que iria repassado como veio passa antes pela placa daqui — um
// realce leve e o contra faixas, sem o grão (grão antes de comprimir só gasta banda) — e é comprimido de novo aqui
// (NVENC, H.264 High ou H.265). O Carlin achou o Lossless (que faz isso pelo OBS) "bem melhor" que o direto.
// A dublagem do Voz Universal usa a mesma placa (CUDA) e tem a vez: o tratamento cede sozinho (desligarTratar).
const TRATAR_LA = { forca: 0.45, faixas: 3.2 / 255, raio: 15, grao: 0 };
const TRATAR_GPU_MS = 4; // o filtro levando mais que isto por quadro na placa
const TRATAR_COD_MS = 22; // a compressão daqui atrasando (a placa ocupada com outra coisa), duas vezes seguidas
const TRATAR_GRACA_MS = 5000; // o começo (o primeiro quadro-chave, a placa acordando) não conta
const TRATAR_GPU_PCT = 85; // a placa inteira acima disto em duas leituras seguidas (ajudante, a cada ~2 s)
const TRATAR_ESPERA_MS = 5 * 60_000; // desligado por isso, não volta antes
const GPU_AMOSTRAS = 8;
const GPU_CADA = 20;
export class Realce {
  // devolve null se não houver WebGL
  static criar(tela) {
    const opcoes = { alpha: false, antialias: false, depth: false, desynchronized: true, preserveDrawingBuffer: false };
    const gl = tela.getContext('webgl2', opcoes) || tela.getContext('webgl', opcoes); // o 2 tem o relógio da placa
    if (!gl) return null;
    try { return new Realce(gl); } catch (err) { console.warn('[turbo] realce', err); return null; }
  }

  constructor(gl) {
    this.gl = gl;
    const sh = (tipo, src) => {
      const x = gl.createShader(tipo);
      gl.shaderSource(x, src);
      gl.compileShader(x);
      if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x) || 'shader');
      return x;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, REALCE_VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, REALCE_FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || 'programa');
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const p = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(p);
    gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.uPx = gl.getUniformLocation(prog, 'px');
    this.uForca = gl.getUniformLocation(prog, 'forca');
    this.uFaixas = gl.getUniformLocation(prog, 'faixas');
    this.uRaio = gl.getUniformLocation(prog, 'raio');
    this.uGrao = gl.getUniformLocation(prog, 'grao');
    this.uSemente = gl.getUniformLocation(prog, 'semente');
    this.relogio = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.quadros = 0;
    this.gpuMs = []; // os últimos tempos da placa com o tratamento (ms)
    this.consulta = null;
  }

  // quanto a placa leva com o tratamento (mediana, ms), ou null se ainda não deu para medir
  get custoMs() { return this.gpuMs.length >= GPU_AMOSTRAS ? mediana(this.gpuMs) : null; }

  // o tempo da placa chega uns quadros depois; interrompida (outro programa, troca de clock), não vale
  lerRelogio() {
    const gl = this.gl;
    if (!this.consulta || !gl.getQueryParameter(this.consulta, gl.QUERY_RESULT_AVAILABLE)) return;
    if (!gl.getParameter(this.relogio.GPU_DISJOINT_EXT)) {
      this.gpuMs.push(gl.getQueryParameter(this.consulta, gl.QUERY_RESULT) / 1e6);
      if (this.gpuMs.length > GPU_AMOSTRAS) this.gpuMs.shift();
    }
    gl.deleteQuery(this.consulta);
    this.consulta = null;
  }

  // desenha o quadro (VideoFrame) com o realce e o tratamento (TRATAMENTO ou null); lança se a placa não
  // aceitar o quadro como textura
  desenhar(frame, w, h, forca, trat = null) {
    const gl = this.gl;
    if (gl.isContextLost()) throw new Error('contexto perdido');
    gl.viewport(0, 0, w, h);
    // Subir o VideoFrame direto como textura corta pela área visível em quase todo PC, mas em alguns
    // (certas placas/drivers) o quadro do H.265 — maior que a imagem, por causa da "janela" de corte do
    // HEVC — vinha inteiro, e a imagem saía com zoom. Quando o quadro é maior que a área visível, passa
    // primeiro por um canvas 2D do tamanho da imagem (drawImage corta certo, como o desenho comum) e
    // sobe esse canvas. Sem corte (H.264 comum), sobe o quadro direto, sem custo a mais.
    // (drawImage/texImage2D já trabalham no espaço da imagem visível, então o canvas 2D de w×h recebe a
    // imagem certa; o que ele resolve é o tamanho da textura, que em alguns PCs vinha o do quadro cheio.)
    const vr = frame.visibleRect;
    let fonte = frame;
    if (vr && (vr.width !== frame.codedWidth || vr.height !== frame.codedHeight)) {
      const tmp = this.tmp || (this.tmp = document.createElement('canvas'));
      if (tmp.width !== w || tmp.height !== h) { tmp.width = w; tmp.height = h; }
      const g2 = this.g2 || (this.g2 = tmp.getContext('2d', { alpha: false, desynchronized: true }));
      g2.drawImage(frame, 0, 0, w, h);
      fonte = tmp;
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fonte);
    const erro = gl.getError();
    if (erro) throw new Error(`webgl ${erro}`);
    gl.uniform2f(this.uPx, 1 / w, 1 / h);
    gl.uniform1f(this.uForca, forca);
    gl.uniform1f(this.uFaixas, trat?.faixas ?? 0);
    gl.uniform1f(this.uRaio, trat?.raio ?? 0);
    gl.uniform1f(this.uGrao, trat?.grao ?? 0);
    gl.uniform1f(this.uSemente, (this.quadros++ % 64) * 5.37);
    let medir = false;
    if (this.relogio) {
      this.lerRelogio();
      medir = !!trat && !this.consulta && this.quadros % GPU_CADA === 0;
    }
    if (medir) gl.beginQuery(this.relogio.TIME_ELAPSED_EXT, this.consulta = gl.createQuery());
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (medir) gl.endQuery(this.relogio.TIME_ELAPSED_EXT);
  }
}

// ================================================================== quem compartilha
export class TurboEnvio {
  // tela(key) -> { stream, controle } da minha tela (ou null); onMudou(id, key, ligado)
  // rede(id) -> Promise<{ saidaKbps, lan, local, remoto } | null>: o caminho até quem joga, pelo WebRTC
  //   (rtc.caminhoPara) — a banda inicial e o repasse do PS5 saem dele
  // onEvento(id, texto, dados): o que o turbo decidiu, para o relatório
  // gpu() -> { usoPct, em } da placa deste PC (o ajudante manda com a carga do PC), para o tratamento ceder
  constructor({ tela, onMudou, rede = null, onEvento = null, gpu = null }) {
    this.gpu = gpu;
    this.tela = tela;
    this.onMudou = onMudou;
    this.rede = rede;
    this.onEvento = onEvento;
    this.sessoes = new Map(); // id de quem joga -> sessão
    this.canaisSom = new Map(); // id de quem joga -> canal "turbo-som"
    this.vezDe = new Map(); // id de quem joga -> o pedido mais novo (ligarSessao espera a rede: o de antes desiste)
    this.memoria = new Map(); // id de quem joga -> { bps, em, semRepasseEm } (ver MEMORIA_MS)
  }

  // o que ficou lembrado dessa pessoa, se ainda vale
  lembrado(id) {
    const m = this.memoria.get(id);
    if (!m) return null;
    const agora = Date.now();
    return {
      bps: m.bps && agora - m.em < MEMORIA_MS ? m.bps : null,
      caminho: m.caminho ?? null,
      semRepasse: !!m.semRepasseEm && agora - m.semRepasseEm < this.esperaRepasse(m),
      caiu: !!m.semRepasseEm, // o repasse já foi tentado e não coube (mesmo que já dê para tentar de novo)
      acima: !!m.acimaEm && agora - m.acimaEm < Math.min(240_000, ACIMA_ESPERA_MS * 2 ** Math.max(0, (m.acimaVezes || 1) - 1)), // ver repasseAcima
    };
  }

  // quanto esperar para tentar o repasse de novo: dobra a cada vez que ele não coube, até MEMORIA_MS
  esperaRepasse(m) {
    const ms = Math.min(MEMORIA_MS, REPASSE_VOLTA_MS * 2 ** Math.max(0, (m?.quedasRepasse || 1) - 1));
    return m?.parou ? Math.max(PARADA_ESPERA_MS, ms) : ms;
  }

  // o que o caminho até essa pessoa leva (kbps), ou null: o do teste dela e o que o jogo aprendeu num corte
  tetoDe(id, pedido) {
    let teste = Number(pedido?.teto) >= 500 ? Math.min(100_000, Number(pedido.teto)) : null;
    // o teto do teste que já subiu nesta pessoa (decidirTeto) vale ao ligar de novo
    const sub = this.memoria.get(id)?.tetoSubiu;
    if (teste && sub && Date.now() - sub.em < MEMORIA_MS) teste = Math.max(teste, sub.kbps);
    const c = this.memoria.get(id)?.corte;
    const corte = c && Date.now() - c.em < MEMORIA_MS ? c.kbps : null;
    return teste && corte ? Math.min(teste, corte) : teste ?? corte;
  }

  // o caminho cortou com a rede levando rx (kbps): lembra o teto. Com pouca banda não foi por passar dela.
  lembrarCorte(id, rx) {
    if (!(rx >= CORTE_MIN_KBPS)) return null;
    const kbps = Math.round(rx * CORTE_FRACAO);
    const ant = this.memoria.get(id)?.corte;
    const novo = ant && Date.now() - ant.em < MEMORIA_MS ? Math.min(ant.kbps, kbps) : kbps;
    this.memoria.set(id, { ...(this.memoria.get(id) || {}), corte: { kbps: novo, em: Date.now() } });
    return novo;
  }

  // o PS5 repassado cabe no teto? Se o teto leva a banda da sessão, sempre; senão, pelo que ele manda de verdade
  // (folga: para voltar a repassar, com sobra; para começar, até o teto — repasseAcima vigia)
  cabeNoTeto(teto, fonte, folga = 1) {
    if (!teto || !(Number(fonte?.kbps) > teto)) return true;
    const t = fonte.taxa?.(10);
    return !t || t.pico <= teto * folga;
  }

  // A imagem do PS5 está sendo codificada aqui: dá para voltar a repassar como veio (a original, sem a
  // segunda compressão)? Só por caminho direto, com a rede calma, e respeitando a espera de quem já caiu.
  async voltarAoRepasse(s, fila, pulou) {
    if (!s.recodificado || s.tratar || s.trocando || s.parar || s.pedido?.recodificar === true && !s.recodPorFalha) return;
    s.calmos = fila < FILA_ALTA && !pulou ? (s.calmos || 0) + 1 : 0;
    const agora = performance.now();
    if (s.calmos < (s.recodPorFalha ? REPASSE_CALMA : 4) || agora - (s.vendoRepasseEm || 0) < 3000) return;
    s.vendoRepasseEm = agora;
    const lem = this.lembrado(s.id);
    if (lem?.semRepasse || lem?.acima) return;
    const t = this.tela(s.key);
    const fonte = t?.ps5;
    const teto = this.tetoDe(s.id, s.pedido);
    if (!this.cabeNoTeto(teto, fonte, ACIMA_VOLTA)) return;
    if (!fonte || fonte.banda || (fonte.hevc && !s.pedido?.hevc) || s.altTeto < (fonte.cfg?.h || 1080)) return;
    // já caiu uma vez: a rede tem que estar levando agora perto do que o PS5 manda
    const rx = s.ajuste.rxs?.length ? Math.max(...s.ajuste.rxs) : 0;
    if (!teto && lem?.caiu && rx < (s.kbpsFonte || 0) * 0.4) return; // com o teto conhecido, cabeNoTeto já disse
    const rede = this.rede ? await this.rede(s.id).catch(() => null) : null;
    if (s.parar || s.trocando || this.sessoes.get(s.id) !== s || !rede) return;
    // longe o repasse nem começa (ligarSessao): sem isto recomeçava a cada 2 s (iPhone a 260 ms, 2026-11-25 18:29)
    if (rede.rttMs > REPASSE_RTT_MAX) return;
    const direto = !rede.relay && !/^relay/.test(rede.local || '') && !/^relay/.test(rede.remoto || '');
    if (!direto && !rede.lan && !(Number(s.pedido?.teto) > 0)) return; // pelo TURN, só com ele medido no teste
    s.trocando = true;
    this.onEvento?.(s.id, 'turbo: caminho direto e rede calma — tentando o PS5 repassado de novo', { filaMs: Math.round(fila), rxKbps: rx || null, ps5Kbps: s.kbpsFonte });
    const { recodificar, bandaInicialKbps, porFalha, socorro, tetoKbps, ...pedido } = s.pedido || {};
    this.ligar(s.id, s.canal, { ...pedido, ligar: s.key });
  }

  // quem joga abriu o canal do som comigo (só pacotes de som, daqui para lá)
  receberSom(id, canal) {
    canal.binaryType = 'arraybuffer';
    this.canaisSom.set(id, canal);
    canal.onclose = () => { if (this.canaisSom.get(id) === canal) this.canaisSom.delete(id); };
  }

  // quem joga abriu o canal "turbo" comigo
  receber(id, canal) {
    canal.binaryType = 'arraybuffer';
    canal.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.ligar) this.ligar(id, canal, m);
      else if (m.chave) { const s = this.sessoes.get(id); if (s) this.pedidoDeChave(s, m.desde); }
      // t: a hora daqui, para quem joga acertar a diferença entre os relógios
      else if (m.ping != null) { try { canal.send(JSON.stringify({ pong: m.ping, t: performance.now() })); } catch { /* fechou */ } }
      // a fila medida do lado de lá (versão 2): é ela que manda na banda
      else if (m.fila && typeof m.fila === 'object') { const s = this.sessoes.get(id); if (s) this.ajustarBanda(s, m.fila); }
      else if (m.desligar) this.desligar(id);
    };
    canal.onclose = () => this.desligar(id, canal);
  }

  // o pedido fica na sessão (ligarSessao/ligarPs5): trocarFonte liga de novo com ele quando a imagem da
  // tela muda, e vigiarRepasse com ele marcado para codificar aqui
  ligar(id, canal, pedido) {
    return this.ligarSessao(id, canal, pedido);
  }

  // A imagem da tela mudou de fonte (PS5 direto ↔ Lossless pelo OBS, ver main.js): cada sessão dessa
  // tela recomeça com o mesmo pedido. Quem joga só recebe a configuração nova e um quadro-chave.
  trocarFonte(key) {
    for (const [id, s] of [...this.sessoes]) {
      if (s.key === key && s.pedido) this.ligar(id, s.canal, s.pedido);
    }
  }

  // recodificar: o PS5 vai codificado aqui mesmo se couber repassado (vigiarRepasse: o repasse não coube);
  // bandaInicialKbps: a banda em que o codificador começa (a que a rede levava no repasse)
  async ligarSessao(id, canal, pedido) {
    const { ligar: key, codecs, altura, versao, som, recodificar = false, bandaInicialKbps = null, hevc = false } = pedido;
    this.desligar(id);
    const vez = (this.vez = (this.vez || 0) + 1);
    this.vezDe.set(id, vez);
    // a tela vista por esta pessoa (o id: quem desmarcou a dublagem recebe a tela sem a mistura, main.js)
    const t = typeof key === 'string' ? this.tela(key, id) : null;
    const responder = (m) => { try { canal.send(JSON.stringify(m)); } catch { /* canal fechou */ } };
    if (!t?.controle) return responder({ erro: 'sem-controle' });
    // O caminho até quem joga (a banda que o WebRTC estimou, a mesma casa ou não): dele saem a banda
    // inicial e o repasse do PS5. Espera pouco: sem resposta, segue sem ele (o ajuste pela fila resolve).
    const rede = this.rede ? await Promise.race([
      Promise.resolve().then(() => this.rede(id)).catch(() => null),
      new Promise((ok) => setTimeout(() => ok(null), ESPERA_REDE_MS)),
    ]) : null;
    if (this.vezDe.get(id) !== vez || canal.readyState === 'closed') return; // outro pedido entrou enquanto esperava
    const fonte = t.ps5;
    const altFonte = fonte?.cfg?.h || 1080;
    const pedida = Number(altura) > 0 ? Math.min(1080, Number(altura)) : 1080;
    // PC direto (a placa daqui): repassa sempre. A banda da ponte acompanha a fila (ajustarBanda) e o
    // tamanho pedido vira o da ponte (pedirAltura): o 720p não é mais decodificado e codificado de novo
    // aqui (no relatório de 2026-11-18 o codificador do Chrome levava ~20 ms, até 58, com o jogo na placa)
    if (fonte?.banda && (!recodificar || pedido.porFalha)) { // PC direto: no socorro, a placa baixa a banda
      fonte.pedirAltura?.(id, pedida);
      return this.ligarPs5(id, canal, key, fonte, { versao, som, somMix: t.somMix, rede, pedido });
    }
    // PS5 direto (ps5-nativo.js): os quadros já vêm codificados pelo PS5, na banda da sessão dele (15 Mbps
    // em 1080p), que aqui não muda. Repassa quando o tamanho é o pedido e a rede até quem joga leva essa
    // banda (a mesma casa, ou a estimativa do WebRTC com FOLGA_REPASSE; sem estimativa, tenta e
    // vigiarRepasse desiste se a fila encher). Senão a imagem do PS5, que já sai decodificada aqui para o
    // vídeo normal, é codificada de novo no tamanho pedido, como uma tela comum — com a banda acompanhando
    // a rede de quem joga (ajustarBanda). Relatórios do lorrel: 2026-11-17, 720p pedido e 1080p recebido;
    // 2026-11-18, o 1080p repassado (15 Mbps) em 5–16 qps por minutos, com a rede levando ~6.
    // quem joga pediu o socorro (TurboRecebe.socorrer): o repasse parou lá, vale como uma queda daqui
    if (fonte && !fonte.banda && recodificar && pedido.porFalha && pedido.socorro) this.lembrarQueda(id, true, false, Number(pedido.bandaInicialKbps) > 0 ? { kbps: Number(pedido.bandaInicialKbps), tetoKbps: Number(pedido.tetoKbps) || Number(pedido.bandaInicialKbps) } : null);
    // quem joga pediu a imagem tratada aqui (o teste viu banda sobrando): o PS5 passa pela placa e é comprimido de novo
    const tratar = pedido.tratar === true && !!fonte && !fonte.banda && !this.semTratar(id);
    if (tratar) this.onEvento?.(id, 'turbo: imagem do PS5 tratada nesta placa e comprimida de novo', { ps5Kbps: Number(fonte.kbps) || null, tetoKbps: this.tetoDe(id, pedido) ?? null });
    if (fonte && !recodificar && !tratar && pedida >= altFonte) {
      const kbpsPs5 = Number(fonte.kbps) || null;
      // o PS5 em H.265 só vai repassado a quem decodifica H.265 (o pedido diz: hevc)
      const semHevc = fonte.hevc && !hevc;
      const longe = rede?.rttMs > REPASSE_RTT_MAX;
      const caiuHaPouco = this.lembrado(id)?.semRepasse;
      const teto = this.tetoDe(id, pedido);
      const passa = !!this.lembrado(id)?.acima || !this.cabeNoTeto(teto, fonte);
      const semRepasse = caiuHaPouco || semHevc || longe || passa;
      const direto = !!rede && !rede.relay && !/^relay/.test(rede.local || '') && !/^relay/.test(rede.remoto || '');
      const cabe = !semRepasse && (!kbpsPs5 || !rede || rede.lan || direto || Number(pedido.teto) > 0 || rede.saidaKbps == null || rede.saidaKbps >= kbpsPs5 * FOLGA_REPASSE);
      if (cabe) return this.ligarPs5(id, canal, key, fonte, { versao, som, somMix: t.somMix, rede, pedido });
      this.onEvento?.(id, semHevc ? 'turbo: o PS5 está em H.265 e quem joga pediu H.264 — codificando aqui'
        : longe ? 'turbo: quem joga está longe (ida e volta alta) — o PS5 é codificado aqui'
          : caiuHaPouco ? 'turbo: o PS5 repassado não coube há pouco — codificando aqui direto'
            : passa ? 'turbo: o PS5 está mandando mais do que a conexão leva — codificando aqui' : 'turbo: a rede de quem joga não leva o PS5 repassado — codificando aqui', { ps5Kbps: kbpsPs5, taxa: fonte.taxa?.(10) ?? null, tetoKbps: teto ?? null, estimativaKbps: rede?.saidaKbps ?? null, rttMs: rede?.rttMs ?? null, caminho: rede?.local ?? null, familia: rede?.familia ?? null });
    }
    // PS5 direto com a ponte 1.2: a placa daqui decodifica (NVDEC) e codifica de novo (NVENC), no lugar do
    // Chrome — o codificador dele levava 11,5 ms por quadro na mediana, 25 em 1 de 10 e 38 nos piores
    // (relatórios de 26/11 a 04/12, 77% do tempo do PS5 no turbo), e entregava ~65% da banda pedida; na
    // ponte, ~5 ms da chegada à saída e a banda pedida (teste de 04/12, H.265 1080p → H.264 720p). Sem ela
    // (ponte antiga, placa sem NVDEC, a imagem tratada, um perfil pedido de propósito), o Chrome.
    const recod = fonte && !fonte.banda && !tratar && (!recodificar || pedido.porFalha) && fonte.recod?.disponivel ? fonte.recod : null;
    if (recod) return this.ligarRecod(id, canal, key, fonte, recod, { versao, som, somMix: t.somMix, rede, pedido, pedida });
    if (!temTurboEnvio()) return responder({ erro: 'navegador' });
    const original = t.stream?.getVideoTracks()[0];
    if (!original || original.readyState !== 'live') return responder({ erro: 'sem-tela' });
    // a tela saiu do ar (a cópia da trilha não acaba sozinha com ela)
    original.addEventListener('ended', () => this.desligar(id), { once: true });
    const s = { id, key, canal, chave: true, quadro: 0, enc: null, cfg: null, config: null, banda: 0, trilha: original.clone(), parar: false, pulados: 0, enviados: 0,
      cfgEnviada: null, ajuste: { altas: 0, baixas: 0, mudou: 0, ultima: null, tx: 0, trancos: 0, pulFila: 0, arranque: true }, // ajustarBanda
      chaveId: 0, chaveEm: 0, // o último quadro-chave mandado (pedidoDeChave)
      tempos: new Map(), conta: { enviados: 0, bytes: 0, pulados: 0, fila: 0, cod: [], chaves: 0, chaveMax: 0, ignorados: 0, ultimo: performance.now() },
      // a fila de envio a cada 100 ms (a maior vista em cada um, em KB) e os pulados em cada um: mostra
      // se os pulos são picos curtos do Wi-Fi ou falta de banda o tempo todo; rajada: pulados em seguida
      serie: { fila: [], pulados: [] }, rajada: 0, maiorRajada: 0 };
    this.sessoes.set(id, s);
    s.pedido = pedido;
    s.rede = rede;
    s.inicioEm = performance.now();
    s.recodificado = !!fonte && !fonte.banda; // a imagem do PS5 codificada aqui (e não repassada)
    s.tratar = s.recodificado && pedido.tratar === true && !this.semTratar(id);
    if (s.tratar && s.bandaInicialKbps == null) s.ajuste.arranque = true; // sem teto medido: sobe rápido até o que o caminho leva
    s.recodPorFalha = s.recodificado && (!!pedido.porFalha || !!this.lembrado(id)?.caiu); // o repasse foi tentado e não coube
    if (s.recodPorFalha) s.ajuste.arranque = false; // a rede já mostrou o que leva: sobe no passo de sempre
    // depois de o canal parar, a banda não volta logo para onde ele parou (a conta é em bps)
    const freio = this.memoria.get(id)?.freio;
    s.freio = s.recodificado && freio && Date.now() < freio.ate ? freio : null;
    if (s.freio) {
      s.ajuste.arranque = false;
      s.ajuste.teto = { v: s.freio.tetoKbps * 1000, ate: performance.now() + (s.freio.ate - Date.now()) };
    }
    s.kbpsFonte = Number(fonte?.kbps) || null; // a banda da sessão do PS5 (para o relatório)
    s.fonteHevc = !!fonte?.hevc; // o PS5 em H.265 (bandaDaFonte: codificado aqui em H.264 precisa de mais banda)
    s.saida = 1; // a fração do pedido que o codificador entrega (alvoCodificador)
    // o teste da conexão já disse o que o caminho leva: começa perto dele (e não na estimativa baixa do WebRTC)
    const teto = s.tetoKbps = this.tetoDe(id, pedido);
    s.bandaInicialKbps = Number(bandaInicialKbps) > 0 ? Number(bandaInicialKbps) : s.freio ? s.freio.kbps : Number(pedido.teto) > 0 && teto ? Math.round(teto * 0.8) : null;
    // quem joga com a versão 2 lê o cabeçalho com a hora da captura (a antiga leria como imagem)
    s.v2 = Number(versao) >= 2;
    s.altMax = Math.min(1080, Number(altura) || 1080);
    s.altTeto = s.altMax; // o tamanho pedido: decidirAltura desce dele com a rede apertada e volta até ele
    // O caminho já se mostrou estreito (teto do teste de quem joga, ou um corte lembrado): começa no tamanho cujo
    // piso cabe na banda inicial, e não em 1080p no piso de 2,5 Mbps. 2026-11-26, Altair (iPhone, ~1,1 Mbps): 30 s de
    // fila de 0,5–1,2 s até descer sozinho a 720p e 540p. altTeto continua o pedido: com folga, sobe de novo.
    if (teto) s.altMax = ALTURAS.find((x) => x <= s.altMax && bandaMinDe(x) <= teto * 1000 * 0.8) ?? ALTURAS.at(-1);
    s.aceitos = (Array.isArray(codecs) ? codecs : []).filter((c) => CODECS.includes(c) || CODECS_HEVC.includes(c));
    // Quem joga decodifica H.265 (versão nova: hevc no pedido, com ele no fim da lista): ele vem primeiro.
    // A mesma banda dá uns 30–40% mais nitidez — e é a banda que a rede de quem joga leva que limita a
    // imagem recomprimida aqui. Se a placa daqui não codificar, configurar cai no H.264 da lista.
    if (hevc) s.aceitos.sort((a, b) => Number(ehHevc(b)) - Number(ehHevc(a)));
    this.rodar(s).catch((err) => {
      console.warn('[turbo] envio', err);
      responder({ erro: 'codificador' });
      this.desligar(id);
    });
    // quem joga toca o som do turbo (versão nova, com o canal "turbo-som"): o som da tela vai junto
    if (som) this.ligarSom(s, (t.ps5 && t.somMix) || t.stream);
  }

  // ---------------------------------------------------------------- PS5 recodificado na placa
  // A imagem recodificada pela ponte (Ps5Nativo.ligarRecod) vai como a do PC direto (ligarPs5 com a banda
  // da ponte), com o que o codificador daqui fazia para o PS5: começa no tamanho e na banda que o teste da
  // conexão disse que cabem, o tamanho acompanha a rede (tamanhoNaPlaca) e o repasse é tentado de novo
  // com a rede calma (voltarAoRepasse).
  ligarRecod(id, canal, key, fonte, recod, { versao, som, somMix, rede, pedido, pedida }) {
    const teto = this.tetoDe(id, pedido);
    let altura = pedida;
    if (teto) altura = ALTURAS.find((x) => x <= altura && bandaMinDe(x) <= teto * 1000 * 0.8) ?? ALTURAS.at(-1);
    recod.pedirAltura(id, altura);
    this.onEvento?.(id, 'turbo: o PS5 recodificado na placa daqui (ponte)', { altura, pedida, ps5Kbps: Number(fonte.kbps) || null, hevc: !!fonte.hevc, tetoKbps: teto ?? null, porFalha: !!pedido.porFalha });
    this.ligarPs5(id, canal, key, recod, { versao, som, somMix, rede, pedido });
    const s = this.sessoes.get(id);
    if (!s || s.ps5 !== recod) return;
    s.naPlaca = true;
    s.recodificado = true; // voltarAoRepasse e o relatório: a imagem do PS5 não vai como veio
    s.recodPorFalha = !!pedido.porFalha || !!this.lembrado(id)?.caiu;
    s.kbpsFonte = Number(fonte.kbps) || null;
    s.altTeto = pedida; // tamanhoNaPlaca sobe até o pedido
    s.alturaPlaca = altura;
    // o teste da conexão já disse o que o caminho leva: começa perto dele (ligarPs5 começou pela estimativa)
    if (teto && teto * 0.8 < recod.banda.atual) recod.banda.mudar(Math.round(teto * 0.8));
  }

  // O tamanho da imagem recodificada pela rede (decidirAltura, como no codificador daqui): no piso do tamanho
  // com a rede sem levar, desce um degrau; no teto com a fila baixa, sobe até o pedido. A ponte troca na hora.
  tamanhoNaPlaca(s, kbps, fila, tranco, cortou, agora) {
    const r = s.ps5;
    const a = s.ajuste;
    const h = s.alturaPlaca || s.altTeto || 1080;
    const alt = decidirAltura({ h, teto: s.altTeto || 1080, banda: kbps * 1000, min: r.banda.min * 1000, max: r.banda.max * 1000, cortou, fila, tranco, a, agora });
    if (alt == null) return;
    this.onEvento?.(s.id, 'turbo: tamanho pela rede (placa)', { de: h, para: alt, bandaKbps: kbps, filaMs: Math.round(fila) });
    s.alturaPlaca = alt;
    a.trocasDeTamanho = (a.trocasDeTamanho || 0) + 1;
    r.pedirAltura(s.id, alt);
  }

  // ---------------------------------------------------------------- PS5 direto
  // A fonte (Ps5Fonte) entrega o H.264 do PS5 já no formato avc e o som em Opus: nada é codificado
  // aqui. O que muda para quem joga: nada (a mesma configuração, os mesmos pedaços e cabeçalho).
  // Quadro de fora quebra a cadeia de quadros: daí até o próximo quadro-chave nada vai, e o quadro-chave
  // é pedido ao PS5 — que leva ~1 s para mandar. Por isso a fila cheia não tira quadro: eles esperam
  // aqui até ESPERA_PS5_MS (esvaziarPs5); só passando disso a cadeia é quebrada. Nos relatórios de
  // 2026-11-16 (21:19, PS5 → iPhone) 1 quadro pulado pela fila custava ~62 (raj 62–64): 42,7 qps de
  // média contra 56 com o PC codificando. A banda é a da sessão do PS5 (ajustarBanda não tem o que mexer:
  // vigiarRepasse passa a codificar aqui quando ela não cabe na rede de quem joga).
  // somMix: o som do PS5 misturado com o do PC (main.js, "Levar o som do PC"). Com ele, o som não é o
  // Opus do PS5 repassado: a mistura é codificada aqui, como numa tela comum.
  // PC direto (fonte.banda): a mesma coisa, mas a banda da ponte (a placa daqui) acompanha a fila.
  ligarPs5(id, canal, key, fonte, { versao, som, somMix = null, rede = null, pedido = null }) {
    const s = { id, key, canal, chave: true, quadro: 0, enc: null, cfg: null, config: null, banda: 0, trilha: null, parar: false, pulados: 0, enviados: 0,
      cfgEnviada: null, ajuste: { altas: 0, baixas: 0, mudou: 0, ultima: null, tx: 0, trancos: 0, pulFila: 0, arranque: true }, chaveId: 0, chaveEm: 0, ps5: fonte,
      tempos: new Map(), conta: { enviados: 0, bytes: 0, pulados: 0, fila: 0, cod: [], chaves: 0, chaveMax: 0, ignorados: 0, ultimo: performance.now() },
      serie: { fila: [], pulados: [] }, rajada: 0, maiorRajada: 0, espera: [], pulosFila: [] };
    this.sessoes.set(id, s);
    s.pedido = pedido;
    s.rede = rede;
    s.inicioEm = performance.now();
    s.v2 = Number(versao) >= 2;
    s.altMax = 1080;
    // a fila andou: os quadros que esperavam saem sem precisar do próximo quadro do PS5
    const andou = () => this.esvaziarPs5(s);
    canal.bufferedAmountLowThreshold = this.limiteFila(s);
    canal.addEventListener('bufferedamountlow', andou);
    if (som && somMix) this.ligarSom(s, somMix);
    else if (som) s.som = { ps5: true, seq: 0, cfg: null, conta: { enviados: 0, bytes: 0, pulados: 0 } };
    const cancelarFonte = fonte.assinar((m) => {
      if (s.parar) return;
      if (m.cfg) {
        s.cfgPs5 = m.cfg;
        s.cfg = { codec: m.cfg.codec, w: m.cfg.w, h: m.cfg.h, modo: 'ps5' };
        s.banda = 0;
        s.chave = true; // configuração nova: só a partir de um quadro-chave
      } else if (m.quadro) this.quadroPs5(s, m);
      else if (m.som && s.som?.ps5) {
        s.som.cfg = { sampleRate: m.hz, numberOfChannels: m.canais };
        this.mandarSom(s, s.som, m.som, m.ts);
      }
    });
    s.cancelar = () => {
      cancelarFonte();
      canal.removeEventListener('bufferedamountlow', andou);
      s.espera.length = 0;
    };
    this.onMudou?.(id, key, true);
    // PC direto: começa na banda que a rede leva (bandaInicial) e sobe ou desce pela fila (ajustarBanda).
    // Em 20 Mbps de cara o Wi-Fi do celular engasgava os primeiros ~10 s (relatório de 2026-11-17 01:54:
    // 16 qps, fila de 250 ms); nos 60% da máxima (12 Mbps), o PC do lorrel (2026-11-18) nunca saiu da fila.
    if (fonte.banda) {
      const b = fonte.banda;
      let kbps = bandaInicial({ max: b.max, min: b.min ?? PONTE_MIN_KBPS, rede, desconhecida: Math.min(b.max * 0.6, 8000) });
      if (pedido?.porFalha && Number(pedido.bandaInicialKbps) > 0) kbps = Math.max(b.min ?? PONTE_MIN_KBPS, Math.min(kbps, Number(pedido.bandaInicialKbps)));
      b.mudar(kbps);
      this.onEvento?.(id, fonte.ehRecod ? 'turbo: banda inicial da placa (PS5 recodificado)' : 'turbo: banda inicial da placa (PC direto)', { kbps, maxKbps: b.max, estimativaKbps: rede?.saidaKbps ?? null, caminho: rede?.local ?? null, lan: !!rede?.lan });
    }
    fonte.pedirChave();
  }

  // PS5 repassado (a banda é a da sessão do PS5: aqui não tem o que baixar). A fila medida lá acima de
  // FILA_REPASSE em REPASSE_AVISOS avisos seguidos (1,5 s), ou 3 quadros pulados aqui pela fila cheia em 2 s, e a imagem
  // entra no ciclo fila → pula → quadro-chave → fila (5 a 16 qps no 1080p repassado do relatório de
  // 2026-11-18). Daí em diante esta pessoa recebe a imagem codificada aqui, começando em 85% do que
  // chegou lá (rx), e a banda acompanha a rede dela. Os 2 s do começo não contam (o quadro-chave inicial).
  vigiarRepasse(s, fila) {
    if (s.parar || s.trocando || s.ps5?.banda) return;
    const agora = performance.now();
    s.pulosFila = (s.pulosFila || []).filter((t) => agora - t < REPASSE_JANELA_MS);
    // fila alta com a rede levando tudo (entrega em ENTREGA_OK ou mais) é tranco do Wi-Fi, não falta de banda
    const entrega = s.ajuste.entrega;
    const alta = fila > FILA_REPASSE && !(entrega != null && entrega >= ENTREGA_OK);
    s.altasRepasse = alta ? (s.altasRepasse || 0) + 1 : 0;
    // chegando lá bem menos do que o PS5 manda (REPASSE_FALTA), em todos os avisos dos últimos 1,5 s
    const ps5Kbps = s.ps5?.taxa?.(2)?.media;
    const ult = s.ajuste.rxs?.slice(-3) || [];
    const falta = ps5Kbps >= REPASSE_FALTA_MIN_KBPS && ult.length >= 3 && Math.max(...ult) < ps5Kbps * REPASSE_FALTA;
    s.faltasRepasse = fila > FILA_REPASSE && falta ? (s.faltasRepasse || 0) + 1 : 0;
    const pulos2s = s.pulosFila.filter((t) => agora - t < 2000).length;
    if (agora - s.inicioEm < REPASSE_GRACA_MS) {
      if (agora - s.inicioEm < 2000 || pulos2s < REPASSE_GRACA_PULOS) return;
    } else {
      const segundos = new Set(s.pulosFila.map((t) => Math.floor((agora - t) / 1000))).size;
      if (s.altasRepasse < REPASSE_AVISOS && segundos < REPASSE_SEGUNDOS && s.faltasRepasse < REPASSE_FALTA_AVISOS) return;
    }
    s.trocando = true;
    this.lembrarQueda(s.id, false, agora - s.inicioEm > REPASSE_BOM_MS);
    // pela falta: o que chegou nos últimos 1,5 s (os 2 s inteiros ainda pegam o de antes do aperto)
    const rx = s.faltasRepasse >= REPASSE_FALTA_AVISOS ? Math.max(...ult) : s.ajuste.rxs?.length ? Math.max(...s.ajuste.rxs) : null;
    const kbps = rx ? Math.round(rx * 0.85) : null;
    this.onEvento?.(s.id, 'turbo: o PS5 repassado não coube na rede de quem joga — codificando aqui', { filaMs: Math.round(fila), puladosFila2s: pulos2s, rxKbps: rx, bandaInicialKbps: kbps, ps5Kbps: Number(s.ps5?.kbps) || null, ps5AgoraKbps: ps5Kbps ?? null, porque: s.faltasRepasse >= REPASSE_FALTA_AVISOS ? 'chega bem menos do que o PS5 manda' : s.altasRepasse >= REPASSE_AVISOS ? 'fila alta' : 'quadros pulados' });
    this.ligar(s.id, s.canal, { ...(s.pedido || { ligar: s.key, versao: s.v2 ? VERSAO : 1 }), recodificar: true, porFalha: true, bandaInicialKbps: kbps });
  }

  // o repasse caiu: quanto esperar para tentar de novo (esperaRepasse). parou: o canal ficou sem andar
  // freio { kbps, tetoKbps }: a banda de depois de o canal parar, lembrada por PARADA_TETO_MS — quem joga
  // ligar de novo nesse tempo (trocou o codec, o modo) não volta para a banda que parou
  lembrarQueda(id, parou, durou = false, freio = null) {
    const m0 = this.memoria.get(id) || {};
    this.memoria.set(id, { ...m0, ...(freio ? { freio: { ...freio, ate: Date.now() + PARADA_TETO_MS } } : {}), semRepasseEm: Date.now(), parou: parou || undefined, quedasRepasse: (durou ? 0 : m0.quedasRepasse || 0) + 1 });
  }

  // O canal está parado? O que andou é o que já foi mandado menos o que ainda espera. A cada quadro do PS5
  // (60 por segundo), sem depender dos avisos de quem joga. true: passou a codificar aqui.
  repasseParado(s, fila, agora) {
    if (s.parar || s.trocando || !s.ps5 || s.ps5.banda) return false;
    const andou = (s.saiuTotal || 0) - fila;
    if (fila < this.limiteFila(s) / 4 || s.andou == null || andou > s.andou) {
      s.andou = andou;
      s.andouEm = agora;
      return false;
    }
    const parado = agora - s.andouEm;
    if (parado < Math.max(agora - s.inicioEm < REPASSE_GRACA_MS ? PARADA_INICIO_MS : PARADA_MS, paradaLonge(s.rede?.rttMs))) return false;
    s.trocando = true;
    const rx = s.ajuste.rxs?.length ? Math.max(...s.ajuste.rxs) : null;
    const aprendido = this.lembrarCorte(s.id, rx);
    const kbps = Math.round(Math.max(BANDA_PISO_KBPS, Math.min(8000, (rx || 5000) * PARADA_BANDA)));
    const tetoKbps = rx ? Math.max(kbps, Math.round(rx * PARADA_TETO)) : 5000;
    this.lembrarQueda(s.id, true, agora - s.inicioEm > REPASSE_BOM_MS, { kbps, tetoKbps });
    this.onEvento?.(s.id, 'turbo: o canal parou com o PS5 repassado — codificando aqui com menos banda', { paradoMs: Math.round(parado), filaKB: Math.round(fila / 1024), rxKbps: rx, bandaInicialKbps: kbps, tetoKbps, aprendidoKbps: aprendido, ps5Kbps: Number(s.ps5?.kbps) || null, rttMs: s.rede?.rttMs ?? null, familia: s.rede?.familia ?? null });
    this.ligar(s.id, s.canal, { ...(s.pedido || { ligar: s.key, versao: s.v2 ? VERSAO : 1 }), recodificar: true, porFalha: true, socorro: undefined, bandaInicialKbps: kbps, tetoKbps });
    return true;
  }

  // O PS5 repassado está passando do teto do caminho? A banda da sessão dele é só um limite: num jogo parado são
  // 1 Mbps, numa corrida 13. true: passou a codificar aqui, antes de o caminho cortar.
  repasseAcima(s, bytes, agora) {
    const teto = this.tetoDe(s.id, s.pedido);
    if (!teto || s.parar || s.trocando || !s.ps5 || s.ps5.banda || agora - s.inicioEm < 3000) return false;
    const j = (s.janelaTeto ??= []);
    j.push({ em: agora, bytes });
    while (j.length && agora - j[0].em > 1000) j.shift();
    const soma = (ms) => j.reduce((n, x) => n + (agora - x.em <= ms ? x.bytes : 0), 0);
    const um = (soma(1000) * 8) / 1000;
    const meio = (soma(500) * 8) / 500;
    if (um <= teto * ACIMA && meio <= teto * ACIMA_FORTE) return false;
    s.trocando = true;
    const m0 = this.memoria.get(s.id) || {};
    this.memoria.set(s.id, { ...m0, acimaEm: Date.now(), acimaVezes: agora - s.inicioEm > REPASSE_BOM_MS ? 1 : (m0.acimaVezes || 0) + 1 });
    const kbps = Math.round(teto * 0.9);
    this.onEvento?.(s.id, 'turbo: o PS5 passou do que a conexão leva — codificando aqui antes de cortar', { ps5AgoraKbps: Math.round(um), tetoKbps: teto, bandaInicialKbps: kbps, ps5Kbps: Number(s.ps5.kbps) || null });
    this.ligar(s.id, s.canal, { ...(s.pedido || { ligar: s.key, versao: s.v2 ? VERSAO : 1 }), recodificar: true, porFalha: true, socorro: undefined, bandaInicialKbps: kbps });
    return true;
  }

  // Codificando aqui, o canal também pode parar (2026-11-25, 16:55:15 e 16:55:46, com a banda em 13–14 Mbps):
  // desce já e lembra o teto, sem esperar o aviso de quem joga (que chega depois da parada).
  canalParou(s, fila, agora) {
    const andou = (s.saiuTotal || 0) - fila;
    if (fila < this.limiteFila(s) / 4 || s.andou == null || andou > s.andou) {
      s.andou = andou;
      s.andouEm = agora;
      return;
    }
    const parado = agora - s.andouEm;
    if (parado < Math.max(PARADA_MS, paradaLonge(s.rede?.rttMs)) || agora - (s.paradaVista || 0) < 4000 || s.enc?.state !== 'configured' || !s.config) return;
    s.paradaVista = agora;
    const rx = s.ajuste.rxs?.length ? Math.max(...s.ajuste.rxs) : null;
    const aprendido = this.lembrarCorte(s.id, rx);
    if (aprendido) s.tetoKbps = s.tetoKbps ? Math.min(s.tetoKbps, aprendido) : this.tetoDe(s.id, s.pedido);
    s.ajuste.arranque = false;
    const nova = Math.round(Math.max(bandaMinDe(s.cfg.h), Math.min(s.banda, (rx ? rx * 1000 : s.banda) * PARADA_BANDA)));
    this.onEvento?.(s.id, 'turbo: o canal parou (codificando aqui) — menos banda', { paradoMs: Math.round(parado), rxKbps: rx, deKbps: Math.round(s.banda / 1000), paraKbps: Math.round(nova / 1000), aprendidoKbps: aprendido, rttMs: s.rede?.rttMs ?? null });
    if (nova >= s.banda) return;
    try {
      s.config = { ...s.config, bitrate: alvoCodificador(s, nova) };
      s.enc.configure(s.config);
      s.banda = nova;
    } catch (err) {
      console.warn('[turbo] banda', err);
    }
  }

  // um quadro do PS5 que não vai (contado no relatório). quebra: a cadeia se perdeu e só um quadro-chave
  // recomeça (pedido ao PS5)
  pularPs5(s, porFila, quebra = true) {
    const b = Math.min(49, Math.floor((performance.now() - s.conta.ultimo) / 100));
    while (s.serie.pulados.length <= b) { s.serie.fila.push(0); s.serie.pulados.push(0); }
    s.pulados++;
    s.conta.pulados++;
    s.serie.pulados[b]++;
    if (porFila) {
      s.conta.fila++;
      s.ajuste.pulFila++; // ajustarBanda: fila cheia aviso após aviso é falta de banda
      s.pulosFila?.push(performance.now()); // vigiarRepasse
    }
    if (++s.rajada > s.maiorRajada) s.maiorRajada = s.rajada;
    if (!quebra) return;
    s.chave = true;
    s.ps5.pedirChave();
  }

  quadroPs5(s, m) {
    if (s.canal.readyState !== 'open' || !s.cfgPs5) return;
    const agora = performance.now();
    const b = Math.min(49, Math.floor((agora - s.conta.ultimo) / 100));
    const sf = s.serie.fila;
    while (sf.length <= b) { sf.push(0); s.serie.pulados.push(0); }
    const fila = s.canal.bufferedAmount;
    if (fila / 1024 > sf[b]) sf[b] = Math.round(fila / 102.4) / 10;
    if (this.repasseParado(s, fila, agora) || this.repasseAcima(s, m.quadro.byteLength, agora)) return;
    // esperando um quadro-chave (começo, perda lá ou espera longa demais aqui): os de antes não servem
    if (s.chave && !m.chave) return this.pularPs5(s, false);
    // um quadro-chave recomeça a cadeia: os que ainda esperavam ficaram velhos e não fazem falta
    if (m.chave) {
      for (const _ of s.espera) this.pularPs5(s, true, false);
      s.espera.length = 0;
    }
    s.espera.push({ m, em: agora });
    this.esvaziarPs5(s);
  }

  // Manda os quadros do PS5 que esperam, em ordem, enquanto a fila de envio estiver abaixo do dobro da
  // trava do turbo. O mais velho esperando há mais de ESPERA_PS5_MS: a rede parou de verdade — todos
  // ficam de fora e a cadeia recomeça no próximo quadro-chave (o jeito de antes).
  esvaziarPs5(s) {
    const limite = this.limiteFila(s) * 2;
    while (s.espera.length && !s.parar && s.canal.readyState === 'open') {
      // a cadeia se perdeu enquanto esperavam (quem joga pediu um quadro-chave, configuração nova)
      if (s.chave && !s.espera[0].m.chave) {
        s.espera.shift();
        this.pularPs5(s, false);
        continue;
      }
      if (s.canal.bufferedAmount > limite) {
        if (performance.now() - s.espera[0].em <= ESPERA_PS5_MS) return; // a fila ainda pode andar
        for (const _ of s.espera) this.pularPs5(s, true);
        s.espera.length = 0;
        return;
      }
      const { m } = s.espera.shift();
      s.rajada = 0;
      if (m.chave) {
        const cfg = { codec: s.cfgPs5.codec, w: s.cfgPs5.w, h: s.cfgPs5.h, description: s.cfgPs5.b64 };
        const ant = s.cfgEnviada;
        if (s.reenviarCfg || !ant || ant.codec !== cfg.codec || ant.w !== cfg.w || ant.h !== cfg.h || ant.description !== cfg.description) {
          s.reenviarCfg = false;
          s.cfgEnviada = cfg;
          try { s.canal.send(JSON.stringify({ cfg })); } catch { return; }
        }
        s.chave = false;
      }
      this.mandar(s, m.quadro, m.chave, m.ts, 0, m.t0);
      // não coube no canal (mandar marcou a chave): os que esperavam dependiam dele
      if (s.chave) {
        for (const _ of s.espera) this.pularPs5(s, true);
        s.espera.length = 0;
        s.ps5.pedirChave();
        return;
      }
    }
  }

  // ---------------------------------------------------------------- som
  ligarSom(s, stream) {
    const original = stream?.getAudioTracks()[0];
    if (!original || original.readyState !== 'live' || !temSomEnvio()) return;
    const som = { trilha: original.clone(), enc: null, cfg: null, seq: 0, conta: { enviados: 0, bytes: 0, pulados: 0 } };
    s.som = som;
    this.rodarSom(s, som).catch((err) => {
      console.warn('[turbo] som', err);
      this.pararSom(s, som);
    });
  }

  async rodarSom(s, som) {
    const leitor = new MediaStreamTrackProcessor({ track: som.trilha }).readable.getReader();
    som.leitor = leitor;
    while (!s.parar && s.som === som) {
      const { value: data, done } = await leitor.read();
      if (done || s.parar || s.som !== som) { data?.close(); break; }
      try {
        if (!som.enc) await this.configurarSom(s, som, data);
        // codificador atrasado (o Opus é rápido: só se o PC engasgar) — o pedaço fica de fora
        if (som.enc?.state === 'configured' && som.enc.encodeQueueSize < 4) som.enc.encode(data);
        else som.conta.pulados++;
      } finally {
        data.close();
      }
    }
  }

  async configurarSom(s, som, data) {
    const canais = Math.min(2, data.numberOfChannels);
    const base = { codec: 'opus', sampleRate: data.sampleRate, numberOfChannels: canais, bitrate: canais > 1 ? 128_000 : 96_000 };
    let cfg = null;
    for (const c of [{ ...base, opus: { frameDuration: SOM_QUADRO_US } }, base]) {
      const r = await AudioEncoder.isConfigSupported(c).catch(() => null);
      if (r?.supported) { cfg = c; break; }
    }
    if (!cfg) throw new Error('sem Opus');
    if (s.som !== som) return;
    som.enc = new AudioEncoder({
      output: (chunk) => this.enviarSom(s, som, chunk),
      error: (err) => { console.warn('[turbo] codificador de som', err); this.pararSom(s, som); },
    });
    som.enc.configure(cfg);
    som.cfg = cfg;
  }

  enviarSom(s, som, chunk) {
    const dados = new Uint8Array(chunk.byteLength);
    chunk.copyTo(dados);
    this.mandarSom(s, som, dados, chunk.timestamp);
  }

  // um pacote Opus (daqui ou do PS5 direto) para quem joga
  mandarSom(s, som, dados, ts) {
    const canal = this.canaisSom.get(s.id);
    if (s.som !== som || !canal || canal.readyState !== 'open' || !som.cfg || !dados?.byteLength) return;
    // som esperando na fila: mandar mais só atrasaria (o tocador de lá prefere uma falha curta)
    if (canal.bufferedAmount > SOM_FILA_MAX) { som.conta.pulados++; return; }
    const msg = new Uint8Array(SOM_CAB + dados.byteLength);
    const v = new DataView(msg.buffer);
    // a numeração segue por pessoa, não por sessão: quando a fonte do som troca (trocarFonte: PS5 ↔
    // Lossless, som do PC ligado/desligado) quem joga continua com o mesmo tocador e descartaria como
    // "atrasado" todo pacote que recomeçasse do 1
    if (!this.seqSom) this.seqSom = new Map();
    som.seq = ((this.seqSom.get(s.id) || 0) + 1) >>> 0;
    this.seqSom.set(s.id, som.seq);
    v.setUint32(0, som.seq);
    v.setUint32(4, som.cfg.sampleRate);
    v.setUint8(8, som.cfg.numberOfChannels);
    v.setFloat64(12, ts);
    v.setFloat64(20, performance.now());
    msg.set(dados, SOM_CAB);
    try {
      canal.send(msg);
      som.conta.enviados++;
      som.conta.bytes += msg.length;
    } catch {
      som.conta.pulados++;
    }
  }

  pararSom(s, som = s.som) {
    if (!som) return;
    if (s.som === som) s.som = null;
    som.leitor?.cancel().catch(() => {});
    som.trilha?.stop();
    try { if (som.enc && som.enc.state !== 'closed') som.enc.close(); } catch { /* já fechado */ }
  }

  // escolhe o codec e (re)configura o codificador para o tamanho do quadro
  async configurar(s, w, h) {
    const k = Math.min(1, s.altMax / h);
    const cw = par(w * k);
    const ch = par(h * k);
    if (s.enc && s.cfg?.w === cw && s.cfg?.h === ch) return;
    let escolhido = null;
    // taxa constante primeiro (quadros do mesmo tamanho, quadro-chave pequeno: ver o cabeçalho)
    for (const codec of s.aceitos.length ? s.aceitos : CODECS) {
      for (const hardwareAcceleration of ['prefer-hardware', 'no-preference']) {
        for (const bitrateMode of ['constant', undefined]) {
          const config = { codec, width: cw, height: ch, bitrate: bandaDe(ch), framerate: 60, latencyMode: 'realtime', hardwareAcceleration };
          // a descrição fora dos quadros (avcC / hvcC), que todo VideoDecoder aceita
          if (ehHevc(codec)) config.hevc = { format: 'hevc' };
          else config.avc = { format: 'avc' };
          if (bitrateMode) config.bitrateMode = bitrateMode;
          const r = await VideoEncoder.isConfigSupported(config).catch(() => null);
          if (r?.supported) { escolhido = config; break; }
        }
        if (escolhido) break;
      }
      if (escolhido) break;
    }
    if (!escolhido) throw new Error('nenhum codec em comum');
    if (!s.enc || s.enc.state === 'closed') {
      s.enc = new VideoEncoder({
        output: (chunk, meta) => this.enviarQuadro(s, chunk, meta),
        error: (err) => { console.warn('[turbo] codificador', err); s.parar = true; },
      });
    }
    // A banda: trocando só o tamanho, a de agora (dentro dos limites do tamanho novo); começando, a que a
    // rede leva (bandaInicial: a estimativa do WebRTC até essa pessoa, ou o que chegava no repasse do PS5)
    const max = this.tetoBanda(s, ch);
    const min = bandaMinDe(ch);
    const primeira = !s.banda;
    // a banda lembrada só vale no mesmo caminho: no teste do kazu (2026-11-19 22:06) a conexão trocou de
    // um TURN que levava 20 Mbps para outro que não levava 1 — começar em 17 ali só encheria a fila
    const lem = primeira ? this.lembrado(s.id) : null;
    // depois de uma parada (freio) a lembrada também não vale: é a que parou
    const lembrada = lem?.bps && lem.caminho === caminhoDe(s.rede) && !s.freio ? lem.bps : null;
    const banda = primeira
      ? Math.max(
        bandaInicial({ max, min, rede: s.bandaInicialKbps ? { saidaKbps: s.bandaInicialKbps / 0.8 } : s.rede, kbps: false }),
        lembrada ? Math.round(Math.min(max, lembrada * MEMORIA_FRACAO)) : 0)
      : Math.round(Math.min(max, Math.max(min, s.banda)));
    // tamanho novo: a fração da saída é medida de novo (em 720p a NVIDIA entrega ~0,95 do pedido)
    if (s.cfg && s.cfg.h !== ch) s.saida = 1;
    escolhido.bitrate = alvoCodificador(s, banda);
    s.enc.configure(escolhido);
    s.config = escolhido;
    s.banda = banda;
    if (primeira) this.onEvento?.(s.id, 'turbo: banda inicial', { kbps: Math.round(s.banda / 1000), maxKbps: max / 1000, altura: ch, estimativaKbps: s.rede?.saidaKbps ?? null, doRepasseKbps: s.bandaInicialKbps, lembradaKbps: lembrada ? Math.round(lembrada / 1000) : null, caminho: s.rede?.local ?? null, lan: !!s.rede?.lan });
    s.cfg = { codec: escolhido.codec, w: cw, h: ch, modo: escolhido.bitrateMode || 'variable' };
    s.chave = true; // a descrição nova sai junto com o próximo quadro-chave (enviarQuadro)
  }

  // a banda máxima da altura h e da fonte, sem o teto do caminho
  bandaDaFonte(s, h) {
    const max = bandaDe(h);
    // tratada aqui: a máxima qualidade é toda a banda que o caminho leva (até a do 1080p), e não a do PS5
    if (s.tratar || !s.recodificado || !s.kbpsFonte) return max;
    // H.265 do PS5 em H.264 aqui, com o teste da conexão dizendo o que o caminho leva: tetoBanda ainda limita no teto
    const h264 = s.fonteHevc && /^avc/.test(s.cfg?.codec || s.config?.codec || '') && (!!s.tetoKbps || s.pedido?.livre === true);
    return Math.min(max, Math.max(TETO_RECOD_MIN, s.kbpsFonte * 1000 * (h264 ? TETO_RECOD_H264 : TETO_RECOD)));
  }

  // a banda máxima desta sessão na altura h: a da altura e, com a imagem do PS5 codificada aqui, perto da dele
  tetoBanda(s, h) {
    const porFonte = this.bandaDaFonte(s, h);
    // o que o caminho leva (tetoDe), sem descer do mínimo da altura
    return s.tetoKbps ? Math.max(bandaMinDe(h), Math.min(porFonte, s.tetoKbps * 1000)) : porFonte;
  }

  // A trava da fila de envio: FILA_QUADROS quadros da banda cheia (720p: ~50 KB; 1080p: ~83 KB)
  limiteFila(s) {
    return Math.max(FILA_MIN, (bandaDe(s.cfg?.h ?? 720) / 8 / 60) * FILA_QUADROS);
  }

  // Quem joga pediu um quadro-chave (perdeu um quadro). desde: o quadro mais novo de que chegou alguma
  // coisa lá. Se o último quadro-chave daqui é mais novo que isso e saiu há pouco, ele ainda está a
  // caminho: mandar outro só engrossaria a fila. Nos picos do Wi-Fi o quadro-chave levava mais que os
  // 250 ms entre um pedido e outro, e saíam dois ou três seguidos (relatório de 2026-11-03 16:13).
  // Quem joga numa versão antiga não manda o desde: aí vale sempre.
  pedidoDeChave(s, desde) {
    const d = Number(desde);
    if (Number.isFinite(d) && s.chaveId > d && performance.now() - s.chaveEm < CHAVE_A_CAMINHO_MS) {
      s.conta.ignorados++;
      return;
    }
    // a configuração vai de novo junto do quadro-chave: no canal com prazo ela pode ter se perdido, e sem
    // ela quem joga não mostra nada (a mesma de antes lá não muda nada)
    s.reenviarCfg = true;
    s.chave = true;
    s.ps5?.pedirChave(); // PS5 direto: o quadro-chave vem de lá
  }

  // Quem joga conta a cada FILA_AVISO_MS a viagem medida dos quadros (fila de envio + rede): o p90 e a
  // menor dos últimos ~10 s. A diferença é a fila de verdade (o erro entre os relógios some na conta).
  // Junto vai o que chegou lá desde o aviso anterior (rx, kbps): com a fila crescendo, é o que a rede leva.
  // A conta da banda nova está em decidirBanda (desce até bandaMinDe / PONTE_MIN_KBPS, e não mais até
  // 60% da máxima). Quem joga deixa de fora da conta a fila que um quadro-chave causa (TurboRecebe.pedaco).
  // Nos relatórios de 2026-11-03 (Wi-Fi de casa, PS5 → iPhone) a fila assim dava ~10–27 ms com a banda
  // cheia. Trocar só a banda não gera quadro-chave nem descrição nova (medido na NVIDIA e no OpenH264).
  // PS5 repassado: não tem banda para mexer — vigiarRepasse decide se passa a codificar aqui.
  ajustarBanda(s, f) {
    const p90 = Number(f.p90);
    const base = Number(f.base);
    if (!Number.isFinite(p90) || !Number.isFinite(base)) return;
    const fila = Math.max(0, p90 - base);
    const a = s.ajuste;
    a.ultima = Math.round(fila * 10) / 10;
    const rx = Number(f.rx);
    if (Number.isFinite(rx) && rx > 0) guardar((a.rxs ??= []), rx, 4); // os últimos 2 s (quem joga antigo não manda)
    // o que saiu daqui desde o aviso anterior (kbps), ao lado do que chegou lá no mesmo tempo
    const agora = performance.now();
    const tx = a.txEm ? (a.tx * 8) / Math.max(1, agora - a.txEm) : null;
    a.tx = 0;
    a.txEm = agora;
    if (tx != null && Number.isFinite(rx) && rx >= 0) guardar((a.par ??= []), { rx, tx }, 4);
    // Quadros pulados pela fila de envio cheia em 3 dos últimos 4 avisos: falta de banda, mesmo com a
    // entrega em dia — a fila daqui é limitada (limiteFila), e com ela sempre cheia sai daqui só o que
    // chega lá. No relatório de 2026-11-19 19:14 (teto de 20 Mbps) a fila ficou em 50–120 ms com quadros
    // pulados por ~6 s e a entrega em 0,95–1,05: a banda não descia e a imagem perdia quadros.
    const pulou = a.pulFila > 0;
    guardar((a.pulos ??= []), pulou ? 1 : 0, 4);
    a.pulFila = 0;
    const apertado = a.pulos.reduce((n, v) => n + v, 0) >= 3;
    const entrega = Number.isFinite(rx) && !apertado ? entregaDe(a.par) : null;
    a.entrega = Number.isFinite(rx) ? entregaDe(a.par) : null;
    a.altas = fila > FILA_ALTA ? a.altas + 1 : 0;
    // Entre FILA_BAIXA e FILA_ALTA a conta para subir fica onde está: zerar ali (como era) quase nunca
    // deixava juntar 4 seguidos — no relatório de 2026-11-03 16:13, 22 de 82 avisos caíram entre 24 e
    // 30 ms (Wi-Fi), e a imagem recebida foi de ~6,9 para ~4,8 Mbps sem voltar. Um tranco do Wi-Fi (fila
    // alta com a rede levando tudo, ver ENTREGA_OK) também não zera: senão a banda nunca sobe num Wi-Fi
    // que tranca a cada poucos segundos.
    const tranco = entrega != null && entrega >= ENTREGA_OK;
    a.baixas = fila < FILA_BAIXA ? a.baixas + 1 : fila > FILA_ALTA && !tranco ? 0 : a.baixas;
    a.graca = agora - (s.inicioEm || 0) < ARRANQUE_GRACA_MS; // decidirBanda: o arranque não acaba aqui
    if (!s.enc && s.ps5 && !s.ps5.banda) return this.vigiarRepasse(s, fila);
    // PC direto (pc-direto.js): os quadros vêm da placa pela ponte; a banda muda lá (fonte.banda, em kbps)
    if (!s.enc && s.ps5?.banda) {
      const b = s.ps5.banda;
      const cortou = a.altas >= 2 && !tranco; // antes de decidirBanda (ela zera a conta ao cortar)
      const nova = decidirBanda({ atual: b.atual, min: b.min ?? PONTE_MIN_KBPS, max: b.max, fila, a, entrega });
      if (nova !== b.atual) { b.mudar(nova); a.mudou++; }
      // PS5 recodificado na placa: o tamanho também acompanha a rede (como no codificador do Chrome), e com
      // a rede calma tenta de novo o PS5 repassado como veio
      if (s.naPlaca) {
        this.tamanhoNaPlaca(s, b.atual, fila, tranco, cortou, agora);
        this.voltarAoRepasse(s, fila, pulou).catch(() => {});
      }
      return;
    }
    if (!s.enc || s.enc.state !== 'configured' || !s.config) return;
    this.voltarAoRepasse(s, fila, pulou).catch(() => {});
    // a fração do pedido que o codificador entregou nos últimos ~2 s (alvoCodificador)
    if (tx != null) guardar((a.saidas ??= []), { tx, alvo: s.config.bitrate / 1000, limpo: !pulou && fila <= FILA_ALTA }, 4);
    if (a.saidas?.length >= 4 && a.saidas.every((x) => x.limpo)) {
      const fracao = a.saidas.reduce((n, x) => n + x.tx, 0) / Math.max(1, a.saidas.reduce((n, x) => n + x.alvo, 0));
      if (fracao >= SAIDA_CENA) s.saida = Math.min(1, Math.max(SAIDA_MIN, (s.saida || 1) * (1 - SAIDA_PESO) + fracao * SAIDA_PESO));
    }
    const cortou = a.altas >= 2 && !tranco; // decidirBanda vai descer a banda (ou queria, no piso)
    if (s.tetoKbps) {
      const teto = decidirTeto({ teto: s.tetoKbps, banda: s.banda, max: this.bandaDaFonte(s, s.cfg.h), fila, pulou, tranco, a, agora });
      if (teto !== s.tetoKbps) {
        this.onEvento?.(s.id, teto > s.tetoKbps ? 'turbo: a rede tem folga, o teto subiu' : 'turbo: o teto novo não coube, voltou', { deKbps: s.tetoKbps, paraKbps: teto, bandaKbps: Math.round(s.banda / 1000), filaMs: Math.round(fila) });
        s.tetoKbps = teto;
        const m = this.memoria.get(s.id) || {};
        this.memoria.set(s.id, { ...m, tetoSubiu: { kbps: teto, em: Date.now() } });
      }
    }
    const nova = decidirBanda({ atual: s.banda, min: bandaMinDe(s.cfg.h), max: this.tetoBanda(s, s.cfg.h), fila, a, rxEscala: 1000, entrega, pulou, agora });
    if (s.altTeto) {
      const alt = decidirAltura({ h: s.cfg.h, teto: s.altTeto, banda: nova, min: bandaMinDe(s.cfg.h), max: this.tetoBanda(s, s.cfg.h), cortou, fila, tranco, a, agora });
      if (alt != null) {
        // o próximo quadro reconfigura o codificador no tamanho novo (configurar), com a banda de agora
        this.onEvento?.(s.id, 'turbo: tamanho pela rede', { de: s.cfg.h, para: alt, bandaKbps: Math.round(nova / 1000), filaMs: Math.round(fila) });
        s.altMax = alt;
        a.trocasDeTamanho = (a.trocasDeTamanho || 0) + 1;
      }
    }
    const alvo = alvoCodificador(s, Math.round(nova));
    if (nova === s.banda && Math.abs(alvo - s.config.bitrate) <= s.config.bitrate * SAIDA_TROCA) return;
    try {
      s.config = { ...s.config, bitrate: alvo };
      s.enc.configure(s.config);
      if (nova !== s.banda) a.mudou++;
      s.banda = Math.round(nova);
    } catch (err) {
      console.warn('[turbo] banda', err);
    }
  }

  async rodar(s) {
    const leitor = new MediaStreamTrackProcessor({ track: s.trilha, maxBufferSize: TRILHA_BUFFER }).readable.getReader();
    s.leitor = leitor;
    s.chegaram = [];
    this.onMudou?.(s.id, s.key, true);
    while (!s.parar) {
      const { value: frame, done } = await leitor.read();
      if (done || s.parar) { frame?.close(); break; }
      try {
        const agora = performance.now();
        // fila de envio na trava ou codificador atrasado: este quadro fica de fora (o próximo é mais
        // novo). Mandar assim mesmo só atrasaria este e todos os de depois.
        // No máximo QPS_TURBO: o codificador é configurado para 60, e a tela do OBS chega a 120 — o
        // iPhone recebendo 115 qps em 1080p travava e a página caía (relatório de 2026-11-04 04:03).
        // Não conta como pulado (não é fila nem codificador atrasado). Ritmo fixo (proximoEnvio anda
        // de 1/60 em 1/60 s): comparar com o último quadro deixava passar quadros adiantados (64 qps).
        // Folga de 4 ms (era 2): com a tela do OBS cravada em 60, um quadro que chegava 2–3 ms antes
        // da vez era jogado fora e virava tranco; a 120 os quadros do meio vêm 8 ms antes e continuam
        // de fora.
        // Fonte até FONTE_RAPIDA qps (o PS5, uma captura a 60): não há o que limitar, e os quadros que chegam
        // juntos são quadros de verdade — o ritmo certo quem dá é o liso, lá, pela hora de cada um.
        s.chegaram.push(agora);
        while (s.chegaram.length && agora - s.chegaram[0] > 1000) s.chegaram.shift();
        const rapida = s.chegaram.length > FONTE_RAPIDA || agora - s.inicioEm < 1000;
        if (rapida && s.proximoEnvio && agora < s.proximoEnvio - 4) continue;
        const fila = s.canal.bufferedAmount;
        if (s.cfg) this.canalParou(s, fila, agora);
        const filaCheia = fila > this.limiteFila(s);
        const b = Math.min(49, Math.floor((agora - s.conta.ultimo) / 100));
        const sf = s.serie.fila;
        while (sf.length <= b) { sf.push(0); s.serie.pulados.push(0); }
        if (fila / 1024 > sf[b]) sf[b] = Math.round(fila / 102.4) / 10;
        if (s.canal.readyState !== 'open' || filaCheia || (s.enc && s.enc.encodeQueueSize > (rapida ? 1 : TRILHA_BUFFER))) {
          s.pulados++;
          s.conta.pulados++;
          s.serie.pulados[b]++;
          if (++s.rajada > s.maiorRajada) s.maiorRajada = s.rajada;
          if (filaCheia) { s.conta.fila++; s.ajuste.pulFila++; }
          continue;
        }
        s.rajada = 0;
        const passo = 1000 / QPS_TURBO;
        s.proximoEnvio = s.proximoEnvio && agora - s.proximoEnvio < passo ? s.proximoEnvio + passo : agora + passo;
        await this.configurar(s, frame.displayWidth, frame.displayHeight);
        if (s.tratar) {
          const tratado = this.tratarQuadro(s, frame, agora);
          // cedeu agora: esta sessão acabou (ligar já abriu a próxima), o codificador dela está fechado
          if (s.parar || s.trocando) break;
          if (tratado) {
            s.chave = s.chave || false;
            const chaveT = s.chave;
            s.chave = false;
            if (s.tempos.size > 60) s.tempos.clear();
            s.tempos.set(tratado.timestamp, agora);
            s.fonteTemCor = false; // a cor sai da placa já em RGB: o codificador marca a dele
            try { s.enc.encode(tratado, { keyFrame: chaveT }); } finally { tratado.close(); }
            continue;
          }
        }
        const chave = s.chave;
        s.chave = false;
        if (s.tempos.size > 60) s.tempos.clear();
        s.tempos.set(frame.timestamp, agora);
        s.fonteTemCor = !!frame.colorSpace?.matrix; // ver corValida
        s.enc.encode(frame, { keyFrame: chave });
      } finally {
        frame.close();
      }
    }
  }

  enviarQuadro(s, chunk, meta) {
    if (s.parar || s.canal.readyState !== 'open') return;
    // configuração nova (começo ou tamanho trocado): a descrição vai antes do quadro — canal ordenado.
    // A mesma de antes não vai de novo (quem joga reconfiguraria e esperaria um quadro-chave à toa).
    const dc = meta?.decoderConfig;
    if (dc) {
      const v = dc.description;
      let d = !v ? null : v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      // O SPS com a VUI de "nada fora de ordem" (descricaoSemReordenar): o codificador D3D12 do Chrome manda
      // sem ela, e o decodificador da placa de quem joga segurava 5 quadros (85 ms no AMD do lorrel,
      // 2026-11-18). Daqui só sai quadro em ordem (tempo real, sem quadro B): a declaração é verdadeira.
      if (d && !ehHevc(dc.codec || s.cfg.codec)) {
        const nova = descricaoSemReordenar(d);
        if (nova) d = nova;
        s.spsReescrito = !!nova;
      }
      const cfg = { codec: dc.codec || s.cfg.codec, w: s.cfg.w, h: s.cfg.h, description: d ? btoa(String.fromCharCode(...d)) : null };
      const cor = s.fonteTemCor ? corValida(dc.colorSpace) : null;
      if (cor) cfg.cor = cor;
      const ant = s.cfgEnviada;
      const mesmoVideo = ant && ant.codec === cfg.codec && ant.w === cfg.w && ant.h === cfg.h;
      if (mesmoVideo && !cfg.description) cfg.description = ant.description;
      const igual = mesmoVideo && cfg.description === ant.description && mesmaCor(cfg.cor, ant.cor);
      if (!igual) {
        s.cfgEnviada = cfg;
        try {
          s.canal.send(JSON.stringify({ cfg }));
        } catch { /* canal fechou */ }
        s.reenviarCfg = false;
      }
    }
    if (s.reenviarCfg && chunk.type === 'key' && s.cfgEnviada) {
      s.reenviarCfg = false;
      try { s.canal.send(JSON.stringify({ cfg: s.cfgEnviada })); } catch { /* canal fechou */ }
    }
    const dados = new Uint8Array(chunk.byteLength);
    chunk.copyTo(dados);
    const t0 = s.tempos.get(chunk.timestamp);
    s.tempos.delete(chunk.timestamp);
    const cod = t0 != null ? performance.now() - t0 : 0;
    guardar(s.conta.cod, cod);
    this.mandar(s, dados, chunk.type === 'key', chunk.timestamp, cod, t0);
  }

  // um quadro codificado em pedaços de PEDACO bytes (daqui ou do PS5 direto). t0: quando saiu da captura
  mandar(s, dados, chave, timestamp, cod, t0) {
    // A numeração segue por pessoa, não por sessão (como a do som em mandarSom): quando a fonte troca
    // (trocarFonte: PS5 ↔ Lossless, som do PC ligado/desligado) quem joga continua com o mesmo receptor,
    // e um id que recomeçasse do 1 seria descartado como "pedaço velho" até passar o último que ele viu.
    // Relatório de 2026-11-16 21:41 (Hh, iPhone): ligou o som do PC e a imagem ficou parada ~30 s com os
    // quadros chegando a 60 qps.
    if (!this.seqQuadro) this.seqQuadro = new Map();
    const id = (s.quadro = ((this.seqQuadro.get(s.id) || 0) + 1) >>> 0);
    this.seqQuadro.set(s.id, id);
    if (chave) {
      s.chaveId = id;
      s.chaveEm = performance.now();
      s.conta.chaves++;
      s.conta.chaveMax = Math.max(s.conta.chaveMax, dados.length);
    }
    const total = Math.ceil(dados.length / PEDACO) || 1;
    const cab = s.v2 ? CAB2 : CAB;
    try {
      for (let i = 0; i < total; i++) {
        const parte = dados.subarray(i * PEDACO, (i + 1) * PEDACO);
        const msg = new Uint8Array(cab + parte.length);
        const v = new DataView(msg.buffer);
        v.setUint32(0, id);
        v.setUint16(4, i);
        v.setUint16(6, total);
        v.setUint8(8, chave ? 1 : 0);
        v.setUint16(10, Math.min(65535, Math.round(cod * 10)));
        v.setFloat64(12, timestamp);
        if (s.v2) {
          v.setUint8(9, VERSAO);
          v.setFloat64(20, t0 ?? -1); // quando o quadro saiu da captura, no relógio daqui
        }
        msg.set(parte, cab);
        s.canal.send(msg);
        s.saiuTotal = (s.saiuTotal || 0) + msg.length; // repasseParado
      }
      s.enviados++;
      s.conta.enviados++;
      s.conta.bytes += dados.length + total * cab;
      s.ajuste.tx += dados.length + total * cab; // o que saiu, para comparar com o que chegou lá (entregaDe)
    } catch {
      s.chave = true; // a mensagem não coube na fila: o próximo quadro recomeça do zero
    }
  }

  desligar(id, canal = null) {
    const s = this.sessoes.get(id);
    if (!s || (canal && s.canal !== canal)) return;
    this.sessoes.delete(id);
    // a banda em que a sessão estava (codificando aqui, por mais de 8 s): a próxima começa perto dela
    if (s.enc && s.banda && performance.now() - (s.inicioEm || 0) > 8000) {
      this.memoria.set(id, { ...(this.memoria.get(id) || {}), bps: s.banda, em: Date.now(), caminho: caminhoDe(s.rede) });
    }
    s.parar = true;
    s.leitor?.cancel().catch(() => {});
    s.trilha?.stop();
    s.cancelar?.(); // PS5 direto: deixa de receber os quadros
    s.ps5?.soltarAltura?.(id); // PC direto: o tamanho que essa pessoa pediu à ponte não vale mais
    try { if (s.enc && s.enc.state !== 'closed') s.enc.close(); } catch { /* já fechado */ }
    this.pararSom(s);
    this.onMudou?.(id, s.key, false);
  }

  // para o relatório de quem compartilha (no lugar do vídeo da conexão, parado): quadros e kbps
  // mandados por segundo, quadros pulados (fila cheia) e o tempo de codificação, desde a última leitura
  stats(id, key) {
    const s = this.sessoes.get(id);
    if (!s || s.key !== key) return null;
    const agora = performance.now();
    const seg = Math.max(0.001, (agora - s.conta.ultimo) / 1000);
    const r = {
      qps: Math.round((s.conta.enviados / seg) * 10) / 10,
      kbps: Math.round((s.conta.bytes * 8) / seg / 1000),
      pulados: s.conta.pulados,
      puladosFila: s.conta.fila, // destes, pela fila de envio cheia
      codMs: mediana(s.conta.cod),
      largura: s.cfg?.w ?? null,
      altura: s.cfg?.h ?? null,
      codec: s.cfg?.codec ?? null,
      taxa: s.cfg?.modo ?? null, // 'constant' ou 'variable' (codificado aqui) ou 'ps5' (repassado)
      // a do codificador agora (ajustarBanda) ou, no PC direto, a da ponte (a placa daqui)
      bandaKbps: s.banda ? Math.round(s.banda / 1000) : s.ps5?.banda ? Math.round(s.ps5.banda.atual) : null,
      // o pedido ao codificador (a banda ÷ a fração que ele entrega, alvoCodificador) e essa fração
      alvoCodKbps: s.enc && s.config ? Math.round(s.config.bitrate / 1000) : null,
      saida: s.enc ? Math.round((s.saida || 1) * 100) / 100 : null,
      tetoKbps: this.tetoDe(id, s.pedido) ?? null, // o que o caminho leva (teste da conexão, cortes)
      tratada: s.tratar ? { gpuMs: s.filtro?.realce?.custoMs != null ? Math.round(s.filtro.realce.custoMs * 10) / 10 : null } : null, // a imagem passou pela placa daqui
      bandaMinKbps: s.enc && s.cfg ? bandaMinDe(s.cfg.h) / 1000 : s.ps5?.banda ? (s.ps5.banda.min ?? PONTE_MIN_KBPS) : null,
      bandaMaxKbps: s.enc && s.cfg ? this.tetoBanda(s, s.cfg.h) / 1000 : s.ps5?.banda ? s.ps5.banda.max : null,
      // PS5: repassado como veio ou codificado aqui (a rede não levava a banda dele), e a banda da sessão
      // naPlaca: recodificado na placa pela ponte (ligarRecod); ms: da chegada do PS5 à saída da placa (10 s)
      ps5: s.ps5 && !s.ps5.banda ? { repasse: true, kbps: Number(s.ps5.kbps) || null }
        : s.naPlaca ? { repasse: false, naPlaca: true, kbps: s.kbpsFonte, ms: s.ps5?.contaPonte?.ms ?? null, maxMs: s.ps5?.contaPonte?.maxMs ?? null, codMs: s.ps5?.contaPonte?.codMs ?? null }
          : s.recodificado ? { repasse: false, kbps: s.kbpsFonte } : null,
      rxKbps: s.ajuste.rxs?.length ? s.ajuste.rxs[s.ajuste.rxs.length - 1] : null, // o que chegou lá (o último aviso)
      estimativaKbps: s.rede?.saidaKbps ?? null, // a do WebRTC quando a sessão começou
      lan: s.rede ? !!s.rede.lan : null,
      spsReescrito: s.spsReescrito ?? null,
      trocasDeBanda: s.ajuste.mudou,
      trocasDeTamanho: s.ajuste.trocasDeTamanho || 0, // decidirAltura (o tamanho de agora vai em altura)
      // o que chegou lá ÷ o que saiu (últimos ~2 s) e as filas altas que não baixaram a banda por isso
      entrega: s.ajuste.entrega != null ? Math.round(s.ajuste.entrega * 100) / 100 : null,
      trancos: s.ajuste.trancos,
      fila: s.canal.bufferedAmount,
      filaLaMs: s.ajuste.ultima, // a última fila medida do outro lado (viagem p90 − a menor; ajustarBanda)
      chaves: s.conta.chaves, // quadros-chave mandados
      chaveKB: s.conta.chaves ? Math.round(s.conta.chaveMax / 102.4) / 10 : null, // o maior deles
      chavesIgnoradas: s.conta.ignorados, // pedidos de quadro-chave com um ainda a caminho (pedidoDeChave)
      // a fila de envio (KB) a cada 100 ms e os pulados em cada 100 ms; maiorRajada: pulados em seguida
      filaSerieKB: s.serie.fila,
      puladosSerie: s.serie.pulados.some((n) => n) ? s.serie.pulados : null,
      maiorRajada: s.maiorRajada,
      limiteFilaKB: Math.round(this.limiteFila(s) / 1024),
      versao: s.v2 ? VERSAO : 1,
      // o som pelo turbo (null: quem joga não pediu, a tela não tem som ou o Opus não abriu)
      som: s.som ? { pps: Math.round(s.som.conta.enviados / seg), kbps: Math.round((s.som.conta.bytes * 8) / seg / 1000), pulados: s.som.conta.pulados, canal: this.canaisSom.get(id)?.readyState ?? null } : null,
    };
    if (s.som) Object.assign(s.som.conta, { enviados: 0, bytes: 0, pulados: 0 });
    s.ajuste.mudou = 0;
    s.ajuste.trancos = 0;
    s.ajuste.trocasDeTamanho = 0;
    s.serie = { fila: [], pulados: [] };
    s.maiorRajada = 0;
    Object.assign(s.conta, { enviados: 0, bytes: 0, pulados: 0, fila: 0, cod: [], chaves: 0, chaveMax: 0, ignorados: 0, ultimo: agora });
    return r;
  }

  // o tratamento cedeu há pouco para essa pessoa (desligarTratar)?
  semTratar(id) {
    const m = this.memoria.get(id);
    return !!m?.semTratarAte && Date.now() < m.semTratarAte;
  }

  // O quadro do PS5 pela placa: devolve um VideoFrame novo (quem chama fecha) ou null (vai o original, ou já cedeu)
  tratarQuadro(s, frame, agora) {
    const w = frame.displayWidth;
    const h = frame.displayHeight;
    if (!s.filtro) {
      const tela = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
      const realce = Realce.criar(tela);
      if (!realce) return void this.desligarTratar(s, 'sem WebGL nesta placa');
      s.filtro = { tela, realce, vistoEm: agora, altas: 0, lentas: 0, desde: agora };
    }
    const f = s.filtro;
    if (f.tela.width !== w || f.tela.height !== h) { f.tela.width = w; f.tela.height = h; }
    try {
      f.realce.desenhar(frame, w, h, TRATAR_LA.forca, TRATAR_LA);
    } catch (err) {
      return void this.desligarTratar(s, `a placa recusou o quadro: ${String(err?.message || err).slice(0, 60)}`);
    }
    // a placa e a compressão: vê a cada ~2 s se o tratamento ainda cabe
    if (agora - f.vistoEm > 2000 && agora - f.desde > TRATAR_GRACA_MS) {
      f.vistoEm = agora;
      const gpuMs = f.realce.custoMs;
      const codMs = mediana(s.conta.cod.slice(-30));
      const carga = this.gpu?.();
      const alta = carga && Date.now() - carga.em < 6000 && carga.usoPct >= TRATAR_GPU_PCT;
      f.altas = alta ? f.altas + 1 : 0;
      if (gpuMs > TRATAR_GPU_MS) return void this.desligarTratar(s, 'o filtro está lento na placa', { gpuMs });
      f.lentas = codMs > TRATAR_COD_MS ? f.lentas + 1 : 0;
      if (f.lentas >= 2) return void this.desligarTratar(s, 'a compressão daqui atrasou (a placa ocupada)', { codMs });
      if (f.altas >= 2) return void this.desligarTratar(s, `a placa passou de ${TRATAR_GPU_PCT}% (a dublagem ou o jogo usando)`, { usoPct: carga.usoPct });
    }
    try {
      return new VideoFrame(f.tela, { timestamp: frame.timestamp, duration: frame.duration ?? undefined });
    } catch (err) {
      this.desligarTratar(s, 'o quadro tratado não saiu da placa');
      return null;
    }
  }

  // O tratamento cede: a pessoa volta ao que teria sem ele (o PS5 repassado, se couber) e ele não volta por um tempo
  desligarTratar(s, motivo, dados = {}) {
    if (s.parar || s.trocando || !s.tratar) return;
    s.tratar = false;
    s.trocando = true;
    const m0 = this.memoria.get(s.id) || {};
    this.memoria.set(s.id, { ...m0, semTratarAte: Date.now() + TRATAR_ESPERA_MS });
    this.onEvento?.(s.id, 'turbo: tratamento da imagem nesta placa desligado', { motivo, ...dados });
    const { tratar, ...pedido } = s.pedido || {};
    this.ligar(s.id, s.canal, { ...pedido, ligar: s.key });
  }

  // a tela saiu do ar: quem jogava nela volta ao vídeo normal
  telaSaiu(key) {
    for (const [id, s] of this.sessoes) if (s.key === key) this.desligar(id);
  }
}

// ================================================================== quem joga
export class TurboRecebe {
  // abrir(idDoDono) -> canal "turbo" (rtc.abrirTurbo); onFalhou(motivo): volta ao vídeo normal;
  // onEvento(texto, dados): para o relatório
  // abrirSom(idDoDono) -> canal "turbo-som" (rtc.abrirTurboSom)
  // somDaTela(key) -> o <video> que toca o som dessa tela na sala (o da imagem, o #focus-video, é
  // sempre mudo: com o volume dele o som do turbo saía calado — ver vigiarSom)
  // volume() -> o volume das telas (0 a 1): o do <video> não serve no iPhone (é só leitura, sempre 1)
  constructor({ abrir, abrirSom, somDaTela, volume = null, onFalhou, onEvento }) {
    this.volume = volume;
    this.abrir = abrir;
    this.abrirSom = abrirSom;
    this.somDaTela = somDaTela;
    this.onFalhou = onFalhou;
    this.onEvento = onEvento;
    this.s = null;
    this._liso = true;
    this.vidaMs = TTL_MS; // a vida dos pedaços no canal: vale na próxima vez que o turbo ligar
    this.h265 = false; // pedir H.265 (presets de teste): vale na próxima vez que o turbo ligar
    // H.265 de fábrica: este aparelho diz a quem compartilha que decodifica H.265 (hevc no pedido), e lá
    // a imagem vem em H.265 — repassada do PS5 ou codificada lá. semHevc: o decodificador daqui segurou
    // quadros ou demorou com ele (largarHevc): até recarregar a página, só H.264.
    this.semHevc = false;
    this.realce = false; // realce de nitidez (Realce): vale na próxima vez que o turbo ligar
    // as acelerações tentadas no decodificador, em ordem (configurarDec, proximaAceleracao)
    this.aceleracoes = ['prefer-hardware'];
    // começar já no decodificador do processador (o ajuste 2 de segurando), sem esperar a placa segurar
    // quadros de novo: o /jogar liga num Android que já mostrou isso (jogar.js PROC_CHAVE). Recusado pelo
    // processador antes do 1º quadro, volta à placa (largarProcDeCara). Vale na próxima vez que o turbo ligar.
    this.processadorDeCara = false;
    // o processador deste aparelho solta a imagem verde (telaVerde): o turbo fica na placa, mesmo segurando quadros
    this.semProcessador = false;
    // formas de teste (TV, tv.js): os codecs pedidos exatamente assim (sem conferir o isConfigSupported) e
    // a imagem codificada no PC mesmo quando o PS5 caberia repassado. Valem na próxima vez que o turbo ligar.
    this.codecsForcados = null;
    this.recodificar = false;
    this.ultimaFalha = null; // o que se viu na última desistência (falhou): para o relatório
    this.realceForca = REALCE_FORCA;
    // tratamento de imagem (TRATAMENTO): muda com o turbo ligado se a tela já é WebGL (comTratamento)
    this.tratamento = false;
    this.tratamentoLento = false; // a placa daqui não deu conta: sem ele até recarregar
    this.lisoPct = LISO_PCT; // quanto do tremido a folga do liso cobre (presets de teste)
    this.somCurto = false; // o tocador do som guarda menos (ver SOM_WORKLET): /tv e /jogar
    // celular: com a página escondida (tela travada, outro app) o som volta para o WebRTC (ver vigiarSom)
    this.somEscondidoWebrtc = false;
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (this.s) this.vigiarSom(this.s); });
    this.lisoSoluco = false; // o soluço do Wi-Fi não infla a folga do liso (ver LISO_SOLUCO): /tv e /jogar
    this.lisoMax = LISO_MAX; // a folga máxima (ms): o Turbo rápido troca o atraso pelo tremido
    this.soH264 = false; // este modo pede só H.264 (o Turbo da TV na sala): vale na próxima vez que ligar
    this.socorro = false; // antes de desistir, pede a imagem codificada lá com menos banda (socorrer): sala e /jogar
    this.depoisDaFalha = null; // { kbps }: o turbo voltando depois de desistir já pede isso ao ligar (TurboVolta)
    this.teste = null; // { tetoKbps, codec }: o que o teste da conexão escolheu (turbo-teste.js); vale ao ligar
  }

  // só a folga do liso mudou (Turbo liso ↔ Turbo rápido): vale já, sem ligar de novo. false: está desligado
  mudarLiso(lisoPct, lisoMax) {
    this.lisoPct = lisoPct;
    this.lisoMax = lisoMax;
    const s = this.s;
    if (!s) return false;
    s.lisoPct = lisoPct;
    s.lisoMax = Math.max(LISO_MIN, Math.min(LISO_MAX, Number(lisoMax) || LISO_MAX));
    s.alvo = Math.min(s.alvo, s.lisoMax);
    return true;
  }

  // a banda (kbps) que o socorro pede: uma fração do que chegava bem nos últimos segundos
  bandaDoSocorro(s) {
    const rx = s?.rxBons?.length ? Math.max(...s.rxBons) : null;
    return Math.round(Math.max(BANDA_PISO_KBPS, Math.min(6000, (rx || 5000) * PARADA_BANDA)));
  }

  // A imagem parou ou nunca veio: antes de desistir, uma vez, pede a quem compartilha para codificar lá com
  // menos banda, no mesmo canal (a versão antiga de lá também entende: recodificar). true: vai esperar.
  socorrer(s, motivo) {
    if (!this.socorro || s.socorreu || !s.pedido || s.canal.readyState !== 'open' || s.pedido.porFalha) return false;
    const agora = performance.now();
    const kbps = this.bandaDoSocorro(s);
    s.socorreu = true;
    s.inicio = agora;
    if (s.desenhou) s.desenhou = agora;
    Object.assign(s, { paradaEm: agora, filaLentaDesde: 0, fundoDesde: 0, janelaViagem: [], minimos: [] });
    this.onEvento?.('turbo: pedindo a imagem codificada lá com menos banda (antes de desistir)', { motivo, kbps, rxBom: s.rxBons?.length ? Math.max(...s.rxBons) : null });
    s.pedido = { ...s.pedido, recodificar: true, porFalha: true, socorro: true, bandaInicialKbps: kbps, tetoKbps: Math.round(kbps * 1.4) };
    try {
      s.canal.send(JSON.stringify(s.pedido));
    } catch {
      return false;
    }
    return true;
  }

  get ligado() { return !!this.s; }

  // turbo liso (ver LISO_MIN): pode trocar com o turbo ligado
  get liso() { return this._liso; }
  set liso(v) {
    this._liso = !!v;
    const s = this.s;
    if (s && !this._liso) {
      // sem o liso: o que estava esperando a vez vai embora (o próximo quadro já vai direto)
      for (const q of s.fila) q.frame.close();
      s.fila = [];
    }
  }

  // liga ou desliga o tratamento; false = a tela de agora não é WebGL, precisa ligar o turbo de novo
  comTratamento(v) {
    this.tratamento = !!v;
    return !this.s || !this.tratamento || !!this.s.realce;
  }

  // relógio de quem compartilha − o meu (pelo pong de menor ida e volta), ou null: o main.js mede com
  // ele a ida do controle sem a volta (que espera atrás da imagem no mesmo caminho)
  get dif() { return this.s?.dif ?? null; }

  async ligar(key, video, altura = 1080) {
    this.desligar();
    if (!temTurboRecebe()) return this.onFalhou?.('navegador');
    const dono = String(key).split('~')[0];
    const canal = this.abrir(dono, this.vidaMs);
    if (!canal) return this.onFalhou?.('conexao');
    canal.binaryType = 'arraybuffer';
    const tela = document.createElement('canvas');
    tela.className = 'turbo-tela';
    tela.hidden = true;
    video.after(tela);
    // a imagem tratada lá (no PC do jogo) não leva o realce daqui de novo: ficaria áspera
    const tratarLa = !!this.teste?.tratar;
    const realce = !tratarLa && (this.realce || (this.tratamento && !this.tratamentoLento)) ? Realce.criar(tela) : null;
    const s = {
      key, video, canal, tela, realce, nitidez: this.realce, alturaPedida: altura, ctx: realce ? null : tela.getContext('2d', { alpha: false, desynchronized: true }),
      dec: null, montando: null, ultimoId: 0, esperaChave: true, pedidoEm: 0, desenhou: 0, inicio: performance.now(),
      maiorId: 0, // o quadro mais novo de que chegou algum pedaço (vai no pedido de quadro-chave)
      fimChave: null, // quando o último quadro-chave terminou de chegar, no relógio de lá (a fila dele não conta)
      conta: { desenhados: 0, perdidos: 0, pedidos: 0, decMs: [], montagem: [], cod: [], ponta: [], viagem: [], bytes: 0, chaves: 0, chaveMax: 0, ultimo: performance.now() }, pendentes: new Map(),
      rtt: [], pingEm: 0,
      relogios: [], // { rtt, dif }: dos pongs com a hora de lá (versão 2)
      dif: null, // relógio de quem compartilha − o meu, do pong de menor ida e volta
      // o decodificador segurando quadros (segurando): 0 como veio, 1 SPS reescrito, 2 processador, 3 nada a fazer,
      // 4 de volta à placa porque o processador soltava a imagem verde (telaVerde)
      ajusteDec: this.processadorDeCara && !this.semProcessador ? 2 : 0,
      procDeCara: !!this.processadorDeCara && !this.semProcessador, // começou no processador sem a placa ter segurado (largarProcDeCara)
      spsReescrito: false, // o SPS foi reescrito já ao configurar (configurarDec)
      filaDec: [], // a fila do próprio decodificador (decodeQueueSize) a cada quadro: separa lento de segurando
      rxBytes: 0, rxEm: 0, // o que chegou desde o último aviso de fila (vai como rx para quem compartilha)
      // a fila medida, para quem compartilha (vigiar): viagens desde o último aviso, a menor de cada aviso
      janelaViagem: [], minimos: [], filaEm: 0, filaMs: null,
      filaLentaDesde: 0, // desde quando a fila medida passa de FILA_LENTA (vigiar)
      fundoDesde: 0, // desde quando a imagem está no menor tamanho com a fila acima de FILA_FUNDO (vigiar)
      // liso: quadros decodificados esperando a hora { frame, hora, info }; base: a menor diferença
      // (chegada − timestamp) por segundo, dos últimos 10 s; atrasos: quanto cada quadro veio depois da base
      fila: [], baseSeg: [], baseSegEm: 0, atrasos: [], alvo: LISO_INICIO, base: null, foraDaBase: 0,
      // ritmo na tela (ritmo.js) e o que explica cada travada (causa)
      ritmo: new Ritmo(), pintados: 0, vistos: 0, tsChegou: null, saltoLa: 0,
      ultimoPacote: 0, silencio: 0, silencioMax: 0, perdaEm: 0, chaveChegouEm: 0, esperouChave: null,
      caixa: [], // os últimos CAIXA quadros (caixaPreta)
      lisoConta: { atrasados: 0, trocados: 0, cheia: 0 },
    };
    s.vidaMs = this.vidaMs;
    s.h265 = !!this.h265;
    s.lisoPct = this.lisoPct;
    s.lisoMax = Math.max(LISO_MIN, Math.min(LISO_MAX, Number(this.lisoMax) || LISO_MAX));
    s.alvo = Math.min(s.alvo, s.lisoMax);
    this.s = s;
    // a volta da tela: o liso escolhe o quadro, e o ritmo vê se apareceu um novo
    const volta = (t) => {
      if (this.s !== s) return;
      this.volta(s, t);
      s.raf = requestAnimationFrame(volta);
    };
    s.raf = requestAnimationFrame(volta);
    // o AudioContext nasce aqui, antes de qualquer espera: ainda dentro do toque que ligou o modo
    // jogo (o iPhone só deixa tocar assim; senão, destrava no próximo toque — ver prepararSom)
    this.prepararSom(s, dono);
    const codecs = [];
    // com o H.265 pedido (presets de teste), ele vem primeiro: quem compartilha numa versão antiga escolhe o
    // primeiro que a placa codifica. De fábrica ele vai no fim da lista (a versão antiga continua no
    // H.264) e o "hevc" do pedido diz à versão nova que pode usar.
    const forcados = Array.isArray(this.codecsForcados) && this.codecsForcados.length ? this.codecsForcados.filter((c) => !this.semHevc || !ehHevc(c)) : null;
    // o teste da conexão decidiu o codec (H.265 só se este aparelho decodificou bem no teste)
    const doTeste = this.teste?.codec;
    const lista = doTeste === 'h265' && !this.hevcRuim ? [...(forcados || CODECS), ...CODECS_HEVC]
      : doTeste === 'h264' && !forcados ? CODECS
        : forcados || (this.semHevc || this.soH264 ? CODECS : s.h265 ? [...CODECS_HEVC, ...CODECS] : [...CODECS, ...CODECS_HEVC]);
    const diz = {};
    for (const codec of lista) {
      const r = await VideoDecoder.isConfigSupported({ codec, optimizeForLatency: true }).catch(() => null);
      diz[codec] = !!r?.supported;
      // forçados vão mesmo com o "não": há TV que diz sim e recusa, e pode haver a que diz não e aceita
      if (r?.supported || forcados) codecs.push(codec);
    }
    s.recodificar = !!this.recodificar;
    if (forcados || s.recodificar) this.onEvento?.('turbo: forma pedida', { codecs, isConfigSupported: diz, recodificar: s.recodificar, altura, aceleracoes: this.aceleracoes });
    s.hevcAqui = codecs.some(ehHevc);
    if (s.h265) this.onEvento?.(codecs.some(ehHevc) ? 'turbo: H.265 pedido' : 'turbo: este aparelho não decodifica H.265 (vai H.264)', { codecs });
    if (s.som) {
      const r = await AudioDecoder.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 }).catch(() => null);
      if (this.s === s && !r?.supported) this.pararSom(s, 'sem Opus');
    }
    if (this.s !== s) return;
    if (!codecs.length) return this.falhou('navegador');
    const falha = this.depoisDaFalha;
    s.pedido = { ligar: key, codecs, altura, versao: VERSAO, som: !!s.som, hevc: s.hevcAqui, ...(this.teste?.tetoKbps ? { teto: this.teste.tetoKbps } : {}), ...(this.teste?.livre ? { livre: true } : {}), ...(tratarLa ? { tratar: true } : {}), ...(s.recodificar ? { recodificar: true } : {}),
      ...(falha ? { recodificar: true, porFalha: true, socorro: true, bandaInicialKbps: falha.kbps, tetoKbps: Math.round(falha.kbps * 1.4) } : {}) };
    const ligar = () => canal.send(JSON.stringify(s.pedido));
    if (canal.readyState === 'open') ligar();
    else canal.addEventListener('open', ligar, { once: true });
    canal.onmessage = (e) => (typeof e.data === 'string' ? this.texto(s, e.data) : this.pedaco(s, e.data));
    canal.onclose = () => { if (this.s === s) this.falhou('conexao'); };
    s.vigia = setInterval(() => this.vigiar(s), 250);
    s.posicao = () => this.posicionar(s);
    addEventListener('resize', s.posicao);
    this.posicionar(s);
  }

  texto(s, txt) {
    let m;
    try {
      m = JSON.parse(txt);
    } catch {
      return;
    }
    if (m.erro) return this.falhou(m.erro);
    if (m.pong != null) {
      const volta = performance.now();
      const rtt = volta - m.pong;
      guardar(s.rtt, rtt, 15);
      // A hora de lá corresponde ao meio da ida e volta aqui. O pong que menos demorou é o que não
      // esperou atrás de imagem na fila: a diferença dele é a mais certa (erro de no máximo rtt/2).
      if (typeof m.t === 'number') {
        guardar(s.relogios, { rtt, dif: m.t - (m.pong + volta) / 2 }, 20);
        s.dif = s.relogios.reduce((a, b) => (b.rtt < a.rtt ? b : a)).dif;
      }
      return;
    }
    if (!m.cfg) return;
    // a mesma configuração que já está no decodificador: nada muda (reconfigurar faria esperar um quadro-chave)
    const c = s.cfgAtual;
    if (c && s.dec?.state === 'configured' && c.codec === m.cfg.codec && c.w === m.cfg.w && c.h === m.cfg.h && c.description === m.cfg.description && mesmaCor(c.cor, m.cfg.cor)) return;
    if (c?.codec !== m.cfg.codec) s.acelOk = undefined; // outro codec: a aceleração ainda não provou nada com ele
    s.cfgAtual = m.cfg;
    this.configurarDec(s);
  }

  // (Re)cria o decodificador com a última configuração de lá. Depois de um erro ele se fecha sozinho, e
  // a configuração só viria de novo com outro tamanho de imagem: um novo na hora, com a mesma, e o
  // quadro-chave pedido já traz a imagem de volta. Erro atrás de erro sem desenhar nada: vídeo normal.
  configurarDec(s) {
    const cfg = s.cfgAtual;
    if (!cfg) return;
    try {
      if (!s.dec || s.dec.state === 'closed') {
        s.dec = new VideoDecoder({
          output: (frame) => this.desenhar(s, frame),
          error: (err) => {
            console.warn('[turbo] decodificador', err);
            if (this.s !== s) return;
            s.dec = null;
            s.esperaChave = true;
            // a aceleração pedida não existe neste aparelho (TV LG webOS, Chrome 94: "Unsupported
            // configuration" com o isConfigSupported dizendo sim): tenta a próxima da lista
            if (this.largarProcDeCara(s, err) || this.proximaAceleracao(s, err)) {
              this.configurarDec(s);
              this.pedirChave(s, true);
              return;
            }
            if (this.recusouHevc(s, err)) return;
            s.errosDec = (s.errosDec || 0) + 1;
            if (s.errosDec > 5) return this.falhou('decodificador');
            this.configurarDec(s);
            this.pedirChave(s, true);
          },
        });
      }
      const [acel, nivel] = (s.ajusteDec === 2 ? 'prefer-software' : this.aceleracoes[s.acel || 0] || 'prefer-hardware').split('@');
      // "@nível" (TV, tv.js): o mesmo H.264 anunciado com outro nível no codec (2a = 4.2, 28 = 4.0). A placa
      // da LG recusou o "avc1.4d4032" (nível 5.0) do PS5; o vídeo normal, com o mesmo H.264, ela decodifica.
      const codec = nivel && /^avc1\.[0-9a-f]{6}$/i.test(cfg.codec) ? cfg.codec.slice(0, 9) + nivel : cfg.codec;
      const config = { codec, optimizeForLatency: true };
      if (acel !== 'no-preference') config.hardwareAcceleration = acel;
      const cor = corValida(cfg.cor);
      if (cor) config.colorSpace = cor;
      if (cfg.description) {
        const d = Uint8Array.from(atob(cfg.description), (c) => c.charCodeAt(0));
        // O SPS reescrito sempre, já de saída (era só depois de o decodificador segurar, e isso nunca
        // era percebido: ver segurando). Com a restrição que já existe, nada muda (null).
        const nova = ehHevc(cfg.codec) ? null : descricaoSemReordenar(d);
        s.spsReescrito = !!nova;
        config.description = nova || d;
      }
      s.dec.configure(config);
      s.esperaChave = true;
      s.saiuDoDec = 0; // quadros que saíram deste decodificador assim configurado (ver segurando)
      s.seguros = 0;
    } catch (err) {
      console.warn('[turbo] configurar', err);
      if (this.largarProcDeCara(s, err) || this.proximaAceleracao(s, err)) return this.configurarDec(s);
      if (this.recusouHevc(s, err)) return;
      this.falhou('decodificador');
    }
  }

  // Começou no processador (processadorDeCara) e ele errou antes de soltar o 1º quadro: volta à placa,
  // com o caminho de sempre (ela segurando de novo, segurando leva ao processador outra vez)
  largarProcDeCara(s, err) {
    if (!s.procDeCara || s.ajusteDec !== 2 || (s.saiuDoDec || 0) > 0) return false;
    s.procDeCara = false;
    s.ajusteDec = 0;
    try { if (s.dec && s.dec.state !== 'closed') s.dec.close(); } catch { /* já fechado */ }
    s.dec = null;
    this.onEvento?.('turbo: o processador recusou de cara, voltando à placa', { erro: String(err?.message || err).slice(0, 160) });
    return true;
  }

  // A imagem do turbo saiu verde (o /jogar olha a tela a cada ~2 s: jogar.js olharTurboVerde). Teste do Paulo
  // (2026-12-05 18:51, Android 10, Mali-G57, Samsung Internet): só no decodificador do processador, 20 de 46
  // amostras com metade da tela verde pura, sem nenhum quadro perdido; na placa e no vídeo normal, nada. A 1ª vez
  // pede um quadro-chave (um defeito de passagem some com ele); de novo em VERDE_DE_NOVO_MS, no processador,
  // volta à placa e não usa mais o processador (semProcessador). true: fez alguma coisa.
  telaVerde() {
    const s = this.s;
    if (!s || !s.dec) return false;
    const agora = performance.now();
    const proc = s.ajusteDec === 2;
    if (proc && s.verdeEm && agora - s.verdeEm < VERDE_DE_NOVO_MS) {
      s.verdeEm = 0;
      this.semProcessador = true;
      this.processadorDeCara = false;
      s.ajusteDec = 4;
      s.procDeCara = false;
      this.onEvento?.('turbo: o processador soltava a imagem verde — de volta à placa', { codec: s.cfgAtual?.codec ?? null, decMs: mediana(s.conta.decMs) });
      try { if (s.dec && s.dec.state !== 'closed') s.dec.close(); } catch { /* já fechado */ }
      s.dec = null;
      s.pendentes.clear();
      this.configurarDec(s);
      this.pedirChave(s, true);
      return true;
    }
    s.verdeEm = agora;
    this.onEvento?.('turbo: imagem verde, pedindo um quadro-chave', { processador: proc, codec: s.cfgAtual?.codec ?? null });
    s.esperaChave = true;
    this.pedirChave(s, true);
    return true;
  }

  // Nenhuma aceleração aceitou o H.265 (TV LG webOS com Chrome 120, teste de 2026-11-23 00:42: "Unsupported
  // configuration" nas três): liga de novo pedindo só H.264, em vez de esperar a desistência por falta de imagem
  recusouHevc(s, err) {
    const msg = String(err?.message || err);
    if (this.semHevc || !ehHevc(s.cfgAtual?.codec)) return false;
    if (!/unsupported configuration|not ?supported/i.test(msg) && err?.name !== 'NotSupportedError') return false;
    this.largarHevc(s, 'recusado');
    return true;
  }

  // Erro de configuração (o decodificador não existe com essa aceleração): passa para a próxima de
  // this.aceleracoes, se houver. A TV usa ['prefer-hardware', 'no-preference', 'prefer-software'].
  proximaAceleracao(s, err) {
    const msg = String(err?.message || err);
    // recusou a configuração, ou aceitou e errou antes de soltar o 1º quadro (o nível menor anunciado
    // pode passar no configure e falhar no quadro de verdade): também passa para a próxima
    const recusou = /unsupported configuration|not ?supported/i.test(msg) || err?.name === 'NotSupportedError';
    if (!recusou && (s.saiuDoDec || 0) > 0) return false;
    // Errou logo depois de um reset (fila jogada fora), com a aceleração que já vinha decodificando: não é
    // ela (2026-12-05, iPhone do João vitor: "Decoding task failed" e foi para o nível 4.2 sem precisar).
    // Recomeça com a mesma, pelo caminho de errosDec.
    if (!recusou && s.acelOk === (s.acel || 0)) return false;
    if ((s.acel || 0) >= this.aceleracoes.length - 1 || s.ajusteDec === 2) return false;
    s.acel = (s.acel || 0) + 1;
    try { if (s.dec && s.dec.state !== 'closed') s.dec.close(); } catch { /* já fechado */ }
    s.dec = null;
    this.onEvento?.(`turbo: decodificador recusou, tentando ${this.aceleracoes[s.acel]}`, { codec: s.cfgAtual?.codec ?? null, erro: msg.slice(0, 160) });
    return true;
  }

  // O decodificador está segurando quadros: depois de soltar o primeiro, continua com SEGURANDO ou mais
  // dentro por SEGURANDO_QUADROS quadros seguidos (o da placa no Chrome segurava 5 — 83 ms — com o SPS
  // sem VUI de um dos codificadores da NVIDIA; ver descricaoSemReordenar).
  // Um passo: o SPS reescrito, na placa ainda (medido: 0,3 ms e a mesma imagem) — hoje ele já vai
  // reescrito ao configurar (configurarDec), então quase sempre é o decodificador do processador (~2 ms
  // em 720p). O iPhone solta na hora: lá nada muda.
  async segurando(s) {
    if (s.trocandoDec || s.ajusteDec >= 2 || !s.cfgAtual) return;
    // Decodificador lento (cada quadro demorando) também deixa quadros lá dentro, e aí trocar para o
    // processador só piora: no relatório de 2026-11-05 00:43 o iPhone quente foi para o processador
    // (de 15 para 70 ms por quadro) e o turbo desistiu. Os dois se separam pela fila do próprio
    // decodificador: o lento junta pedidos esperando a vez (decodeQueueSize), o que segura aceita cada
    // quadro na hora e só solta o anterior quando chega o seguinte — e o tempo "decodificando" sobe
    // junto (5 quadros a 60 qps = 83 ms). A conta de antes (mediana acima de 12 ms = lento) confundia os
    // dois: no relatório de 2026-11-18 (lorrel, placa AMD) o decodificador segurou 85–88 ms a sessão
    // inteira e nunca foi corrigido. Medido (Chrome 157, RTX 3060 Ti, o SPS sem VUI do codificador D3D12):
    // segurando, fila 0 e 83,7 ms; reescrito, 0,2 ms. No Safari a fila dele não é garantida: lá vale a
    // conta de antes.
    const dec = mediana(s.conta.decMs);
    const fila = mediana(s.filaDec);
    const apple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
    // iPhone/iPad: nunca para o processador. O de lá solta na hora (o "segurando" é engano), e 1080p a
    // 60 no processador derrubava a página do Safari (relatório de 2026-11-19 12:47, Carlos: a troca e
    // a aba morreu junto).
    if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (apple && navigator.maxTouchPoints > 1)) return;
    if (fila == null || fila >= 2 || (apple && dec != null && dec > 12)) return;
    // H.265 que não seja o pedido de teste: volta ao H.264 em vez de ir para o processador
    if (ehHevc(s.cfgAtual.codec) && !s.h265) return this.largarHevc(s, 'segurando');
    s.trocandoDec = true;
    try {
      const cfg = s.cfgAtual;
      const d = cfg.description ? Uint8Array.from(atob(cfg.description), (c) => c.charCodeAt(0)) : null;
      // o SPS reescrito é só do H.264 (avcC); no H.265 vai direto para o processador. Já reescrito ao
      // configurar e segurando assim mesmo: o processador
      let passo = s.ajusteDec === 0 && !s.spsReescrito && d && !ehHevc(cfg.codec) && descricaoSemReordenar(d) ? 1 : 2;
      // o processador daqui já soltou imagem verde (telaVerde): segurando é melhor que verde
      if (passo === 2 && this.semProcessador) passo = 3;
      if (passo === 2) {
        const r = await VideoDecoder.isConfigSupported({ codec: cfg.codec, ...(d ? { description: d } : {}), optimizeForLatency: true, hardwareAcceleration: 'prefer-software' }).catch(() => null);
        if (this.s !== s) return;
        if (!r?.supported) passo = 3;
      }
      const presos = s.pendentes.size;
      s.ajusteDec = passo;
      this.onEvento?.(passo === 1 ? 'modo turbo: o decodificador segurava quadros, SPS sem espera' : passo === 2 ? 'modo turbo: o decodificador segurava quadros, decodificando no processador' : 'modo turbo: o decodificador segura quadros e não há outro', { presos });
      if (passo === 3) return;
      try { if (s.dec && s.dec.state !== 'closed') s.dec.close(); } catch { /* já fechado */ }
      s.dec = null;
      s.pendentes.clear();
      this.configurarDec(s);
      this.pedirChave(s, true);
    } finally {
      s.trocandoDec = false;
    }
  }

  // um pedaço de quadro: junta; quadro inteiro vai direto para o decodificador
  pedaco(s, buf) {
    if (buf.byteLength < CAB) return;
    s.conta.bytes += buf.byteLength;
    s.rxBytes += buf.byteLength;
    // o maior tempo sem nada chegando: o Wi-Fi parado (vai na causa da travada e no relatório)
    const agoraP = performance.now();
    if (s.ultimoPacote) {
      const sem = agoraP - s.ultimoPacote;
      if (sem > s.silencio) s.silencio = sem;
      if (sem > s.silencioMax) s.silencioMax = sem;
    }
    s.ultimoPacote = agoraP;
    const v = new DataView(buf);
    // versão 2: o cabeçalho traz a hora em que o quadro saiu da captura lá (quem compartilha antigo: 0)
    const v2 = v.getUint8(9) === VERSAO;
    const cab = v2 ? CAB2 : CAB;
    if (buf.byteLength < cab) return;
    const id = v.getUint32(0);
    const i = v.getUint16(4);
    const total = v.getUint16(6);
    if (id > s.maiorId) s.maiorId = id;
    let q = s.montando;
    if (!q || q.id !== id) {
      // começou outro quadro com o anterior incompleto (pedaço que perdeu a vez): ele se perdeu
      if (q) this.perdeu(s);
      if (id <= s.ultimoId && s.ultimoId - id < 1e6) return; // pedaço velho
      const lido = v2 ? v.getFloat64(20) : -1;
      q = s.montando = { id, total, chegaram: 0, partes: new Array(total), chave: v.getUint8(8) === 1, ts: v.getFloat64(12), t0: performance.now(), cod: v.getUint16(10) / 10, lido: lido >= 0 ? lido : null };
    }
    if (q.partes[i]) return;
    q.partes[i] = new Uint8Array(buf, cab);
    q.chegaram++;
    if (q.chegaram < q.total) return;
    s.montando = null;
    const chegou = performance.now();
    guardar(s.conta.montagem, chegou - q.t0);
    guardar(s.conta.cod, q.cod);
    let tam = 0;
    for (const p of q.partes) tam += p.length;
    if (q.chave) {
      s.conta.chaves++;
      s.conta.chaveMax = Math.max(s.conta.chaveMax, tam);
    }
    // da saída do codificador lá até o último pedaço aqui: a fila de envio + a rede
    let viagem = null;
    let atrasDaChave = q.chave;
    if (q.lido != null && s.dif != null) {
      viagem = chegou + s.dif - (q.lido + q.cod);
      guardar(s.conta.viagem, viagem);
      // A fila que um quadro-chave causa (ele é bem maior que um quadro comum, e os capturados enquanto
      // ele passava esperam atrás dele) vem da perda que o pediu, não da banda: fica fora da conta que
      // vai para quem compartilha cortar a banda (ajustarBanda). O relatório continua vendo tudo.
      atrasDaChave = q.chave || (s.fimChave != null && q.lido < s.fimChave);
      if (q.chave) s.fimChave = chegou + s.dif;
      if (!atrasDaChave) s.janelaViagem.push(viagem); // vai para quem compartilha a cada FILA_AVISO_MS (vigiar)
    }
    if (q.chave && s.perdaEm && !s.chaveChegouEm) {
      s.chaveChegouEm = chegou;
      s.esperouChave = Math.round(chegou - s.perdaEm); // da perda até o quadro-chave novo chegar inteiro
    }
    // quanto o timestamp de lá andou desde o quadro inteiro anterior: bem mais que 1/60 s = quadros que
    // quem compartilha não mandou (pulados na fila ou captura parada; ver causa)
    const tsMs = q.ts / 1000;
    if (s.tsChegou != null && tsMs > s.tsChegou && tsMs - s.tsChegou > s.saltoLa) s.saltoLa = tsMs - s.tsChegou;
    s.tsChegou = tsMs;
    if (s.caixa.length >= CAIXA) s.caixa.shift();
    const reg = { c: chegou, id: q.id, ts: q.ts / 1000, k: q.chave ? 1 : 0, kb: Math.round(tam / 102.4) / 10, mont: Math.round(chegou - q.t0), v: viagem != null ? Math.round(viagem) : null, d: null, m: null };
    s.caixa.push(reg);
    // faltou um quadro inteiro no meio: os de depois não decodificam sem ele
    if (!q.chave && q.id !== s.ultimoId + 1) this.perdeu(s);
    s.ultimoId = q.id;
    if (q.chave) s.esperaChave = false;
    // esperando um quadro-chave e chegou outro: pede (sem esperar o vigia)
    else if (s.esperaChave) this.pedirChave(s);
    if (s.esperaChave || !s.dec || s.dec.state !== 'configured') return;
    const dados = new Uint8Array(tam);
    let o = 0;
    for (const p of q.partes) { dados.set(p, o); o += p.length; }
    // O decodificador já soltou quadros e continua com SEGURANDO ou mais dentro, quadro após quadro:
    // está guardando (segurando). Antes do primeiro sair não conta — ligar a placa demora um pouco.
    s.seguros = s.saiuDoDec > 0 && s.pendentes.size >= SEGURANDO ? (s.seguros || 0) + 1 : 0;
    if (s.seguros >= SEGURANDO_QUADROS) {
      s.seguros = 0;
      // logo depois de a página ficar parada, os quadros se acumulam por isso, não pelo decodificador
      if (performance.now() - (s.paradaEm || -1e9) > PARADA_GRACA_MS) this.segurando(s);
    }
    // um decodificador rápido com a fila cheia é rajada (a rede parou e entregou tudo junto): ele esvazia sozinho
    const decMs = mediana(s.conta.decMs);
    if ((s.dec.decodeQueueSize ?? 0) > limiteFilaDec(decMs)) {
      s.conta.decAtrasou = (s.conta.decAtrasou || 0) + 1;
      if (performance.now() - (s.decAtrasouEm || 0) > 5000) {
        s.decAtrasouEm = performance.now();
        this.onEvento?.('turbo: o decodificador daqui não dá conta — fila jogada fora', { fila: s.dec.decodeQueueSize, vezes: s.conta.decAtrasou, decMs: mediana(s.conta.decMs) });
      }
      try { s.dec.reset(); } catch { /* fechado */ }
      s.pendentes.clear();
      this.configurarDec(s); // reset deixa "unconfigured": a mesma configuração de novo, à espera da chave
      this.pedirChave(s, true);
      return;
    }
    try {
      s.pendentes.set(q.ts, { t: chegou, lido: q.lido, chaveAtrasou: atrasDaChave, reg });
      guardar(s.filaDec, s.dec.decodeQueueSize ?? 0, 60); // segurando: lento junta pedidos aqui, o que segura não
      s.dec.decode(new EncodedVideoChunk({ type: q.chave ? 'key' : 'delta', timestamp: q.ts, data: dados }));
    } catch (err) {
      console.warn('[turbo] decodificar', err);
      this.perdeu(s);
    }
  }

  perdeu(s) {
    s.conta.perdidos++;
    // a 1ª perda desde o último quadro-chave: dela até a imagem voltar é o tempo esperando o quadro-chave
    if (!s.perdaEm || s.chaveChegouEm) {
      s.perdaEm = performance.now();
      s.chaveChegouEm = 0;
      s.esperouChave = null;
    }
    if (s.caixa.length) s.caixa[s.caixa.length - 1].perdeu = 1;
    s.montando = null;
    s.esperaChave = true;
    this.pedirChave(s);
  }

  pedirChave(s, ja = false) {
    const agora = performance.now();
    if (!ja && agora - s.pedidoEm < PEDIR_CHAVE_MS) return;
    s.pedidoEm = agora;
    s.conta.pedidos++;
    // desde: o quadro mais novo de que chegou alguma coisa. Lá, um quadro-chave mais novo que isso e
    // recente está a caminho, e o pedido repetido não gera outro (TurboEnvio.pedidoDeChave)
    try { s.canal.send(JSON.stringify({ chave: true, desde: s.maiorId })); } catch { /* canal fechou */ }
  }

  // ---------------------------------------------------------------- som
  // O tocador do som do turbo: AudioContext (latência "interactive") → AudioWorklet → volume (o do
  // vídeo da tela: o mesmo controle e o mesmo "mudo" de sempre) → alto-falante. Sem o que precisa,
  // ou sem o canal: fica o som do WebRTC.
  prepararSom(s, dono) {
    if (!temSomRecebe()) return;
    const canal = this.abrirSom?.(dono);
    if (!canal) return;
    canal.binaryType = 'arraybuffer';
    let ctx;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      try {
        ctx = new AC({ latencyHint: 'interactive', sampleRate: 48000 });
      } catch {
        ctx = new AC({ latencyHint: 'interactive' });
      }
    } catch (err) {
      console.warn('[turbo] som: AudioContext', err);
      try { canal.close(); } catch { /* já fechado */ }
      return;
    }
    const som = {
      canal, ctx, no: null, ganho: ctx.createGain(), dec: null, cfg: null, ultimoSeq: 0, chegouEm: 0, errosDec: 0,
      estado: null, // o último aviso do tocador (nivelMs, alvoMs, faltas, descartes, tocando)
      calada: null, // a trilha de som do WebRTC que eu calei (volta no fim)
      ativo: false,
      conta: { pacotes: 0, bytes: 0, perdidos: 0, atrasados: 0, viagem: [], faltas: 0, descartes: 0 },
    };
    s.som = som;
    som.ganho.connect(ctx.destination);
    // o navegador barrou o som (sem toque ainda): o próximo toque ou tecla destrava
    som.destravar = () => { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); };
    for (const ev of ['pointerdown', 'keydown', 'touchend']) addEventListener(ev, som.destravar, true);
    som.destravar();
    canal.onmessage = (e) => { if (typeof e.data !== 'string') this.somPacote(s, som, e.data); };
    urlWorklet ??= URL.createObjectURL(new Blob([SOM_WORKLET], { type: 'text/javascript' }));
    ctx.audioWorklet.addModule(urlWorklet).then(() => {
      if (s.som !== som) return;
      som.no = new AudioWorkletNode(ctx, 'turbo-som', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      som.no.port.onmessage = (e) => { som.estado = e.data; };
      if (this.somCurto) som.no.port.postMessage({ curto: true });
      som.no.connect(som.ganho);
    }).catch((err) => {
      console.warn('[turbo] som: tocador', err);
      if (s.som === som) this.pararSom(s, 'tocador');
    });
  }

  somPacote(s, som, buf) {
    if (s.som !== som || !som.no || buf.byteLength <= SOM_CAB) return;
    const v = new DataView(buf);
    const seq = v.getUint32(0);
    const hz = v.getUint32(4);
    const canais = v.getUint8(8);
    const ts = v.getFloat64(12);
    const lido = v.getFloat64(20);
    const c = som.conta;
    c.pacotes++;
    c.bytes += buf.byteLength;
    // canal sem ordem: um pacote que chegou depois do seguinte já não serve
    if (som.ultimoSeq && seq <= som.ultimoSeq && som.ultimoSeq - seq < 1e6) { c.atrasados++; return; }
    if (som.ultimoSeq && seq > som.ultimoSeq + 1) c.perdidos += seq - som.ultimoSeq - 1;
    som.ultimoSeq = seq;
    som.chegouEm = performance.now();
    if (s.dif != null) guardar(c.viagem, som.chegouEm + s.dif - lido);
    const cfg = `${hz}/${canais}`;
    try {
      if (!som.dec || som.dec.state === 'closed' || som.cfg !== cfg) {
        if (!som.dec || som.dec.state === 'closed') {
          som.dec = new AudioDecoder({
            output: (data) => this.tocarSom(som, data),
            error: (err) => {
              console.warn('[turbo] decodificador de som', err);
              som.dec = null;
              if (++som.errosDec > 5 && s.som === som) this.pararSom(s, 'decodificador');
            },
          });
        }
        som.dec.configure({ codec: 'opus', sampleRate: hz, numberOfChannels: canais });
        som.cfg = cfg;
      }
      som.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: ts, data: new Uint8Array(buf, SOM_CAB) }));
    } catch (err) {
      console.warn('[turbo] som: decodificar', err);
    }
  }

  tocarSom(som, data) {
    try {
      if (!som.no) return;
      const n = data.numberOfFrames;
      const canais = [];
      for (let i = 0; i < Math.min(2, data.numberOfChannels); i++) {
        const p = new Float32Array(n);
        data.copyTo(p, { planeIndex: i, format: 'f32-planar' });
        canais.push(p);
      }
      som.errosDec = 0;
      som.no.port.postMessage({ canais, hz: data.sampleRate }, canais.map((p) => p.buffer));
    } catch (err) {
      console.warn('[turbo] som: tocar', err);
    } finally {
      data.close();
    }
  }

  // A cada volta do vigia: o volume segue o do vídeo que toca o som da tela, e o som do WebRTC fica
  // calado só enquanto o do turbo está tocando de verdade (som destravado, pacotes chegando, tocador
  // cheio). Sem esse vídeo (a tela saindo do ar), o turbo não assume: o WebRTC continua.
  // Bug de 2026-11-08: o volume vinha de s.video, o #focus-video (só a imagem, mudo no index.html) —
  // o ganho ficava em 0 e a trilha do WebRTC era calada: entrar no modo jogo com o turbo tirava o som.
  vigiarSom(s) {
    const som = s.som;
    if (!som) return;
    const v = this.somDaTela?.(s.key) || null;
    // Celular com a tela travada: o Android/iPhone desacelera a página, os pacotes do canal chegam em
    // rajadas e o tocador (30–80 ms de folga) fica sem som a cada pouco — picotava ouvindo a dublagem
    // com o celular travado (2026-11-27). O som do WebRTC toca fora da página, com o buffer dele: vale ele.
    const escondida = this.somEscondidoWebrtc && typeof document !== 'undefined' && document.hidden;
    const vol = escondida || !v || v.muted ? 0 : Math.min(1, Math.max(0, this.volume ? Number(this.volume()) || 0 : v.volume));
    if (Math.abs(som.ganho.gain.value - vol) > 0.005) som.ganho.gain.setTargetAtTime(vol, som.ctx.currentTime, 0.02);
    // Para ligar, o tocador tem que estar tocando; depois, só os pacotes parando por SOM_PARADO_MS
    // devolvem o som ao WebRTC. Uma falha curta (o tocador enchendo de novo) não troca: no teste com
    // Wi-Fi ruim, trocar a cada falha alternava os dois sons, com atrasos diferentes.
    const chegando = !escondida && !!v && som.ctx.state === 'running' && !!som.no && performance.now() - som.chegouEm < SOM_PARADO_MS;
    // Trocando sem parar (2026-12-05, PC sem aceleração de vídeo do Matheus_yuri: 74 trocas turbo↔WebRTC numa sessão,
    // a página parando a cada pouco): 3 quedas do som do turbo em 60 s seguram o WebRTC por 60 s.
    const agora = performance.now();
    const segura = agora < (som.seguraAte || 0);
    const ativo = chegando && !segura && (som.ativo || !!som.estado?.tocando);
    if (som.ativo && !ativo && !segura) {
      som.quedas = (som.quedas || []).filter((t) => agora - t < 60_000);
      som.quedas.push(agora);
      if (som.quedas.length >= 3) {
        som.seguraAte = agora + 60_000;
        som.quedas = [];
        this.onEvento?.('modo turbo: o som do turbo caiu 3 vezes em 1 min — fica no WebRTC por 1 min');
      }
    }
    const trilha = (v || s.video).srcObject?.getAudioTracks?.()[0] || null;
    // a conexão trocou a trilha: a antiga volta como estava
    if (som.calada && som.calada !== trilha) { som.calada.enabled = true; som.calada = null; }
    if (ativo && trilha && !som.calada) {
      if (trilha.enabled) { trilha.enabled = false; som.calada = trilha; }
    } else if (!ativo && som.calada) {
      som.calada.enabled = true;
      som.calada = null;
    }
    if (ativo !== som.ativo) {
      som.ativo = ativo;
      this.onEvento?.(ativo ? 'modo turbo: som pelo turbo' : 'modo turbo: som pelo WebRTC (o do turbo parou)', { contexto: som.ctx.state, nivelMs: som.estado ? Math.round(som.estado.nivelMs) : null });
    }
  }

  pararSom(s, motivo = null) {
    const som = s.som;
    if (!som) return;
    s.som = null;
    if (som.calada) som.calada.enabled = true;
    for (const ev of ['pointerdown', 'keydown', 'touchend']) removeEventListener(ev, som.destravar, true);
    try { som.canal.close(); } catch { /* já fechado */ }
    try { if (som.dec && som.dec.state !== 'closed') som.dec.close(); } catch { /* já fechado */ }
    try { som.no?.disconnect(); } catch { /* já solto */ }
    som.ctx.close().catch(() => {});
    if (motivo) this.onEvento?.('modo turbo: som de volta ao WebRTC', { motivo });
  }

  // Saiu um quadro do decodificador: sem o liso, vai para a tela na hora; com o liso, espera a hora
  // dele na fila (volta escolhe a cada volta da tela).
  desenhar(s, frame) {
    if (this.s !== s) return void frame.close();
    const agora = performance.now();
    const p = s.pendentes.get(frame.timestamp);
    if (p) {
      s.pendentes.delete(frame.timestamp);
      guardar(s.conta.decMs, agora - p.t);
      if (p.reg) p.reg.d = Math.round(agora - p.t);
    }
    if (s.pendentes.size > 30) s.pendentes.clear();
    s.saiuDoDec = (s.saiuDoDec || 0) + 1;
    s.acelOk = s.acel || 0; // esta aceleração já decodificou aqui (ver proximaAceleracao)
    s.errosDec = 0;
    // A tela está lenta (poucas voltas por segundo: ver Ritmo.lenta): esperar a volta só atrasa e joga
    // quadros fora. Vai direto, como sem o liso, até a tela voltar ao normal.
    const lenta = s.ritmo.lenta;
    if (lenta !== !!s.lisoPausado) {
      s.lisoPausado = lenta;
      this.onEvento?.(lenta ? 'turbo liso pausado: a tela do aparelho está lenta' : 'turbo liso de volta: a tela voltou ao normal', { voltasMs: Math.round(s.ritmo.brutas.reduce((a, b) => a + b, 0) / s.ritmo.brutas.length) });
      if (lenta) {
        for (const q of s.fila) q.frame.close();
        s.fila = [];
      }
    }
    if (!this._liso || lenta) return void this.pintar(s, frame, p);
    // a hora deste quadro: o timestamp (µs, relógio da captura lá) + a base + a folga
    const ts = frame.timestamp / 1000;
    const dif = agora - ts;
    this.medirBase(s, dif, agora, p?.chaveAtrasou);
    const hora = ts + s.base + s.alvo;
    s.fila.push({ frame, hora, p });
    // fila cheia (o decodificador do iPhone tem poucos quadros): o mais velho sai sem aparecer
    while (s.fila.length > LISO_FILA) {
      s.fila.shift().frame.close();
      s.lisoConta.cheia++;
      s.ritmo.invisivel();
    }
  }

  // A base (a menor diferença chegada − timestamp: o caminho mais rápido, com a diferença dos relógios
  // dentro) e a folga (alvo): o p95 de quanto os quadros vieram depois da base nos últimos ~2 s.
  medirBase(s, dif, agora, chaveAtrasou) {
    // relógios/timestamps que pularam (quem compartilha recomeçou a captura): recomeça a conta
    if (s.base != null && Math.abs(dif - s.base) > 1000) {
      if (++s.foraDaBase > 10) { s.base = null; s.baseSeg = []; s.atrasos = []; s.foraDaBase = 0; }
    } else s.foraDaBase = 0;
    const seg = Math.floor(agora / 1000);
    if (seg !== s.baseSegEm || !s.baseSeg.length) {
      s.baseSegEm = seg;
      s.baseSeg.push(dif);
      if (s.baseSeg.length > 10) s.baseSeg.shift();
    } else if (dif < s.baseSeg[s.baseSeg.length - 1]) s.baseSeg[s.baseSeg.length - 1] = dif;
    s.base = Math.min(...s.baseSeg);
    if (chaveAtrasou) return;
    guardar(s.atrasos, dif - s.base, 120);
    if (s.atrasos.length < 20) return;
    const teto = s.lisoMax ?? LISO_MAX;
    let conta = s.atrasos;
    if (this.lisoSoluco) {
      const cabem = s.atrasos.filter((a) => a <= teto);
      if (cabem.length >= s.atrasos.length * (1 - LISO_SOLUCO)) conta = cabem;
    }
    const p95 = Math.min(teto, Math.max(LISO_MIN, pct(conta, s.lisoPct ?? LISO_PCT) + 2));
    // sobe na hora, desce devagar (um tremido que passou pode voltar)
    s.alvo = p95 > s.alvo ? p95 : s.alvo + (p95 - s.alvo) * 0.02;
  }

  // A cada volta da tela: com o liso, vai um quadro da fila (o mais velho que já está na hora). Depois,
  // se apareceu quadro novo desde a última volta, o ritmo marca.
  volta(s, t) {
    s.ritmo.volta(t);
    if (s.fila.length) {
      const agora = performance.now();
      const meia = s.ritmo.vsyncMs / 2;
      // quantos já estão na hora
      let n = 0;
      while (n < s.fila.length && s.fila[n].hora <= agora + meia) n++;
      // Um quadro que chegou atrasado ainda aparece (uma volta depois), e os seguintes vão uma volta
      // atrás; só com LISO_ATRAS ou mais na hora ao mesmo tempo o mais velho sai, para alcançar.
      // Jogar fora o atrasado (como era) virava quadro repetido + quadro pulado a cada atraso.
      // Atrás há LISO_ALCANCAR quadros seguidos (com a captura a 60 cravados, nunca sobra uma volta
      // para alcançar sozinho): pula um, uma vez, para voltar à hora.
      const alcancar = n >= 2 && s.atrasSeguidos >= LISO_ALCANCAR;
      while (n > LISO_ATRAS || (alcancar && n > 1)) {
        s.fila.shift().frame.close();
        s.lisoConta.trocados++;
        s.ritmo.invisivel();
        s.atrasSeguidos = 0;
        n--;
      }
      if (n > 0) {
        const q = s.fila.shift();
        const atras = agora - q.hora > meia;
        s.atrasSeguidos = atras ? (s.atrasSeguidos || 0) + 1 : 0;
        if (atras) s.lisoConta.atrasados++;
        this.pintar(s, q.frame, q.p);
      }
    }
    const novos = s.pintados - s.vistos;
    if (novos > 0) {
      s.vistos = s.pintados;
      if (novos > 1) s.ritmo.invisivel(novos - 1);
      s.ritmo.marcar(t, (ms) => this.causa(s, t, ms));
      s.silencio = 0;
      s.saltoLa = 0;
    }
  }

  // Por que a imagem ficou ms parada antes do quadro que apareceu em t. Na ordem: um quadro se perdeu
  // e esperou o quadro-chave; quem compartilha não mandou (quadros pulados lá: o timestamp pulou junto);
  // nada chegou pela rede (Wi-Fi parado); o decodificador demorou; senão, foi aqui (página ocupada).
  causa(s, t, ms) {
    const r = { silencioMs: Math.round(s.silencio), pulouLaMs: Math.round(s.saltoLa) };
    const ult = s.caixa.length ? s.caixa[s.caixa.length - 1] : null;
    if (ult?.v != null) r.viagemMs = ult.v;
    if (s.perdaEm && s.perdaEm >= t - ms - 20) return { causa: 'perda: esperou o quadro-chave', esperouChaveMs: s.esperouChave, ...r };
    if (s.saltoLa >= ms * 0.6) return { causa: 'lá: quadros não mandados (fila ou captura)', ...r };
    if (s.silencio >= ms * 0.6) return { causa: 'rede: nada chegou (Wi-Fi parado)', ...r };
    if (ult?.d != null && ult.d > ms * 0.5) return { causa: 'decodificador', decMs: ult.d, ...r };
    if (ult?.v != null && ult.v > ms * 0.5) return { causa: 'rede: quadro atrasado', ...r };
    return { causa: 'aqui: a página ou a tela demorou', ...r };
  }

  pintar(s, frame, p) {
    try {
      // A área visível (visibleRect) é a imagem de verdade: o H.265 decodifica um quadro maior (a "janela"
      // de corte do HEVC, em múltiplos de 64). displayWidth/Height já a descontam, mas tomá-la direto
      // evita o zoom em placas que não cortam sozinhas (ver Realce.desenhar e o drawImage abaixo).
      const vr = frame.visibleRect;
      const w = vr?.width || frame.displayWidth;
      const h = vr?.height || frame.displayHeight;
      if (s.tela.width !== w || s.tela.height !== h) {
        s.tela.width = w;
        s.tela.height = h;
      }
      if (s.realce) {
        try {
          const trat = this.tratamento && !this.tratamentoLento && s.realce.relogio ? TRATAMENTO : null; // sem o relógio não dá para proteger a placa lenta
          s.realce.desenhar(frame, w, h, s.nitidez ? this.realceForca : 0, trat);
          if (trat && s.realce.custoMs > GPU_LENTA_MS) {
            this.tratamentoLento = true;
            this.onEvento?.('turbo: tratamento de imagem desligado (placa lenta)', { gpuMs: Math.round(s.realce.custoMs * 10) / 10 });
          }
        } catch (err) {
          // a placa não aceitou: a tela volta ao desenho comum (um canvas novo: o de WebGL não vira 2D)
          console.warn('[turbo] realce', err);
          this.onEvento?.('turbo: realce de nitidez desligado (a placa não aceitou)', { erro: String(err?.message || err) });
          this.trocarTela2d(s);
        }
      }
      // o desenho comum já pega a imagem visível (o VideoFrame se desenha nela); o canvas em w×h a mostra
      if (!s.realce) s.ctx.drawImage(frame, 0, 0, w, h);
      s.pintados++;
      s.conta.desenhados++;
      s.desenhou = performance.now();
      if (p?.reg) p.reg.m = Math.round(s.desenhou - p.reg.c);
      // da captura lá até desenhado aqui (codificação, fila, rede, montagem, decodificação, liso)
      if (p?.lido != null && s.dif != null) guardar(s.conta.ponta, s.desenhou + s.dif - p.lido);
      if (s.tela.hidden) {
        s.tela.hidden = false;
        this.posicionar(s);
      }
      // quem quer olhar a imagem (os avisos de botão do /jogar, avisos-botoes-tela.js) clona se quiser
      this.espiar?.(frame);
    } finally {
      frame.close();
    }
  }

  // Os últimos CAIXA_MS, quadro a quadro, para o relatório (quem joga marcou "engasgou"): quando chegou
  // (ms antes de agora), id, timestamp de lá (ms, relativo ao primeiro), quadro-chave, tamanho (KB),
  // montagem, viagem, decodificação, chegada→tela (m; null = não apareceu) e perdeu (faltou o de antes).
  caixaPreta() {
    const s = this.s;
    if (!s) return null;
    const agora = performance.now();
    const q = s.caixa.filter((r) => agora - r.c <= CAIXA_MS);
    const ts0 = q.length ? q[0].ts : 0;
    return {
      liso: this._liso, alvoMs: Math.round(s.alvo * 10) / 10,
      quadros: q.map((r) => ({ ...r, c: -Math.round(agora - r.c), ts: Math.round((r.ts - ts0) * 10) / 10 })),
    };
  }

  trocarTela2d(s) {
    const nova = document.createElement('canvas');
    nova.className = 'turbo-tela';
    nova.hidden = s.tela.hidden;
    nova.width = s.tela.width;
    nova.height = s.tela.height;
    s.tela.replaceWith(nova);
    s.tela = nova;
    s.realce = null;
    s.ctx = nova.getContext('2d', { alpha: false, desynchronized: true });
    this.posicionar(s);
  }

  // O H.265 daqui não serve: o decodificador segura quadros (o turbo trocaria para o processador, lento
  // em 1080p) ou demora mais que HEVC_LENTO_MS por quadro. Até recarregar, só H.264 — e o turbo liga de
  // novo agora, pedindo H.264 (quem compartilha codifica lá ou repassa o PS5 em H.264).
  largarHevc(s, motivo) {
    if (this.semHevc || this.s !== s) return;
    this.semHevc = true;
    this.hevcRuim = true; // nem o teste da conexão o escolhe mais
    this.onEvento?.('turbo: H.265 largado (este aparelho decodifica mal) — H.264 de novo', { motivo, decMs: mediana(s.conta.decMs) });
    setTimeout(() => { if (this.s === s) this.ligar(s.key, s.video, s.alturaPedida); }, 0);
  }

  // o canvas fica exatamente onde o vídeo está (mesma caixa e mesmas margens: object-fit cuida do resto)
  posicionar(s) {
    const v = s.video;
    const cs = getComputedStyle(v);
    Object.assign(s.tela.style, {
      left: `${v.offsetLeft}px`, top: `${v.offsetTop}px`, width: `${v.offsetWidth}px`, height: `${v.offsetHeight}px`,
      padding: cs.padding, objectFit: cs.objectFit || 'contain',
    });
  }

  vigiar(s) {
    if (this.s !== s) return;
    const agora = performance.now();
    this.posicionar(s);
    if (!s.h265 && ehHevc(s.cfgAtual?.codec) && s.conta.decMs.length >= 30 && agora - s.inicio > 4000 && mediana(s.conta.decMs) > HEVC_LENTO_MS) {
      return this.largarHevc(s, 'lento');
    }
    this.vigiarSom(s);
    // A própria página parou (o vigia, que é de 250 ms, ficou mais de 1 s sem rodar) ou a tela está
    // lenta: a imagem parada e a fila "cheia" vêm daí, não da conexão. No teste de 2026-11-05 01:09 a
    // página do iPhone parou ~6 s, o turbo desistiu ("lento") e o vídeo normal levou mais 8 s para
    // voltar. Agora espera PARADA_GRACA_MS depois que ela volta, e pede um quadro-chave se faltar.
    // Página escondida (outro app, tela travada ouvindo o jogo) conta como parada o tempo todo: o
    // aparelho não desenha, a fila não baixa e nada disso é a conexão. Relatório do Bruno (2026-12-02
    // 21:23): o celular ficou escondido e o turbo desistiu pela fila no fundo, depois 4 vezes "sem imagem"
    // (12 s cada, sem desenhar) e ficou no vídeo normal até o fim. O Chrome escondido roda o vigia a cada
    // ~1 s, bem no limite dos 750 ms, por isso a parada sozinha não pegava.
    const escondida = typeof document !== 'undefined' && document.hidden;
    const passou = s.vigiouEm ? agora - s.vigiouEm : 0;
    const vigiaAtrasou = passou ? passou - 250 : 0;
    s.vigiouEm = agora;
    if (escondida || vigiaAtrasou > 750 || s.ritmo.parada) {
      if (escondida) s.inicio += passou; // o tempo escondido não conta para o "sem imagem"
      else if (vigiaAtrasou > 750) {
        this.onEvento?.('turbo: a página ficou parada (não é a conexão)', { ms: Math.round(vigiaAtrasou + 250) });
        s.inicio += vigiaAtrasou;
      }
      s.paradaEm = agora;
      if (s.desenhou) s.desenhou = Math.max(s.desenhou, agora);
      s.filaLentaDesde = 0;
      s.fundoDesde = 0;
      s.janelaViagem = [];
      if (s.esperaChave && !escondida) this.pedirChave(s, true);
    }
    const graca = agora - (s.paradaEm || -1e9) < PARADA_GRACA_MS;
    // nada apareceu: este aparelho/PC não deu conta — vídeo normal de volta
    if (!graca && !s.desenhou && agora - s.inicio > (this.semImagemMs || SEM_IMAGEM_MS)) return this.desistir(s, 'sem-imagem');
    // a imagem parou ou a fila não para de crescer: a conexão não aguenta (ver PAROU_MS). Parou só
    // conta com quadro a caminho (chegando aos pedaços ou à espera do quadro-chave): tela parada lá não
    // manda quadro nenhum, e aí não é a conexão.
    const aCaminho = s.esperaChave || s.montando;
    if (!graca && aCaminho && s.desenhou && agora - s.desenhou > PAROU_MS && s.canal.readyState === 'open') return this.desistir(s, 'lento');
    if (!graca && s.filaLentaDesde && agora - s.filaLentaDesde > FILA_LENTA_MS) return this.desistir(s, 'lento');
    // semFundo: nesta sessão o vídeo normal já saiu pior que isso (TurboVolta.fundoNaoVale, turbo-auto.js)
    if (!graca && !this.semFundo && s.fundoDesde && agora - s.fundoDesde > FILA_FUNDO_MS) {
      this.onEvento?.('turbo: no menor tamanho e a fila não baixa — vídeo normal', { altura: s.tela?.height || null, filaMs: s.filaMs });
      return this.falhou('lento', true);
    }
    // parado esperando um quadro-chave que não veio (o pedido se perdeu): pede de novo
    if (s.esperaChave && agora - s.pedidoEm > 500) this.pedirChave(s);
    if (agora - s.pingEm > PING_MS && s.canal.readyState === 'open') {
      s.pingEm = agora;
      try { s.canal.send(JSON.stringify({ ping: agora })); } catch { /* fechou */ }
    }
    // A fila medida aqui vai para quem compartilha, que ajusta a banda por ela (TurboEnvio.ajustarBanda):
    // o p90 da viagem desde o último aviso e a menor dos últimos ~10 s (a menor de cada aviso, 20 avisos)
    if (agora - s.filaEm >= FILA_AVISO_MS && s.janelaViagem.length >= 5 && s.canal.readyState === 'open') {
      s.filaEm = agora;
      const v = s.janelaViagem;
      s.janelaViagem = [];
      guardar(s.minimos, Math.min(...v), 20);
      const base = Math.min(...s.minimos);
      const p90 = pct(v, 0.9);
      s.filaMs = Math.round(Math.max(0, p90 - base) * 10) / 10;
      if (s.filaMs <= FILA_LENTA) s.filaLentaDesde = 0;
      else if (!s.filaLentaDesde) s.filaLentaDesde = agora;
      const noFundo = s.tela?.height > 0 && s.tela.height <= ALTURA_FUNDO && s.filaMs > FILA_FUNDO;
      if (!noFundo) s.fundoDesde = 0;
      else if (!s.fundoDesde) s.fundoDesde = agora;
      // rx: o que chegou desde o aviso anterior (kbps = bytes × 8 / ms). Com a fila crescendo lá, é a banda
      // que a rede leva, e a banda de lá vai direto para perto dela (decidirBanda)
      const rx = s.rxEm ? Math.round((s.rxBytes * 8) / Math.max(1, agora - s.rxEm)) : null;
      s.rxBytes = 0;
      s.rxEm = agora;
      s.rxKbps = rx;
      if (rx && s.filaMs <= FILA_REPASSE) guardar((s.rxBons ??= []), rx, 16); // os últimos ~8 s bons (socorrer)
      try { s.canal.send(JSON.stringify({ fila: { p90, base: Math.round(base * 10) / 10, rx } })); } catch { /* fechou */ }
    }
  }

  // a conexão não deu conta: primeiro o socorro (uma vez); não serviu, vídeo normal
  desistir(s, motivo) {
    if (this.socorrer(s, motivo)) return;
    this.falhou(motivo);
  }

  // fundo: no menor tamanho com a fila alta (vigiar, FILA_FUNDO)
  falhou(motivo, fundo = false) {
    const s = this.s;
    if (s) {
      s.bandaFalha = this.bandaDoSocorro(s);
      const c = s.cfgAtual;
      this.ultimaFalha = {
        motivo, ...(fundo ? { fundo: true } : {}), bandaKbps: s.bandaFalha, socorreu: !!s.socorreu, ms: Math.round(performance.now() - s.inicio),
        cfg: c ? `${c.codec} ${c.w}×${c.h}${c.description ? '' : ' sem description'}` : null, // nulo: a configuração nem chegou
        kb: Math.round(s.conta.bytes / 1024), // o que chegou pelo canal
        saiuDoDec: s.saiuDoDec || 0, desenhados: s.conta.desenhados,
        aceleracao: this.aceleracoes[s.acel || 0] || null, decoder: s.dec?.state ?? null, errosDec: s.errosDec || 0,
        canal: s.canal?.readyState ?? null,
      };
    }
    this.desligar();
    if (s) this.onFalhou?.(motivo);
  }

  desligar() {
    const s = this.s;
    if (!s) return;
    this.s = null;
    clearInterval(s.vigia);
    removeEventListener('resize', s.posicao);
    try { if (s.canal.readyState === 'open') s.canal.send(JSON.stringify({ desligar: true })); } catch { /* fechando */ }
    try { s.canal.close(); } catch { /* já fechado */ }
    try { if (s.dec && s.dec.state !== 'closed') s.dec.close(); } catch { /* já fechado */ }
    cancelAnimationFrame(s.raf);
    for (const q of s.fila) q.frame.close();
    s.fila = [];
    this.pararSom(s);
    s.tela.remove();
  }

  // o som do turbo desde a última leitura (null: está no WebRTC). bufferMs: o que o tocador tem guardado
  // (o atraso do som aqui, fora o do alto-falante, que vai em saidaMs); faltas: vezes que o som acabou
  statsSom(s, seg) {
    const som = s.som;
    if (!som) return null;
    const c = som.conta;
    const e = som.estado;
    const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
    const r = {
      ativo: som.ativo,
      contexto: som.ctx.state,
      pps: Math.round(c.pacotes / seg),
      kbps: Math.round((c.bytes * 8) / seg / 1000),
      perdidos: c.perdidos,
      atrasados: c.atrasados,
      viagemMs: mediana(c.viagem),
      bufferMs: r1(e?.nivelMs),
      alvoMs: r1(e?.alvoMs),
      faltas: e ? e.faltas - c.faltas : 0,
      descartes: e ? e.descartes - c.descartes : 0,
      saidaMs: r1(((som.ctx.baseLatency || 0) + (som.ctx.outputLatency || 0)) * 1000),
      // o volume do tocador (0 a 1, o do vídeo da tela): "ativo" com 0 é o som calado de 2026-11-08
      volume: Math.round(som.ganho.gain.value * 100) / 100,
    };
    Object.assign(c, { pacotes: 0, bytes: 0, perdidos: 0, atrasados: 0, viagem: [], faltas: e?.faltas ?? 0, descartes: e?.descartes ?? 0 });
    return r;
  }

  // para o relatório e o selo: quadros desenhados por segundo, perdidos, pedidos de chave e o tempo
  // de decodificação (mediana) desde a última leitura
  stats() {
    const s = this.s;
    if (!s) return null;
    const agora = performance.now();
    const seg = Math.max(0.001, (agora - s.conta.ultimo) / 1000);
    const rtt = mediana(s.rtt);
    const r = {
      qps: Math.round((s.conta.desenhados / seg) * 10) / 10,
      perdidos: s.conta.perdidos,
      pedidosDeChave: s.conta.pedidos,
      kbps: Math.round((s.conta.bytes * 8) / seg / 1000),
      largura: s.tela.width || null,
      altura: s.tela.height || null,
      codMs: mediana(s.conta.cod), // lá, codificando
      montagemMs: mediana(s.conta.montagem), // do 1º ao último pedaço de cada quadro
      decMs: mediana(s.conta.decMs),
      rttMs: rtt, // ida e volta do canal turbo
      redeMs: rtt != null ? Math.round(rtt / 2) : null,
      // medidos quadro a quadro (quem compartilha com a versão 2), com os relógios acertados pelo ping
      pontaMs: mediana(s.conta.ponta), // da captura lá até desenhado aqui
      pontaP90: pct(s.conta.ponta, 0.9),
      viagemMs: mediana(s.conta.viagem), // fila de envio lá + rede
      viagemP90: pct(s.conta.viagem, 0.9),
      rttMinMs: s.relogios.length ? Math.round(Math.min(...s.relogios.map((x) => x.rtt)) * 10) / 10 : null,
      filaMs: s.filaMs, // a última fila mandada a quem compartilha (viagem p90 − a menor)
      // ver segurando: 'sps' = o SPS foi reescrito (já ao configurar, ou depois de segurar); 'processador'
      decAjuste: s.ajusteDec ? ([null, 'sps', 'processador', 'sem-saida', 'placa-verde'][s.ajusteDec] ?? null) : s.spsReescrito ? 'sps' : null,
      decAtrasou: s.conta.decAtrasou || 0, // vezes que a fila do decodificador foi jogada fora (DEC_FILA_MAX), no turbo todo
      // só as desta amostra: o selo (culpa.js) olhava o total e culpava o decodificador o jogo inteiro depois de uma vez
      // só (2026-11-26, wedneyMiguel: 90 s de "o decodificador não dá conta" decodificando em 4–15 ms)
      decAtrasouAgora: (s.conta.decAtrasou || 0) - (s.decAtrasouVisto || 0),
      aceleracao: this.aceleracoes[s.acel || 0] || null,
      filaDec: mediana(s.filaDec), // a fila do decodificador (pedidos esperando): lento, e não segurando
      rxKbps: s.rxKbps ?? null, // o que chegou no último aviso de fila (vai para quem compartilha)
      codec: s.dec?.state === 'configured' ? (ehHevc(s.cfgAtual?.codec) ? 'h265' : 'h264') : null,
      codecLa: s.cfgAtual?.codec ?? null, // o codec que quem compartilha escolheu
      lisoPct: s.lisoPct,
      lisoMaxMs: s.lisoMax, // a folga máxima do liso (45; o Turbo rápido, 15)
      chaves: s.conta.chaves, // quadros-chave que chegaram inteiros
      chaveKB: s.conta.chaves ? Math.round(s.conta.chaveMax / 102.4) / 10 : null, // o maior deles
      som: this.statsSom(s, seg),
      // o ritmo na tela (ritmo.js): de quantas em quantas voltas da tela veio cada quadro, e as travadas com a causa
      ritmo: s.ritmo.stats(),
      vidaMs: s.vidaMs, // a vida dos pedaços no canal (TTL_MS ou a do preset)
      // o maior tempo sem nada chegando pela rede (Wi-Fi parado)
      silencioMaxMs: Math.round(s.silencioMax),
      // turbo liso: a folga de agora, quadros que chegaram depois da hora, trocados por um mais novo na
      // mesma volta e jogados fora com a fila cheia
      liso: this._liso ? { alvoMs: Math.round(s.alvo * 10) / 10, fila: s.fila.length, pausado: !!s.lisoPausado, ...s.lisoConta } : null,
    };
    s.silencioMax = 0;
    s.decAtrasouVisto = s.conta.decAtrasou || 0;
    s.lisoConta = { atrasados: 0, trocados: 0, cheia: 0 };
    Object.assign(s.conta, { desenhados: 0, perdidos: 0, pedidos: 0, bytes: 0, montagem: [], cod: [], ponta: [], viagem: [], chaves: 0, chaveMax: 0, ultimo: agora });
    return r;
  }
}
