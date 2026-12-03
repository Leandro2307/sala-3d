// Mapa das teclas do PC no controle virtual (teclado-pad.js): cada tecla, botão do mouse ou dente da
// rodinha aponta para uma ação do controle (um botão, uma direção do analógico, o touchpad, a
// inclinação). Quem joga troca o que quiser no painel "Mapear teclas" (Opções do modo jogo): o R2 vem
// no E, mas a pessoa quer no W — clica no R2, aperta o W e pronto; o W sai do "andar para frente" e o
// painel avisa. Fica guardado neste navegador (localStorage), vale para o PS5 e para o Switch (os
// botões são pela posição: o ✕ do PS5 é o B do Switch).
//
// Tecla sem ação continua indo como tecla para o PC (F11 do emulador, por exemplo). O movimento do
// mouse é sempre o analógico direito; os botões do analógico direito no teclado somam com ele.

const CHAVE = 'sala3d-mapa-teclas';

// entrada -> ação. Entradas: o e.code do teclado, Mouse* (botões) e Roda* (dentes da rodinha)
// O padrão (desde 2026-11-19) é o layout de teclado e mouse mais usado para jogar no controle (o dos
// adaptadores e programas como reWASD, XIM e Cronus, e o dos jogos de PlayStation que saíram no PC):
// clique direito mira (L2), esquerdo atira (R2; pedido do usuário em 2026-11-25), Espaço pula (✕), C/Ctrl agacha (○), R recarrega ou
// interage (□), F entra no carro (△), Shift corre (L3), Q golpeia (R3). Desde a v6 a rodinha e o Mouse 4 ficam
// sem nada (pedido do usuário em 2026-11-28: o △ só no F e o L1 só no Tab).
export const PADRAO = Object.freeze({
  Space: 'b0', Enter: 'b0',
  KeyC: 'b1', ControlLeft: 'b1', ControlRight: 'b1', Backspace: 'b1',
  KeyR: 'b2',
  KeyF: 'b3',
  Tab: 'b4', KeyE: 'b5', MouseX2: 'b5',
  MouseRight: 'b6', MouseLeft: 'b7',
  ShiftLeft: 'b10', ShiftRight: 'b10', KeyQ: 'b11', MouseMiddle: 'b11',
  KeyV: 'b8', Escape: 'b9', KeyH: 'b16', KeyM: 'mapa', KeyN: 'b17',
  ArrowUp: 'b12', ArrowDown: 'b13', ArrowLeft: 'b14', ArrowRight: 'b15',
  Digit1: 'b12', Digit2: 'b15', Digit3: 'b13', Digit4: 'b14',
  KeyW: 'ly-', KeyS: 'ly+', KeyA: 'lx-', KeyD: 'lx+',
  AltLeft: 'tp', AltRight: 'tp', KeyJ: 'giro',
});
// v6 (2026-11-28, pedido do usuário): o R3 sai do V e vai para o Q (o V fica com o Create/−); o Mouse 4 sai do L1
// (fica só o Tab) e a rodinha sai do △ (fica só o F).
// v5 (2026-11-28, pedido do usuário): o L1 sai do Q e vai para o Tab (a roda de armas do GTA no PC); o Q
// fica com o Create/− (no PS5 travado; no Switch o − do emulador). O M abre o mapa do PS5 (ação 'mapa') e o
// clique do touchpad que era dele vai para o N.
// v2: o padrão novo. O mapa guardado na v1 (o padrão de antes, ou trocado em cima dele) dá lugar a ele.
// v3 (um dia só): esquerdo mirava e direito atirava. v4: direito mira e esquerdo atira. No mapa guardado na
// v3 só os dois cliques trocam, e só se estavam como no padrão dela.
const VERSAO_MAPA = 6;

// as direções dos analógicos: ação -> [eixo, sinal]
export const EIXO = {
  'ly-': ['ly', -1], 'ly+': ['ly', 1], 'lx-': ['lx', -1], 'lx+': ['lx', 1],
  'ry-': ['ry', -1], 'ry+': ['ry', 1], 'rx-': ['rx', -1], 'rx+': ['rx', 1],
};

// o botão do evento do controle.js -> a entrada do mapa
export const MOUSE = { left: 'MouseLeft', right: 'MouseRight', middle: 'MouseMiddle', x1: 'MouseX1', x2: 'MouseX2' };

// todas as ações, na ordem do painel. ps5/sw: o nome no controle de cada um; so: só num layout
export const ACOES = [
  { id: 'b0', grupo: 'Botões', ps5: '✕', sw: 'B', nome: 'Botão de baixo' },
  { id: 'b1', ps5: '○', sw: 'A', nome: 'Botão da direita' },
  { id: 'b2', ps5: '□', sw: 'Y', nome: 'Botão da esquerda' },
  { id: 'b3', ps5: '△', sw: 'X', nome: 'Botão de cima' },
  { id: 'b4', grupo: 'Ombros e gatilhos', ps5: 'L1', sw: 'L', nome: 'Ombro esquerdo' },
  { id: 'b5', ps5: 'R1', sw: 'R', nome: 'Ombro direito' },
  { id: 'b6', ps5: 'L2', sw: 'ZL', nome: 'Gatilho esquerdo' },
  { id: 'b7', ps5: 'R2', sw: 'ZR', nome: 'Gatilho direito' },
  { id: 'ly-', grupo: 'Analógico esquerdo (andar)', ps5: '↑', nome: 'Para frente' },
  { id: 'ly+', ps5: '↓', nome: 'Para trás' },
  { id: 'lx-', ps5: '←', nome: 'Para a esquerda' },
  { id: 'lx+', ps5: '→', nome: 'Para a direita' },
  { id: 'b10', ps5: 'L3', nome: 'Afundar o analógico esquerdo' },
  { id: 'ry-', grupo: 'Analógico direito (câmera — o mouse também mexe)', ps5: '↑', nome: 'Olhar para cima' },
  { id: 'ry+', ps5: '↓', nome: 'Olhar para baixo' },
  { id: 'rx-', ps5: '←', nome: 'Olhar para a esquerda' },
  { id: 'rx+', ps5: '→', nome: 'Olhar para a direita' },
  { id: 'b11', ps5: 'R3', nome: 'Afundar o analógico direito' },
  { id: 'b12', grupo: 'Direcional', ps5: '↑', nome: 'Cima' },
  { id: 'b13', ps5: '↓', nome: 'Baixo' },
  { id: 'b14', ps5: '←', nome: 'Esquerda' },
  { id: 'b15', ps5: '→', nome: 'Direita' },
  // Create e Options: só no Switch (− e +). No PS5 saíram do mapa e ficam travados como o PS (ps5-nativo.js)
  { id: 'b8', grupo: 'Menu', ps5: 'Create', sw: '−', nome: 'Botão da esquerda do meio', so: 'switch' },
  { id: 'b9', ps5: 'Options', sw: '+', nome: 'Botão da direita do meio (pausa)', so: 'switch' },
  { id: 'b16', ps5: 'PS', sw: 'Home', nome: 'Botão do meio' },
  { id: 'tp', grupo: 'Só no PS5', ps5: 'Touchpad', nome: 'Segure e mexa o mouse: o dedo no touchpad (com clique esquerdo, afunda)', so: 'ps5' },
  { id: 'b17', ps5: 'Afundar touchpad', nome: 'Clique do touchpad', so: 'ps5' },
  // o Options está travado (ps5-nativo.js): o PC da casa aperta o Options e escolhe o Mapa, e não deixa voltar
  // para a lista do menu (o ○ e o M de novo fecham tudo)
  { id: 'mapa', ps5: 'Mapa', nome: 'Abre o mapa do jogo (o menu de pausa continua travado)', so: 'ps5' },
  { id: 'giro', ps5: 'Inclinar', nome: 'Liga/desliga: o mouse inclina o controle (giroscópio)', so: 'ps5' },
];
const POR_ID = Object.fromEntries(ACOES.map((a) => [a.id, a]));

// o nome da ação no controle do layout ('ps5' ou 'switch')
export function rotulo(id, layout = 'ps5') {
  const a = POR_ID[id];
  if (!a) return id;
  return (layout === 'switch' && a.sw) || a.ps5;
}

// a rodinha só manda pulsos: só trava botões (não dá para segurar um analógico nela)
const ehBotao = (id) => /^b\d+$/.test(id);
const ehRoda = (entrada) => entrada === 'RodaBaixo' || entrada === 'RodaCima';

const NOMES = {
  Space: 'Espaço', Enter: 'Enter', Tab: 'Tab', Escape: 'Esc', Backspace: '⌫', CapsLock: 'Caps',
  ShiftLeft: 'Shift', ShiftRight: 'Shift dir.', ControlLeft: 'Ctrl', ControlRight: 'Ctrl dir.',
  AltLeft: 'Alt', AltRight: 'AltGr', MetaLeft: 'Win', MetaRight: 'Win dir.', ContextMenu: 'Menu',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  Backquote: "'", Minus: '-', Equal: '=', BracketLeft: '´', BracketRight: '[', Backslash: ']',
  Semicolon: 'Ç', Quote: '~', Comma: ',', Period: '.', Slash: ';', IntlRo: '/', IntlBackslash: '\\',
  Insert: 'Ins', Delete: 'Del', Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn',
  MouseLeft: 'Clique esq.', MouseRight: 'Clique dir.', MouseMiddle: 'Clique do meio',
  MouseX1: 'Mouse 4 (lateral)', MouseX2: 'Mouse 5 (lateral)', RodaBaixo: 'Roda ↓', RodaCima: 'Roda ↑',
};
// o nome curto da entrada, como está escrito no teclado (ABNT2)
export function nomeEntrada(e) {
  if (NOMES[e]) return NOMES[e];
  let m = /^Key([A-Z])$/.exec(e);
  if (m) return m[1];
  m = /^Digit(\d)$/.exec(e);
  if (m) return m[1];
  m = /^Numpad(.+)$/.exec(e);
  if (m) return `Num ${{ Add: '+', Subtract: '-', Multiply: '*', Divide: '/', Decimal: ',', Enter: 'Enter' }[m[1]] || m[1]}`;
  return e;
}

// Modo carro (GTA e parecidos): no carro o W acelera (R2) e o S freia/dá ré (L2), mas a pé o R2 atira e
// o L2 mira — o W não pode fazer as duas coisas. Ligado aqui, o △ (o botão de entrar no carro, F no
// padrão) troca de modo a cada toque: no carro valem as teclas desta camada por cima do mapa; △ de
// novo volta a pé. A sala não vê o jogo por dentro: se o △ não entrou no carro, um △ longe de carro
// acerta o modo. Desligado (o padrão), o △ é só o △.
// 'troca': uma tecla que só troca de modo (a pé / no carro) sem apertar nada no jogo — o Y no padrão
// (pedido do usuário em 2026-11-26: mais fácil de entender que o ' de antes; o Num * de antes do ' faltava
// nos notebooks).
// Serve para acertar o modo sem o △ (que no jogo entra/sai do carro).
// Desde 2026-11-20 o modo carro já vem ligado (antes quem jogava tinha que ir marcar nas opções).
export const CARRO_PADRAO = Object.freeze({ KeyW: 'b7', KeyS: 'b6', KeyY: 'troca' });
// Como o modo carro trabalha (pedido do usuário em 2026-11-25: o W anda e acelera):
//   soma   (padrão) o △ troca; no carro o W acelera E continua andando, então com o modo trocado dá para andar
//   troca  o △ troca; no carro o W só acelera (avião e moto, onde o analógico para frente abaixa o bico)
//   sempre não troca nada: o W anda e acelera o tempo todo (corrida; no GTA ele atira andando a pé)
//   off    o △ é só o △
export const MODOS_CARRO = [
  { id: 'soma', nome: 'Troca, e o W anda e acelera no carro (recomendado)' },
  { id: 'troca', nome: 'Troca, e no carro o W só acelera (avião, moto)' },
  { id: 'sempre', nome: 'O W anda e acelera sempre, sem trocar (corrida; no GTA atira a pé)' },
  { id: 'off', nome: 'Desligado' },
];
// t do carro gravado: 1 = com a tecla de troca; 2 = ligado e com o ' no padrão; 3 = com o modo;
// 4 = troca no Y (ver ler())
const VERSAO_CARRO = 4;
export const CARRO_ACOES = ['b7', 'b6', 'troca']; // as ações que o painel deixa pôr no carro
const CARRO_NOME = { b7: 'Acelerar (no carro)', b6: 'Frear / ré (no carro)', troca: 'Só troca a pé / no carro (não aperta nada)' };
const rotuloCarro = (id, layout) => (id === 'troca' ? '🚗' : rotulo(id, layout));
export const ENTRA_CARRO = 'b3';

function ler() {
  const r = { mapa: { ...PADRAO }, carro: { modo: 'soma', t: VERSAO_CARRO, mapa: { ...CARRO_PADRAO } } };
  try {
    const o = JSON.parse(localStorage.getItem(CHAVE) || 'null');
    if (o && [1, 2, 3, 4, 5, VERSAO_MAPA].includes(o.v) && o.mapa && typeof o.mapa === 'object') {
      if (o.v >= 2) {
        r.mapa = {};
        for (const [e, a] of Object.entries(o.mapa)) if (POR_ID[a] && (!ehRoda(e) || ehBotao(a))) r.mapa[e] = a;
        if (o.v === 3 && r.mapa.MouseLeft === 'b6' && r.mapa.MouseRight === 'b7') Object.assign(r.mapa, { MouseLeft: 'b7', MouseRight: 'b6' });
        // antes da v5: o Q e o Tab trocam (se estavam como no padrão) e o M passa do touchpad para o mapa
        if (o.v < 5) {
          if (r.mapa.KeyQ === 'b4' && r.mapa.Tab === 'b8') Object.assign(r.mapa, { KeyQ: 'b8', Tab: 'b4' });
          if (r.mapa.KeyM === 'b17') {
            r.mapa.KeyM = 'mapa';
            if (!r.mapa.KeyN) r.mapa.KeyN = 'b17';
          }
        }
        // antes da v6: o que estava como no padrão de antes muda (o trocado à mão fica)
        if (o.v < 6) {
          if (r.mapa.KeyV === 'b11' && (r.mapa.KeyQ === 'b8' || !r.mapa.KeyQ)) Object.assign(r.mapa, { KeyQ: 'b11', KeyV: 'b8' });
          if (r.mapa.MouseX1 === 'b4') delete r.mapa.MouseX1;
          for (const e of ['RodaCima', 'RodaBaixo']) if (r.mapa[e] === 'b3') delete r.mapa[e];
        }
      }
      if (o.carro && typeof o.carro === 'object') {
        const t = Number(o.carro.t) || 0;
        // gravado antes da v2: o modo carro liga (era desligado no padrão e ninguém sabia marcar);
        // depois dela vale o que a pessoa escolheu. Na v2 era só liga/desliga: ligado vira 'soma'
        if (t >= 3) r.carro.modo = MODOS_CARRO.some((m) => m.id === o.carro.modo) ? o.carro.modo : 'soma';
        else if (t === 2 && !o.carro.ligado) r.carro.modo = 'off';
        if (o.carro.mapa && typeof o.carro.mapa === 'object') {
          r.carro.mapa = {};
          for (const [e, a] of Object.entries(o.carro.mapa)) if (CARRO_ACOES.includes(a) && !ehRoda(e)) r.carro.mapa[e] = a;
          // antes da v4: a troca do padrão (Num * antes da v2, ' depois) passa para o Y; quem pôs outra
          // tecla fica com a dela
          if (t < 4) {
            for (const v of ['NumpadMultiply', 'Backquote']) if (r.carro.mapa[v] === 'troca') delete r.carro.mapa[v];
            if (!Object.values(r.carro.mapa).includes('troca') && !r.carro.mapa.KeyY) r.carro.mapa.KeyY = 'troca';
          }
        }
      }
    }
  } catch { /* sem armazenamento */ }
  return r;
}

let { mapa, carro } = ler();
const ouvintes = new Set();
function gravar() {
  try { localStorage.setItem(CHAVE, JSON.stringify({ v: VERSAO_MAPA, mapa, carro })); } catch { /* sem armazenamento */ }
  for (const f of ouvintes) f();
}

export const mapaTeclas = {
  // a ação de uma entrada (ou undefined: a tecla vai como tecla)
  acao: (entrada) => mapa[entrada],
  // as entradas de uma ação, na ordem em que foram postas
  entradas: (id) => Object.keys(mapa).filter((e) => mapa[e] === id),
  // põe a entrada na ação. somar: junto com as que já tem; senão, no lugar delas. Devolve o que
  // mudou: { erro } ou { tirou: a ação que a entrada fazia antes (ela sai de lá) }
  definir(id, entrada, somar = false) {
    if (!POR_ID[id]) return { erro: 'ação desconhecida' };
    if (ehRoda(entrada) && !ehBotao(id)) return { erro: 'A rodinha só manda toques: ela só pode ser um botão.' };
    const tirou = mapa[entrada] && mapa[entrada] !== id ? mapa[entrada] : null;
    if (!somar) for (const e of Object.keys(mapa)) if (mapa[e] === id) delete mapa[e];
    mapa[entrada] = id;
    gravar();
    return { tirou };
  },
  // tira a entrada: ela volta a ir como tecla (botão do mouse: não faz nada)
  remover(entrada) {
    if (!(entrada in mapa)) return;
    delete mapa[entrada];
    gravar();
  },
  // tira todas as entradas da ação
  limpar(id) {
    let mudou = false;
    for (const e of Object.keys(mapa)) if (mapa[e] === id) { delete mapa[e]; mudou = true; }
    if (mudou) gravar();
  },
  // "Voltar ao padrão" volta as teclas do carro também (o modo carro escolhido fica como está)
  restaurar() {
    mapa = { ...PADRAO };
    carro.mapa = { ...CARRO_PADRAO };
    gravar();
  },
  // ---- modo carro
  carroLigado: () => carro.modo !== 'off',
  modoCarro: () => carro.modo,
  definirModoCarro(id) {
    if (!MODOS_CARRO.some((m) => m.id === id)) return;
    carro.modo = id;
    gravar();
  },
  // a pé e no carro são dois modos (△ e a tecla de troca passam de um para o outro)
  carroTroca: () => carro.modo === 'soma' || carro.modo === 'troca',
  // as ações de uma entrada, a pé ou no carro. No carro, a tecla de acelerar/frear que também anda faz as
  // duas coisas (W: R2 e para frente), menos no modo 'troca'
  acoes(entrada, noCarro) {
    const base = mapa[entrada];
    const doCarro = carro.mapa[entrada];
    if (!noCarro || carro.modo === 'off' || !doCarro || doCarro === 'troca') return base ? [base] : [];
    return carro.modo !== 'troca' && /^l[xy]/.test(base || '') ? [doCarro, base] : [doCarro];
  },
  // a entrada só troca de modo (vale a pé e no carro)
  trocaCarro: (entrada) => (carro.modo === 'soma' || carro.modo === 'troca') && carro.mapa[entrada] === 'troca',
  entradasCarro: (id) => Object.keys(carro.mapa).filter((e) => carro.mapa[e] === id),
  definirCarro(id, entrada, somar = false) {
    if (!CARRO_ACOES.includes(id)) return { erro: 'ação desconhecida' };
    if (ehRoda(entrada)) return { erro: 'A rodinha não vale no carro: escolha uma tecla ou um botão do mouse.' };
    const tirou = carro.mapa[entrada] && carro.mapa[entrada] !== id ? carro.mapa[entrada] : null;
    if (!somar) for (const e of Object.keys(carro.mapa)) if (carro.mapa[e] === id) delete carro.mapa[e];
    carro.mapa[entrada] = id;
    gravar();
    return { tirou };
  },
  removerCarro(entrada) {
    if (!(entrada in carro.mapa)) return;
    delete carro.mapa[entrada];
    gravar();
  },
  limparCarro(id) {
    let mudou = false;
    for (const e of Object.keys(carro.mapa)) if (carro.mapa[e] === id) { delete carro.mapa[e]; mudou = true; }
    if (mudou) gravar();
  },
  padraoCarro(id) {
    const agora = this.entradasCarro(id).sort().join();
    const antes = Object.keys(CARRO_PADRAO).filter((e) => CARRO_PADRAO[e] === id).sort().join();
    return agora === antes;
  },
  // a ação está como no padrão? (sem nada: true para ações sem entrada no padrão)
  padrao(id) {
    const agora = this.entradas(id).sort().join();
    const antes = Object.keys(PADRAO).filter((e) => PADRAO[e] === id).sort().join();
    return agora === antes;
  },
  personalizado() { return ACOES.some((a) => !this.padrao(a.id)) || CARRO_ACOES.some((id) => !this.padraoCarro(id)); },
  ouvir(f) { ouvintes.add(f); },
};

// o texto curto das teclas de uma ação: "E", "Shift / Clique 4" ou "—"
// as entradas de uma ação para mostrar: o lado direito do Shift/Ctrl/Alt, com o esquerdo junto, não precisa
export const visiveis = (id) => mapaTeclas.entradas(id).filter((e, _, todas) => !/Right$/.test(e) || !todas.includes(e.replace(/Right$/, 'Left')));
export function teclasDe(id) {
  const es = visiveis(id);
  return es.length ? es.map(nomeEntrada).join(' / ') : '—';
}

// a legenda do canto do modo jogo: [{ id, botao ('✕', 'L1' ou, no Switch, 'B'), teclas ('Espaço') }]
// dos botões da frente, dos ombros e gatilhos, L3/R3 e o touchpad (só PS5). Os analógicos não entram.
// Uma tecla só por botão (a primeira, sem a rodinha), com o nome curto: a legenda fica pequena.
const CURTO = { MouseLeft: '🖱 esq', MouseRight: '🖱 dir', MouseMiddle: '🖱 meio', MouseX1: '🖱 4', MouseX2: '🖱 5', ShiftRight: 'Shift', ControlRight: 'Ctrl' };
const LEGENDA = ['b0', 'b1', 'b2', 'b3', 'b4', 'b6', 'b5', 'b7', 'b10', 'b11', 'tp'];
// noCarro: o L2 e o R2 mostram as teclas do carro (S e W), e vêm com carro: true
export function legendaBotoes(layout = 'ps5', noCarro = false) {
  return LEGENDA.filter((id) => !POR_ID[id].so || POR_ID[id].so === layout).map((id) => {
    const c = noCarro && mapaTeclas.carroLigado() ? mapaTeclas.entradasCarro(id)[0] : null;
    const e = c || visiveis(id).find((x) => !ehRoda(x));
    return { id, botao: id === 'tp' ? 'Touch' : rotulo(id, layout), teclas: e ? CURTO[e] || nomeEntrada(e) : '—', ...(c ? { carro: true } : {}) };
  });
}

// o aviso grande do modo carro (o quadro do canto e o do meio da tela, os dois montados no modo-carro.js):
// { icone, nome, faz ('W anda + acelera · S ré + freia'), troca (' F ou \' ') }; null com o modo desligado
export function textoModoCarro(noCarro) {
  const modo = mapaTeclas.modoCarro();
  if (modo === 'off') return null;
  const nome1 = (e) => CURTO[e] || nomeEntrada(e);
  const c = (id) => mapaTeclas.entradasCarro(id);
  const anda = (e) => mapaTeclas.acoes(e, true).length > 1;
  const acel = c('b7').map((e) => `${nome1(e)} ${anda(e) ? 'anda + acelera' : 'acelera'}`)[0];
  const freia = c('b6').map((e) => `${nome1(e)} freia / ré`)[0];
  const carro = [acel, freia].filter(Boolean).join(' · ');
  if (modo === 'sempre') return { icone: '🚶🚗', nome: 'A PÉ + CARRO', faz: carro, troca: '', noCarro: true };
  const teclas = [...visiveis(ENTRA_CARRO).filter((e) => !ehRoda(e)).slice(0, 1), ...c('troca').slice(0, 1)].map(nome1);
  const ks = ['ly-', 'lx-', 'ly+', 'lx+'].map((id) => mapaTeclas.entradas(id).map(nome1)[0]);
  const andar = ks.every((k) => k?.length === 1) ? `${ks.join('')} anda` : 'as teclas de andar';
  return noCarro
    ? { icone: '🚗', nome: 'NO CARRO', faz: carro, troca: teclas.join(' ou '), noCarro: true }
    : { icone: '🚶', nome: 'A PÉ', faz: andar, troca: teclas.join(' ou '), noCarro: false };
}

// o recado que aparece ao entrar no modo jogo, montado do mapa de agora
export function dicaTeclado(layout) {
  if (layout !== 'ps5' && layout !== 'switch') return '';
  const t = (id) => teclasDe(id);
  const ks = ['ly-', 'lx-', 'ly+', 'lx+'].map((id) => mapaTeclas.entradas(id).map(nomeEntrada)[0] || '');
  const partes = [];
  for (const a of ACOES) {
    if (a.so && a.so !== layout) continue;
    if (EIXO[a.id] || !mapaTeclas.entradas(a.id).length) continue;
    if (a.id === 'tp') { partes.push(`${t('tp')} + mouse: touchpad`); continue; }
    if (a.id === 'giro') { partes.push(`${t('giro')}: o mouse inclina o controle`); continue; }
    partes.push(`${t(a.id)} ${rotulo(a.id, layout)}`);
  }
  const andar = !ks.every(Boolean) ? 'O analógico esquerdo' : ks.every((k) => k.length === 1) ? ks.join('') : ks.join(' ');
  let noCarro = '';
  // a rodinha não troca o modo carro (ela trava o botão; teclado-pad.js)
  const entra = visiveis(ENTRA_CARRO).filter((e) => !ehRoda(e)).map(nomeEntrada).join(' / ');
  if (mapaTeclas.modoCarro() === 'sempre') noCarro = ` ${textoModoCarro(true).faz}, sempre.`;
  else if (mapaTeclas.carroLigado() && entra) {
    const c = (id) => mapaTeclas.entradasCarro(id).map(nomeEntrada).join(' / ');
    noCarro = ` Modo carro: ${entra} entra no carro e ${[c('b7') && `${c('b7')} acelera`, c('b6') && `${c('b6')} freia`].filter(Boolean).join(', ') || 'troca as teclas'}; ${entra} de novo volta a pé${c('troca') ? ` (${c('troca')} só troca o modo)` : ''}.`;
  }
  return `${andar} anda, o mouse mexe a câmera. ${partes.join(' · ')}.${noCarro} Para ver ou trocar: Opções → Teclas do controle.`;
}

// ------------------------------------------------------------------ o painel "Mapear teclas"

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// o controle desenhado: cada peça tem data-acao (acende ao passar o mouse na linha, ao apertar a tecla
// e ao clicar nela, que escolhe a ação para trocar). Os rótulos com as teclas ficam do lado de cada peça.
// [ação, x, y, alinhamento] de cada rótulo
const ROTULOS = [
  ['b6', 92, 36, 'end'], ['b7', 548, 36, 'start'], ['b4', 92, 66, 'end'], ['b5', 548, 66, 'start'],
  ['b8', 200, 82, 'end'], ['b9', 440, 82, 'start'],
  ['b12', 150, 120, 'middle'], ['b13', 150, 222, 'middle'], ['b14', 108, 170, 'end'], ['b15', 192, 170, 'start'],
  ['b3', 490, 104, 'middle'], ['b0', 490, 232, 'middle'], ['b2', 428, 170, 'end'], ['b1', 552, 170, 'start'],
  ['b16', 320, 228, 'middle'], ['b10', 240, 196, 'middle'], ['b11', 400, 196, 'middle'],
];

function desenho(layout) {
  const ps5 = layout === 'ps5';
  const face = (id, x, y) => `<g class="mt-p mt-face${ps5 ? ` mt-cor-${id}` : ''}" data-acao="${id}"><circle cx="${x}" cy="${y}" r="17"/><text x="${x}" y="${y + 5}" class="mt-g">${esc(rotulo(id, layout))}</text></g>`;
  const seta = (id, x, y, w, h, s) => `<g class="mt-p" data-acao="${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5"/><text x="${x + w / 2}" y="${y + h / 2 + 4}" class="mt-g mt-g-p">${s}</text></g>`;
  const ombro = (id, x, y, h) => `<g class="mt-p" data-acao="${id}"><rect x="${x}" y="${y}" width="96" height="${h}" rx="9"/><text x="${x + 48}" y="${y + h / 2 + 5}" class="mt-g">${esc(rotulo(id, layout))}</text></g>`;
  const stick = (pre, x, y, nome) => `<g>
      <circle cx="${x}" cy="${y}" r="34" class="mt-base"/>
      <g class="mt-p" data-acao="${pre}y-"><path d="M${x - 14} ${y - 18} L${x} ${y - 32} L${x + 14} ${y - 18} Z"/></g>
      <g class="mt-p" data-acao="${pre}y+"><path d="M${x - 14} ${y + 18} L${x} ${y + 32} L${x + 14} ${y + 18} Z"/></g>
      <g class="mt-p" data-acao="${pre}x-"><path d="M${x - 18} ${y - 14} L${x - 32} ${y} L${x - 18} ${y + 14} Z"/></g>
      <g class="mt-p" data-acao="${pre}x+"><path d="M${x + 18} ${y - 14} L${x + 32} ${y} L${x + 18} ${y + 14} Z"/></g>
      <g class="mt-p" data-acao="${pre === 'l' ? 'b10' : 'b11'}"><circle cx="${x}" cy="${y}" r="14"/><text x="${x}" y="${y + 4}" class="mt-g mt-g-p">${pre === 'l' ? 'L3' : 'R3'}</text></g>
      <text x="${x}" y="${y + 56}" class="mt-t mt-t-nome">${nome}</text>
      <text x="${x}" y="${y + 72}" class="mt-t" text-anchor="middle" data-eixos="${pre}"></text>
    </g>`;
  return `<svg class="mt-svg" viewBox="-30 6 730 336" role="img" aria-label="O controle, com a tecla de cada botão">
    <path class="mt-casco" d="M120 74 H520 C566 74 588 110 598 168 L618 286 C626 330 584 344 558 318 L500 266 H140 L82 318 C56 344 14 330 22 286 L42 168 C52 110 74 74 120 74 Z"/>
    ${ombro('b6', 100, 18, 30)}${ombro('b7', 444, 18, 30)}
    ${ombro('b4', 100, 54, 22)}${ombro('b5', 444, 54, 22)}
    ${ps5 ? `<g class="mt-p" data-acao="tp"><rect x="236" y="90" width="168" height="74" rx="12"/><text x="320" y="122" class="mt-g mt-g-p">touchpad</text><text x="320" y="142" class="mt-t" text-anchor="middle" data-rot="tp"></text></g>` : ''}
    ${ps5 ? '' : `${seta('b8', 204, 96, 26, 16, '−')}${seta('b9', 410, 96, 26, 16, '+')}`}
    ${seta('b12', 138, 134, 24, 28, '▲')}${seta('b13', 138, 178, 24, 28, '▼')}
    ${seta('b14', 112, 158, 28, 24, '◀')}${seta('b15', 160, 158, 28, 24, '▶')}
    ${face('b3', 490, 128)}${face('b0', 490, 206)}${face('b2', 451, 167)}${face('b1', 529, 167)}
    <g class="mt-p" data-acao="b16"><circle cx="320" cy="200" r="13"/><text x="320" y="204" class="mt-g mt-g-p">${ps5 ? 'PS' : '⌂'}</text></g>
    ${stick('l', 240, 236, 'andar')}${stick('r', 400, 236, 'câmera (+ mouse)')}
    ${ROTULOS.map(([id, x, y, a]) => `<text x="${x}" y="${y}" class="mt-t" text-anchor="${a}" data-rot="${id}"></text>`).join('')}
  </svg>`;
}

export class MapaTeclasPainel {
  // raiz: a camada do painel (dentro do #focus, que é o que vai para a tela cheia)
  // onAbriu/onFechou: para o modo jogo soltar o controle e parar de mandar teclas enquanto está aberto
  constructor({ raiz, onAbriu, onFechou }) {
    this.raiz = raiz;
    this.onAbriu = onAbriu;
    this.onFechou = onFechou;
    this.aberto = false;
    this.pegando = null; // { id, somar }: esperando a tecla nova
    this.layout = 'ps5';
    this.acesas = new Map(); // entrada apertada -> ação (o teste ao vivo)
    this.teclaDesce = (e) => this.tecla(e, true);
    this.teclaSobe = (e) => this.tecla(e, false);
    this.testando = false;
    // o campo de teste: com o mouse preso, os botões, a rodinha e o movimento dele vão para o controle
    const BOTOES = ['MouseLeft', 'MouseMiddle', 'MouseRight', 'MouseX1', 'MouseX2'];
    const parar = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    this.mouseTeste = (e) => {
      if (!this.testando) return;
      parar(e);
      const ent = BOTOES[e.button];
      if (ent) this.testarEntrada(ent, e.type === 'mousedown');
    };
    this.rodaTeste = (e) => {
      if (!this.testando) return;
      parar(e);
      if (!e.deltaY) return;
      const ent = e.deltaY > 0 ? 'RodaBaixo' : 'RodaCima';
      this.testarEntrada(ent, true);
      clearTimeout(this.rodaSolta);
      this.rodaSolta = setTimeout(() => this.testarEntrada(ent, false), 180);
    };
    this.moveTeste = (e) => {
      if (!this.testando) return;
      e.stopImmediatePropagation();
      if (document.pointerLockElement) this.c3d?.mexerMouse(e.movementX, e.movementY);
    };
    this.cliqueTeste = (e) => { if (this.testando) parar(e); };
    // o ponteiro soltou (F8, Esc ou trocou de janela): o teste acaba
    this.travaMudou = () => {
      if (document.pointerLockElement) {
        this.travou = true;
        return;
      }
      if (this.testando && !this.travou) return; // (ainda não tinha prendido)
      if (this.testando) this.sairTeste(); // já sem a trava: ele mesmo desliga isto
      else {
        document.removeEventListener('pointerlockchange', this.travaMudou);
        delete document.documentElement.dataset.travaTeste;
      }
    };
    mapaTeclas.ouvir(() => { if (this.aberto) this.atualizar(); });
    // clique no fundo escuro: o foco não sai do painel (fora dele, o controle.js mandaria as teclas
    // para o jogo, ver o [role="dialog"] de lá)
    raiz.addEventListener('pointerdown', (e) => { if (e.target === raiz) e.preventDefault(); });
    // o clique direito é o L2: no painel ele nunca abre o menu do navegador
    raiz.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  abrir(layout = 'ps5') {
    this.layout = layout === 'switch' ? 'switch' : 'ps5';
    if (document.pointerLockElement) document.exitPointerLock();
    this.aberto = true;
    this.pegando = null;
    this.montar();
    this.raiz.hidden = false;
    addEventListener('keydown', this.teclaDesce, true);
    addEventListener('keyup', this.teclaSobe, true);
    this.raiz.querySelector('.mt-card').focus();
    this.onAbriu?.();
  }

  fechar() {
    if (!this.aberto) return;
    this.sairTeste();
    this.aberto = false;
    this.pegando = null;
    removeEventListener('keydown', this.teclaDesce, true);
    removeEventListener('keyup', this.teclaSobe, true);
    this.raiz.hidden = true;
    this.c3d?.destruir();
    this.c3d = null;
    this.raiz.innerHTML = '';
    this.onFechou?.();
  }

  montar() {
    const l = this.layout;
    let html = '';
    let grupo = null; // o título de um grupo cujo primeiro item não vale neste layout passa para o seguinte
    for (const a of ACOES) {
      if (a.so && a.so !== l) { grupo = a.grupo || grupo; continue; }
      const g = a.grupo || grupo;
      grupo = null;
      if (g) html += `${html ? '</div>' : ''}<h3 class="mt-grupo">${esc(g)}</h3><div class="mt-lista">`;
      html += `<div class="mt-linha" data-acao="${a.id}">
        <button type="button" class="mt-qual" data-trocar="${a.id}" title="Trocar a tecla"><b class="mt-glifo${l === 'ps5' ? ` mt-cor-${a.id}` : ''}">${esc(rotulo(a.id, l))}</b><span class="mt-nome">${esc(a.nome)}</span></button>
        <span class="mt-teclas"></span>
        <button type="button" class="mt-mais" data-somar="${a.id}" title="Pôr mais uma tecla nesta ação" aria-label="Pôr mais uma tecla">+</button>
      </div>`;
    }
    html += '</div>';
    html += `<h3 class="mt-grupo">No carro (GTA e parecidos)</h3>
      <label class="mt-carro-liga"><span>O <b>${esc(rotulo(ENTRA_CARRO, l))}</b> (<span data-carro-tecla></span>) entra no carro e liga as teclas abaixo; <b>${esc(rotulo(ENTRA_CARRO, l))}</b> de novo volta a pé.</span>
        <select data-carro-modo aria-label="Modo carro">${MODOS_CARRO.map((m) => `<option value="${m.id}">${esc(m.nome)}</option>`).join('')}</select></label>
      <div class="mt-lista" data-carro-lista>`;
    for (const id of CARRO_ACOES) {
      html += `<div class="mt-linha" data-carro="${id}">
        <button type="button" class="mt-qual" data-carro-trocar="${id}" title="Trocar a tecla"><b class="mt-glifo">${esc(rotuloCarro(id, l))}</b><span class="mt-nome">${esc(CARRO_NOME[id])}</span></button>
        <span class="mt-teclas"></span>
        <button type="button" class="mt-mais" data-carro-somar="${id}" title="Pôr mais uma tecla" aria-label="Pôr mais uma tecla">+</button>
      </div>`;
    }
    html += '</div>';
    this.raiz.innerHTML =`<div class="mt-card" role="dialog" aria-modal="true" aria-labelledby="mt-titulo" tabindex="-1">
      <header class="mt-topo">
        <h2 id="mt-titulo">Teclas do controle <small>${l === 'switch' ? 'Switch' : 'PS5'}</small></h2>
        <button type="button" class="mt-x" data-fechar aria-label="Fechar">✕</button>
      </header>
      <p class="mt-sub">Para trocar, clique num botão do controle ou da lista e aperte a nova tecla (vale clique do mouse e rodinha). Para ver o que cada tecla e o mouse apertam, use o campo de teste.</p>
      <div class="mt-corpo">
        <div class="mt-desenho">${l === 'ps5' ? '<div class="mt-3d"></div>' : desenho(l)}
          <div class="mt-teste"><span class="mt-teste-tit">Teste</span><p class="mt-aviso" aria-live="polite">Aperte qualquer tecla para ver qual botão ela aperta.</p></div>
          <button type="button" class="mt-testar" data-testar-controle><span class="mt-testar-ic" aria-hidden="true">🎮</span><span><b>Clique aqui para testar com teclado e mouse</b><small>os cliques, a rodinha e o movimento do mouse também acendem o controle</small></span></button>
          <div class="mt-faixa" hidden><b>Testando o controle</b><span>Aperte <kbd>F8</kbd> para sair</span></div>
        </div>
        <div class="mt-rolar">${html}</div>
      </div>
      <footer class="mt-rodape">
        <button type="button" class="secondary small" data-restaurar>Voltar ao padrão</button>
        <button type="button" class="primary small" data-fechar>Pronto</button>
      </footer>
      <div class="mt-pegar" hidden>
        <div class="mt-pegar-card">
          <p class="mt-pegar-tit"></p>
          <div class="mt-zona" tabindex="-1">Aperte a tecla<br><small>ou clique / role a rodinha aqui dentro</small></div>
          <div class="mt-pegar-botoes">
            <button type="button" class="secondary small" data-tirar>Deixar sem tecla</button>
            <button type="button" class="secondary small" data-cancelar>Cancelar</button>
          </div>
        </div>
      </div>
    </div>`;
    const r = this.raiz;
    r.querySelectorAll('[data-fechar]').forEach((b) => b.addEventListener('click', () => this.fechar()));
    r.querySelector('[data-testar-controle]').addEventListener('click', () => this.entrarTeste());
    r.querySelector('[data-restaurar]').addEventListener('click', () => {
      mapaTeclas.restaurar();
      this.avisar('Tudo de volta ao padrão.');
    });
    r.querySelector('[data-carro-modo]').addEventListener('change', (e) => {
      mapaTeclas.definirModoCarro(e.target.value);
      const b = rotulo(ENTRA_CARRO, this.layout);
      const t = textoModoCarro(true);
      this.avisar(!t ? `Modo carro desligado: ${b} é só ${b}.`
        : e.target.value === 'sempre' ? `${t.faz}, sempre. A pé, com arma na mão, acelerar (${rotulo('b7', this.layout)}) atira.`
          : `No carro: ${t.faz}. ${t.troca} troca a pé / no carro.`, e.target.value === 'sempre');
    });
    r.querySelector('.mt-rolar').addEventListener('click', (e) => {
      const tirarC = e.target.closest('[data-tirar-carro]');
      if (tirarC) {
        mapaTeclas.removerCarro(tirarC.dataset.tirarCarro);
        this.avisar(`${nomeEntrada(tirarC.dataset.tirarCarro)} saiu da seção do carro: agora faz o mesmo a pé e no carro.`);
        return;
      }
      const bc = e.target.closest('[data-carro-trocar], [data-carro-somar]');
      if (bc) {
        this.pegar(bc.dataset.carroTrocar || bc.dataset.carroSomar, !!bc.dataset.carroSomar, true);
        return;
      }
      const tirar = e.target.closest('[data-tirar-entrada]');
      if (tirar) {
        const ent = tirar.dataset.tirarEntrada;
        mapaTeclas.remover(ent);
        this.avisar(`${nomeEntrada(ent)} saiu. ${/^(Mouse|Roda)/.test(ent) ? 'Agora não faz nada no jogo.' : 'Agora vai como tecla mesmo.'}`);
        return;
      }
      const b = e.target.closest('[data-trocar], [data-somar]');
      if (b) this.pegar(b.dataset.trocar || b.dataset.somar, !!b.dataset.somar);
    });
    // no desenho (o 3D ou o chapado): clicar numa peça escolhe a ação; passar o mouse mostra a linha
    const area = r.querySelector('.mt-desenho');
    area.addEventListener('click', (e) => {
      const p = e.target.closest('.mt-svg [data-acao], .mt-r3d[data-acao]');
      if (p) this.pegar(p.dataset.acao, false);
    });
    const linhaDe = (id) => r.querySelector(`.mt-linha[data-acao="${CSS.escape(id)}"]`);
    const sobre = (id) => {
      r.querySelectorAll('.mt-linha.mt-sob').forEach((x) => x.classList.remove('mt-sob'));
      r.querySelectorAll('.mt-desenho .mt-p.mt-sob').forEach((x) => x.classList.remove('mt-sob'));
      if (!id) return;
      r.querySelectorAll(`.mt-desenho .mt-p[data-acao="${CSS.escape(id)}"]`).forEach((x) => x.classList.add('mt-sob'));
      const linha = linhaDe(id);
      linha?.classList.add('mt-sob');
      linha?.scrollIntoView({ block: 'nearest' });
    };
    area.addEventListener('pointerover', (e) => {
      if (e.target.tagName === 'CANVAS') return; // o 3D avisa sozinho (onSobre)
      sobre(e.target.closest('.mt-svg [data-acao], .mt-r3d[data-acao]')?.dataset.acao);
    });
    if (l === 'ps5') this.abrir3d(sobre);
    r.querySelector('.mt-rolar').addEventListener('pointerover', (e) => {
      const linha = e.target.closest('.mt-linha');
      r.querySelectorAll('.mt-p.mt-sob').forEach((x) => x.classList.remove('mt-sob'));
      if (linha) r.querySelectorAll(`.mt-p[data-acao="${CSS.escape(linha.dataset.acao)}"]`).forEach((x) => x.classList.add('mt-sob'));
    });
    // a janela de pegar a tecla: o mouse só conta dentro da zona (fora, os botões funcionam)
    const zona = r.querySelector('.mt-zona');
    zona.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const ent = ['MouseLeft', 'MouseMiddle', 'MouseRight', 'MouseX1', 'MouseX2'][e.button];
      if (ent) this.atribuir(ent);
    });
    zona.addEventListener('contextmenu', (e) => e.preventDefault());
    zona.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.deltaY) this.atribuir(e.deltaY > 0 ? 'RodaBaixo' : 'RodaCima');
    }, { passive: false });
    // o botão "voltar" do mouse: o Chrome voltaria a página
    zona.addEventListener('mouseup', (e) => { if (e.button === 3 || e.button === 4) e.preventDefault(); });
    r.querySelector('[data-cancelar]').addEventListener('click', () => this.pararDePegar());
    r.querySelector('[data-tirar]').addEventListener('click', () => {
      const id = this.pegando?.id;
      const noCarro = this.pegando?.carro;
      this.pararDePegar();
      if (!id) return;
      if (noCarro) {
        mapaTeclas.limparCarro(id);
        this.avisar(`${id === 'troca' ? 'A troca de modo' : rotulo(id, this.layout)} ficou sem tecla${id === 'troca' ? ` (o ${rotulo(ENTRA_CARRO, this.layout)} continua trocando)` : ' no carro'}.`);
        return;
      }
      mapaTeclas.limpar(id);
      this.avisar(`${rotulo(id, this.layout)} ficou sem tecla.`);
    });
    this.atualizar();
  }

  // o DualSense em 3D (controle-3d.js, só no PS5): baixa na primeira vez; sem WebGL ou sem o modelo,
  // volta o desenho chapado
  abrir3d(sobre) {
    const box = this.raiz.querySelector('.mt-3d');
    const chapado = () => {
      if (!box.isConnected) return;
      this.c3d?.destruir();
      this.c3d = null;
      box.outerHTML = desenho(this.layout);
      this.atualizar();
    };
    import('./controle-3d.js').then(({ Controle3D }) => {
      if (!box.isConnected) return;
      this.c3d = new Controle3D(box, { onSobre: sobre, onClicar: (id) => this.pegar(id, false) });
      this.atualizar();
      this.c3d.pronto.catch((e) => { console.warn('[teclas] controle 3D:', e); chapado(); });
    }).catch((e) => { console.warn('[teclas] controle 3D:', e); chapado(); });
  }

  // escreve as teclas de cada ação no desenho e na lista
  atualizar() {
    const r = this.raiz;
    const ligado = mapaTeclas.carroLigado();
    r.querySelector('[data-carro-modo]').value = mapaTeclas.modoCarro();
    r.querySelector('[data-carro-tecla]').textContent = visiveis(ENTRA_CARRO).filter((e) => !ehRoda(e)).map(nomeEntrada).join(' / ') || 'sem tecla';
    r.querySelector('[data-carro-lista]').classList.toggle('mt-carro-off', !ligado);
    for (const linha of r.querySelectorAll('.mt-linha[data-carro]')) {
      const id = linha.dataset.carro;
      const es = mapaTeclas.entradasCarro(id);
      linha.querySelector('.mt-teclas').innerHTML = es.length
        ? es.map((e) => `<span class="mt-k">${esc(nomeEntrada(e))}<button type="button" data-tirar-carro="${esc(e)}" aria-label="Tirar ${esc(nomeEntrada(e))}" title="Tirar">×</button></span>`).join('')
        : '<span class="mt-vazio">sem tecla</span>';
      linha.classList.toggle('mt-mudou', !mapaTeclas.padraoCarro(id));
    }
    for (const linha of r.querySelectorAll('.mt-linha[data-acao]')) {
      const id = linha.dataset.acao;
      const es = mapaTeclas.entradas(id);
      linha.querySelector('.mt-teclas').innerHTML = es.length
        ? es.map((e) => `<span class="mt-k">${esc(nomeEntrada(e))}<button type="button" data-tirar-entrada="${esc(e)}" aria-label="Tirar ${esc(nomeEntrada(e))}" title="Tirar">×</button></span>`).join('')
        : '<span class="mt-vazio">sem tecla</span>';
      linha.classList.toggle('mt-mudou', !mapaTeclas.padrao(id));
    }
    for (const t of r.querySelectorAll('[data-rot]')) {
      const id = t.dataset.rot;
      const es = visiveis(id).map((e) => nomeEntrada(e).replace(' (lateral)', ''));
      t.textContent = id === 'tp' ? (es.length ? `${es[0]} + mouse` : '') : es.length > 2 ? `${es.slice(0, 2).join(' / ')} …` : es.join(' / ');
      t.classList.toggle('mt-t-vazio', !es.length);
    }
    for (const t of r.querySelectorAll('[data-eixos]')) {
      const p = t.dataset.eixos;
      const um = (id) => mapaTeclas.entradas(id).map(nomeEntrada)[0];
      const ks = [`${p}y-`, `${p}x-`, `${p}y+`, `${p}x+`].map(um);
      t.textContent = ks.some(Boolean) ? ks.map((k) => k || '·').join(' ') : (p === 'r' ? 'só o mouse' : '');
    }
    r.querySelector('[data-restaurar]').disabled = !mapaTeclas.personalizado();
  }

  pegar(id, somar, carro = false) {
    if (carro ? !CARRO_ACOES.includes(id) : !ACOES.some((a) => a.id === id)) return;
    this.pegando = { id, somar, carro };
    const box = this.raiz.querySelector('.mt-pegar');
    const nome = carro ? CARRO_NOME[id] : ACOES.find((a) => a.id === id).nome;
    box.querySelector('.mt-pegar-tit').innerHTML = `${somar ? 'Mais uma tecla para' : 'Nova tecla para'} <b>${esc(carro ? rotuloCarro(id, this.layout) : rotulo(id, this.layout))}</b> <small>${esc(nome)}</small>`;
    box.hidden = false;
    this.raiz.querySelector('.mt-zona').focus();
    this.acender(id, true);
  }

  pararDePegar() {
    this.pegando = null;
    this.raiz.querySelector('.mt-pegar').hidden = true;
    this.raiz.querySelector('.mt-card').focus();
    this.raiz.querySelectorAll('.mt-p.mt-escolhida').forEach((x) => x.classList.remove('mt-escolhida'));
  }

  atribuir(entrada) {
    const p = this.pegando;
    if (!p) return;
    if (p.carro) {
      const rc = mapaTeclas.definirCarro(p.id, entrada, p.somar);
      if (rc.erro) return this.avisar(rc.erro, true);
      this.pararDePegar();
      const nome = nomeEntrada(entrada);
      if (p.id === 'troca') this.avisar(`${nome} agora só troca a pé / no carro (não aperta nada no jogo).${rc.tirou ? ` Antes era ${rotuloCarro(rc.tirou, this.layout)} no carro.` : ''}`);
      else this.avisar(`No carro, ${nome} agora é ${rotulo(p.id, this.layout)}${rc.tirou ? ` (antes era ${rotuloCarro(rc.tirou, this.layout)})` : ''}. A pé, ${nome} continua como está no mapa.`);
      return;
    }
    const r = mapaTeclas.definir(p.id, entrada, p.somar);
    if (r.erro) {
      this.avisar(r.erro, true);
      return;
    }
    this.pararDePegar();
    const nome = nomeEntrada(entrada);
    let txt = `${nome} agora é ${rotulo(p.id, this.layout)}.`;
    if (r.tirou) txt += ` Antes ${nome} era ${rotulo(r.tirou, this.layout)}${EIXO[r.tirou] ? ` (${ACOES.find((a) => a.id === r.tirou).nome.toLowerCase()})` : ''}: ${mapaTeclas.entradas(r.tirou).length ? 'ficou com as outras teclas dele.' : 'ficou sem tecla — escolha outra para ele.'}`;
    this.avisar(txt, !!r.tirou && !mapaTeclas.entradas(r.tirou).length);
  }

  avisar(txt, alerta = false) {
    const a = this.raiz.querySelector('.mt-aviso');
    if (!a) return;
    a.textContent = txt;
    a.classList.toggle('mt-alerta', alerta);
  }

  acender(id, escolhida = false) {
    this.raiz.querySelectorAll(`.mt-p[data-acao="${CSS.escape(id)}"]`).forEach((x) => x.classList.add(escolhida ? 'mt-escolhida' : 'mt-on'));
  }

  // o teclado inteiro fica com o painel enquanto ele está aberto (nada vai para o jogo). O Tab também:
  // ele é o L1 e acende o controle como as outras (pedido do usuário em 2026-12-03)
  tecla(e, desce) {
    if (!this.aberto) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (this.pegando) {
      if (desce && !e.repeat) this.atribuir(e.code);
      return;
    }
    if (e.code === 'F8' && this.testando) {
      if (desce) this.sairTeste();
      return;
    }
    if (desce && e.repeat) return;
    // Esc solto (fora do teste): fecha (se o Esc está mapeado, ele acende, no teste)
    if (desce && e.code === 'Escape' && !this.testando && !mapaTeclas.acao('Escape') && !mapaTeclas.trocaCarro('Escape')) {
      this.fechar();
      return;
    }
    this.testarEntrada(e.code, desce);
  }

  // uma tecla, botão do mouse ou dente da rodinha desceu ou subiu: acende o botão do controle dela
  testarEntrada(ent, desce) {
    if (desce) {
      const id = mapaTeclas.acao(ent);
      if (mapaTeclas.trocaCarro(ent)) this.avisar(`${nomeEntrada(ent)} → troca a pé / no carro`);
      else if (id) {
        this.acesas.set(ent, id);
        this.acender(id);
        this.avisar(`${nomeEntrada(ent)} → ${rotulo(id, this.layout)}`);
      } else this.avisar(`${nomeEntrada(ent)} não aperta nada no controle (vai como ${/^Roda/.test(ent) ? 'rodinha' : /^Mouse/.test(ent) ? 'clique' : 'tecla'} para o jogo).`);
      return;
    }
    const id = this.acesas.get(ent);
    this.acesas.delete(ent);
    if (id && ![...this.acesas.values()].includes(id)) {
      this.raiz.querySelectorAll(`.mt-p.mt-on[data-acao="${CSS.escape(id)}"]`).forEach((x) => x.classList.remove('mt-on'));
    }
  }

  // o campo de teste: prende o mouse no desenho (como no jogo) e tudo vai para o controle até o F8
  entrarTeste() {
    if (this.testando || !this.aberto) return;
    this.testando = true;
    const r = this.raiz;
    r.querySelector('.mt-card').classList.add('mt-em-teste');
    r.querySelector('.mt-faixa').hidden = false;
    r.querySelector('.mt-card').focus();
    this.avisar('Aperte as teclas, clique e mexa o mouse. F8 sai do teste.');
    addEventListener('mousedown', this.mouseTeste, true);
    addEventListener('mouseup', this.mouseTeste, true);
    addEventListener('click', this.cliqueTeste, true);
    addEventListener('auxclick', this.cliqueTeste, true);
    addEventListener('wheel', this.rodaTeste, { capture: true, passive: false });
    addEventListener('mousemove', this.moveTeste, true);
    document.addEventListener('pointerlockchange', this.travaMudou);
    // a sala (controle.js) não pode achar que foi o mouse do jogo que soltou (ela mandaria um Esc)
    document.documentElement.dataset.travaTeste = '';
    this.travou = false;
    try {
      const p = r.querySelector('.mt-desenho').requestPointerLock();
      p?.catch?.(() => {}); // sem a trava, o teste funciona igual (o movimento do mouse é que não conta)
    } catch { /* idem */ }
  }

  sairTeste() {
    if (!this.testando) return;
    this.testando = false;
    removeEventListener('mousedown', this.mouseTeste, true);
    removeEventListener('mouseup', this.mouseTeste, true);
    removeEventListener('wheel', this.rodaTeste, { capture: true });
    removeEventListener('mousemove', this.moveTeste, true);
    // o clique que vem depois do mouseup ainda é do teste: só sai no próximo quadro
    setTimeout(() => {
      removeEventListener('click', this.cliqueTeste, true);
      removeEventListener('auxclick', this.cliqueTeste, true);
    }, 0);
    for (const ent of [...this.acesas.keys()]) if (/^(Mouse|Roda)/.test(ent)) this.testarEntrada(ent, false);
    if (document.pointerLockElement) document.exitPointerLock();
    else {
      document.removeEventListener('pointerlockchange', this.travaMudou);
      delete document.documentElement.dataset.travaTeste;
    }
    const r = this.raiz;
    r.querySelector('.mt-card')?.classList.remove('mt-em-teste');
    const f = r.querySelector('.mt-faixa');
    if (f) f.hidden = true;
    this.avisar('Teste encerrado. Clique no campo de teste para testar de novo.');
  }
}
