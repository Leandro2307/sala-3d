// Painel do dono no celular → aba "Ao vivo" (pedido do usuário, 2026-12-04: "a aba do que está sendo transmitido,
// para eu ver direto nesse aí e, caso precise, mexer na tela também"). A lista das telas no ar na sala; tocando
// numa, a imagem dela em tela cheia (WebRTC, como no /jogar: rtc.js, só essa tela vem, no máximo) e, com "Mexer",
// o MESMO modo jogo do /jogar (pedido do usuário, 2026-12-04: "o mexer deve ser igual o /jogar igual o modo jogo
// tanto para celular quanto no PC com teclado"): controle.js (mouse preso e teclado no PC), o controle de toque
// (toque-jogo.js) no celular, o teclado e o mouse virando o controle do PS5 (teclado-pad.js, com o mapa de teclas
// que a pessoa salvou no /jogar), um controle de verdade ligado no aparelho (gamepad-jogo.js) e a vibração.
// Os eventos vão pelo canal direto da conexão (como no /jogar) ou, enquanto ele não abre, pelo servidor.
// Só mexe em tela com "Permitir controle" ligado (quem recebe confere; o dono passa pela lan house).
import { RTC } from './rtc.js';
import { icon } from './icons.js';
import { Controle } from './controle.js';
import { PadVirtual } from './pad-virtual.js';
import { TecladoPad } from './teclado-pad.js';
import { LAYOUTS, layoutDoTitulo, ToqueJogo } from './toque-jogo.js';
import { ControleFisico } from './gamepad-jogo.js';
import { opcoesJogo } from './jogo-opcoes.js';
import { isTouch } from './touch.js';

const $ = (s) => document.querySelector(s);
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const limitar = (v, a, b) => Math.min(b, Math.max(a, v));
const vivo = (s) => !!s && s.getTracks().some((t) => t.readyState === 'live' && t.kind === 'video');
const ehPs5 = (sh) => sh.superficie === 'ps5' || sh.titulo === 'PS5';
const TIPO = { browser: 'Aba do navegador', window: 'Janela', monitor: 'Tela do PC', ps5: 'PS5' };
const donoDa = (key) => String(key).split('~')[0];
// o layout do controle (o mesmo layoutDa do /jogar): PS5 é sempre o controle do PS5
const layoutDa = (sh) => (ehPs5(sh) ? 'ps5' : layoutDoTitulo(sh?.titulo));
const tituloDa = (sh) => (ehPs5(sh) ? 'PS5' : sh?.titulo);
// as teclas que a tela cheia segura no PC (as mesmas do /jogar): o Esc, o Tab e o Alt vão para o jogo
const TECLAS_TRAVADAS = [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `Key${l}`),
  ...'0123456789'.split('').map((n) => `Digit${n}`),
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
  'Escape', 'Tab', 'Space', 'Enter', 'Backspace', 'CapsLock', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
  'AltLeft', 'AltRight', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backquote', 'Minus', 'Equal',
  'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash', 'IntlBackslash', 'IntlRo',
];

export class AoVivo {
  // socket(): a conexão; users(): o Map id -> { name, cam, shares: Map(key -> sh), streams: Map }
  constructor({ socket, users, toast, aoMudar }) {
    Object.assign(this, { socketDe: socket, usersDe: users, toast, aoMudar });
    this.rtc = null;
    this.ver = null; // { id, key }: a tela aberta
    this.mexer = false;
    this.interesse = new Map(); // id -> o último mapa mandado (JSON)
    this.semDono = new Map(); // trilhas que chegaram antes de a pessoa entrar na lista
    this.esperaDesde = 0;
    this.passo = 0;
    this.zoom = { k: 1, x: 0, y: 0 };
    this.ligarJogo();
    this.ligarTela();
    setInterval(() => this.vigiar(), 2000);
    document.addEventListener('visibilitychange', () => this.enviarInteresse(true));
  }

  // ------------------------------------------------------------------ o modo jogo (o mesmo do /jogar)
  ligarJogo() {
    const controle = new Controle({
      emitir: (ev, data, volatil) => {
        if (ev === 'controle' && this.rtc?.mandarControle(donoDa(data.key), { c: data })) return;
        const s = this.socketDe();
        if (!s?.connected) return;
        if (volatil) s.volatile.emit(ev, data);
        else s.emit(ev, data);
      },
      direto: (key) => !!this.rtc?.canalControle(donoDa(key)),
      movimento: (key, total) => !!this.rtc?.mandarMovimento(donoDa(key), { m: { key, ...total } }),
      toast: this.toast,
      semPonteiro: isTouch, // celular: sem ponteiro preso, quem joga é o controle de toque
    });
    const pad = new PadVirtual({ controle });
    const teclado = new TecladoPad({ pad, sens: () => opcoesJogo.get('mouseSens'), aviso: (t) => this.toast(t, 'info', 5000) });
    const fisico = new ControleFisico({ controle, pad, toast: this.toast, onAtivo: (sim) => $('#toque-jogo').classList.toggle('tj-pad', sim) });
    const toque = new ToqueJogo({
      raiz: $('#toque-jogo'),
      controle,
      pad,
      toast: (texto, tipo, ...resto) => { if (tipo !== 'info') this.toast(texto, tipo, ...resto); }, // sem os avisos de entrada, como no /jogar
      onSair: () => this.pararMexer(),
    });
    controle.paraPad = (ev) => teclado.evento(ev);
    controle.onCursorLivre = (livre) => toque.cursorDoJogo(livre);
    controle.onEscondeu = () => {
      toque.soltarTudo();
      fisico.soltarTudo();
      teclado.soltarTudo();
    };
    // ligar e desligar (o onJogo do /jogar)
    controle.onJogo = (v, key) => {
      const sh = v ? this.alvo()?.sh : null;
      const layout = sh ? layoutDa(sh) : null;
      if (v) {
        pad.ligar(key);
        fisico.ligar(key, tituloDa(sh));
      } else fisico.desligar();
      if (v && isTouch) toque.mostrar(key, tituloDa(sh));
      else toque.esconder();
      // no celular o teclado não vale: quem joga é o controle de toque (ou um de verdade)
      const virtual = v && !isTouch && LAYOUTS[layout]?.virtual ? layout : null;
      if (virtual) {
        pad.acordar();
        teclado.ligar(virtual);
      } else teclado.desligar();
      if (!v) pad.desligar(); // depois do controle: o último estado é tudo solto
    };
    // Create + Options segurados no controle de verdade: sai do modo jogo (como no /jogar)
    let segurandoSair = 0;
    setInterval(() => {
      if (!pad.key) return void (segurandoSair = 0);
      const g = fisico.pad();
      if (!g?.buttons[8]?.pressed || !g.buttons[9]?.pressed) return void (segurandoSair = 0);
      segurandoSair ||= performance.now();
      if (performance.now() - segurandoSair < 2000) return;
      segurandoSair = 0;
      this.pararMexer();
    }, 50);
    Object.assign(this, { controle, padVirtual: pad });
  }

  // a volta de quem compartilha (pelo servidor ou pelo canal direto): a vibração e o cursor do jogo
  volta({ key, ev } = {}) {
    if (!ev || !this.mexer || this.controle.jogo?.key !== key) return;
    if (ev.t === 'tremor') this.padVirtual.tremor(ev.g, ev.p, !!ev.h);
    else if (ev.t === 'cursor' && opcoesJogo.get('menuAuto')) this.controle.cursorLivre(key, !!ev.livre);
  }

  entrarMexer() {
    const a = this.alvo();
    const v = $('#pn-ver-video');
    if (!a?.sh.controle) return;
    if (!vivo(a.u.streams.get(a.sh.streamId))) return void this.toast('A imagem ainda não chegou.', 'warn');
    this.mexer = true;
    this.zoom = { k: 1, x: 0, y: 0 };
    this.aplicarZoom();
    if (!this.controle.tem(v)) this.controle.adicionar(v, a.sh.key);
    this.controle.modoJogo(v, true);
    this.telaCheia(true);
    this.mostrar();
  }
  pararMexer() {
    const v = $('#pn-ver-video');
    const estava = this.mexer || this.controle.tem(v);
    this.mexer = false;
    this.controle.desligarJogo();
    this.controle.remover(v); // o teclado volta para o painel
    if (estava) this.telaCheia(false);
    if (this.ver) this.mostrar();
  }
  // como o jogoNoPc do /jogar: tela cheia; no PC com o teclado travado (Esc, Tab e Alt vão para o jogo),
  // no celular deitada
  async telaCheia(ligar) {
    const el = $('#pn-ver');
    if (!ligar) {
      navigator.keyboard?.unlock?.();
      if (document.fullscreenElement === el) document.exitFullscreen().catch(() => {});
      if (isTouch) screen.orientation?.unlock?.();
      return;
    }
    try {
      if (document.fullscreenElement !== el) await el.requestFullscreen?.({ navigationUI: 'hide' });
      if (isTouch) await screen.orientation?.lock?.('landscape');
      else await navigator.keyboard?.lock?.(TECLAS_TRAVADAS);
    } catch { /* iPhone: sem tela cheia nem trava de giro; a página já serve */ }
    if (!isTouch) this.controle.travarPonteiro(); // a tela cheia pode ter soltado o ponteiro
  }

  // ------------------------------------------------------------------ conexões
  async conectar(selfId) {
    if (!this.rtc) {
      let ice = null;
      try { ice = (await fetch('/config').then((r) => r.json()))?.iceServers; } catch { /* vai sem TURN */ }
      if (!this.rtc) {
        this.rtc = new RTC(this.socketDe(), {
          iceServers: Array.isArray(ice) && ice.length ? ice : [{ urls: 'stun:stun.l.google.com:19302' }],
          onTrack: (id, stream) => this.trilha(id, stream),
          onFalha: (id) => { if (id === this.ver?.id) this.toast('Não deu para conectar com quem compartilha esta tela.', 'error', 8000); },
        });
        this.rtc.semSincronia = true; // a imagem não espera o som (como no /jogar)
        // pelo canal direto só vale a volta de quem é dono da tela (como o receberDireto do /jogar)
        this.rtc.onControle = (id, m) => {
          if (m?.v && typeof m.v === 'object' && typeof m.v.key === 'string' && donoDa(m.v.key) === id) this.volta(m.v);
        };
      }
    }
    for (const id of [...this.rtc.peers.keys()]) this.rtc.removePeer(id);
    this.interesse.clear();
    this.rtc.selfId = selfId;
    for (const id of this.usersDe().keys()) this.rtc.getPeer(id);
    this.render();
    this.mostrar();
  }
  entrou(id) {
    this.rtc?.getPeer(id);
    const guardadas = this.semDono.get(id);
    if (guardadas) {
      for (const [k, s] of guardadas) this.usersDe().get(id)?.streams.set(k, s);
      this.semDono.delete(id);
    }
    this.render();
  }
  saiu(id) {
    this.rtc?.removePeer(id);
    this.interesse.delete(id);
    if (this.ver?.id === id) {
      this.fechar();
      this.toast('Quem compartilhava essa tela saiu da sala.', 'warn', 5000);
    }
    this.render();
  }
  trilha(id, stream) {
    const u = this.usersDe().get(id);
    if (!u) {
      if (!this.semDono.has(id)) this.semDono.set(id, new Map());
      this.semDono.get(id).set(stream.id, stream);
      return;
    }
    u.streams.set(stream.id, stream);
    if (this.ver?.id === id) this.mostrar();
  }
  // uma tela entrou, saiu ou mudou (share-update)
  mudou(id, key, gone) {
    if (gone && this.ver?.id === id && this.ver.key === key) {
      this.fechar();
      this.toast('Essa tela saiu do ar.', 'warn', 5000);
    }
    this.render();
    if (this.ver?.id === id) this.mostrar();
    this.enviarInteresse();
  }

  telas() {
    const lista = [];
    for (const [id, u] of this.usersDe()) for (const sh of u.shares.values()) lista.push({ id, u, sh });
    return lista.sort((a, b) => a.u.name.localeCompare(b.u.name) || String(a.sh.key).localeCompare(String(b.sh.key)));
  }
  alvo() {
    if (!this.ver) return null;
    const u = this.usersDe().get(this.ver.id);
    const sh = u?.shares.get(this.ver.key);
    return sh ? { u, sh } : null;
  }

  // só a tela aberta vem, no máximo; nada vem com o app em segundo plano
  enviarInteresse(forcar = false) {
    if (!this.rtc?.selfId) return;
    for (const [id, u] of this.usersDe()) {
      if ((!u.shares.size && !u.cam) || !this.rtc.peers.has(id)) continue;
      const mapa = {};
      for (const sh of u.shares.values()) mapa[sh.key] = this.ver?.key === sh.key && !document.hidden ? 'max' : 'off';
      if (u.cam) mapa.cam = 'off';
      const json = JSON.stringify(mapa);
      if (!forcar && this.interesse.get(id) === json) continue;
      this.interesse.set(id, json);
      this.rtc.enviarInteresse(id, mapa);
    }
  }
  // a imagem não chega: pede de novo e depois refaz a conexão (como o /jogar)
  vigiar() {
    const a = this.alvo();
    if (!a || document.hidden || vivo(a.u.streams.get(a.sh.streamId))) {
      this.esperaDesde = 0;
      this.passo = 0;
      if (a) this.enviarInteresse(true); // o 1º pedido se perde com o canal ainda abrindo
      return;
    }
    this.esperaDesde ||= Date.now();
    const s = (Date.now() - this.esperaDesde) / 1000;
    if (this.passo === 0 && s > 5) { this.passo = 1; this.enviarInteresse(true); }
    else if (this.passo === 1 && s > 14) { this.passo = 2; this.rtc?.refazer(a.u.id || this.ver.id, 'a imagem do painel do celular não chegou'); }
  }

  // ------------------------------------------------------------------ a lista
  render() {
    const caixa = $('#pn-telas-ar');
    if (!caixa) return;
    const lista = this.telas();
    $('#aovivo-dot').hidden = !lista.length;
    this.aoMudar?.(lista.length);
    if (!lista.length) {
      caixa.innerHTML = `<div class="pn-item pn-item-info"><span class="aj-ic">${icon('tv', 18)}</span><span><b>Nada no ar agora</b><small>Quando alguém compartilhar uma tela, ou o PC da casa ligar a Tela 1, o PC direto ou o PS5, ela aparece aqui.</small></span></div>`;
      return;
    }
    caixa.innerHTML = lista.map(({ id, u, sh }) => {
      const tipo = TIPO[sh.superficie] || 'Tela';
      const nome = sh.titulo && sh.titulo !== 'PS5' ? sh.titulo : tipo;
      const pil = sh.controle ? '<span class="pn-pil verde">dá para mexer</span>' : '<span class="pn-pil">só ver</span>';
      return `<button type="button" class="pn-item" data-ver="${esc(id)}" data-key="${esc(sh.key)}">
        <span class="aj-ic">${icon(ehPs5(sh) ? 'console' : sh.superficie === 'browser' ? 'globe' : 'monitores', 18)}</span>
        <span><b>${esc(nome)}</b><small>${esc(u.name)} · ${esc(tipo)}${sh.site ? ` · ${esc(sh.site)}` : ''}</small>${pil}</span>
        <span class="pn-item-seta">${icon('chevron', 16)}</span>
      </button>`;
    }).join('');
  }

  // ------------------------------------------------------------------ a tela aberta
  abrir(id, key) {
    this.pararMexer();
    this.ver = { id, key };
    this.zoom = { k: 1, x: 0, y: 0 };
    this.aplicarZoom();
    $('#pn-ver').hidden = false;
    document.body.classList.add('pn-vendo');
    const v = $('#pn-ver-video');
    v.muted = true;
    this.mostrar();
    this.enviarInteresse(true);
  }
  fechar() {
    if (!this.ver) return;
    this.pararMexer();
    this.ver = null;
    $('#pn-ver').hidden = true;
    document.body.classList.remove('pn-vendo');
    const v = $('#pn-ver-video');
    v.srcObject = null;
    this.enviarInteresse();
  }
  mostrar() {
    const a = this.alvo();
    if (!a || !this.ver) return;
    const { u, sh } = a;
    $('#pn-ver-nome').textContent = sh.titulo && sh.titulo !== 'PS5' ? sh.titulo : TIPO[sh.superficie] || 'Tela';
    $('#pn-ver-info').textContent = `${u.name}${sh.site ? ` · ${sh.site}` : ''}`;
    const v = $('#pn-ver-video');
    const stream = u.streams.get(sh.streamId);
    const ok = vivo(stream);
    if (ok && v.srcObject !== stream) {
      v.srcObject = stream;
      v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
    }
    $('#pn-ver-espera').hidden = ok;
    $('#pn-ver-som').classList.toggle('mudo', v.muted);
    $('#pn-ver-som').setAttribute('aria-label', v.muted ? 'Ligar o som' : 'Tirar o som');
    const ctrl = $('#pn-ver-ctrl');
    ctrl.disabled = !sh.controle;
    ctrl.setAttribute('aria-pressed', String(this.mexer && !!sh.controle));
    if (!sh.controle && this.mexer) return void this.pararMexer(); // desligaram o "Permitir controle" lá
    const pv = $('#pn-ver');
    pv.classList.toggle('mexendo', this.mexer);
    pv.classList.toggle('toque', isTouch);
    const aviso = $('#pn-ver-aviso');
    const dicaPc = 'Modo jogo, como no /jogar: clique na imagem para prender o mouse · teclado e mouse como no seu mapa de teclas · Esc vai para o jogo (segure Esc para sair da tela cheia) · Mexer de novo para sair';
    aviso.hidden = !!sh.controle && !(this.mexer && !isTouch);
    aviso.textContent = !sh.controle ? 'Esta tela está só para ver: quem compartilha não ligou o "Permitir controle".' : this.mexer && !isTouch ? dicaPc : '';
  }

  // ------------------------------------------------------------------ toque, teclado e controle
  ligarTela() {
    $('#pn-ver-voltar').addEventListener('click', () => this.fechar());
    $('#pn-ver-som').addEventListener('click', () => {
      const v = $('#pn-ver-video');
      v.muted = !v.muted;
      v.play().catch(() => {});
      this.mostrar();
    });
    // o mesmo "Modo jogo" do /jogar (o clique é o gesto que a tela cheia e o mouse preso pedem)
    $('#pn-ver-ctrl').addEventListener('click', (e) => {
      e.currentTarget.blur(); // com o foco no botão, o Espaço e o Enter iam para ele
      if (this.mexer) this.pararMexer();
      else this.entrarMexer();
    });
    $('#pn-telas-ar').addEventListener('click', (e) => {
      const b = e.target.closest('[data-ver]');
      if (b) this.abrir(b.dataset.ver, b.dataset.key);
    });
    $('#pn-ver-video').addEventListener('loadedmetadata', () => this.aplicarZoom());
    // no PC: saiu da tela cheia (segurou o Esc) e continua no modo jogo; o teclado deixa de estar travado
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement) navigator.keyboard?.unlock?.();
    });

    // ---- fora do "Mexer": pinça = zoom e, com zoom, um dedo arrasta a imagem. No "Mexer" quem cuida do
    // toque é o controle de toque do modo jogo (toque-jogo.js), por cima da imagem.
    const palco = $('#pn-ver-palco');
    let dedo = null; // { x, y }
    let dois = null; // { d0, cx, cy, k0, zx, zy }
    const pontos = (e) => [...e.touches].map((t) => ({ x: t.clientX, y: t.clientY }));
    const dist = (p) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
    palco.addEventListener('touchstart', (e) => {
      if (this.mexer) return;
      e.preventDefault();
      const p = pontos(e);
      if (p.length >= 2) {
        dedo = null;
        dois = { d0: dist(p), cx: (p[0].x + p[1].x) / 2, cy: (p[0].y + p[1].y) / 2, k0: this.zoom.k, zx: this.zoom.x, zy: this.zoom.y };
        return;
      }
      if (!dois) dedo = { x: p[0].x, y: p[0].y };
    }, { passive: false });
    palco.addEventListener('touchmove', (e) => {
      if (this.mexer) return;
      e.preventDefault();
      const p = pontos(e);
      if (dois && p.length >= 2) {
        const cx = (p[0].x + p[1].x) / 2;
        const cy = (p[0].y + p[1].y) / 2;
        this.zoom.k = limitar(dois.k0 * (dist(p) / dois.d0), 1, 5);
        this.zoom.x = dois.zx + (cx - dois.cx);
        this.zoom.y = dois.zy + (cy - dois.cy);
        this.aplicarZoom();
        return;
      }
      if (!dedo || p.length !== 1 || this.zoom.k <= 1) return;
      this.zoom.x += p[0].x - dedo.x;
      this.zoom.y += p[0].y - dedo.y;
      dedo = { x: p[0].x, y: p[0].y };
      this.aplicarZoom();
    }, { passive: false });
    const fim = (e) => {
      if (this.mexer) return;
      e.preventDefault();
      if (e.touches.length === 0) { dois = null; dedo = null; }
    };
    palco.addEventListener('touchend', fim, { passive: false });
    palco.addEventListener('touchcancel', fim, { passive: false });
    $('#pn-ver-1x').addEventListener('click', () => {
      this.zoom = { k: 1, x: 0, y: 0 };
      this.aplicarZoom();
    });
  }

  aplicarZoom() {
    const palco = $('#pn-ver-palco');
    const z = this.zoom;
    if (z.k <= 1.01) Object.assign(z, { k: 1, x: 0, y: 0 });
    // não deixa a imagem sair da tela inteira
    const lx = (palco.clientWidth * (z.k - 1)) / 2;
    const ly = (palco.clientHeight * (z.k - 1)) / 2;
    z.x = limitar(z.x, -lx, lx);
    z.y = limitar(z.y, -ly, ly);
    $('#pn-ver-zoom').style.transform = z.k === 1 ? '' : `translate(${z.x}px, ${z.y}px) scale(${z.k})`;
    $('#pn-ver-1x').hidden = z.k === 1;
  }
}
