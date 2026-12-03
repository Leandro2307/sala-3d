// Controle remoto das abas compartilhadas.
//
// Quem compartilha uma aba e tem a extensão "Sala 3D — controle das abas" (pasta extensao/) pode
// ligar "Permitir controle" naquela tela. Aí quem estiver vendo a tela em foco clica em
// "Controlar": mouse, roda e teclado viram eventos que vão pelo servidor até quem compartilha, e a
// extensão dele repete tudo na aba de verdade.
//
// A extensão marca cada aba com um capture handle "sala3d-aba:<id>" — é assim que daqui se sabe
// qual aba do Chrome está por trás de cada vídeo capturado. Janela ou tela inteira não é aba: aí
// quem clica é o ajudante nativo da extensão (extensao/nativo), que move o mouse de verdade.
//
// Do lado de quem controla, cada imagem que aceita controle é uma "superfície": o foco 2D tem
// uma, a mesa de trabalho tem uma por monitor. Como num PC com vários monitores, o mouse vai
// para a superfície que está embaixo dele e o teclado fica com a última clicada.
//
// Mexendo na PRÓPRIA aba compartilhada, nada passa pelo servidor: o evento vai direto para a
// extensão deste Chrome, e o mouse sai a cada movimento (assim que a extensão terminou o
// anterior), sem o intervalo que segura a rede de quem controla de longe.
//
// Modo jogo (botão "Modo jogo" no foco de uma janela/tela): a tela prende o ponteiro (pointer
// lock) e o mouse vai como DELTA, não como posição — é assim que jogos tipo Minecraft giram a
// câmera. As teclas já vão com o "code" físico, e o ajudante nativo as manda como scancode.
// Esc solta o ponteiro (o jogo recebe um Esc e abre o menu dele); clicar na tela prende de novo.
// Pelo canal direto a câmera sai a cada JOGO_MS e o movimento é lido no pointerrawupdate, que vem
// na hora em que o mouse mexe (o pointermove espera o próximo quadro da tela).
//
// A volta (extensão 1.11+): o que o site da aba controlada responde vai para quem mexeu por último
// nela (this.ultimo) — um aviso do site (alert, confirm...) esperando resposta (ver aviso-site.js)
// e o texto do Ctrl+C, que cai na área de transferência de quem controla.

const MOD = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
// x1 e x2: os botões do lado do mouse (voltar e avançar) — antes iam como clique esquerdo
const BOTAO = ['left', 'middle', 'right', 'x1', 'x2'];
// o bit de cada botão no e.buttons do navegador (a ordem não é a do e.button)
const BIT_BOTAO = { left: 1, right: 2, middle: 4, x1: 8, x2: 16 };
// o movimento do controle no pad (m): até onde o PS5 recebe (giroscópio ±30 rad/s, acelerômetro ±5 g)
const LIM_MOV = [30, 30, 30, 5, 5, 5, 1, 1, 1, 1];
// intervalo mínimo entre movimentos de mouse (ms). O servidor corta acima de 120 eventos/s.
const MOVE_MS = 25;
const ARRASTO_MS = 16;
const RODA_MS = 30;
const RODA_MINHA_MS = 8;
// Modo jogo pelo canal direto (sem o servidor e o limite dele): ~125 movimentos por segundo. Os
// 25 ms do MOVE_MS eram atraso puro na câmera, e ela andava aos trancos.
const JOGO_MS = 8;
// Modo jogo: "estou aqui" a cada VIVO_MS. Sem notícia por um tempo, o ajudante solta o que estava
// apertado (quem joga fechou a aba, o celular bloqueou, a rede caiu): o W não fica preso andando.
const VIVO_MS = 500;
// Roda no modo jogo: um "dente" do mouse vale 120 no Windows; o navegador manda 100 por dente com a
// rolagem de 3 linhas, mas 166 com 5. Lá vai sempre um dente inteiro por evento (ver girarJogo).
const DENTE = 120;
// Duplo e triplo clique: o pointerdown do Chrome vem sempre com detail 0 (só o mousedown traz a
// contagem), e a aba controlada recebia todo clique como o primeiro — sem duplo clique para
// selecionar palavra. A conta é feita aqui, como no Windows: mesmo botão, perto e logo em seguida.
const CLIQUE_MS = 500;
const CLIQUE_PX = 5;

// Evento de controle que chegou direto de outra pessoa (canal da conexão, sem o servidor no meio):
// a mesma conferência que o servidor faz no eventoDeControle do server.js.
export function eventoDeControle(e) {
  if (!e || typeof e !== 'object') return null;
  const n = (v, a, b) => Math.min(b, Math.max(a, Number(v) || 0));
  const txt = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, max);
  const mod = n(e.mod, 0, 15) | 0;
  let ev = null;
  if (e.t === 'mouse' && ['down', 'up', 'move'].includes(e.a)) {
    ev = { t: 'mouse', a: e.a, x: e.x === undefined && e.dx !== undefined ? 0.5 : n(e.x, 0, 1), y: e.y === undefined && e.dy !== undefined ? 0.5 : n(e.y, 0, 1), b: BOTAO.includes(e.b) ? e.b : 'left', n: n(e.n, 1, 3) | 0, arrastando: !!e.arrastando, mod };
    if (e.a === 'move' && (e.dx !== undefined || e.dy !== undefined)) Object.assign(ev, { dx: n(e.dx, -4000, 4000), dy: n(e.dy, -4000, 4000) });
  } else if (e.t === 'modo') {
    // vibra / ds: quem joga tem como sentir o tremor / tem um DualSense para os gatilhos (sem eles — quem
    // joga numa versão antiga —, quem compartilha manda tudo, como antes)
    const m = { t: 'modo', jogo: !!e.jogo, rapido: !!e.rapido };
    if (typeof e.vibra === 'boolean') m.vibra = e.vibra;
    if (typeof e.ds === 'boolean') m.ds = e.ds;
    // alt: quem joga não dá conta de mais linhas que isto (TV)
    if ([432, 576, 720].includes(e.alt)) m.alt = e.alt;
    return m;
  }
  else if (e.t === 'vivo') return { t: 'vivo' };
  // controle virtual (PS5): o estado inteiro do controle — bits dos botões, analógicos e gatilhos
  else if (e.t === 'pad') {
    const r = (v, a) => Math.round(n(v, a, 1) * 1000) / 1000;
    // b: bits 0-16 do mapa padrão e 17 o clique do touchpad; tp: os dois dedos no touchpad do
    // DualSense, [x0, y0, x1, y1] de 0 a 1 (-1: sem dedo), só de quem tem um (ps5-touchpad.js)
    const pad = { t: 'pad', b: n(e.b, 0, 0x3ffff) | 0, lx: r(e.lx, -1), ly: r(e.ly, -1), rx: r(e.rx, -1), ry: r(e.ry, -1), lt: r(e.lt, 0), rt: r(e.rt, 0) };
    if (Array.isArray(e.tp) && e.tp.length === 4) pad.tp = e.tp.map((v) => r(v, -1));
    // m: o movimento do controle (movimento.js) — giroscópio em rad/s, acelerômetro em g, orientação
    if (Array.isArray(e.m) && e.m.length === 10) pad.m = e.m.map((v, i) => Math.round(n(v, -LIM_MOV[i], LIM_MOV[i]) * 10000) / 10000);
    return pad;
  } else if (e.t === 'wheel') ev = { t: 'wheel', x: n(e.x, 0, 1), y: n(e.y, 0, 1), dx: n(e.dx, -3000, 3000), dy: n(e.dy, -3000, 3000), mod };
  else if (e.t === 'tecla' && (e.a === 'down' || e.a === 'up')) {
    ev = { t: 'tecla', a: e.a, key: txt(e.key, 24), code: txt(e.code, 24).trim(), kc: n(e.kc, 0, 255) | 0, mod };
    if (e.ag === true) ev.ag = true;
  } else if (e.t === 'texto') return { t: 'texto', s: String(e.s ?? '').slice(0, 2000) };
  else if (e.t === 'dialogo') return { t: 'dialogo', aceitar: !!e.aceitar, texto: String(e.texto ?? '').slice(0, 2000) };
  else if (e.t === 'nav') {
    if (['voltar', 'avancar', 'recarregar'].includes(e.a)) return { t: 'nav', a: e.a };
    try {
      const u = new URL(String(e.url ?? '').slice(0, 2000));
      return e.a === 'abrir' && ['http:', 'https:'].includes(u.protocol) ? { t: 'nav', a: 'abrir', url: u.href } : null;
    } catch {
      return null;
    }
  }
  if (ev && e.jogo === true) ev.jogo = true;
  // menu do jogo pelo celular: o mouse vai ao ponto x, y (o dedo) em vez de andar pelo delta
  if (ev?.t === 'mouse' && e.abs === true) ev.abs = true;
  return ev;
}

// "1.10.2" -> um número que dá para comparar com outra versão
export const versaoNum = (v) => String(v || '0').split('.').map(Number).reduce((s, n, i) => s + (n || 0) * [1e6, 1e3, 1][i], 0);

export class Controle {
  constructor({ emitir, toast, onExtensao, minha, direto, movimento, semPonteiro = false }) {
    this.emitir = emitir;
    // modo jogo: (key, { e, x, y, s }) -> true se o total andado saiu pelo canal sem ordem (rtc.canalMovimento)
    this.movimento = movimento || (() => false);
    this.direto = direto || (() => false); // chave -> o evento vai pelo canal direto (sem servidor)?
    this.semPonteiro = semPonteiro; // celular: sem ponteiro preso no modo jogo (ver toque-jogo.js)
    this.toast = toast;
    this.onExtensao = onExtensao;
    this.minha = minha || (() => null); // chave -> a minha tela com essa chave (ou null)
    // atalho: o de mostrar uma aba sem a faixa, como está no Chrome ('' = sem atalho; null = extensão
    // antiga, que não conta). nativo: { ok, versao, erro } do ajudante do Windows (null = nunca abriu)
    this.ext = { ok: false, liberado: false, versao: null, atalho: null, nativo: null };
    this.pedidos = new Map();
    this.seq = 0;
    this.superficies = new Map(); // <video> -> chave da tela
    this.teclado = null; // <video> que recebe o teclado
    this.apertadas = new Map(); // code -> { key, ev }: o keyup vai para a tela que recebeu o keydown
    this.consumidas = new Set(); // teclas que viraram atalho: o keyup delas também não sai daqui
    this.alt = null; // Alt esquerdo guardado (ver tecla())
    this.atalho = null; // (e, 'down'|'up') => true se a tecla é atalho de quem usa o Controle
    this.paraPad = null; // (ev) => true se o evento do modo jogo virou controle virtual (teclado-pad.js)
    this.avisos = new Map();
    this.ultimoMove = 0;
    this.movePendente = null;
    this.moveTimer = 0;
    this.moveEmVoo = false; // movimento na minha aba esperando a extensão
    this.roda = null;
    this.rodaTimer = 0;
    this.arrastando = null; // { video, key, b, x, y, n, botoes: botão segurado -> n do clique }
    this.ultimoClique = null; // { video, b, x, y, t, n }: para contar duplo e triplo clique
    this.jogo = null; // { video, key }: modo jogo ligado nessa tela (ver o cabeçalho)
    this.cru = false; // o pointerrawupdate traz o movimento (aí o pointermove não manda de novo)
    this.soma = null; // modo jogo: o total andado pelo mouse { e: sessão, x, y, s: número } (ver enviarMove)
    this.livre = false; // modo jogo com o cursor do jogo à mostra (menu): o mouse vai pela posição
    this.soltandoPonteiro = false; // eu soltei o ponteiro (menu do jogo): não é o Esc da pessoa
    this.escEm = -1e9; // quando o último Esc foi para o jogo (o do teclado e o do ponteiro solto são um só)
    this.dentes = 0; // roda no modo jogo: o que sobrou de um dente
    this.movimentoCru = null; // o navegador deu o movimento sem a aceleração do Windows? (relatório)
    this.ajudanteMs = null; // modo jogo: daqui até o ajudante e de volta, em média (relatório)
    // quem compartilha: key -> { deId, de, quando } de quem mexeu por último (deId null = eu mesmo)
    this.ultimo = new Map();
    // quem controla: key -> quando mandei algo para essa tela, e quando pedi um Ctrl+C nela (a volta
    // só é aceita assim: ninguém põe texto na sua área de transferência sem você ter pedido)
    this.envios = new Map();
    this.copias = new Map();

    document.addEventListener('pointerlockchange', () => {
      const j = this.jogo;
      if (!j || document.pointerLockElement === j.video) return;
      // o mouse preso no teste do painel de teclas (mapa-teclas.js), não no jogo
      if ('travaTeste' in document.documentElement.dataset) return;
      // fui eu (o jogo mostrou o cursor: ver cursorLivre)
      if (this.soltandoPonteiro || this.livre) {
        this.soltandoPonteiro = false;
        return;
      }
      // Esc soltou o ponteiro: o jogo lá recebe um Esc (abre o menu dele) e o modo jogo continua
      // armado — clicar na tela prende o mouse de novo. No celular não há ponteiro preso: lá o
      // controle de toque (toque-jogo.js) cuida do jogo.
      if (this.semPonteiro) return;
      this.soltarTeclas();
      this.soltarMouse();
      // o mesmo Esc já foi pelo teclado (o keydown pode chegar antes de o ponteiro soltar)
      if (performance.now() - this.escEm > 300) {
        this.escEm = performance.now();
        this.mandar(j.key, { t: 'tecla', a: 'down', key: 'Escape', code: 'Escape', kc: 27, mod: 0 });
        this.mandar(j.key, { t: 'tecla', a: 'up', key: 'Escape', code: 'Escape', kc: 27, mod: 0 });
      }
      this.onJogoSoltou?.(j.video);
    });
    setInterval(() => {
      if (this.jogo) this.mandar(this.jogo.key, { t: 'vivo' });
    }, VIVO_MS);
    // A aba sumiu (outro app no celular, tela bloqueada, minimizou): o que estava apertado sobe já
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) return;
      this.soltarTeclas();
      this.soltarMouse();
      this.onEscondeu?.();
    });

    window.addEventListener('message', (e) => {
      if (e.source !== window || !e.data?.sala3dExt) return;
      const m = e.data;
      if (m.sala3dExt === 'oi') {
        this.ext = {
          ok: true,
          liberado: !!m.liberado,
          versao: m.versao,
          atalho: typeof m.atalho === 'string' ? m.atalho : null,
          nativo: m.nativo && typeof m.nativo === 'object' ? m.nativo : null,
        };
        this.onExtensao?.(this.ext);
      } else if (m.sala3dExt === 'resposta') {
        this.pedidos.get(m.id)?.(m.r);
        this.pedidos.delete(m.id);
      } else if (m.sala3dExt === 'desligou') {
        this.onDesligou?.(m.aba, m.motivo, !!m.janela);
      } else if (m.sala3dExt === 'tremor') {
        // vibração do controle virtual do PS5: vai para quem mandou o último estado do controle
        if (this.ultimoPad) this.onTremor?.(this.ultimoPad, Math.min(1, Math.max(0, Number(m.g) || 0)), Math.min(1, Math.max(0, Number(m.p) || 0)));
      } else if (m.sala3dExt === 'capturar-aba' && typeof m.streamId === 'string') {
        // pedido: a extensão 1.11+ espera a resposta (o resultado aparece no ícone dela)
        this.onCapturarAba?.({ streamId: m.streamId, aba: Number(m.aba), site: m.site || null, titulo: m.titulo || '', pedido: m.pedido ?? null });
      } else if (m.sala3dExt === 'parar-aba') {
        this.onPararAba?.({ aba: Number(m.aba), pedido: m.pedido ?? null });
      } else if (m.sala3dExt === 'aba-mudou') {
        this.onAbaMudou?.(m.aba, m.site || null, m.titulo || '');
      } else if (m.sala3dExt === 'dialogo') {
        this.onDialogo?.(Number(m.aba), m.dialogo && typeof m.dialogo === 'object' ? m.dialogo : null, m.site || null);
      }
    });
    window.postMessage({ sala3d: 'ping' }, location.origin);
    this.ligarEntrada();
  }

  // ---------------------------------------------------------------- ponte com a extensão
  pedir(tipo, aba, ev, alvo, ms = 4000) {
    return new Promise((resolve) => {
      const id = ++this.seq;
      this.pedidos.set(id, resolve);
      window.postMessage({ sala3d: tipo, aba, ev, alvo, id }, location.origin);
      setTimeout(() => {
        if (this.pedidos.delete(id)) resolve({ erro: 'sem-resposta' });
      }, ms);
    });
  }

  // a resposta a um pedido da extensão (o resultado do Alt+Shift+S vai para o ícone dela)
  responderPedido(pedido, r) {
    if (pedido != null) window.postMessage({ sala3d: 'resposta-pedido', pedido, r }, location.origin);
  }

  // a sala precisa que a pessoa escolha algo: a extensão traz esta aba para a frente
  mostrarSala() {
    if (this.ext.ok) window.postMessage({ sala3d: 'mostrar-sala' }, location.origin);
  }

  // o guia confere se o ajudante do Windows está instalado (a resposta chega também pelo "oi")
  conferirNativo() {
    return this.pedir('nativo-conferir', null, null, null, 15000);
  }

  // Qual aba do Chrome é esse vídeo capturado? (null = janela, tela inteira, ou aba sem a extensão)
  // A pessoa pode trocar a aba pelo "Compartilhar esta aba" do Chrome: aí avisa pelo mudou().
  abaDe(stream, mudou) {
    const track = stream.getVideoTracks()[0];
    if (!track?.getCaptureHandle) return null;
    const ler = () => {
      const m = /^sala3d-aba:(\d+)$/.exec(track.getCaptureHandle()?.handle || '');
      return m ? Number(m[1]) : null;
    };
    track.addEventListener('capturehandlechange', () => mudou(ler()));
    return ler();
  }

  // Janela ou tela inteira (não é aba): quem clica é o ajudante nativo. O Chrome põe no rótulo do
  // vídeo algo como "window:263318:0" ou "screen:0:0", e o ajudante acha a janela/monitor por ele.
  alvoDe(stream) {
    const track = stream.getVideoTracks()[0];
    const sup = track?.getSettings?.().displaySurface;
    if (sup !== 'window' && sup !== 'monitor') return null;
    return { superficie: sup, rotulo: track.label };
  }

  // A extensão 1.2 navega a aba (voltar, endereço), abre nela os links de aba nova e conta em
  // que site ela está. A 1.1 só clica e digita.
  get navega() {
    const [a, b] = String(this.ext.versao || '0').split('.').map(Number);
    return this.ext.ok && (a > 1 || (a === 1 && b >= 2));
  }

  // quais abas estou compartilhando agora (a extensão segue elas: links de aba nova, site aberto)
  informarAbas(abas) {
    if (this.ext.ok && this.ext.liberado) window.postMessage({ sala3d: 'abas', abas }, location.origin);
  }

  // ---------------------------------------------------------------- modo jogo
  get jogoNo() { return this.jogo?.video || null; }

  // liga o modo jogo numa tela: ponteiro travado nela, mouse vira delta, teclas viram scancode
  modoJogo(video, ligar) {
    if (!ligar) return this.desligarJogo();
    if (!this.superficies.has(video)) return;
    if (this.jogo?.video === video) return this.travarPonteiro();
    this.desligarJogo();
    const key = this.superficies.get(video);
    this.jogo = { video, key };
    this.soma = { e: Math.floor(Math.random() * 2 ** 31), x: 0, y: 0, s: 0 };
    this.livre = false;
    this.dentes = 0;
    this.focar(video);
    this.travarPonteiro();
    this.mandar(key, { t: 'modo', jogo: true });
    this.onJogo?.(video, key);
  }

  desligarJogo() {
    const j = this.jogo;
    if (!j) return;
    this.onJogo?.(null); // antes de desligar: o que o controle de toque segurava sobe como jogo
    this.jogo = null;
    this.soma = null;
    this.livre = false;
    if (document.pointerLockElement === j.video) document.exitPointerLock();
    this.mandar(j.key, { t: 'modo', jogo: false });
  }

  travarPonteiro() {
    const v = this.jogo?.video;
    if (!v || this.semPonteiro || this.livre || document.pointerLockElement === v) return;
    try {
      // movimento cru (sem a aceleração do Windows de quem controla), onde o navegador deixa
      const p = v.requestPointerLock({ unadjustedMovement: true });
      if (p?.then) {
        p.then(() => { this.movimentoCru = true; }, () => {
          this.movimentoCru = false;
          try { v.requestPointerLock()?.catch?.(() => {}); } catch { /* sem gesto: o próximo clique tenta */ }
        });
      }
    } catch {
      try { v.requestPointerLock(); } catch { /* gesto não valeu: o próximo clique tenta de novo */ }
    }
  }

  // O jogo mostrou o cursor (menu, inventário, pausa) ou escondeu de novo: o ajudante de quem
  // compartilha vê e avisa (ver onCursor no main.js). Com o cursor à mostra o ponteiro solta e o
  // mouse vai pela posição na imagem, como fora do modo jogo, sem esperar o cursor de lá voltar no
  // vídeo. No celular, o controle de toque troca para os botões de menu (onCursorLivre).
  cursorLivre(key, livre) {
    const j = this.jogo;
    if (!j || j.key !== key || this.livre === livre) return;
    this.livre = livre;
    this.soltarMouse();
    this.cancelarMove();
    if (!this.semPonteiro) {
      if (livre && document.pointerLockElement === j.video) {
        this.soltandoPonteiro = true;
        document.exitPointerLock();
      } else if (!livre) this.travarPonteiro(); // sem gesto o navegador pode recusar: o próximo clique prende
    }
    this.onCursorLivre?.(livre);
  }

  soltar(aba) {
    if (aba != null && this.ext.ok) this.pedir('soltar', aba);
  }

  soltarJanela() {
    if (this.ext.ok) this.pedir('janela-soltar');
  }

  // liberou de novo: destrava o ajudante (depois de um Ctrl+Alt+End ele fica parado). Na primeira
  // vez depois de instalar ou atualizar, ele se compila: pode levar uns segundos.
  retomarJanela() {
    return this.pedir('janela-retomar', null, null, null, 15000);
  }

  // o ajudante passa a cuidar dessa janela sem mexer em nada: a resposta diz se ela está como
  // administrador (extensão 1.12+), e aí ninguém conseguiria mexer nela
  conferirJanela(alvo) {
    return this.pedir('janela', null, null, alvo);
  }

  // ---------------------------------------------------------------- quem compartilha
  // Chegou um clique/tecla de alguém para uma das minhas telas.
  async receber(sh, { ev, de, deId, meu }) {
    // PS5 direto (ps5-nativo.js): só o controle de PS5 e o modo jogo; nada de mouse e teclado
    if (sh?.ps5) {
      if (!sh.controle) return;
      if (ev?.t === 'modo' && deId) this.onModo?.(sh, ev.jogo, deId, !!ev.rapido, { vibra: ev.vibra, ds: ev.ds, alt: ev.alt });
      if (ev?.t === 'pad' && deId) this.ultimoPad = { key: sh.key, deId };
      if (ev?.t === 'pad' || ev?.t === 'vivo') this.onPs5?.(sh, ev, !!meu);
      return;
    }
    if (!sh?.controle || (sh.aba == null && !sh.alvo)) return;
    // o "estou aqui" do modo jogo só serve ao ajudante (janela/tela inteira)
    if (ev?.t === 'vivo' && sh.aba != null) return;
    // modo jogo de quem controla: a sala deste PC fica leve enquanto durar (onModo, no main.js)
    if (ev?.t === 'modo' && deId) this.onModo?.(sh, ev.jogo, deId, !!ev.rapido, { vibra: ev.vibra, ds: ev.ds, alt: ev.alt });
    // aba trocando de página (sem marca por um instante): ignora até a página nova aparecer
    if (sh.semMarca) return;
    // voltar/endereço e os avisos do site só existem em aba; numa janela quem clica é o ajudante
    if ((ev?.t === 'nav' || ev?.t === 'dialogo') && sh.aba == null) return;
    // quem mexeu por último nesta tela (o movimento sozinho não conta): é para essa pessoa que vão
    // os avisos do site e o texto do Ctrl+C
    if (ev?.t === 'pad' && deId && sh.aba == null) this.ultimoPad = { key: sh.key, deId };
    if (!(ev?.t === 'mouse' && ev.a === 'move') && ev?.t !== 'vivo') this.ultimo.set(sh.key, { deId: deId || null, de: de || null, quando: Date.now() });
    // Movimento do modo jogo numa janela, com a extensão 1.15+: vai por uma porta fixa até o ajudante,
    // sem esperar resposta (eram 125 pedidos por segundo, cada um com ida e volta)
    if (sh.aba == null && ev?.jogo && ev.t === 'mouse' && ev.a === 'move' && !ev.abs && versaoNum(this.ext.versao) >= versaoNum('1.15')) {
      window.postMessage({ sala3d: 'janela-rapida', ev, alvo: sh.alvo }, location.origin);
      return;
    }
    const t0 = performance.now();
    // meu: veio deste aparelho (quem compartilha jogando aqui): passa pela trava do jogo do PC (ajudante 1.23+)
    if (meu && sh.aba == null && ev && typeof ev === 'object') ev = { ...ev, livre: true };
    // aluguel (lan house, main.js): quem alugou o PC com um jogo também não fecha o jogo (Alt+F4; fechado
    // pelo menu dele, o ajudante abre de novo)
    else if (sh.aba == null && ev && typeof ev === 'object' && this.aluguel?.(sh)) ev = { ...ev, aluguel: true };
    const r = sh.aba != null ? await this.pedir('entrada', sh.aba, ev) : await this.pedir('janela', null, ev, sh.alvo);
    // Daqui até o ajudante e de volta (relatório: o atraso do controle no PC de quem compartilha). Conta
    // também o controle do PS5 (pad), que no layout PS5 é quase tudo o que vai. Mediana dos últimos 30:
    // a média de antes quase não andava sem tecla nem mouse e guardava a 1ª resposta, que traz o
    // ajudante abrindo (~0,6 s) — no relatório de 2026-11-03 02:24, "624 ms" no lugar de ~2 e um
    // atraso de ~350 ms no selo de quem jogava.
    if ((ev?.jogo || ev?.t === 'pad') && !r?.erro) {
      const lista = (this.ajudanteAmostras ??= []);
      lista.push(performance.now() - t0);
      if (lista.length > 30) lista.shift();
      const o = [...lista].sort((a, b) => a - b);
      this.ajudanteMs = o[o.length >> 1];
    }
    if (r?.erro) {
      if (r.erro === 'alvo-nao-achado') this.onAlvoPerdido?.(sh);
      // sem-dialogo: o aviso já tinha sido respondido (por quem compartilha, no Chrome dele)
      else if (!['sem-resposta', 'cortado', 'sem-dialogo'].includes(r.erro)) console.warn('[controle]', r.erro);
      return;
    }
    // o programa está como administrador: o evento foi, mas o Windows não deixou chegar nele
    if (r?.admin) this.onAdmin?.(sh, String(r.admin.titulo || ''), deId || null);
    // o controle virtual do PS5 não abriu no ajudante (sem driver ou sem biblioteca)
    if (r?.pad) this.onPadErro?.(sh, String(r.pad), deId || null);
    // que programa está na janela (ajudante 1.6+): a sala reconhece o jogo por ele
    if (r?.qual) this.onQual?.(sh, r.qual);
    // o cursor do jogo à mostra (menu) ou escondido (ajudante 1.8+)
    if (typeof r?.cursor === 'boolean') this.onCursor?.(sh, r.cursor);
    // o Wi-Fi deste PC (ajudante 1.11+): sinal, faixa, canal e velocidade, para o relatório do modo jogo
    if (r?.wifi && typeof r.wifi === 'object') this.onWifi?.(r.wifi);
    // Ctrl+C de quem controla de longe: o texto vai para a área de transferência dela (mexendo na
    // minha própria aba, o Chrome já copiou para a minha)
    if (deId && typeof r?.copia === 'string' && r.copia) this.emitir('controle-volta', { key: sh.key, para: deId, ev: { t: 'copia', s: r.copia } });
    // avisa (de vez em quando) que alguém está mexendo
    const agora = Date.now();
    if (deId && (ev.a === 'down' || ev.t === 'tecla') && agora - (this.avisos.get(deId) || 0) > 30000) {
      this.avisos.set(deId, agora);
      this.toast(`${de} está mexendo na sua aba compartilhada`, 'info', 3500);
    }
  }

  // ---------------------------------------------------------------- quem controla
  adicionar(video, key) {
    this.superficies.set(video, key);
    video.classList.add('controlavel');
  }

  remover(video) {
    if (!this.superficies.has(video)) return;
    if (this.jogo?.video === video) this.desligarJogo();
    if (this.teclado === video) this.focar(null);
    if (this.arrastando?.video === video) this.soltarMouse();
    this.superficies.delete(video);
    video.classList.remove('controlavel', 'controlando');
  }

  // a superfície que recebe o teclado (null: o teclado volta para a sala)
  focar(video) {
    const novo = video && this.superficies.has(video) ? video : null;
    if (novo === this.teclado) return;
    if (this.jogo && this.jogo.video !== novo) this.desligarJogo();
    this.soltarTeclas();
    this.teclado?.classList.remove('controlando');
    this.teclado = novo;
    novo?.classList.add('controlando');
  }

  tem(video) { return this.superficies.has(video); }

  get ativo() { return !!this.teclado; }

  // posição do mouse em 0..1 dentro da imagem (o vídeo fica "contain", com faixas em volta, ou
  // "cover" com "Preencher a tela": a imagem passa da caixa e as bordas dela ficam de fora)
  ponto(v, e) {
    const r = v.getBoundingClientRect();
    const cs = getComputedStyle(v);
    const pl = parseFloat(cs.paddingLeft) || 0;
    const pr = parseFloat(cs.paddingRight) || 0;
    const pt = parseFloat(cs.paddingTop) || 0;
    const pb = parseFloat(cs.paddingBottom) || 0;
    const cw = r.width - pl - pr;
    const ch = r.height - pt - pb;
    const vw = v.videoWidth || 16;
    const vh = v.videoHeight || 9;
    const k = (cs.objectFit === 'cover' ? Math.max : Math.min)(cw / vw, ch / vh);
    // "fill": a imagem esticada na caixa (espelhando na TV com o zoom dela, na-tv.js)
    const dw = cs.objectFit === 'fill' ? cw : vw * k;
    const dh = cs.objectFit === 'fill' ? ch : vh * k;
    const x = (e.clientX - (r.left + pl + (cw - dw) / 2)) / dw;
    const y = (e.clientY - (r.top + pt + (ch - dh) / 2)) / dh;
    return { x, y, dentro: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
  }

  mandar(key, ev, volatil = false) {
    // jogo de controle no PC: tecla e mouse viram o controle virtual (teclado-pad.js)
    if (this.jogo?.key === key && this.paraPad?.(ev)) return;
    // no modo jogo cada evento diz que é de jogo: o "modo" sozinho se perdia quando o ajudante
    // reabria (ou ainda compilava) e o WASD e a câmera paravam, mas o clique continuava
    if (this.jogo?.key === key && ['mouse', 'wheel', 'tecla'].includes(ev.t)) ev = { ...ev, jogo: true };
    const minha = this.minha(key);
    if (minha) return void this.receber(minha, { ev, meu: true });
    this.envios.set(key, Date.now());
    this.emitir('controle', { key, ev }, volatil);
  }

  // ---------------------------------------------------------------- a volta (quem controla)
  // pedi um Ctrl+C nessa tela há pouco? (vale uma vez)
  pediuCopia(key) {
    const t = this.copias.get(key);
    this.copias.delete(key);
    return !!t && Date.now() - t < 8000;
  }

  // mexi nessa tela nos últimos minutos? (um aviso do site só aparece para quem estava mexendo)
  mexeuEm(key) {
    return Date.now() - (this.envios.get(key) || 0) < 10 * 60_000;
  }

  // Movimento: no máximo um a cada MOVE_MS, mas o último sempre sai (senão o cursor do outro
  // lado parava um pouco antes de onde o mouse parou). Na minha aba: um por vez, sem relógio.
  // No modo jogo (delta) os movimentos SOMAM — descartar um moveria a câmera a menos.
  mover(key, ev, intervalo) {
    const p = this.movePendente;
    if (p && p.key === key && p.ev.dx !== undefined && ev.dx !== undefined) {
      p.ev.dx += ev.dx;
      p.ev.dy += ev.dy;
    } else {
      this.movePendente = { key, ev };
    }
    if (this.minha(key)) {
      if (!this.moveEmVoo) this.moverNaMinha();
      return;
    }
    if (this.moveTimer) return;
    const falta = this.ultimoMove + intervalo - performance.now();
    if (falta <= 0) this.enviarMove();
    else this.moveTimer = setTimeout(() => this.enviarMove(), falta);
  }

  // modo jogo: o delta do mouse preso; pelo canal direto sai mais vezes (JOGO_MS)
  moverJogo(v, e, a) {
    const dx = e.movementX || 0;
    const dy = e.movementY || 0;
    if (!dx && !dy) return;
    const key = this.superficies.get(v);
    if (this.jogo?.key === key && this.paraPad?.({ t: 'mouse', a: 'move', dx, dy })) return;
    const ms = this.direto(key) ? JOGO_MS : a ? ARRASTO_MS : MOVE_MS;
    this.mover(key, { t: 'mouse', a: 'move', dx, dy, b: a?.b || 'left', arrastando: !!a, mod: MOD(e) }, ms);
  }

  enviarMove() {
    clearTimeout(this.moveTimer);
    this.moveTimer = 0;
    const p = this.movePendente;
    this.movePendente = null;
    if (!p) return;
    this.ultimoMove = performance.now();
    // modo jogo: o total andado, pelo canal sem ordem. Só entra na soma o que saiu por ele — o que
    // foi pelo caminho de sempre (canal ainda abrindo) não pode ser contado duas vezes do outro lado.
    const s = this.soma;
    if (s && this.jogo?.key === p.key && p.ev.dx !== undefined && !p.ev.abs && !this.minha(p.key)) {
      const novo = { e: s.e, x: s.x + p.ev.dx, y: s.y + p.ev.dy, s: s.s + 1 };
      if (this.movimento(p.key, novo)) return void Object.assign(s, novo);
    }
    // o delta não pode se perder (o servidor descarta o "volátil" quando aperta): só a posição pode
    this.mandar(p.key, p.ev, p.ev.dx === undefined);
  }

  // sempre o movimento mais novo; os que chegaram enquanto a extensão trabalhava ficam para trás
  async moverNaMinha() {
    this.moveEmVoo = true;
    try {
      while (this.movePendente) {
        const { key, ev } = this.movePendente;
        this.movePendente = null;
        const minha = this.minha(key);
        if (minha) await this.receber(minha, { ev, meu: true });
        else this.mandar(key, ev, true);
      }
    } finally {
      this.moveEmVoo = false;
    }
  }

  // clique e soltura já levam a posição: um movimento atrasado depois deles só atrapalharia
  cancelarMove() {
    clearTimeout(this.moveTimer);
    this.moveTimer = 0;
    this.movePendente = null;
  }

  // Roda: soma os giros e manda um a cada RODA_MS (touchpad dispara um evento por quadro).
  girar(key, p, dx, dy, mod) {
    if (this.roda && this.roda.key !== key) this.enviarRoda();
    if (!this.roda) this.roda = { key, dx: 0, dy: 0 };
    Object.assign(this.roda, { x: p.x, y: p.y, mod });
    this.roda.dx += dx;
    this.roda.dy += dy;
    // na minha aba a rolagem sai a cada quadro, como numa aba de verdade
    if (!this.rodaTimer) this.rodaTimer = setTimeout(() => this.enviarRoda(), this.minha(key) ? RODA_MINHA_MS : RODA_MS);
  }

  // Roda no modo jogo: em dentes inteiros, um evento por dente, na hora (jogo que conta por
  // mensagem pulava item da barra com dois dentes somados num evento só)
  girarJogo(key, e) {
    const f = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
    // wheelDeltaY: 120 por dente, qualquer que seja a rolagem configurada no Windows (o lado vem do
    // deltaY: o sinal do wheelDeltaY varia)
    if (!e.deltaY) return;
    this.dentes += e.wheelDeltaY ? Math.sign(e.deltaY) * Math.abs(e.wheelDeltaY) : e.deltaY * f * 1.2;
    while (Math.abs(this.dentes) >= DENTE) {
      const lado = Math.sign(this.dentes);
      this.dentes -= lado * DENTE;
      this.mandar(key, { t: 'wheel', x: 0.5, y: 0.5, dx: 0, dy: lado * 100, mod: MOD(e) });
    }
  }

  enviarRoda() {
    clearTimeout(this.rodaTimer);
    this.rodaTimer = 0;
    const r = this.roda;
    this.roda = null;
    if (r) this.mandar(r.key, { t: 'wheel', x: r.x, y: r.y, dx: r.dx, dy: r.dy, mod: r.mod });
  }

  soltarMouse() {
    const a = this.arrastando;
    if (!a) return;
    this.arrastando = null;
    this.cancelarMove();
    for (const [b, n] of a.botoes) this.mandar(a.key, { t: 'mouse', a: 'up', x: a.x, y: a.y, b, n: n || 1, mod: 0 });
  }

  // Dois botões do mouse juntos (segurar a mira e atirar): o navegador só dá pointerdown no primeiro que
  // desce e pointerup no último que sobe. O que desce ou sobe no meio vem num pointermove, e só aparece no
  // e.buttons — sem isto o segundo botão não chegava e o primeiro a soltar ficava preso do outro lado.
  conferirBotoes(e) {
    const a = this.arrastando;
    if (!a || e.pointerType !== 'mouse') return;
    for (const [b, bit] of Object.entries(BIT_BOTAO)) {
      const desce = !!(e.buttons & bit);
      if (desce === a.botoes.has(b)) continue;
      const p = this.jogo?.video === a.video && !a.abs ? { x: 0.5, y: 0.5 } : this.ponto(a.video, e);
      const n = desce ? this.contarClique(a.video, b, e) : a.botoes.get(b);
      if (desce) a.botoes.set(b, n);
      else a.botoes.delete(b);
      // o movimento é do botão que continua segurado
      if (!a.botoes.has(a.b) && a.botoes.size) [a.b, a.n] = a.botoes.entries().next().value;
      this.cancelarMove();
      this.mandar(a.key, { t: 'mouse', a: desce ? 'down' : 'up', x: p.x, y: p.y, b, n, mod: MOD(e), ...(a.abs ? { abs: true } : {}) });
    }
    if (!a.botoes.size) this.arrastando = null;
  }

  // 1, 2 ou 3: mesmo botão, mesma tela, perto do clique anterior e a menos de CLIQUE_MS dele
  contarClique(video, b, e) {
    const u = this.ultimoClique;
    const t = performance.now();
    const seguido = u && u.video === video && u.b === b && t - u.t < CLIQUE_MS && Math.hypot(e.clientX - u.x, e.clientY - u.y) <= CLIQUE_PX;
    const n = seguido ? (u.n % 3) + 1 : 1;
    this.ultimoClique = { video, b, x: e.clientX, y: e.clientY, t, n };
    return n;
  }

  mandarTecla(key, ev) {
    if (ev.a === 'down') this.apertadas.set(ev.code, { key, ev });
    else this.apertadas.delete(ev.code);
    // Ctrl+C / Ctrl+X (pela tecla virtual, que segue o layout do teclado): a volta traz o texto
    if (ev.a === 'down' && (ev.mod & 6) && !(ev.mod & 1) && (ev.kc === 67 || ev.kc === 88)) this.copias.set(key, Date.now());
    this.mandar(key, ev);
  }

  // Tecla que desceu numa tela sobe nela, mesmo que o teclado tenha mudado de tela ou saído:
  // senão um Ctrl ou Shift ficaria preso apertado do outro lado.
  soltarTeclas() {
    this.alt = null;
    for (const { key, ev } of this.apertadas.values()) this.mandar(key, { ...ev, a: 'up', mod: 0 });
    this.apertadas.clear();
  }

  // outra tecla veio com o Alt apertado: aí ele é Alt de verdade e desce antes dela
  soltarAlt() {
    const alt = this.alt;
    this.alt = null;
    if (alt && !alt.usado) this.mandarTecla(alt.key, alt.ev);
  }

  ligarEntrada() {
    const sob = (e) => (this.superficies.has(e.target) ? e.target : null);
    document.addEventListener('pointerdown', (e) => {
      const v = sob(e);
      if (!v) return;
      const emJogo = this.jogo && this.jogo.video === v;
      const livre = emJogo && this.livre; // menu do jogo: o clique vai no ponto, como fora do modo jogo
      const p = emJogo && !livre ? { x: 0.5, y: 0.5, dentro: true } : this.ponto(v, e);
      if (!p.dentro) return;
      e.preventDefault();
      // um botão que ficou com o foco levaria o Espaço e o Enter que eram para a tela
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      this.focar(v);
      this.soltarAlt();
      this.cancelarMove();
      if (emJogo) this.travarPonteiro(); // voltou de um Esc: o clique que prende o mouse vale lá também
      const key = this.superficies.get(v);
      const b = BOTAO[e.button] || 'left';
      const n = this.contarClique(v, b, e);
      this.arrastando = { video: v, key, b, x: p.x, y: p.y, n, abs: livre, botoes: new Map([[b, n]]) };
      this.mandar(key, { t: 'mouse', a: 'down', x: p.x, y: p.y, b, n, mod: MOD(e), ...(livre ? { abs: true } : {}) });
    });
    // o botão "voltar" do mouse: o Chrome voltaria a página da própria sala
    document.addEventListener('mouseup', (e) => {
      if ((e.button === 3 || e.button === 4) && (sob(e) || this.jogo)) e.preventDefault();
    });
    document.addEventListener('pointerup', (e) => {
      this.conferirBotoes(e); // mouse: sobe tudo o que estava segurado
      const a = this.arrastando;
      if (!a || e.pointerType === 'mouse') return;
      const p = this.ponto(a.video, e);
      this.arrastando = null;
      this.cancelarMove();
      this.mandar(a.key, { t: 'mouse', a: 'up', x: p.x, y: p.y, b: BOTAO[e.button] || a.b, n: a.n, mod: MOD(e), ...(a.abs ? { abs: true } : {}) });
    });
    document.addEventListener('pointermove', (e) => {
      this.conferirBotoes(e);
      const a = this.arrastando;
      const v = a ? a.video : sob(e);
      if (!v) return;
      // modo jogo com o ponteiro travado: o movimento vai como delta (é o que gira a câmera)
      if (this.jogo && this.jogo.video === v && document.pointerLockElement === v) {
        if (!this.cru) this.moverJogo(v, e, a);
        return;
      }
      const p = this.ponto(v, e);
      if (!a && !p.dentro) return;
      if (a) Object.assign(a, { x: p.x, y: p.y });
      const ev = { t: 'mouse', a: 'move', x: p.x, y: p.y, b: a?.b || 'left', arrastando: !!a, mod: MOD(e) };
      if (this.jogo?.video === v && this.livre) ev.abs = true; // menu do jogo: o cursor de lá vai ao ponto
      this.mover(this.superficies.get(v), ev, a ? ARRASTO_MS : MOVE_MS);
    });
    // O mesmo movimento, sem esperar o quadro da tela (até 16 ms a 60 Hz). O primeiro que chega
    // com movimento de verdade tira o pointermove da jogada; navegador que não manda movimento
    // aqui fica com o pointermove, como antes.
    document.addEventListener('pointerrawupdate', (e) => {
      const j = this.jogo;
      if (!j || document.pointerLockElement !== j.video || (!e.movementX && !e.movementY)) return;
      this.cru = true;
      this.moverJogo(j.video, e, this.arrastando?.video === j.video ? this.arrastando : null);
    });
    document.addEventListener('wheel', (e) => {
      const v = sob(e);
      if (!v) return;
      const emJogo = this.jogo && this.jogo.video === v && document.pointerLockElement === v;
      const p = emJogo ? { x: 0.5, y: 0.5, dentro: true } : this.ponto(v, e);
      if (!p.dentro) return;
      e.preventDefault();
      if (this.jogo?.video === v) return void this.girarJogo(this.superficies.get(v), e);
      const f = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
      this.girar(this.superficies.get(v), p, e.deltaX * f, e.deltaY * f, MOD(e));
    }, { passive: false });
    document.addEventListener('contextmenu', (e) => {
      if (sob(e)) e.preventDefault();
    });
    // Teclado: vai para a superfície que tem o teclado. O Esc fica com a sala (sai da tela);
    // Shift+Esc manda um Esc para a tela. Pega na fase de captura para o jogo (andar, chat,
    // emotes) não reagir.
    const tecla = (a) => (e) => {
      const desceu = a === 'up' ? this.apertadas.get(e.code) : null;
      if (desceu) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.mandarTecla(desceu.key, { ...desceu.ev, a, mod: e.code === 'Escape' ? MOD(e) & ~8 : MOD(e) });
        return;
      }
      if (a === 'up' && this.consumidas.delete(e.code)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      // dentro de uma janela da sala (o aviso do site, por exemplo) o teclado é dela
      if (e.target?.closest?.('[role="dialog"], [role="alertdialog"]')) return;
      if (this.atalho?.(e, a)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (a === 'down') this.consumidas.add(e.code);
        if (this.alt) this.alt.usado = true;
        return;
      }
      // Alt esquerdo sozinho: só desce do outro lado se não virou atalho (Alt+1…9 da mesa).
      // Mandado de cara, um Alt solto abriria o menu do programa que está lá.
      if (e.code === 'AltLeft' && a === 'up' && this.alt) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const alt = this.alt;
        this.alt = null;
        if (!alt.usado) {
          this.mandarTecla(alt.key, alt.ev);
          this.mandarTecla(alt.key, { ...alt.ev, a: 'up', mod: MOD(e) });
        }
        return;
      }
      // keyup de tecla que não desceu na tela (o Tab que abriu a mesa, por exemplo) não vai
      if (a === 'up') return;
      const key = this.teclado ? this.superficies.get(this.teclado) : null;
      if (!key) return;
      const emJogo = this.jogo?.key === key;
      // Modo jogo: o Esc é do jogo (pausa, fecha o inventário). Com o teclado travado na tela cheia
      // ele chega aqui sem soltar o ponteiro; sem a trava o ponteiro solta e o pointerlockchange
      // manda — o que vier primeiro marca escEm e o outro não manda de novo.
      if (e.key === 'Escape' && !e.shiftKey && !emJogo) return;
      if (e.key === 'Escape' && emJogo && a === 'down' && !e.repeat) {
        if (performance.now() - this.escEm < 300) {
          e.preventDefault();
          return;
        }
        this.escEm = performance.now();
      }
      // Ctrl+V: deixa o navegador colar; o texto vai pelo evento "paste"
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyV') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      // No jogo a tecla fica apertada lá (scancode): a repetição só gastava mensagem (o Backspace
      // continua repetindo, para o chat)
      if (a === 'down' && e.repeat && (emJogo ? e.key !== 'Backspace' : e.key.length !== 1 && !/^(Backspace|Delete|Arrow)/.test(e.key))) return;
      // o Shift do Shift+Esc não vai junto (do outro lado, Shift+Esc abre o gerenciador do Chrome)
      const ev = { t: 'tecla', a, key: e.key, code: e.code, kc: e.keyCode, mod: e.key === 'Escape' ? MOD(e) & ~8 : MOD(e) };
      // AltGr (Ctrl+Alt no Windows) que dá um caractere — @, €, ° e, no ABNT2, / e ?: do outro lado vai
      // como o caractere, e não como o atalho Ctrl+Alt+tecla (que não escreveria nada)
      if ([...e.key].length === 1 && e.getModifierState?.('AltGraph')) ev.ag = true;
      // no jogo, Alt segurado é Alt segurado (andar devagar, olhar livre): vai na hora
      if (e.code === 'AltLeft' && a === 'down' && !emJogo) {
        if (!this.alt) this.alt = { key, ev, usado: false };
        return;
      }
      this.soltarAlt();
      // o ajudante nativo aperta o Shift de verdade: solta ele lá antes do Esc. O Shift daqui,
      // quando subir, já não está em apertadas e não vai.
      // No modo jogo o Esc vai sozinho: Ctrl ou Alt apertados junto (o Ctrl agacha em muitos jogos)
      // viravam Ctrl+Esc / Alt+Esc lá — o menu Iniciar, como a tecla Windows.
      if (e.key === 'Escape') {
        const soltar = emJogo ? ['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'] : ['ShiftLeft', 'ShiftRight'];
        for (const code of soltar) {
          const s = this.apertadas.get(code);
          if (s) this.mandarTecla(s.key, { ...s.ev, a: 'up', mod: 0 });
        }
        if (emJogo) ev.mod = 0;
      }
      this.mandarTecla(key, ev);
    };
    window.addEventListener('keydown', tecla('down'), true);
    window.addEventListener('keyup', tecla('up'), true);
    window.addEventListener('blur', () => {
      this.soltarTeclas();
      this.soltarMouse();
    });
    window.addEventListener('paste', (e) => {
      if (!this.teclado) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      const s = e.clipboardData?.getData('text');
      if (s) this.mandar(this.superficies.get(this.teclado), { t: 'texto', s: s.slice(0, 2000) });
      e.preventDefault();
    });
  }
}
