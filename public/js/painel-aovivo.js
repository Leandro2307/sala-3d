// Painel do dono no celular → aba "Ao vivo" (pedido do usuário, 2026-12-04: "a aba do que está sendo transmitido,
// para eu ver direto nesse aí e, caso precise, mexer na tela também"). A lista das telas no ar na sala; tocando
// numa, a imagem dela em tela cheia (WebRTC, como no /jogar: rtc.js, só essa tela vem, no máximo) e, com "Mexer":
//   PC (aba, janela, tela inteira) — toque = clique, segurar = botão direito, arrastar = arrastar, dois dedos =
//        rolar, pinça = zoom na imagem; o teclado do iPhone vira texto ('texto') e as teclas que ele não tem
//        (Esc, Tab, ⌫, Enter, setas) vão como tecla. Tudo pelo 'controle' do servidor, como o da sala.
//   PS5 — os botões do controle ('pad', o mesmo mapa do pad-virtual.js), apertados e soltos.
// Só mexe em tela com "Permitir controle" ligado (o servidor confere; o dono passa pela lan house).
import { RTC } from './rtc.js';
import { icon } from './icons.js';

const $ = (s) => document.querySelector(s);
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const limitar = (v, a, b) => Math.min(b, Math.max(a, v));
const vivo = (s) => !!s && s.getTracks().some((t) => t.readyState === 'live' && t.kind === 'video');
const ehPs5 = (sh) => sh.superficie === 'ps5' || sh.titulo === 'PS5';
const TIPO = { browser: 'Aba do navegador', window: 'Janela', monitor: 'Tela do PC', ps5: 'PS5' };
const MOVE_MS = 40; // arrastando: no máximo um movimento a cada 40 ms (o servidor corta acima de 120/s)
const SEGURAR_MS = 550; // dedo parado este tempo: botão direito
const TECLAS = {
  Escape: 27, Tab: 9, Backspace: 8, Enter: 13, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
};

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
    this.pad = 0; // os bits apertados no controle do PS5
    this.zoom = { k: 1, x: 0, y: 0 };
    this.ligarTela();
    setInterval(() => this.vigiar(), 2000);
    setInterval(() => { if (this.mexer && this.alvo() && ehPs5(this.alvo().sh)) this.mandar({ t: 'vivo' }); }, 500);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.soltarPad();
      this.enviarInteresse(true);
    });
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
    this.ver = { id, key };
    this.mexer = false;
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
    this.soltarPad();
    this.ver = null;
    this.mexer = false;
    $('#pn-ver-digitar').blur();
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
    const ps5 = ehPs5(sh);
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
    if (!sh.controle) this.mexer = false;
    $('#pn-ver-pc').hidden = !this.mexer || ps5;
    $('#pn-ver-pad').hidden = !this.mexer || !ps5;
    $('#pn-ver').classList.toggle('mexendo', this.mexer);
    const aviso = $('#pn-ver-aviso');
    aviso.hidden = !!sh.controle;
    aviso.textContent = sh.controle ? '' : 'Esta tela está só para ver: quem compartilha não ligou o "Permitir controle".';
  }

  mandar(ev, volatil = false) {
    const a = this.alvo();
    const s = this.socketDe();
    if (!a || !this.mexer || !s?.connected) return;
    const dados = { key: a.sh.key, ev };
    if (volatil) s.volatile.emit('controle', dados);
    else s.emit('controle', dados);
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
    $('#pn-ver-ctrl').addEventListener('click', () => {
      if (!this.alvo()?.sh.controle) return;
      this.mexer = !this.mexer;
      if (!this.mexer) this.soltarPad();
      this.mostrar();
    });
    $('#pn-telas-ar').addEventListener('click', (e) => {
      const b = e.target.closest('[data-ver]');
      if (b) this.abrir(b.dataset.ver, b.dataset.key);
    });
    $('#pn-ver-video').addEventListener('loadedmetadata', () => this.aplicarZoom());

    // ---- o toque na imagem
    const palco = $('#pn-ver-palco');
    let dedo = null; // um dedo: { x0, y0, x, y, t0, arrastando, segurou, timer }
    let dois = null; // dois dedos: { d0, cx, cy, k0, zx, zy, modo: null|'zoom'|'rolar' }
    let ultimoMove = 0;
    let ultimoToque = null; // para o duplo clique
    const pontos = (e) => [...e.touches].map((t) => ({ x: t.clientX, y: t.clientY }));
    const dist = (p) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
    palco.addEventListener('touchstart', (e) => {
      e.preventDefault();
      const p = pontos(e);
      if (p.length >= 2) {
        if (dedo) { clearTimeout(dedo.timer); if (dedo.arrastando) this.clique('up', dedo.x, dedo.y); }
        dedo = null;
        dois = { d0: dist(p), cx: (p[0].x + p[1].x) / 2, cy: (p[0].y + p[1].y) / 2, k0: this.zoom.k, zx: this.zoom.x, zy: this.zoom.y, modo: null, ly: (p[0].y + p[1].y) / 2, lx: (p[0].x + p[1].x) / 2 };
        return;
      }
      if (dois) return;
      const t = p[0];
      dedo = { x0: t.x, y0: t.y, x: t.x, y: t.y, arrastando: false, segurou: false };
      if (this.mexer && !ehPs5(this.alvo()?.sh || {})) {
        dedo.timer = setTimeout(() => {
          if (!dedo || dedo.arrastando) return;
          dedo.segurou = true;
          this.clique('down', dedo.x, dedo.y, 'right');
          this.clique('up', dedo.x, dedo.y, 'right');
          navigator.vibrate?.(15);
        }, SEGURAR_MS);
      }
    }, { passive: false });
    palco.addEventListener('touchmove', (e) => {
      e.preventDefault();
      const p = pontos(e);
      if (dois && p.length >= 2) {
        const cx = (p[0].x + p[1].x) / 2;
        const cy = (p[0].y + p[1].y) / 2;
        const k = dist(p) / dois.d0;
        // decide o gesto no começo: os dedos se afastam/aproximam (zoom) ou andam juntos (rolar)
        if (!dois.modo) {
          if (Math.abs(k - 1) > 0.12) dois.modo = 'zoom';
          else if (Math.hypot(cx - dois.cx, cy - dois.cy) > 14) dois.modo = this.mexer && !ehPs5(this.alvo()?.sh || {}) ? 'rolar' : 'zoom';
        }
        if (dois.modo === 'zoom') {
          this.zoom.k = limitar(dois.k0 * k, 1, 5);
          this.zoom.x = dois.zx + (cx - dois.cx);
          this.zoom.y = dois.zy + (cy - dois.cy);
          this.aplicarZoom();
        } else if (dois.modo === 'rolar') {
          const dy = cy - dois.ly;
          const dx = cx - dois.lx;
          dois.ly = cy;
          dois.lx = cx;
          const q = this.ponto(cx, cy);
          if (q && (Math.abs(dy) > 0.5 || Math.abs(dx) > 0.5)) this.mandar({ t: 'wheel', x: q.x, y: q.y, dx: Math.round(-dx * 3), dy: Math.round(-dy * 3), mod: 0 }, true);
        }
        return;
      }
      if (!dedo || p.length !== 1) return;
      dedo.x = p[0].x;
      dedo.y = p[0].y;
      const andou = Math.hypot(dedo.x - dedo.x0, dedo.y - dedo.y0);
      // sem "Mexer", ou no PS5: um dedo arrasta a imagem com zoom
      if (!this.mexer || ehPs5(this.alvo()?.sh || {})) {
        if (this.zoom.k > 1) {
          this.zoom.x += dedo.x - (dedo.px ?? dedo.x0);
          this.zoom.y += dedo.y - (dedo.py ?? dedo.y0);
          dedo.px = dedo.x;
          dedo.py = dedo.y;
          this.aplicarZoom();
        }
        return;
      }
      if (dedo.segurou) return;
      if (!dedo.arrastando && andou > 10) {
        clearTimeout(dedo.timer);
        dedo.arrastando = true;
        this.clique('move', dedo.x0, dedo.y0);
        this.clique('down', dedo.x0, dedo.y0);
      }
      if (dedo.arrastando && performance.now() - ultimoMove > MOVE_MS) {
        ultimoMove = performance.now();
        this.clique('move', dedo.x, dedo.y, 'left', { arrastando: true });
      }
    }, { passive: false });
    const fim = (e) => {
      e.preventDefault();
      if (dois) {
        if (e.touches.length === 0) dois = null;
        return;
      }
      if (!dedo) return;
      clearTimeout(dedo.timer);
      const d = dedo;
      dedo = null;
      if (!this.mexer || ehPs5(this.alvo()?.sh || {}) || d.segurou) return;
      if (d.arrastando) {
        this.clique('move', d.x, d.y, 'left', { arrastando: true });
        this.clique('up', d.x, d.y);
        return;
      }
      // toque: clique (duplo, se o anterior foi logo ali há pouco)
      const agora = performance.now();
      const n = ultimoToque && agora - ultimoToque.t < 450 && Math.hypot(d.x0 - ultimoToque.x, d.y0 - ultimoToque.y) < 24 ? Math.min(3, ultimoToque.n + 1) : 1;
      ultimoToque = { t: agora, x: d.x0, y: d.y0, n };
      this.clique('move', d.x0, d.y0);
      this.clique('down', d.x0, d.y0, 'left', { n });
      this.clique('up', d.x0, d.y0, 'left', { n });
    };
    palco.addEventListener('touchend', fim, { passive: false });
    palco.addEventListener('touchcancel', fim, { passive: false });
    $('#pn-ver-1x').addEventListener('click', () => {
      this.zoom = { k: 1, x: 0, y: 0 };
      this.aplicarZoom();
    });

    // ---- teclado (PC)
    const campo = $('#pn-ver-digitar');
    $('#pn-ver-pc').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tecla]');
      if (!b) return;
      if (b.dataset.tecla === 'teclado') {
        campo.focus();
        return;
      }
      this.tecla(b.dataset.tecla);
    });
    // o que o teclado do iPhone escreve vai como texto; apagar e Enter, como tecla. O campo fica sempre vazio.
    campo.addEventListener('beforeinput', (e) => {
      e.preventDefault();
      if (e.inputType === 'deleteContentBackward') return this.tecla('Backspace');
      if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') return this.tecla('Enter');
      const s = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
      if (s) this.mandar({ t: 'texto', s: s.slice(0, 2000) });
    });
    campo.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.tecla('Enter'); }
    });
    campo.addEventListener('input', () => { campo.value = ''; });

    // ---- controle do PS5
    const pad = $('#pn-ver-pad');
    const apertar = (b, desce) => {
      const bit = 1 << Number(b.dataset.bit);
      const antes = this.pad;
      this.pad = desce ? this.pad | bit : this.pad & ~bit;
      b.classList.toggle('apertado', desce);
      if (this.pad !== antes) this.mandarPad();
    };
    pad.addEventListener('pointerdown', (e) => {
      const b = e.target.closest('[data-bit]');
      if (!b) return;
      e.preventDefault();
      b.setPointerCapture?.(e.pointerId);
      navigator.vibrate?.(8);
      apertar(b, true);
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      pad.addEventListener(ev, (e) => {
        const b = e.target.closest('[data-bit]');
        if (b && b.classList.contains('apertado')) apertar(b, false);
      });
    }
    pad.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  mandarPad() {
    this.mandar({ t: 'pad', b: this.pad, lx: 0, ly: 0, rx: 0, ry: 0, lt: this.pad & (1 << 6) ? 1 : 0, rt: this.pad & (1 << 7) ? 1 : 0 });
  }
  soltarPad() {
    for (const b of document.querySelectorAll('#pn-ver-pad .apertado')) b.classList.remove('apertado');
    if (!this.pad) return;
    this.pad = 0;
    this.mandarPad();
  }

  tecla(nome) {
    const kc = TECLAS[nome] || 0;
    this.mandar({ t: 'tecla', a: 'down', key: nome, code: nome, kc, mod: 0 });
    this.mandar({ t: 'tecla', a: 'up', key: nome, code: nome, kc, mod: 0 });
  }

  // posição do dedo em 0..1 dentro da imagem (o vídeo fica "contain" e pode estar com zoom)
  ponto(cx, cy) {
    const v = $('#pn-ver-video');
    const r = v.getBoundingClientRect();
    const vw = v.videoWidth || 16;
    const vh = v.videoHeight || 9;
    const k = Math.min(r.width / vw, r.height / vh);
    const dw = vw * k;
    const dh = vh * k;
    const x = (cx - (r.left + (r.width - dw) / 2)) / dw;
    const y = (cy - (r.top + (r.height - dh) / 2)) / dh;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x, y };
  }
  clique(a, cx, cy, b = 'left', extra = {}) {
    const p = this.ponto(cx, cy);
    if (!p) return;
    this.mandar({ t: 'mouse', a, x: p.x, y: p.y, b, n: extra.n || 1, mod: 0, ...(extra.arrastando ? { arrastando: true } : {}) }, a === 'move');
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
