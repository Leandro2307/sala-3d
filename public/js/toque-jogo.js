// Controle de toque do modo jogo (celular): joga num PC de longe pela tela do celular.
//
// No computador o modo jogo prende o ponteiro e usa o teclado (ver controle.js). No celular não
// há nem um nem outro: por cima da tela vem um controle como o dos jogos de celular —
//   - analógico à esquerda: vira W A S D (empurrado até a borda para a frente, corre);
//   - arrastar o dedo no resto da tela: gira a câmera (o mesmo delta do mouse no modo jogo);
//   - botões à direita e em cima: os do jogo que está na tela.
//
// Cada jogo tem o seu layout (LAYOUTS): Minecraft, God of War, PS5 e um genérico para os outros. O
// ajudante do Windows de quem compartilha diz que programa está na janela; a sala dele conta o
// nome do jogo como título da tela (jogoDaJanela) e aqui o layout troca sozinho. O nome do layout,
// no canto de cima, abre a escolha à mão e a sensibilidade.
//
// Menu do jogo (inventário, pausa, mapa): o PC mostra o cursor. Os botões que abrem um menu trocam
// os da direita pelos de menu, e a tela vira tela de toque: o cursor de lá vai para baixo do dedo
// e tocar (sem arrastar) clica ali mesmo.
//
// Tudo vai por controle.mandar/mover: o modo jogo marca cada evento e o ajudante nativo do PC
// manda como scancode e movimento relativo, igual ao mouse e ao teclado de verdade.
//
// Os layouts PS5 e Switch (virtual: true) são outro bicho: nada vira tecla. Os botões, o analógico e
// o dedo que arrasta (analógico direito flutuante) vão para o controle virtual (pad-virtual.js), que
// vira um controle de Xbox no PC de quem compartilha — o chiaki-ng passa para o PS5, e o emulador de
// Switch (lichii, Eden, yuzu, Ryujinx...) o usa como um controle de verdade. Emulador não lê teclado
// por padrão (o Jogador 1 é um controle) e deixa o cursor do Windows à mostra, o que punha o
// celular no "menu" e cada toque virava clique.

import { opcoesJogo, htmlPresets, marcarPresets, TELAS } from './jogo-opcoes.js';
import { icon } from './icons.js';

const DEAD = 0.25; // zona morta do analógico
const CORRE = 0.95; // empurrar até a borda (para a frente) corre
const OLHAR = 2.2; // pixels do dedo -> pixels de mouse (vezes a sensibilidade)
const GIRO = 9; // graus por segundo do aparelho virando -> pixels de mouse por segundo (vezes a sensibilidade)
// layout PS5, o giroscópio no analógico direito (ver giroNoPad), em graus por segundo
const GIRO_MORTO = 4; // abaixo disso é o tremido da mão
const GIRO_CHEIO = 160; // virando assim (na sensibilidade 1), o analógico vai até o fim
const GIRO_BASE = 0.16; // onde o analógico começa: a zona morta dos jogos do PS5
const MOVE_MS = 16;
const GAVETA_MS = 8000; // a gaveta do ⋯ sem ninguém tocar nela
const TOPO_MS = 4000; // a barra de cima, chamada com um toque (controle de verdade ligado), some depois disso
const RAIO_DIR = 70; // layout PS5: o dedo que andou isso (px) desde onde encostou é o analógico direito no fundo
const TOQUE_PX = 12; // no menu, o dedo que andou menos que isso até soltar clicou (mais é arrastar)
const CHAVE_SENS = 'sala3d-toque-sens';
const CHAVE_FORCA = 'sala3d-toque-forca'; // quanto os botões aparecem por cima do jogo (%)
const FORCA = 55;
const CHAVE_POS = 'sala3d-toque-pos'; // onde a pessoa arrastou cada botão, por layout (editor)
const CHAVE_TAM = 'sala3d-toque-tam'; // o tamanho do bloco de botões e o das setas (%), por layout (editor)
const TAM_MIN = 30;
const TAM_MAX = 120;

// Analógico (do toque ou do controle de videogame, ver gamepad-jogo.js): dx, dy de -1 a 1 -> as
// teclas que ele segura. Empurrado até a borda para a frente, corre (a tecla de correr do jogo).
export function direcoesDoStick(dx, dy, correr) {
  let len = Math.hypot(dx, dy);
  if (len > 1) {
    dx /= len;
    dy /= len;
    len = 1;
  }
  const quer = new Set();
  if (len < DEAD) return quer;
  if (dy < -0.38) quer.add('KeyW');
  if (dy > 0.38) quer.add('KeyS');
  if (dx < -0.38) quer.add('KeyA');
  if (dx > 0.38) quer.add('KeyD');
  if (len >= CORRE && dy < -0.7) quer.add(correr);
  return quer;
}

const ESPECIAIS = {
  Space: [' ', 32], ShiftLeft: ['Shift', 16], ControlLeft: ['Control', 17], AltLeft: ['Alt', 18],
  Escape: ['Escape', 27], Tab: ['Tab', 9], Enter: ['Enter', 13],
};
// code ("KeyW", "Digit1", "F5") -> key e keyCode do navegador
export function teclaDe(code) {
  if (ESPECIAIS[code]) return { key: ESPECIAIS[code][0], kc: ESPECIAIS[code][1] };
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return { key: m[1].toLowerCase(), kc: m[1].charCodeAt(0) };
  m = /^Digit(\d)$/.exec(code);
  if (m) return { key: m[1], kc: 48 + Number(m[1]) };
  m = /^F(\d{1,2})$/.exec(code);
  if (m) return { key: code, kc: 111 + Number(m[1]) };
  return { key: code, kc: 0 };
}

// Jogos com layout próprio: pelo título da janela ou pelo nome do programa (sem o .exe). O
// Minecraft Java roda no javaw (genérico): ali vale o título.
const JOGOS = [
  // o Remote Play do PS5 no PC (o app da Sony não aceita controle virtual: tem que ser o chiaki-ng)
  { id: 'ps5', nome: 'PS5 (chiaki-ng)', titulo: /chiaki|\bps5\b|playstation/i, programa: /^chiaki/i },
  // emulador de Switch: o título começa com o nome dele ("Lichii | build-95 | ... | The Legend of Zelda...")
  { id: 'switch', nome: 'Switch (emulador)', titulo: /^(lichii|eden|yuzu|suyu|sudachi|citron|torzu|ryujinx)\b|switch \(emulador\)/i, programa: /^(lichii|eden|yuzu|suyu|sudachi|citron|torzu|ryujinx)/i },
  { id: 'gow', nome: 'God of War', titulo: /god of war/i, programa: /^gowr?$/i },
  { id: 'minecraft', nome: 'Minecraft', titulo: /minecraft|lunar client|badlion/i, programa: /^minecraft/i },
];

// Quem compartilha: { titulo, programa } da janela (o ajudante diz) -> o nome do jogo, ou null.
// Só o nome vai para a sala, nunca o título da janela (na tela inteira ele pode ser uma conversa).
export function jogoDaJanela({ titulo = '', programa = '' } = {}) {
  return JOGOS.find((j) => j.titulo.test(String(titulo)) || j.programa.test(String(programa)))?.nome ?? null;
}

// quem controla: o título da tela (o nome do jogo) -> o layout
export const layoutDoTitulo = (titulo) => JOGOS.find((j) => j.titulo.test(String(titulo || '')))?.id ?? 'generico';

// Botão: r = rótulo, k = a tecla no PC (miúda, embaixo), a = lugar na grade, e o que ele faz:
//   tecla: 'KeyE'                  segura enquanto o dedo está nele
//   mouse: 'left'                  idem, com um botão do mouse
//   combo: ['KeyQ', 'mouse:left']  aperta junto (na ordem) e solta ao contrário
//   trava: 'ShiftLeft'             liga e desliga (agachar, mirar)
//   menu: true                     abre um menu do jogo: os botões da direita viram os de menu
//   texto: true                    abre o teclado do celular (chat)
// pad: o controle de videogame (gamepad-jogo.js), pelo número do botão no mapa padrão do navegador
// (0 A/✕, 1 B/○, 2 X/□, 3 Y/△, 4 LB/L1, 5 RB/R1, 6 LT/L2, 7 RT/R2, 8 Back/Share, 9 Start/Options,
// 10 L3, 11 R3, 12-15 setas cima/baixo/esquerda/direita) -> 'KeyE', 'mouse:left', 'roda:1' (um dente
// da roda) ou 'trava:ShiftLeft' (liga e desliga). O analógico esquerdo anda, o direito é a câmera.
// Grade da direita: linhas p (baixa), m (média) e g (grande); cada coluna tem a largura de um
// botão grande. Os tamanhos ficam no CSS (--tj-p, --tj-m, --tj-g), que encolhe nos celulares baixos.
const MENU_PADRAO = {
  areas: ['enter enter enter', 'dir clicar clicar', 'dir clicar clicar'],
  linhas: 'pgg',
  botoes: [
    { r: 'Enter', tecla: 'Enter', a: 'enter' },
    { r: 'Clique dir.', mouse: 'right', a: 'dir' },
    { r: 'Clicar', mouse: 'left', a: 'clicar', cls: 'tj-forte' },
  ],
};

export const LAYOUTS = {
  minecraft: {
    nome: 'Minecraft',
    dica: 'Bater segurando quebra o bloco; o ⋯ da barra abre o inventário.',
    correr: 'ControlLeft', // Ctrl desce antes do W: é assim que o Minecraft entende "correr"
    escFecha: true, // o Esc fecha qualquer tela do Minecraft (inventário, pausa, baú)
    texto: { abre: 'KeyT', cancela: 'Escape', dica: 'Mensagem ou /comando' },
    hotbar: true,
    // como no Minecraft de console: A pula, gatilhos batem e usam, LB/RB trocam o item
    pad: {
      0: 'Space', 1: 'KeyQ', 2: 'KeyE', 3: 'F5', 4: 'roda:-1', 5: 'roda:1', 6: 'mouse:right', 7: 'mouse:left',
      8: 'KeyT', 9: 'Escape', 10: 'ControlLeft', 11: 'trava:ShiftLeft', 12: 'F5', 13: 'KeyQ', 14: 'roda:-1', 15: 'roda:1',
    },
    topo: [
      { r: 'Chat', k: 'T', texto: true },
      { r: 'Pausar', k: 'Esc', tecla: 'Escape', menu: true },
    ],
    areas: ['soltar correr camera', 'agachar usar bater', 'agachar pular pular'],
    linhas: 'pgg',
    botoes: [
      { r: 'Soltar', k: 'Q', tecla: 'KeyQ', a: 'soltar' },
      { r: 'Correr', k: 'Ctrl', trava: 'ControlLeft', a: 'correr' },
      { r: 'Câmera', k: 'F5', tecla: 'F5', a: 'camera' },
      { r: 'Agachar', k: 'Shift', trava: 'ShiftLeft', a: 'agachar' },
      { r: 'Usar', mouse: 'right', a: 'usar' },
      { r: 'Bater', mouse: 'left', a: 'bater', cls: 'tj-forte' },
      { r: 'Pular', k: 'Espaço', tecla: 'Space', a: 'pular', cls: 'tj-redondo' },
    ],
    // no inventário: Shift+clique passa a pilha inteira, clique direito divide, Q joga fora
    menu: {
      areas: ['shift shift soltar', 'dir clicar clicar', 'dir clicar clicar'],
      linhas: 'pgg',
      botoes: [
        { r: 'Shift + clique', k: 'passa a pilha', combo: ['ShiftLeft', 'mouse:left'], a: 'shift' },
        { r: 'Soltar', k: 'Q', tecla: 'KeyQ', a: 'soltar' },
        { r: 'Clique dir.', k: 'divide', mouse: 'right', a: 'dir' },
        { r: 'Clicar', mouse: 'left', a: 'clicar', cls: 'tj-forte' },
      ],
    },
  },
  // os comandos de fábrica do God of War (2018) no PC
  gow: {
    nome: 'God of War',
    dica: 'Mirar liga e desliga: com ele aceso, Leve e Pesado arremessam o machado.',
    correr: 'ShiftLeft',
    // como no controle do PlayStation: L1+R1 dá o rúnico (Q+esq.) e L3+R3 a fúria (Shift+meio) sozinhos
    pad: {
      0: 'KeyE', 1: 'Space', 2: 'KeyF', 3: 'KeyR', 4: 'KeyQ', 5: 'mouse:left', 6: 'ControlLeft', 7: 'mouse:right',
      8: 'KeyM', 9: 'Escape', 10: 'ShiftLeft', 11: 'mouse:middle', 12: 'KeyT', 13: 'KeyX',
    },
    topo: [
      { r: 'Virar', k: 'X', tecla: 'KeyX' },
      { r: 'Flechas', k: 'T', tecla: 'KeyT' },
      { r: 'Mapa', k: 'M', tecla: 'KeyM', menu: true },
      { r: 'Menu', k: 'Esc', tecla: 'Escape', menu: true },
    ],
    areas: [
      'runico forte furia travar',
      'atreus interagir machado mirar',
      'defender pesado leve leve',
      'esquiva esquiva leve leve',
    ],
    linhas: 'mmgg',
    botoes: [
      { r: 'Rúnico', k: 'Q+esq.', combo: ['KeyQ', 'mouse:left'], a: 'runico' },
      { r: 'Rúnico forte', k: 'Q+dir.', combo: ['KeyQ', 'mouse:right'], a: 'forte' },
      { r: 'Fúria', k: 'Shift+meio', combo: ['ShiftLeft', 'mouse:middle'], a: 'furia', cls: 'tj-ouro' },
      { r: 'Travar', k: 'meio', mouse: 'middle', a: 'travar' },
      { r: 'Atreus', k: 'F', tecla: 'KeyF', a: 'atreus' },
      { r: 'Interagir', k: 'E', tecla: 'KeyE', a: 'interagir' },
      { r: 'Machado', k: 'R: volta', tecla: 'KeyR', a: 'machado' },
      { r: 'Mirar', k: 'Ctrl', trava: 'ControlLeft', a: 'mirar' },
      { r: 'Defender', k: 'Q', tecla: 'KeyQ', a: 'defender' },
      { r: 'Pesado', k: 'dir.', mouse: 'right', a: 'pesado' },
      { r: 'Leve', k: 'esq.', mouse: 'left', a: 'leve', cls: 'tj-forte' },
      { r: 'Esquiva', k: 'Espaço', tecla: 'Space', a: 'esquiva', cls: 'tj-redondo' },
    ],
  },
  // PS5 pelo chiaki-ng: tudo vai para o controle virtual (pad: o botão no mapa padrão do navegador)
  ps5: {
    nome: 'PS5',
    dica: 'O analógico da esquerda anda; arraste o dedo à direita como o analógico direito.',
    virtual: true,
    topo: [
      { r: '▲', pad: 12 }, { r: '▼', pad: 13 }, { r: '◀', pad: 14 }, { r: '▶', pad: 15 },
      { r: 'PS', pad: 16 }, // Create e Options saíram: travados como o PS (o dono aperta pelo painel)
      { r: 'Correr', pad: 10 }, { r: 'R3', pad: 11 },
    ],
    areas: ['l2 tri r2', 'qua . bol', 'l1 xis r1'],
    linhas: 'ggg',
    botoes: [
      { r: 'L2', pad: 6, a: 'l2' },
      { r: '△', pad: 3, a: 'tri', cls: 'tj-ps tj-tri' },
      { r: 'R2', pad: 7, a: 'r2' },
      { r: '□', pad: 2, a: 'qua', cls: 'tj-ps tj-qua' },
      { r: '○', pad: 1, a: 'bol', cls: 'tj-ps tj-bol' },
      { r: 'L1', pad: 4, a: 'l1' },
      { r: '✕', pad: 0, a: 'xis', cls: 'tj-ps tj-xis' },
      { r: 'R1', pad: 5, a: 'r1' },
    ],
  },
  // Switch num emulador: como no PS5, tudo vai para o controle virtual de Xbox. Os botões ficam no
  // lugar dos do Switch (A à direita, B embaixo) e saem pelo botão do Xbox que está nesse lugar: o
  // emulador liga o controle de Xbox pela posição (o B do Xbox, à direita, vira o A do Switch).
  switch: {
    nome: 'Switch',
    dica: 'O analógico da esquerda anda; arraste o dedo à direita como o analógico direito.',
    virtual: true,
    topo: [
      { r: '▲', pad: 12 }, { r: '▼', pad: 13 }, { r: '◀', pad: 14 }, { r: '▶', pad: 15 },
      { r: '−', pad: 8 }, { r: '+', pad: 9 }, { r: 'Home', pad: 16 },
      { r: 'L3', pad: 10 }, { r: 'R3', pad: 11 },
    ],
    areas: ['zl nx zr', 'ny . na', 'l nb r'],
    linhas: 'ggg',
    botoes: [
      { r: 'ZL', pad: 6, a: 'zl' },
      { r: 'X', pad: 3, a: 'nx', cls: 'tj-ps tj-nx' },
      { r: 'ZR', pad: 7, a: 'zr' },
      { r: 'Y', pad: 2, a: 'ny', cls: 'tj-ps tj-nx' },
      { r: 'A', pad: 1, a: 'na', cls: 'tj-ps tj-nx' },
      { r: 'L', pad: 4, a: 'l' },
      { r: 'B', pad: 0, a: 'nb', cls: 'tj-ps tj-nx' },
      { r: 'R', pad: 5, a: 'r' },
    ],
  },
  // qualquer outro jogo de PC: as teclas mais comuns, com o nome da tecla no botão
  generico: {
    nome: 'Genérico',
    correr: 'ShiftLeft',
    pad: {
      0: 'Space', 1: 'ControlLeft', 2: 'KeyE', 3: 'KeyR', 4: 'KeyQ', 5: 'KeyF', 6: 'mouse:right', 7: 'mouse:left',
      8: 'Tab', 9: 'Escape', 10: 'ShiftLeft', 11: 'mouse:middle', 12: 'Digit1', 13: 'Digit2', 14: 'Digit3', 15: 'Digit4',
    },
    texto: { dica: 'Texto para o jogo (vai com Enter)' },
    topo: [
      { r: 'Tab', tecla: 'Tab' },
      { r: 'Teclado', texto: true },
      { r: 'Esc', tecla: 'Escape', menu: true },
    ],
    areas: ['d1 d2 d3 d4', 'q e r f', 'ctrl dir clique clique', 'espaco espaco clique clique'],
    linhas: 'pmgg',
    botoes: [
      ...['1', '2', '3', '4'].map((n) => ({ r: n, tecla: `Digit${n}`, a: `d${n}` })),
      ...['Q', 'E', 'R', 'F'].map((l) => ({ r: l, tecla: `Key${l}`, a: l.toLowerCase() })),
      { r: 'Ctrl', tecla: 'ControlLeft', a: 'ctrl' },
      { r: 'Clique dir.', mouse: 'right', a: 'dir' },
      { r: 'Clique', mouse: 'left', a: 'clique', cls: 'tj-forte' },
      { r: 'Espaço', tecla: 'Space', a: 'espaco', cls: 'tj-redondo' },
    ],
  },
};

const LINHA = { p: 'var(--tj-p)', m: 'var(--tj-m)', g: 'var(--tj-g)' };
const htmlBotao = (b) => `<button type="button"${b.cls ? ` class="${b.cls}"` : ''}${b.a ? ` data-a="${b.a}" style="grid-area:${b.a}"` : ''}>`
  + `<b>${b.r}</b>${b.k ? `<small>${b.k}</small>` : ''}</button>`;

function lerForca() {
  try {
    const v = Number(localStorage.getItem(CHAVE_FORCA));
    return v >= 15 && v <= 100 ? v : FORCA;
  } catch {
    return FORCA;
  }
}

export function lerSens() {
  try {
    const v = Number(localStorage.getItem(CHAVE_SENS));
    return v >= 0.4 && v <= 2.5 ? v : 1;
  } catch {
    return 1;
  }
}

// { layout: { lugar: [dx, dy] } }: o deslocamento de cada botão (e do 'stick', das 'setas' e da 'hotbar').
// O antigo 'cruz' fica de lado: era contado do lugar em que as setas nasciam antes.
function lerPosicoes() {
  try {
    const v = JSON.parse(localStorage.getItem(CHAVE_POS) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

// { layout: { acoes, cruz } }: o tamanho de cada bloco inteiro, em %
function lerTamanhos() {
  try {
    const v = JSON.parse(localStorage.getItem(CHAVE_TAM) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

export class ToqueJogo {
  // onEngasgo: quem joga tocou em "Engasgou" (marca no relatório do modo jogo)
  // onTutorial: "Tutorial do controle" no painel (layout PS5; ver tutorial-controle.js)
  // onLayout: a pessoa trocou o layout à mão no painel (id do novo)
  // onTv: tocou em "TV" (colocar na TV, na-tv.js)
  // volume: { get, set } do som das telas (0 a 100), o mesmo dos Ajustes — no iPhone o volume do
  // <video> é só leitura, e sem este controle no painel não havia como baixar o som do jogo
  constructor({ raiz, controle, pad, toast, onSair, onEngasgo, onTutorial, onLayout, onTv = null, volume = null }) {
    this.raiz = raiz;
    this.volume = volume;
    this.controle = controle;
    this.pad = pad; // controle virtual (layout PS5, ver pad-virtual.js)
    this.toast = toast || (() => {});
    this.onSair = onSair;
    this.onEngasgo = onEngasgo;
    this.onTutorial = onTutorial;
    this.onLayout = onLayout;
    this.onTv = onTv;
    this.key = null;
    // tecla ou botão ("KeyW", "mouse:left") -> quantos botões da tela seguram agora: só sobe
    // quando o último solta (a Fúria aperta Shift com o analógico já correndo no Shift)
    this.seguras = new Map();
    this.presos = new Set(); // como soltar cada botão da tela que tem um dedo em cima
    this.travadas = new Map(); // botão de trava ligado (lugar na grade) -> a tecla que ele segura
    this.doStick = new Set(); // teclas que o analógico segura
    this.escolhas = new Map(); // tela -> layout escolhido à mão (fora daqui é 'auto')
    this.escolha = 'auto';
    this.detectado = 'generico';
    this.layout = null;
    this.menu = false;
    this.slot = null; // item escolhido na barra do Minecraft (0-8), depois do primeiro toque nela
    this.sens = lerSens();
    this.forca = lerForca();
    this.layoutId = null;
    this.posicoes = lerPosicoes();
    this.tamanhos = lerTamanhos();
    this.editando = false; // "Mover e redimensionar": arrastar muda o lugar, não aperta
    this.resto = { x: 0, y: 0 }; // fração de pixel do dedo e do giroscópio que ainda não foi (ver olhar)
    this.montar();
    this.ligarGiro();
  }

  montar() {
    const r = this.raiz;
    r.innerHTML = `
      <div class="tj-olhar"></div>
      <div class="tj-zona"></div>
      <button type="button" class="tj-chip" aria-haspopup="dialog" aria-label="Ajustes do modo jogo">${icon('settings', 17)}</button>
      <div class="tj-painel" role="dialog" aria-label="Botões do modo jogo" hidden>
        <p class="tj-painel-tit">Imagem na tela</p>
        <div class="tj-telas" role="radiogroup" aria-label="Imagem na tela">${Object.entries(TELAS).map(([id, nome]) => `<button type="button" role="radio" data-tela="${id}">${nome}</button>`).join('')}</div>
        <label class="tj-sens tj-forca"><span>Botões na tela</span><input type="range" min="15" max="100" step="5"><output></output></label>
        <p class="tj-painel-tit">Botões do controle</p>
        <div class="tj-opcoes"></div>
        <label class="tj-sens tj-mira"><span>Sensibilidade</span><input type="range" min="0.4" max="2.5" step="0.1"><output></output></label>
        <label class="tj-sens tj-vol"><span>Volume do jogo</span><input type="range" min="0" max="100" step="1"><output></output></label>
        <div class="tj-liga">
          ${htmlPresets()}
          <label><input type="checkbox" data-op="liso"><span>Imagem mais lisa <small>(vídeo normal: +40 ms de atraso)</small></span></label>
          <label><input type="checkbox" data-op="rapido"><span>Menos atraso <small>(imagem em 720p)</small></span></label>
          <label><input type="checkbox" data-op="menuAuto"><span>Menu do jogo automático</span></label>
          <label><input type="checkbox" data-op="turbo"><span>Modo turbo <small>(imagem sem buffer: bem menos atraso)</small></span></label>
          <label><input type="checkbox" data-op="turboLiso"><span>Turbo liso <small>(+~20 ms: quadros no ritmo certo)</small></span></label>
          <label><input type="checkbox" data-op="nitidez"><span>Realce de nitidez <small>(turbo: contornos mais nítidos)</small></span></label>
          <label><input type="checkbox" data-op="tratamento"><span>Tratamento de imagem <small>(turbo: céu e sombras sem degraus, com um grão fino)</small></span></label>
          <label><input type="checkbox" data-op="selo"><span>Mostrar desempenho</span></label>
          <label><input type="checkbox" data-op="giro"><span>Mirar virando o celular</span></label>
          <label><input type="checkbox" data-op="vibrar"><span>Vibrar com o jogo <small>(Android ou controle ligado)</small></span></label>
        </div>
        <button type="button" class="tj-tutorial" hidden>Tutorial do controle</button>
        <div class="tj-edicao">
          <button type="button" class="tj-mover">Mover e redimensionar</button>
          <button type="button" class="tj-restaurar">Original</button>
        </div>
        <button type="button" class="tj-ok">Pronto</button>
      </div>
      <div class="tj-editando-dica" hidden>
        <p>Arraste para mudar de lugar <button type="button" class="tj-fim-edicao">Pronto</button></p>
        <label data-tam="acoes"><span>Botões</span><input type="range" min="${TAM_MIN}" max="${TAM_MAX}" step="5"><output></output></label>
        <label data-tam="cruz"><span>Setas</span><input type="range" min="${TAM_MIN}" max="${TAM_MAX}" step="5"><output></output></label>
      </div>
      <div class="tj-topo"></div>
      <div class="tj-gaveta" hidden></div>
      <p class="tj-dica" hidden>Menu do jogo: toque onde quer clicar · arraste para levar o cursor</p>
      <div class="tj-stick"><div class="tj-ring"></div><div class="tj-knob"></div></div>
      <div class="tj-cruz" hidden></div>
      <div class="tj-hotbar" hidden></div>
      <div class="tj-acoes"></div>
      <form class="tj-texto" hidden>
        <input name="t" type="text" maxlength="256" autocomplete="off" autocapitalize="off" enterkeyhint="send">
        <button type="submit">Enviar</button>
        <button type="button" class="tj-cancelar">Cancelar</button>
      </form>`;
    this.ligarStick(r.querySelector('.tj-stick'));
    this.ligarOlhar(r.querySelector('.tj-olhar'));
    r.querySelector('.tj-chip').addEventListener('click', () => (this.painel.hidden ? this.abrirPainel() : this.fecharPainel()));
    r.querySelector('.tj-ok').addEventListener('click', () => this.fecharPainel());
    r.querySelector('.tj-opcoes').addEventListener('click', (e) => {
      const id = e.target.closest('[data-layout]')?.dataset.layout;
      if (!id) return;
      this.escolha = id;
      if (this.key) this.escolhas.set(this.key, id);
      const antes = this.layoutId;
      this.aplicar(id === 'auto' ? this.detectado : id);
      // trocou para o PS5 à mão: o painel sai da frente e o tutorial do controle aparece (onLayout)
      if (this.layoutId === 'ps5' && antes !== 'ps5') this.fecharPainel();
      else this.abrirPainel();
      if (this.layoutId !== antes) this.onLayout?.(this.layoutId);
    });
    r.querySelector('.tj-telas').addEventListener('click', (e) => {
      const id = e.target.closest('[data-tela]')?.dataset.tela;
      if (id) opcoesJogo.set('tela', id);
      this.mostrarTela();
    });
    const forca = r.querySelector('.tj-forca input');
    forca.addEventListener('input', () => {
      this.forca = Number(forca.value) || FORCA;
      this.mostrarForca();
      try { localStorage.setItem(CHAVE_FORCA, String(this.forca)); } catch { /* sem armazenamento */ }
    });
    this.mostrarForca();
    const sens = r.querySelector('.tj-mira input');
    sens.addEventListener('input', () => {
      this.sens = Number(sens.value) || 1;
      this.mostrarSens();
      try { localStorage.setItem(CHAVE_SENS, String(this.sens)); } catch { /* sem armazenamento */ }
    });
    const vol = r.querySelector('.tj-vol input');
    vol.addEventListener('input', () => {
      this.volume?.set(Number(vol.value));
      this.mostrarVolume();
    });
    const form = r.querySelector('.tj-texto');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const s = form.elements.t.value;
      if (s && this.key) this.controle.mandar(this.key, { t: 'texto', s });
      this.tocar('Enter');
      this.fecharTexto();
    });
    form.querySelector('.tj-cancelar').addEventListener('click', () => {
      const fecha = this.layout?.texto?.cancela;
      if (fecha) this.tocar(fecha);
      this.fecharTexto();
    });
    // nada de menu de toque longo, seleção de texto ou zoom por cima do jogo
    r.addEventListener('contextmenu', (e) => e.preventDefault());
    // controle de verdade ligado (tj-pad): a barra de cima some; um toque na tela traz ela de volta
    // por TOPO_MS (de novo a cada toque, e enquanto o painel estiver aberto)
    r.addEventListener('pointerdown', () => {
      if (r.classList.contains('tj-pad')) this.mostrarTopo();
    }, true);
    // opções (jogo-opcoes.js): valem também no PC
    r.querySelector('.tj-liga').addEventListener('change', async (e) => {
      const k = e.target.dataset.op;
      if (!k) return;
      let v = e.target.checked;
      // iPhone: o giroscópio só com a permissão, pedida no toque
      if (k === 'giro' && v && typeof DeviceMotionEvent?.requestPermission === 'function') {
        v = (await DeviceMotionEvent.requestPermission().catch(() => 'denied')) === 'granted';
        e.target.checked = v;
        if (!v) this.toast('Sem permissão para o giroscópio: libere em Ajustes → Safari → Movimento e orientação.', 'warn', 6000);
      }
      opcoesJogo.set(k, v);
    });
    r.querySelector('.tj-mover').addEventListener('click', () => this.editar(true));
    r.querySelector('.tj-tutorial').addEventListener('click', () => {
      this.fecharPainel();
      this.onTutorial?.();
    });
    r.querySelector('.tj-fim-edicao').addEventListener('click', () => this.editar(false));
    r.querySelector('.tj-restaurar').addEventListener('click', () => {
      if (!this.layoutId) return;
      delete this.posicoes[this.layoutId];
      delete this.tamanhos[this.layoutId];
      this.gravarPosicoes();
      this.gravarTamanhos();
      this.posicionar();
    });
    r.querySelectorAll('[data-tam]').forEach((linha) => {
      linha.querySelector('input').addEventListener('input', (e) => {
        (this.tamanhos[this.layoutId] ||= {})[linha.dataset.tam] = Number(e.target.value);
        this.gravarTamanhos();
        this.posicionar();
      });
    });
    this.ligarEditor();
  }

  // ---------------------------------------------------------------- editor (mover e redimensionar)
  editar(on) {
    this.editando = on;
    if (on) {
      this.soltarTudo();
      this.fecharPainel();
    }
    this.raiz.classList.toggle('tj-editando', on);
    this.raiz.querySelector('.tj-editando-dica').hidden = !on;
  }

  gravarPosicoes() {
    try { localStorage.setItem(CHAVE_POS, JSON.stringify(this.posicoes)); } catch { /* sem armazenamento */ }
  }

  gravarTamanhos() {
    try { localStorage.setItem(CHAVE_TAM, JSON.stringify(this.tamanhos)); } catch { /* sem armazenamento */ }
  }

  // 'acoes' (o bloco da direita) ou 'cruz' (as setas): a escala do bloco inteiro
  escala(bloco) {
    const v = Number(this.tamanhos[this.layoutId]?.[bloco]);
    return v ? Math.min(TAM_MAX, Math.max(TAM_MIN, v)) / 100 : 1;
  }

  // os botões (pelo lugar na grade), o analógico e a barra de itens onde a pessoa deixou, e os
  // blocos no tamanho que ela escolheu
  posicionar() {
    const pos = this.posicoes[this.layoutId] || {};
    const r = this.raiz;
    const por = (el, lugar) => {
      const p = pos[lugar];
      el.style.translate = p ? `${p[0]}px ${p[1]}px` : '';
    };
    r.querySelectorAll('.tj-acoes button[data-a]').forEach((el) => por(el, el.dataset.a));
    por(r.querySelector('.tj-stick'), 'stick');
    const cruz = r.querySelector('.tj-cruz');
    por(cruz, 'setas');
    por(r.querySelector('.tj-hotbar'), 'hotbar');
    for (const [bloco, el] of [['acoes', r.querySelector('.tj-acoes')], ['cruz', cruz]]) {
      const e = this.escala(bloco);
      el.style.scale = e === 1 ? '' : String(e);
      const linha = r.querySelector(`[data-tam="${bloco}"]`);
      linha.hidden = el.hidden;
      linha.querySelector('input').value = Math.round(e * 100);
      linha.querySelector('output').textContent = `${Math.round(e * 100)}%`;
    }
  }

  // No modo de editar, arrastar um botão leva ele junto (na fase de captura: o botão nem fica sabendo)
  ligarEditor() {
    this.raiz.addEventListener('pointerdown', (e) => {
      if (!this.editando) return;
      const el = e.target.closest('.tj-acoes button[data-a], .tj-stick, .tj-cruz, .tj-hotbar');
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      const lugar = el.classList.contains('tj-stick') ? 'stick' : el.classList.contains('tj-cruz') ? 'setas' : el.classList.contains('tj-hotbar') ? 'hotbar' : el.dataset.a;
      const pos = (this.posicoes[this.layoutId] ||= {});
      const [x0, y0] = pos[lugar] || [0, 0];
      const sx = e.clientX;
      const sy = e.clientY;
      const k = el.closest('.tj-acoes') ? this.escala('acoes') : 1; // no bloco encolhido, o botão anda em pixels encolhidos
      const id = e.pointerId;
      const mover = (m) => {
        if (m.pointerId !== id) return;
        pos[lugar] = [Math.round(x0 + (m.clientX - sx) / k), Math.round(y0 + (m.clientY - sy) / k)];
        el.style.translate = `${pos[lugar][0]}px ${pos[lugar][1]}px`;
      };
      const fim = (m) => {
        if (m.pointerId !== id) return;
        removeEventListener('pointermove', mover);
        removeEventListener('pointerup', fim);
        removeEventListener('pointercancel', fim);
        this.gravarPosicoes();
      };
      addEventListener('pointermove', mover);
      addEventListener('pointerup', fim);
      addEventListener('pointercancel', fim);
    }, true);
  }

  // ---------------------------------------------------------------- giroscópio (mirar virando o celular)
  // O celular deitado: virar para os lados gira em volta do eixo x do aparelho (beta) e inclinar para
  // trás, em volta do y (gamma). Deitado para o outro lado (270°), os dois se invertem.
  ligarGiro() {
    addEventListener('devicemotion', (e) => {
      if (!this.key || this.menu || this.editando || !opcoesJogo.get('giro')) return void this.soltarGiro();
      const r = e.rotationRate;
      if (!r || r.beta == null) return;
      const lado = (screen.orientation?.angle ?? window.orientation ?? 90) === 270 || window.orientation === -90 ? 1 : -1;
      if (this.layout?.virtual) return void this.giroNoPad(lado * r.beta, lado * r.gamma);
      const dt = Math.min(0.1, (e.interval > 1 ? e.interval / 1000 : e.interval) || 1 / 60);
      this.olhar(lado * r.beta * GIRO * dt, lado * r.gamma * GIRO * dt);
    });
  }

  // Layout PS5: o PS5 não recebe o giroscópio (o controle virtual é de Xbox), então virar o celular
  // empurra o analógico direito — mais rápido virando, mais empurrado. vx, vy em graus por segundo.
  // O tremido da mão (abaixo de GIRO_MORTO) não mexe; acima, o analógico já sai de GIRO_BASE, para
  // passar da zona morta do jogo (senão o começo do giro se perdia e a mira fina não existia).
  giroNoPad(vx, vy) {
    const v = Math.hypot(vx, vy);
    let x = 0, y = 0;
    if (v >= GIRO_MORTO) {
      const m = GIRO_BASE + (1 - GIRO_BASE) * Math.min(1, (v - GIRO_MORTO) / (GIRO_CHEIO / this.sens));
      x = (vx / v) * m;
      y = (vy / v) * m;
    }
    this.giroNoPadLigado = true;
    this.pad?.giro(x, y);
  }

  soltarGiro() {
    if (!this.giroNoPadLigado) return;
    this.giroNoPadLigado = false;
    this.pad?.soltar('giro');
  }

  // manda à câmera um movimento em pixels de mouse, com a fração que sobrou da vez anterior (sem
  // isso, o dedo devagar — mirando — mandava 0,3 px por evento, que arredondava para nada)
  olhar(fx, fy) {
    const x = fx * this.sens + this.resto.x;
    const y = fy * this.sens + this.resto.y;
    const dx = Math.round(x);
    const dy = Math.round(y);
    this.resto = { x: x - dx, y: y - dy };
    if (dx || dy) this.controle.mover(this.key, { t: 'mouse', a: 'move', dx, dy, b: 'left', arrastando: false, mod: 0 }, MOVE_MS);
  }

  // O jogo mostrou o cursor (menu, inventário) ou escondeu: os botões trocam sozinhos, se a pessoa deixou
  cursorDoJogo(livre) {
    // no PS5 o cursor à mostra é o do Windows em cima do chiaki-ng, não um menu do jogo
    if (!this.key || !opcoesJogo.get('menuAuto') || this.layout?.virtual) return;
    this.trocarMenu(livre);
  }

  get painel() { return this.raiz.querySelector('.tj-painel'); }

  // ---------------------------------------------------------------- layout
  aplicar(id) {
    const L = LAYOUTS[id] || LAYOUTS.generico;
    if (this.layout === L) return;
    this.soltarTudo();
    this.fecharTexto();
    this.layout = L;
    this.layoutId = LAYOUTS[id] ? id : 'generico';
    this.menu = false;
    this.slot = null;
    this.raiz.dataset.layout = id;
    this.raiz.querySelector('.tj-tutorial').hidden = !this.onTutorial || this.layoutId !== 'ps5'; // o /jogar não tem tutorial
    this.desenhar();
    // o controle virtual já aparece no PC de lá: o emulador só deixa escolher o controle que existe
    if (L.virtual && this.key) this.pad?.acordar();
  }

  // monta os botões do layout (ou os do menu dele). Quem estava com o dedo num botão que some
  // solta antes: a tecla não fica presa do outro lado.
  desenhar() {
    for (const fim of [...this.presos]) fim(false);
    const L = this.layout;
    const r = this.raiz;
    r.classList.toggle('tj-no-menu', this.menu);
    r.querySelector('.tj-dica').hidden = !this.menu;

    const topo = r.querySelector('.tj-topo');
    // Tela limpa: no controle de videogame, as setas viram a cruz da esquerda, em cima ficam só L3, R3 e
    // Options (no Switch; o PS5 não tem mais o Create nem o Options), e o resto (com o que não é do jogo: TV, Engasgou, Sair) mora na gaveta do ⋯
    const cruz = r.querySelector('.tj-cruz');
    const setas = L.virtual && !this.menu ? L.topo.filter((b) => b.pad >= 12 && b.pad <= 15) : [];
    cruz.hidden = !setas.length;
    cruz.innerHTML = setas.map(htmlBotao).join('');
    cruz.querySelectorAll('button').forEach((el, i) => {
      el.classList.add(`tj-s${setas[i].pad}`);
      this.ligar(el, setas[i]);
    });
    const naGaveta = L.virtual && !this.menu ? L.topo.filter((b) => b.pad === 8 || b.pad === 16) : [];
    const doTopo = this.menu
      ? [L.escFecha ? { r: 'Fechar', k: 'Esc', tecla: 'Escape', fecha: true } : { r: 'Esc', k: 'volta', tecla: 'Escape' },
        { r: 'Voltar ao jogo', volta: true, cls: 'tj-volta' }]
      : L.virtual ? [...L.topo.filter((b) => b.pad === 10 || b.pad === 11), ...L.topo.filter((b) => b.pad === 9)] : L.topo;
    topo.innerHTML = doTopo.map(htmlBotao).join('') + '<button type="button" class="tj-mais" aria-label="Mais botões" aria-expanded="false"><b>⋯</b></button>';
    const gaveta = r.querySelector('.tj-gaveta');
    gaveta.innerHTML = naGaveta.map(htmlBotao).join('')
      + (this.onTv ? '<button type="button" class="tj-tv" aria-label="Colocar na TV"><b>TV</b></button>' : '')
      + '<button type="button" class="tj-engasgo" aria-label="Marcar engasgo no relatório"><b>Engasgou</b></button>'
      + '<button type="button" class="tj-sair" aria-label="Sair do modo jogo"><b>Sair</b></button>';
    topo.querySelectorAll('button:not(.tj-mais)').forEach((el, i) => this.ligar(el, doTopo[i]));
    gaveta.querySelectorAll('button').forEach((el, i) => { if (naGaveta[i]) this.ligar(el, naGaveta[i]); });
    this.segurar(topo.querySelector('.tj-mais'), () => {}, (tocou) => tocou && this.abrirGaveta(gaveta.hidden));
    this.abrirGaveta(false);
    const naTv = gaveta.querySelector('.tj-tv');
    if (naTv) {
      this.segurar(naTv, () => {}, (tocou) => {
        if (!tocou) return;
        this.abrirGaveta(false);
        this.onTv();
      });
    }
    this.segurar(gaveta.querySelector('.tj-engasgo'), () => {}, (tocou) => tocou && this.onEngasgo?.());
    this.segurar(gaveta.querySelector('.tj-sair'), () => {}, (tocou) => tocou && this.onSair?.());

    const grade = this.menu ? L.menu || MENU_PADRAO : L;
    const acoes = r.querySelector('.tj-acoes');
    acoes.style.gridTemplateAreas = grade.areas.map((l) => `"${l}"`).join(' ');
    acoes.style.gridTemplateRows = [...grade.linhas].map((c) => LINHA[c]).join(' ');
    acoes.style.gridTemplateColumns = `repeat(${grade.areas[0].split(' ').length}, var(--tj-g))`;
    acoes.innerHTML = grade.botoes.map(htmlBotao).join('');
    acoes.querySelectorAll('button').forEach((el, i) => {
      const b = grade.botoes[i];
      if (b.trava) el.classList.toggle('on', this.travadas.has(b.a));
      this.ligar(el, b);
    });

    const hotbar = r.querySelector('.tj-hotbar');
    hotbar.hidden = !L.hotbar || this.menu;
    hotbar.innerHTML = '';
    if (!hotbar.hidden) this.montarHotbar(hotbar);
    this.posicionar();
  }

  // a gaveta do ⋯: fecha nele mesmo ou depois de um tempo sem toque nela
  abrirGaveta(sim) {
    const g = this.raiz.querySelector('.tj-gaveta');
    g.hidden = !sim;
    this.raiz.querySelector('.tj-mais')?.setAttribute('aria-expanded', String(sim));
    clearTimeout(this.gavetaTimer);
    if (sim) this.gavetaTimer = setTimeout(() => this.abrirGaveta(false), GAVETA_MS);
  }

  // Barra de itens do Minecraft: 1 a 9 escolhem o item, e o ⋯ abre o inventário (como no
  // Minecraft de celular). O item aceso é o último tocado — o jogo pode ter começado em outro.
  montarHotbar(el) {
    el.innerHTML = Array.from({ length: 9 }, (_, i) => `<button type="button" aria-label="Item ${i + 1}"${this.slot === i ? ' class="sel"' : ''}>${i + 1}</button>`).join('')
      + '<button type="button" class="tj-inv" aria-label="Inventário (E)">⋯</button>';
    const slots = [...el.querySelectorAll('button:not(.tj-inv)')];
    slots.forEach((b, i) => this.segurar(b, () => {
      this.apertar(`Digit${i + 1}`);
      this.slot = i;
      slots.forEach((s, j) => s.classList.toggle('sel', j === i));
    }, () => this.largar(`Digit${i + 1}`)));
    this.ligar(el.querySelector('.tj-inv'), { tecla: 'KeyE', menu: true });
  }

  ligar(el, b) {
    if (b.pad !== undefined) return this.segurar(el, () => this.pad?.botao(b.pad, true), () => this.pad?.botao(b.pad, false));
    if (b.texto) return this.segurar(el, () => {}, (tocou) => tocou && this.abrirTexto());
    if (b.volta) return this.segurar(el, () => {}, (tocou) => tocou && this.trocarMenu(false));
    if (b.trava) return this.segurar(el, () => this.travar(el, b), () => {});
    const partes = b.combo || (b.tecla ? [b.tecla] : b.mouse ? [`mouse:${b.mouse}`] : []);
    this.segurar(el, () => {
      for (const p of partes) this.apertar(p);
    }, (tocou) => {
      for (const p of [...partes].reverse()) this.largar(p);
      if (tocou && b.menu) this.trocarMenu(true);
      else if (tocou && b.fecha) this.trocarMenu(false);
    });
  }

  travar(el, b) {
    const liga = !this.travadas.has(b.a);
    if (liga) {
      this.travadas.set(b.a, b.trava);
      this.apertar(b.trava);
    } else {
      this.travadas.delete(b.a);
      this.largar(b.trava);
    }
    el.classList.toggle('on', liga);
  }

  // As travas (agachar, mirar, correr) não valem dentro do menu: Shift preso viraria Shift+clique
  // em todo item do inventário. Voltando ao jogo, apertam de novo.
  trocarMenu(on) {
    if (on === this.menu) return;
    for (const code of this.travadas.values()) {
      if (on) this.largar(code);
      else this.apertar(code);
    }
    this.menu = on;
    this.desenhar();
  }

  // ---------------------------------------------------------------- escolha do layout
  abrirPainel() {
    const p = this.painel;
    const det = this.detectado === 'generico' ? 'não reconheceu o jogo' : `reconheceu ${LAYOUTS[this.detectado].nome}`;
    const opcoes = [['auto', `Automático<small>${det}</small>`], ...Object.entries(LAYOUTS).map(([id, L]) => [id, L.nome])];
    p.querySelector('.tj-opcoes').innerHTML = opcoes
      .map(([id, txt]) => `<button type="button" data-layout="${id}"${this.escolha === id ? ' class="on" aria-pressed="true"' : ''}>${txt}</button>`).join('');
    p.querySelector('.tj-mira input').value = String(this.sens);
    p.querySelector('.tj-forca input').value = String(this.forca);
    this.mostrarTela();
    this.mostrarSens();
    p.querySelector('.tj-vol').hidden = !this.volume;
    if (this.volume) p.querySelector('.tj-vol input').value = String(this.volume.get());
    this.mostrarVolume();
    p.querySelectorAll('[data-op]').forEach((el) => { el.checked = !!opcoesJogo.get(el.dataset.op); });
    marcarPresets(p);
    p.hidden = false;
  }

  fecharPainel() { this.painel.hidden = true; }

  mostrarTopo() {
    this.raiz.classList.add('tj-topo-vis');
    clearTimeout(this.topoTimer);
    const some = () => {
      if (!this.painel.hidden) this.topoTimer = setTimeout(some, TOPO_MS);
      else this.raiz.classList.remove('tj-topo-vis');
    };
    this.topoTimer = setTimeout(some, TOPO_MS);
  }

  mostrarForca() {
    this.raiz.style.setProperty('--tj-op', String(this.forca / 100));
    this.painel.querySelector('.tj-forca output').textContent = `${this.forca}%`;
  }
  mostrarTela() {
    this.painel.querySelectorAll('[data-tela]').forEach((el) => {
      const on = el.dataset.tela === opcoesJogo.get('tela');
      el.classList.toggle('on', on);
      el.setAttribute('aria-checked', String(on));
    });
  }
  mostrarSens() { this.painel.querySelector('.tj-mira output').textContent = `${this.sens.toFixed(1)}×`; }
  mostrarVolume() { if (this.volume) this.painel.querySelector('.tj-vol output').textContent = `${Math.round(this.volume.get())}%`; }

  // ---------------------------------------------------------------- texto (chat)
  // O teclado do celular só abre num toque de verdade: por isso no soltar do dedo (pointerup).
  abrirTexto() {
    const t = this.layout?.texto || {};
    if (t.abre) this.tocar(t.abre);
    const form = this.raiz.querySelector('.tj-texto');
    form.elements.t.value = '';
    form.elements.t.placeholder = t.dica || 'Texto';
    form.hidden = false;
    form.elements.t.focus();
  }

  fecharTexto() {
    const form = this.raiz.querySelector('.tj-texto');
    if (form.hidden) return;
    form.hidden = true;
    form.elements.t.blur();
  }

  // ---------------------------------------------------------------- toques
  // Botão que fica apertado enquanto o dedo está nele (pular segurando, quebrar bloco segurando).
  // sobe(tocou): tocou é false quando o botão soltou sem o dedo sair dele de verdade (o celular
  // cancelou o toque, ou o botão sumiu na troca de layout) — aí só solta, sem abrir menu nem chat.
  segurar(el, desce, sobe) {
    let id = null;
    let fim = null;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (id !== null) return;
      id = e.pointerId;
      try { el.setPointerCapture(id); } catch { /* ponteiro já solto */ }
      el.classList.add('apertado');
      navigator.vibrate?.(8);
      fim = (tocou) => {
        this.presos.delete(fim);
        id = null;
        el.classList.remove('apertado');
        sobe(tocou);
      };
      this.presos.add(fim);
      desce();
    });
    el.addEventListener('pointerup', (e) => { if (e.pointerId === id) fim(true); });
    el.addEventListener('pointercancel', (e) => { if (e.pointerId === id) fim(false); });
  }

  // O analógico: no lugar dele, ou flutuante — o polegar que encosta em qualquer ponto da zona da
  // esquerda (.tj-zona) traz o analógico para baixo dele, como nos jogos de celular; ao soltar ele volta.
  ligarStick(el) {
    const knob = el.querySelector('.tj-knob');
    const zona = this.raiz.querySelector('.tj-zona');
    let id = null;
    let cx = 0, cy = 0, raio = 60;
    const aplicar = (x, y) => {
      let dx = (x - cx) / raio;
      let dy = (y - cy) / raio;
      const len = Math.hypot(dx, dy);
      if (len > 1) { dx /= len; dy /= len; }
      knob.style.transform = `translate(${dx * raio}px, ${dy * raio}px)`;
      if (this.layout?.virtual) return void this.pad?.stick('l', dx, dy);
      const correr = this.layout?.correr || 'ShiftLeft';
      const quer = direcoesDoStick(dx, dy, correr);
      el.classList.toggle('correndo', quer.has(correr));
      // a tecla de correr desce antes do W (o Minecraft só corre assim)
      for (const c of [correr, 'KeyW', 'KeyA', 'KeyS', 'KeyD']) {
        const tem = this.doStick.has(c);
        if (quer.has(c) && !tem) {
          this.doStick.add(c);
          this.apertar(c);
        } else if (!quer.has(c) && tem) {
          this.doStick.delete(c);
          this.largar(c);
        }
      }
    };
    this.soltarStick = () => {
      id = null;
      el.classList.remove('ativo', 'correndo');
      knob.style.transform = '';
      el.style.transform = '';
      if (this.layout?.virtual) this.pad?.stick('l', 0, 0);
      for (const c of this.doStick) this.largar(c);
      this.doStick.clear();
    };
    const comeca = (e, alvo, flutuante) => {
      e.preventDefault();
      if (id !== null || this.editando) return;
      id = e.pointerId;
      el.style.transform = '';
      const r = el.getBoundingClientRect();
      raio = r.width / 2;
      if (flutuante) {
        // o centro vai para baixo do polegar
        el.style.transform = `translate(${e.clientX - (r.left + raio)}px, ${e.clientY - (r.top + raio)}px)`;
        cx = e.clientX;
        cy = e.clientY;
      } else {
        cx = r.left + raio;
        cy = r.top + r.height / 2;
      }
      try { alvo.setPointerCapture(id); } catch { /* ponteiro já solto */ }
      el.classList.add('ativo');
      aplicar(e.clientX, e.clientY);
    };
    const move = (e) => {
      if (e.pointerId === id) aplicar(e.clientX, e.clientY);
    };
    const solta = (e) => {
      if (e.pointerId !== id) return;
      id = null;
      el.classList.remove('ativo');
      aplicar(cx, cy);
      el.style.transform = '';
    };
    el.addEventListener('pointerdown', (e) => comeca(e, el, false));
    zona.addEventListener('pointerdown', (e) => comeca(e, zona, true));
    for (const alvo of [el, zona]) {
      alvo.addEventListener('pointermove', move);
      alvo.addEventListener('pointerup', solta);
      alvo.addEventListener('pointercancel', solta);
    }
  }

  // No jogo, arrastar = mexer o mouse (a câmera). Só o primeiro dedo vale: o segundo dedo está
  // apertando um botão.
  // No menu é tela de toque: o cursor de lá vai para baixo do dedo (e segue o dedo que arrasta), e
  // soltar sem ter arrastado clica onde o dedo encostou — sem levar o cursor até lá aos poucos.
  ligarOlhar(el) {
    let id = null;
    let ux = 0, uy = 0, x0 = 0, y0 = 0;
    let noMenu = false; // este dedo encostou com os botões de menu na tela
    let arrastou = false;
    let virtual = false; // layout PS5: o dedo é o analógico direito, com o centro onde encostou
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.fecharPainel();
      if (id !== null) return;
      id = e.pointerId;
      ux = x0 = e.clientX;
      uy = y0 = e.clientY;
      noMenu = this.menu;
      arrastou = false;
      virtual = !!this.layout?.virtual;
      try { el.setPointerCapture(id); } catch { /* ponteiro já solto */ }
      if (noMenu) this.cursorNoDedo(e, 'move');
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id || !this.key) return;
      if (virtual) {
        let x = (e.clientX - x0) / RAIO_DIR;
        let y = (e.clientY - y0) / RAIO_DIR;
        const len = Math.hypot(x, y);
        if (len > 1) { x /= len; y /= len; }
        this.pad?.stick('r', x, y);
        return;
      }
      if (noMenu) {
        if (Math.hypot(e.clientX - x0, e.clientY - y0) >= TOQUE_PX) arrastou = true;
        this.cursorNoDedo(e, 'move');
        return;
      }
      // os pontos intermediários deixam o giro liso mesmo com o celular mandando poucos eventos
      const juntos = e.getCoalescedEvents?.();
      const pts = juntos?.length ? juntos : [e];
      let dx = 0, dy = 0;
      for (const p of pts) {
        dx += p.clientX - ux;
        dy += p.clientY - uy;
        ux = p.clientX;
        uy = p.clientY;
      }
      this.olhar(dx * OLHAR, dy * OLHAR);
    });
    el.addEventListener('pointerup', (e) => {
      if (e.pointerId !== id) return;
      id = null;
      if (virtual) return void this.pad?.stick('r', 0, 0);
      if (!noMenu || arrastou) return;
      // o movimento que esperava a vez sai antes do clique (senão chegaria depois e tiraria o
      // cursor do lugar); o tremido do dedo não muda onde o clique cai
      this.controle.enviarMove();
      const ponto = { clientX: x0, clientY: y0 };
      this.cursorNoDedo(ponto, 'down');
      this.cursorNoDedo(ponto, 'up');
    });
    el.addEventListener('pointercancel', (e) => {
      if (e.pointerId !== id) return;
      id = null;
      if (virtual) this.pad?.stick('r', 0, 0);
    });
  }

  // Leva o cursor do PC ao ponto da imagem embaixo do dedo (x, y de 0 a 1, descontadas as faixas
  // pretas em volta) e, com 'down'/'up', clica ali. Nas faixas pretas não faz nada.
  cursorNoDedo(e, a) {
    const video = this.controle.jogo?.video;
    if (!this.key || !video) return;
    const p = this.controle.ponto(video, e);
    if (!p.dentro) return;
    const ev = { t: 'mouse', a, x: p.x, y: p.y, b: 'left', n: 1, mod: 0, abs: true };
    if (a === 'move') this.controle.mover(this.key, ev, MOVE_MS);
    else this.controle.mandar(this.key, ev);
  }

  // ---------------------------------------------------------------- envio
  apertar(p) {
    const n = (this.seguras.get(p) || 0) + 1;
    this.seguras.set(p, n);
    if (n === 1) this.enviar(p, true);
  }

  largar(p) {
    const n = (this.seguras.get(p) || 0) - 1;
    if (n > 0) return void this.seguras.set(p, n);
    if (!this.seguras.delete(p)) return;
    this.enviar(p, false);
  }

  // aperta e solta (um toque)
  tocar(p) {
    this.apertar(p);
    this.largar(p);
  }

  enviar(p, desce) {
    if (!this.key) return;
    const a = desce ? 'down' : 'up';
    if (p.startsWith('mouse:')) {
      this.controle.mandar(this.key, { t: 'mouse', a, x: 0.5, y: 0.5, b: p.slice(6), n: 1, mod: 0 });
      return;
    }
    const t = teclaDe(p);
    this.controle.mandar(this.key, { t: 'tecla', a, key: t.key, code: p, kc: t.kc, mod: 0 });
  }

  // solta tudo o que a tela segura (botões, analógico, travas) — antes de trocar de layout e de sair
  soltarTudo() {
    for (const fim of [...this.presos]) fim(false);
    this.soltarStick?.();
    for (const p of this.seguras.keys()) this.enviar(p, false);
    this.seguras.clear();
    this.travadas.clear();
    this.pad?.soltar('toque');
    this.soltarGiro();
  }

  // ---------------------------------------------------------------- ligar e desligar
  // titulo: o título da tela (a sala de quem compartilha põe nele o nome do jogo reconhecido)
  mostrar(key, titulo) {
    this.key = key;
    this.detectado = layoutDoTitulo(titulo);
    this.escolha = this.escolhas.get(key) || 'auto';
    this.layout = null;
    this.aplicar(this.escolha === 'auto' ? this.detectado : this.escolha);
    this.raiz.hidden = false;
    document.body.classList.add('toque-jogo');
    const nome = this.layout.nome;
    if (this.layout.virtual) {
      this.toast(`Modo jogo no controle do ${nome}: o analógico da esquerda anda, arraste o dedo à direita para a câmera. Um controle de verdade ligado no aparelho também vale.`, 'info', 7000);
      return;
    }
    this.toast(this.layout === LAYOUTS.generico
      ? `Modo jogo: analógico anda, arraste o dedo para olhar. Toque nos ajustes, no canto, para usar os botões do Minecraft ou do God of War.`
      : `Modo jogo com os botões do ${nome}: analógico anda, arraste o dedo para olhar. ${this.layout.dica}`, 'info', 7000);
  }

  // A sala de quem compartilha contou qual jogo está na tela: troca sozinho, a não ser que a
  // pessoa tenha escolhido à mão.
  jogoDaTela(key, titulo) {
    if (key !== this.key) return;
    const id = layoutDoTitulo(titulo);
    if (id === this.detectado) return;
    this.detectado = id;
    if (!this.painel.hidden) this.abrirPainel();
    if (this.escolha !== 'auto') return;
    this.aplicar(id);
    if (id !== 'generico') this.toast(`${LAYOUTS[id].nome} na tela: o controle passou para os botões dele.`, 'info', 4000);
  }

  esconder() {
    this.soltarTudo();
    this.fecharTexto();
    this.fecharPainel();
    this.menu = false;
    this.key = null;
    this.raiz.hidden = true;
    document.body.classList.remove('toque-jogo');
  }
}
