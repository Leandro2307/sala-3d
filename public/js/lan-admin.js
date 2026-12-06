// Lan house do dono (pedido de 2026-11-29): um botão próprio na barra de baixo, ao lado do Menu, só para o dono
// da sala, abre este modal (antes era uma seção dentro da "Empresa"). Cinco abas:
//   Agora   — PS5 e PC: de quem é a vez, quanto falta, +15 min / +1 h e encerrar; a fila (tirar alguém) e quem
//             está pagando agora
//   Liberar — tempo sem pagar para uma conta (as que estão na sala num clique), máquina, jogo do PC e tempo;
//             o liberado que ainda espera a pessoa entrar (desfazer)
//   Pacote  — o mesmo horário vários dias seguidos para uma conta, com desconto: gera o link do pagamento (cartão
//             parcelado ou Pix) para mandar à pessoa; os pacotes esperando o pagamento (cancelar) e os pagos
//   Horas   — o banco de horas (pedido de 2026-12-03): pôr ou tirar horas de uma conta (ela gasta escolhendo horários
//             no /lan, quando quiser), quem tem saldo e os últimos movimentos
//   Agenda  — as próximas 48 h e o link da página de aluguel (copiar, WhatsApp)
//   Histórico — as reservas que já passaram (e as que vêm), por dia: quem, máquina, tipo (pago, pacote, banco de
//             horas, liberado, marcado), como terminou (jogou, encerrado, não pagou, cancelado) e o valor da Stripe;
//             filtro por período, máquina, tipo e conta (pedido de 2026-12-05)
//   Caixa   — por conta, as horas liberadas (sem Stripe nem banco de horas) × o preço da hora, o que o dono já
//             recebeu por fora (anotar, quitar, apagar) e o que pagou pela Stripe, contado uma vez
//   Ajustes — horário, minutos do teste grátis (− e +; 0 desliga), preços da Stripe e dar outro teste a alguém
// O estado ao vivo vem do 'lan' (o mesmo que todo mundo recebe); o resto, do 'lan-painel' (só o dono). Ligar,
// horário e teste grátis valem na hora ('lan-config'), sem o "Salvar para todos" da Empresa.
import { icon, hydrateIcons } from './icons.js';

const MAQ = { ps5: 'PS5', pc: 'PC' };
const ORDEM = ['ps5', 'pc'];
const FUSO = 'America/Sao_Paulo';
const TESTE_PRESETS = [0, 1, 2, 3, 5, 10, 15];
// o "Tempo" do Liberar: 'novo' é sem fim (até alguém novo chegar para testar), 'Nm' minutos, o resto horas
// os campos onde se escreve o nome de uma conta: completam com as contas do banco (ligarSugestoes)
const CAMPOS_CONTA = new Set(['conta', 'pac-conta', 'hrs-conta', 'transf-para', 'teste-conta', 'sav-conta']);
const TEMPOS = [['novo', 'Até alguém novo'], ['2m', '2 min'], ['5m', '5 min'], ['15m', '15 min'], ['30m', '30 min'], ['1', '1 h'], ['2', '2 h'], ['3', '3 h'], ['4', '4 h'], ['6', '6 h'], ['8', '8 h']];
const PAINEL_MS = 15_000; // de quanto em quanto tempo a agenda e o resto voltam do servidor com o modal aberto

const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hora = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: FUSO });
const diaDe = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: FUSO }); // 2026-11-29
const hh = (h) => (h === 24 ? '00:00' : `${String(h).padStart(2, '0')}:00`);
function falta(ms) {
  const min = Math.max(0, Math.ceil(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
const dinheiro = (p) => (p ? new Intl.NumberFormat('pt-BR', { style: 'currency', currency: String(p.moeda || 'brl').toUpperCase() }).format(p.valor / 100) : '—');
const textoTempo = (v) => (v === 'novo' ? 'até alguém novo entrar' : /m$/.test(v) ? `${parseInt(v, 10)} minutos` : `${v} hora${v === '1' ? '' : 's'}`);

export class LanAdmin {
  // socket, sala, lan, agora, room: funções (o main.js cria isto antes de ter a conexão e o estado)
  constructor({ socket, sala, lan, agora, room, toast, abrirAluguel }) {
    Object.assign(this, { socketDe: socket, salaDe: sala, lanDe: lan, agoraDe: agora, roomDe: room, toast, abrirAluguel });
    this.el = document.getElementById('lanadm');
    this.aba = 'agora';
    this.painel = null; // a resposta do 'lan-painel'
    // o formulário do Liberar; quando: 'entrar' (começa quando a pessoa entrar) ou 'marcar' (num dia e hora)
    this.lib = { conta: '', maquina: 'ps5', jogo: '', tempo: '1', quando: 'entrar', dia: '', hora: -1, horas: new Set() };
    // o formulário do Pacote: começa no dia e hora, horasDia horas por dia, dias dias seguidos
    this.pac = { conta: '', maquina: 'ps5', jogo: '', dia: '', hora: -1, horasDia: 3, dias: 20 };
    this.pacFeito = null; // o último pacote gerado (o link para mandar)
    // o formulário do banco de horas: a conta e quantas horas pôr ou tirar
    this.hrs = { conta: '', n: 5 };
    // o histórico de reservas: a resposta do 'lan-historico' e os filtros (dias vai ao servidor, o resto filtra aqui)
    this.hi = null;
    this.hiF = { dias: 30, maquina: '', tipo: '', busca: '' };
    this.jogos = null; // os jogos do PC da casa (para o Liberar no PC)
    this.testeTimer = 0;
    this.ocupado = false;
    this.ligarSugestoes();

    this.$('#lanadm-fechar').addEventListener('click', () => this.fechar());
    this.el.addEventListener('click', (e) => { if (e.target === this.el) this.fechar(); });
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.aberto) return;
      e.stopImmediatePropagation();
      if (this.sug?.lista.length) return this.fecharSugestoes(); // a lista de contas aberta: o Esc fecha só ela
      // com o Transferir aberto, o Esc fecha só ele
      if (this.transf) return this.acao('transf-fechar', {});
      this.fechar();
    }, true);
    for (const b of this.el.querySelectorAll('[data-aba]')) b.addEventListener('click', () => this.irPara(b.dataset.aba));
    this.$('#lanadm-ligada').addEventListener('change', (e) => this.ligar(e.target.checked));
    // tudo o que tem data-acao dentro das abas, num ouvinte só
    this.$('.lanadm-corpo').addEventListener('click', (e) => {
      const b = e.target.closest('[data-acao]');
      if (b && !b.disabled) this.acao(b.dataset.acao, b.dataset);
    });
    this.$('.lanadm-corpo').addEventListener('input', (e) => {
      if (e.target.name === 'conta') {
        this.lib.conta = e.target.value;
        this.marcarContas();
        this.textoLiberar();
      } else if (e.target.name === 'pac-conta') {
        this.pac.conta = e.target.value;
        this.marcarContas();
        this.textoPacote();
      } else if (e.target.name === 'lib-outro') {
        // horas inteiras, como no "Outro" do banco de horas
        const v = e.target.value.replace(/\D/g, '').slice(0, 3);
        if (v !== e.target.value) e.target.value = v;
        const n = Number(v) || 0;
        e.target.parentElement.classList.toggle('on', n > 0);
        if (n) this.lib.tempo = String(n);
        else if (!TEMPOS.some(([t]) => t === this.lib.tempo)) this.lib.tempo = '1';
        for (const b of this.el.querySelectorAll('[data-acao="lib-tempo"]')) b.setAttribute('aria-pressed', String(!n && b.dataset.tempo === this.lib.tempo));
        this.textoLiberar();
      } else if (e.target.name === 'hrs-outro') {
        // só horas inteiras (pedido de 2026-12-04: "apenas valor cheio"): vírgula, ponto e o resto saem
        const v = e.target.value.replace(/\D/g, '').slice(0, 4);
        if (v !== e.target.value) e.target.value = v;
        const n = Math.min(1000, Number(v) || 0);
        e.target.parentElement.classList.toggle('on', n > 0);
        for (const b of this.el.querySelectorAll('[data-acao="hrs-n"]')) b.setAttribute('aria-pressed', String(!n && Number(b.dataset.n) === this.hrs.n));
        if (n) this.hrs.n = n;
        this.textoHoras();
      } else if (e.target.name === 'transf-para') {
        if (this.transf) this.transf.para = e.target.value;
        for (const b of this.el.querySelectorAll('[data-acao="transf-conta"]')) b.setAttribute('aria-pressed', String(b.dataset.conta === e.target.value.trim().toLowerCase()));
      } else if (e.target.name === 'hi-busca') {
        this.hiF.busca = e.target.value;
        this.renderHistoricoLista();
      } else if (e.target.name === 'hrs-conta') {
        this.hrs.conta = e.target.value;
        this.marcarContas();
        this.textoHoras();
      }
    });
    this.$('.lanadm-corpo').addEventListener('change', (e) => {
      const n = e.target.name;
      if (n === 'pac-jogo') this.pac.jogo = e.target.value;
      else if (n === 'pac-dia') {
        this.pac.dia = e.target.value;
        this.textoPacote();
      } else if (n === 'pac-hora' || n === 'pac-horas' || n === 'pac-dias') {
        this.pac[{ 'pac-hora': 'hora', 'pac-horas': 'horasDia', 'pac-dias': 'dias' }[n]] = Number(e.target.value);
        // PS5 (GTA 6): mudou as horas por dia, os dias seguidos vão para o que fecha as ~60 h da história
        if (n === 'pac-horas' && this.pac.maquina === 'ps5') {
          this.pac.dias = Math.min(31, Math.ceil(60 / this.pac.horasDia));
          const sel = this.$('[name="pac-dias"]');
          if (sel) sel.value = String(this.pac.dias);
        }
        this.textoPacote();
      } else if (n === 'jogo') this.lib.jogo = e.target.value;
      else if (n === 'marca-dia') {
        this.lib.dia = e.target.value;
        this.renderHorasMarcar();
        this.textoLiberar();
      } else if (n === 'abre' || n === 'fecha') this.salvar({ [n]: Number(e.target.value) });
    });
    this.$('.lanadm-corpo').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (e.target.name === 'conta') { e.preventDefault(); this.liberar(); }
      if (e.target.name === 'pac-conta') { e.preventDefault(); this.gerarPacote(); }
      if (e.target.name === 'hrs-conta') { e.preventDefault(); this.darHoras(1); }
      if (e.target.name === 'transf-para') { e.preventDefault(); this.$('[data-acao="transf-ok"]')?.click(); }
      if (e.target.name === 'hrs-outro') { e.preventDefault(); this.darHoras(1); }
      if (e.target.name === 'lib-outro') { e.preventDefault(); this.liberar(); }
      if (e.target.name === 'teste-conta') { e.preventDefault(); this.acao('novo-teste', { conta: e.target.value }); }
      if (e.target.name === 'webhook') { e.preventDefault(); this.acao('webhook-salvar', {}); }
      if (e.target.name === 'cx-valor' || e.target.name === 'cx-nota') { e.preventDefault(); this.$('[data-acao="cx-recebi"]')?.click(); }
      if (e.target.name === 'cx-preco') { e.preventDefault(); this.acao('cx-preco', {}); }
    });
    // clicou em Chamar/Abrir do WhatsApp: a linha fica verde (marcarChamado); o link abre normalmente
    this.$('.lanadm-corpo').addEventListener('click', (e) => {
      const a = e.target.closest('a[data-chamar]');
      if (a) setTimeout(() => this.marcarChamado(a.dataset.chamar), 0);
    });
    // a dica da linha do tempo: um cartão que segue o horário embaixo do mouse
    this.$('.lanadm-corpo').addEventListener('mouseover', (e) => this.mostrarDicaLt(e.target.closest('.lanadm-lt-trilho > i[data-lt-conta]')));
    this.$('.lanadm-corpo').addEventListener('mouseleave', () => this.mostrarDicaLt(null));
    this.$('.lanadm-corpo').addEventListener('scroll', () => this.mostrarDicaLt(null), { passive: true });
    // o que o dono escreveu no webhook e ainda não salvou não some quando o painel se redesenha
    this.$('.lanadm-corpo').addEventListener('input', (e) => {
      if (e.target.name === 'webhook') this.webhookRascunho = e.target.value;
    });
  }

  // ---------------------------------------------------------------- contas do banco
  // Os campos de conta (Liberar, Pacote, Horas, Transferir, Saves, teste grátis): enquanto o dono digita,
  // uma lista com as 10 contas do banco que começam com o que foi escrito (pedido do usuário, 2026-12-04:
  // "Ro ai puxa os 10 que começam com Ro"). Setas escolhem, Enter ou Tab põem no campo, Esc fecha; os
  // "Na sala agora" continuam.
  ligarSugestoes() {
    const corpo = this.$('.lanadm-corpo');
    this.sug = { input: null, lista: [], ativa: -1, seq: 0, timer: 0, caixa: null };
    const caixa = document.createElement('div');
    caixa.className = 'lanadm-sug';
    caixa.hidden = true;
    caixa.setAttribute('role', 'listbox');
    document.body.appendChild(caixa); // por cima do painel (position: fixed)
    this.sug.caixa = caixa;
    // o clique escolhe sem tirar o foco do campo
    caixa.addEventListener('mousedown', (e) => {
      const b = e.target.closest('[data-sug]');
      if (!b) return;
      e.preventDefault();
      this.escolherSugestao(Number(b.dataset.sug));
    });
    corpo.addEventListener('input', (e) => {
      if (!CAMPOS_CONTA.has(e.target.name)) return;
      if (this.sug.escolhendo) return;
      this.sug.input = e.target;
      clearTimeout(this.sug.timer);
      this.sug.timer = setTimeout(() => this.buscarSugestoes(e.target), 150);
    });
    corpo.addEventListener('focusin', (e) => {
      if (CAMPOS_CONTA.has(e.target.name) && e.target.value.trim()) { this.sug.input = e.target; this.buscarSugestoes(e.target); }
    });
    corpo.addEventListener('focusout', (e) => {
      if (e.target === this.sug.input) setTimeout(() => { if (document.activeElement !== this.sug.input) this.fecharSugestoes(); }, 120);
    });
    corpo.addEventListener('scroll', () => this.posicionarSugestoes(), { passive: true });
    addEventListener('resize', () => this.posicionarSugestoes());
    // antes do Enter de cada campo (que manda o formulário): com uma conta marcada na lista, o Enter só a escolhe
    corpo.addEventListener('keydown', (e) => {
      const s = this.sug;
      if (e.target !== s.input || !s.lista.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = s.lista.length;
        s.ativa = e.key === 'ArrowDown' ? (s.ativa + 1) % n : (s.ativa - 1 + n) % n;
        this.desenharSugestoes();
      } else if ((e.key === 'Enter' || e.key === 'Tab') && s.ativa >= 0) {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.escolherSugestao(s.ativa);
      }
    }, true);
  }

  async buscarSugestoes(input) {
    const prefixo = input.value.trim().toLowerCase();
    const seq = ++this.sug.seq;
    if (!prefixo) return this.fecharSugestoes();
    const r = await this.emitir('lan-contas-buscar', { prefixo });
    if (seq !== this.sug.seq || input !== this.sug.input || document.activeElement !== input) return;
    // a conta já escrita inteira (e só ela): nada a sugerir
    const lista = (r?.ok && Array.isArray(r.contas) ? r.contas : []).filter((c) => typeof c === 'string');
    this.sug.lista = lista.length === 1 && lista[0] === prefixo ? [] : lista;
    this.sug.ativa = -1;
    this.sug.prefixo = prefixo;
    this.desenharSugestoes();
  }

  desenharSugestoes() {
    const { caixa, lista, ativa, prefixo = '' } = this.sug;
    if (!lista.length || !this.sug.input?.isConnected) { caixa.hidden = true; caixa.innerHTML = ''; return; }
    caixa.innerHTML = lista.map((c, i) => `<button type="button" role="option" data-sug="${i}" aria-selected="${i === ativa}"${i === ativa ? ' class="on"' : ''}><b>${esc(c.slice(0, prefixo.length))}</b>${esc(c.slice(prefixo.length))}</button>`).join('');
    caixa.hidden = false;
    this.posicionarSugestoes();
    caixa.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }

  posicionarSugestoes() {
    const { caixa, input } = this.sug || {};
    if (!caixa || caixa.hidden) return;
    if (!input?.isConnected) return this.fecharSugestoes();
    const r = input.getBoundingClientRect();
    const baixo = innerHeight - r.bottom;
    Object.assign(caixa.style, { left: `${r.left}px`, width: `${r.width}px` });
    // sem espaço embaixo: abre para cima
    if (baixo < 240 && r.top > baixo) Object.assign(caixa.style, { top: '', bottom: `${innerHeight - r.top + 4}px` });
    else Object.assign(caixa.style, { top: `${r.bottom + 4}px`, bottom: '' });
  }

  escolherSugestao(i) {
    const { input, lista } = this.sug;
    const nome = lista[i];
    if (!input || !nome) return;
    input.value = nome;
    this.sug.escolhendo = true;
    try { input.dispatchEvent(new Event('input', { bubbles: true })); } finally { this.sug.escolhendo = false; }
    this.fecharSugestoes();
    input.focus();
  }

  fecharSugestoes() {
    if (!this.sug) return;
    clearTimeout(this.sug.timer);
    this.sug.seq++;
    this.sug.lista = [];
    this.sug.ativa = -1;
    this.sug.caixa.hidden = true;
    this.sug.caixa.innerHTML = '';
  }

  $(sel) { return this.el.querySelector(sel); }
  get aberto() { return !this.el.hidden; }
  cfg() { return { ligada: false, abre: 8, fecha: 24, testeMin: 2, ...(this.salaDe()?.lanhouse || {}) }; }

  abrir(aba) {
    if (document.pointerLockElement) document.exitPointerLock();
    if (aba) this.aba = aba;
    this.el.hidden = false;
    this.render();
    this.carregar();
    clearInterval(this.relogio);
    this.relogio = setInterval(() => this.passarTempo(), 1000);
    clearInterval(this.recarga);
    this.recarga = setInterval(() => this.carregar(), PAINEL_MS);
    // a aba Saves acompanha a troca andando (o passo muda a cada poucos segundos)
    clearInterval(this.recargaSaves);
    this.recargaSaves = setInterval(() => {
      if (this.aba === 'saves') this.carregarSaves();
      if (this.aba === 'caixa' && Date.now() - (this.caixaEm || 0) > 30_000) this.carregarCaixa();
      if (this.aba === 'historico' && Date.now() - (this.hiEm || 0) > 60_000) this.carregarHistorico();
    }, 3000);
    setTimeout(() => this.$(`[data-aba="${this.aba}"]`)?.focus(), 30);
  }

  fechar() {
    this.el.hidden = true;
    this.fecharSugestoes();
    this.mostrarDicaLt(null);
    clearInterval(this.relogio);
    clearInterval(this.recarga);
    clearInterval(this.recargaSaves);
  }

  irPara(aba) {
    this.aba = aba;
    for (const b of this.el.querySelectorAll('[data-aba]')) b.setAttribute('aria-selected', String(b.dataset.aba === aba));
    for (const s of this.el.querySelectorAll('[data-aba-corpo]')) s.hidden = s.dataset.abaCorpo !== aba;
    this.renderAba(aba);
    if (aba === 'liberar' && this.lib.maquina === 'pc') this.carregarJogos();
    if (aba === 'pacote' && this.pac.maquina === 'pc') this.carregarJogos();
    if (aba === 'saves') this.carregarSaves();
    if (aba === 'caixa') this.carregarCaixa();
    if (aba === 'historico') this.carregarHistorico();
  }

  // o servidor mandou o 'lan' ou a sala mudou (main.js): o que depende disso desenha de novo
  atualizar() {
    const e = this.lanDe();
    const comFila = !!e && ORDEM.some((m) => e.fila?.[m]?.lista?.length);
    const dot = document.getElementById('lan-dot');
    if (dot) dot.hidden = !comFila;
    if (!this.aberto) return;
    this.renderTopo();
    this.renderAba('agora');
    if (this.aba === 'ajustes' && !this.el.contains(document.activeElement)) this.renderAba('ajustes');
  }

  emitir(ev, dados = {}) {
    return new Promise((res) => {
      const s = this.socketDe();
      if (!s?.connected) return res({ ok: false, erro: 'Sem conexão com o servidor agora.' });
      const t = setTimeout(() => res({ ok: false, erro: 'O servidor não respondeu. Tente de novo.' }), 12_000);
      s.emit(ev, dados, (r) => { clearTimeout(t); res(r || { ok: false }); });
    });
  }

  async carregar() {
    if (!this.aberto) return;
    const r = await this.emitir('lan-painel');
    if (!r?.ok || !this.aberto) return;
    this.painel = r;
    this.renderAba('agora');
    if (!this.$('[data-aba-corpo="agenda"]')?.contains(document.activeElement)) this.renderAba('agenda');
    this.renderAba('jogadores');
    this.renderContas();
    this.renderEsperando();
    this.renderHorasMarcar();
    this.textoLiberar();
    this.renderPacotes();
    this.textoPacote();
    this.renderBanco();
    if (this.aba === 'ajustes' && !this.el.contains(document.activeElement)) this.renderAba('ajustes');
    else this.renderTestes();
  }

  async carregarJogos() {
    if (this.jogos) return;
    try {
      const r = await fetch('/lan/jogos', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sala: this.roomDe() }) }).then((x) => x.json());
      this.jogos = r.jogos || [];
    } catch {
      this.jogos = [];
    }
    if (this.aba === 'liberar' || this.aba === 'pacote') this.renderJogo();
  }

  // ---------------------------------------------------------------- desenho
  render() {
    this.renderTopo();
    this.irPara(this.aba);
    for (const a of ['agora', 'liberar', 'pacote', 'horas', 'agenda', 'historico', 'jogadores', 'caixa', 'saves', 'ajustes']) if (a !== this.aba) this.renderAba(a);
  }

  renderTopo() {
    const c = this.cfg();
    this.$('#lanadm-ligada').checked = c.ligada;
    this.$('#lanadm-liga-txt').textContent = c.ligada ? 'Ligada' : 'Desligada';
    this.el.querySelector('.lanadm-card').classList.toggle('desligada', !c.ligada);
    this.$('#lanadm-sub').textContent = c.ligada
      ? `Aluguel das ${hh(c.abre)} às ${hh(c.fecha)} · ${c.testeMin ? `teste grátis de ${c.testeMin} min` : 'sem teste grátis'}`
      : 'Desligada: as telas ficam livres para todo mundo';
  }

  renderAba(aba) {
    const s = this.$(`[data-aba-corpo="${aba}"]`);
    if (!s) return;
    if (aba === 'agora') s.innerHTML = this.htmlAgora();
    else if (aba === 'liberar') {
      s.innerHTML = this.htmlLiberar();
      this.renderContas();
      this.renderJogo();
      this.renderEsperando();
      this.renderHorasMarcar();
      this.textoLiberar();
    } else if (aba === 'pacote') {
      s.innerHTML = this.htmlPacote();
      this.renderContas();
      this.renderJogo();
      this.renderPacotes();
      this.textoPacote();
      this.renderPacLink();
    } else if (aba === 'horas') {
      s.innerHTML = this.htmlHoras();
      this.renderContas();
      this.renderBanco();
    } else if (aba === 'agenda') s.innerHTML = this.htmlAgenda();
    else if (aba === 'historico') s.innerHTML = this.htmlHistorico();
    else if (aba === 'jogadores') s.innerHTML = this.htmlJogadores();
    else if (aba === 'caixa') s.innerHTML = this.htmlCaixa();
    else if (aba === 'saves') s.innerHTML = this.htmlSaves();
    else if (aba === 'ajustes') {
      s.innerHTML = this.htmlAjustes();
      this.renderTestes();
    }
    if (aba !== 'agora' && aba !== 'ajustes') this.colunas(s);
    hydrateIcons(s);
    if (aba === 'agora') this.passarTempo();
  }

  // Com o modal grande (pedido de 2026-12-03: 90% da tela), as abas de formulário ficam em duas colunas: o que se
  // preenche à esquerda e as listas (.lanadm-sub.largo) à direita; o .lanadm-cheio fica em cima, de ponta a ponta.
  // Em tela estreita o CSS empilha as duas de novo. Os render* acham as caixas pelo id, então mover não atrapalha.
  colunas(s) {
    const filhos = [...s.children];
    const dir = filhos.filter((c) => c.matches('.lanadm-sub.largo'));
    if (!dir.length || dir.length === filhos.length) return;
    const cheio = filhos.filter((c) => c.matches('.lanadm-cheio'));
    const esq = filhos.filter((c) => !dir.includes(c) && !cheio.includes(c));
    const grade = document.createElement('div');
    grade.className = 'lanadm-duas';
    const a = document.createElement('div'), b = document.createElement('div');
    a.className = 'lanadm-col';
    b.className = 'lanadm-col lanadm-col-dir';
    a.append(...esq);
    b.append(...dir);
    grade.append(a, b);
    s.append(grade);
  }

  // a lan house desligada: as abas de uso mostram como ligar
  htmlDesligada(o_que) {
    return `<div class="lanadm-vazio grande">
      <span class="lanadm-vazio-ic">${icon('gamepad', 30)}</span>
      <b>A lan house está desligada</b>
      <small>Ligada, só quem alugou ou ganhou tempo joga nas telas com controle; quem chega tem o teste grátis. ${esc(o_que)}</small>
      <button type="button" class="primary" data-acao="ligar">Ligar a lan house</button>
    </div>`;
  }

  htmlAgora() {
    if (!this.cfg().ligada || !this.lanDe()) return this.htmlDesligada('Daqui você vê quem joga em cada máquina e quanto falta.');
    const e = this.lanDe();
    const agora = this.agoraDe();
    const ocupadas = ORDEM.filter((m) => e[m]?.conta || e[m]?.teste).length;
    const naFila = ORDEM.reduce((n, m) => n + (e.fila?.[m]?.lista?.length || 0), 0);
    const p = this.painel;
    const prox = (p?.agenda || []).filter((a) => a.inicio > agora).length;
    const n = (v) => (p ? v : '…');
    const testesHoje = (p?.testes || []).filter((t) => diaDe(t.fim) === diaDe(agora)).length;
    const testando = (p?.testes || []).filter((t) => t.correndo).length;
    // pagamentos de hoje contados no servidor (aluguéis + compras do banco de horas); sem eles, o funil
    const ph = p?.pagosHoje;
    const pagaram = ph ? ph.total : p?.funil?.hoje?.pagou;
    const detalhePagos = ph?.horas ? `<small> · ${ph.horas} de horas</small>` : '';
    return `<div class="lanadm-agora">
      <div class="lanadm-principal">
        <div class="lanadm-stats">
          <div class="verde"><b>${ocupadas}<small>/2</small></b><span>máquinas em uso</span></div>
          <div class="${naFila ? 'amarelo' : ''}"><b>${naFila}</b><span>na fila</span></div>
          <div class="${p?.pagando?.length ? 'amarelo' : ''}"><b>${n(p?.pagando?.length || 0)}</b><span>pagando agora</span></div>
          <div><b>${n(prox)}</b><span>horários em 48 h</span></div>
          <div class="roxo"><b>${n(testesHoje)}${testando ? `<small> · ${testando} agora</small>` : ''}</b><span>testes grátis hoje</span></div>
          <div class="${pagaram ? 'verde' : ''}"><b>${ph || p?.funil ? pagaram || 0 : '—'}${detalhePagos}</b><span>pagamentos hoje</span></div>
        </div>
        <div class="lanadm-maqs">${ORDEM.map((m) => this.htmlMaquina(m, e, agora)).join('')}</div>
        ${p ? this.htmlLinhaTempo(24) : ''}
      </div>
      <aside class="lanadm-lado">${this.htmlFunil()}${this.htmlTestesAgora()}</aside>
    </div>`;
  }

  // A linha do tempo das próximas `horas` horas: uma faixa por máquina com os horários da agenda (pago, liberado,
  // pacote, banco de horas), as horas marcadas embaixo e um risco no "agora".
  htmlLinhaTempo(horasMax) {
    const agora = this.agoraDe();
    const H = 3600_000;
    const ini = Math.floor(agora / H) * H; // a hora cheia de agora (Brasília é hora inteira de UTC)
    // Zoom (pedido de 2026-12-05): se os horários marcados acabam todos nas próximas horas, a régua encolhe até
    // o último deles (+1 h, no mínimo 6 h) para os blocos aparecerem largos e com nome; com horário mais para
    // frente (passa de 1/4 da janela) ou sem nenhum, mostra a janela inteira.
    const naJanela = (this.painel?.agenda || []).filter((a) => a.fim > ini && a.inicio < ini + horasMax * H);
    const ultimo = naJanela.reduce((mx, a) => Math.max(mx, a.fim), 0);
    const ateUltimo = Math.ceil((ultimo - ini) / H) + 1;
    const zoom = naJanela.length > 0 && ateUltimo <= horasMax / 4;
    const horas = zoom ? Math.max(6, ateUltimo) : horasMax;
    const fim = ini + horas * H;
    const pct = (ms) => ((Math.min(fim, Math.max(ini, ms)) - ini) / (fim - ini)) * 100;
    const passo = horas > 24 ? 4 : horas > 12 ? 2 : 1;
    const marcas = Array.from({ length: horas / passo + 1 }, (_, i) => ini + i * passo * H)
      .map((ms, i, l) => `<span style="left:${pct(ms)}%"${i === l.length - 1 ? ' class="fim"' : ''}>${hora(ms).slice(0, 2)}h</span>`).join('');
    const cor = (a) => (a.pacote ? 'roxo' : a.banco ? 'amarelo' : a.liberado ? 'azul' : 'verde');
    const tipo = (a) => (a.marcada ? 'marcado' : a.liberado ? 'liberado' : a.pacote ? 'pacote' : a.banco ? 'banco de horas' : 'pago');
    const faixas = ORDEM.map((m) => {
      const blocos = (this.painel?.agenda || []).filter((a) => a.maquina === m && a.fim > ini && a.inicio < fim).map((a) => {
        const l = pct(a.inicio), w = pct(a.fim) - l;
        // a dica ao passar o mouse (mostrarDicaLt) lê estes data-*
        return `<i class="${cor(a)}" style="left:${l}%;width:${w}%" data-lt-conta="${esc(a.conta)}" data-lt-m="${m}" data-lt-ini="${a.inicio}" data-lt-fim="${a.fim}" data-lt-tipo="${tipo(a)}" data-lt-cor="${cor(a)}" data-lt-jogo="${esc(a.jogoNome || '')}">${w > 3.5 ? `<span>${esc(a.conta)}</span>` : ''}</i>`;
      }).join('');
      return `<div class="lanadm-lt-faixa"><span class="lanadm-tag ${m}">${MAQ[m]}</span><div class="lanadm-lt-trilho">${blocos}<b class="lanadm-lt-agora" style="left:${pct(agora)}%"></b></div></div>`;
    }).join('');
    return `<div class="lanadm-bloco lanadm-cheio">
      <h3>${icon('calendario', 16)} Próximas ${horas} h${zoom ? ` <small class="lanadm-lt-zoom">· aproximado, nada marcado até ${horasMax} h</small>` : ''}</h3>
      <div class="lanadm-lt">${faixas}<div class="lanadm-lt-faixa"><span></span><div class="lanadm-lt-marcas">${marcas}</div></div></div>
      <div class="lanadm-lt-legenda"><span class="verde">Pago</span><span class="azul">Liberado</span><span class="roxo">Pacote</span><span class="amarelo">Banco de horas</span></div>
    </div>`;
  }

  // O cartão que aparece ao passar o mouse num horário da linha do tempo (pedido de 2026-12-03): quem, máquina,
  // das x às y, quantas horas, o tipo e quanto falta para começar ou acabar. Fica no corpo da página (position:
  // fixed) porque o trilho corta o que passa da borda.
  mostrarDicaLt(bloco) {
    if (!this.dicaLt) {
      this.dicaLt = document.createElement('div');
      this.dicaLt.className = 'lanadm-lt-dica';
      this.dicaLt.hidden = true;
      document.body.append(this.dicaLt);
    }
    const d = this.dicaLt;
    for (const x of this.el.querySelectorAll('.lanadm-lt-trilho > i.foco')) if (x !== bloco) x.classList.remove('foco');
    if (!bloco || !this.aberto || !bloco.getClientRects().length) { d.hidden = true; return; }
    bloco.classList.add('foco');
    const s = bloco.dataset;
    const ini = Number(s.ltIni), fim = Number(s.ltFim), agora = this.agoraDe();
    const dia = (ms) => (diaDe(ms) === diaDe(agora) ? 'hoje' : diaDe(ms) === diaDe(agora + 86400_000) ? 'amanhã' : new Date(ms).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: FUSO }));
    const quando = ini <= agora && fim > agora ? `<b class="agora">Jogando agora</b> · acaba em ${falta(fim - agora)}`
      : ini > agora ? `Começa em ${falta(ini - agora)}` : 'Já acabou';
    d.className = `lanadm-lt-dica ${s.ltCor}`;
    d.innerHTML = `<header><span class="lanadm-tag ${s.ltM}">${MAQ[s.ltM]}</span><span class="lanadm-pill ${s.ltCor}">${esc(s.ltTipo)}</span></header>
      <b class="quem">${esc(s.ltConta)}</b>
      <span class="hora">${hora(ini)} – ${hora(fim)} <small>${dia(ini)} · ${falta(fim - ini)}</small></span>
      ${s.ltJogo ? `<span>${icon('pc', 13)} ${esc(s.ltJogo)}</span>` : ''}
      <small>${quando}</small>`;
    d.hidden = false;
    // em cima do bloco, centrado no pedaço dele que aparece; sem espaço em cima, vai para baixo
    const r = bloco.getBoundingClientRect();
    const t = bloco.parentElement.getBoundingClientRect();
    const meio = (Math.max(r.left, t.left) + Math.min(r.right, t.right)) / 2;
    const w = d.offsetWidth, h = d.offsetHeight;
    const x = Math.min(window.innerWidth - w - 8, Math.max(8, meio - w / 2));
    const cima = r.top - h - 10;
    d.style.left = `${x}px`;
    d.style.top = `${cima >= 8 ? cima : r.bottom + 10}px`;
  }

  // Quem o dono já chamou no WhatsApp (pedido de 2026-12-04: "marque quem eu cliquei em chamar, pinte de verde"):
  // { numero: quando } guardado neste navegador. Só vale se o clique foi depois do pedido (deixou o número de novo
  // ou abriu outro pagamento depois: volta a aparecer sem a marca).
  chamados() {
    if (!this._chamados) {
      try { this._chamados = JSON.parse(localStorage.getItem('lanadm-chamados') || '{}') || {}; } catch { this._chamados = {}; }
    }
    return this._chamados;
  }
  chamouEm(numero, desde = 0) {
    const t = this.chamados()[numero] || 0;
    return t > desde ? t : 0;
  }
  textoChamou(numero, desde) {
    const t = this.chamouEm(numero, desde);
    if (!t) return '';
    const dia = diaDe(t) === diaDe(this.agoraDe()) ? '' : ` de ${new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO })}`;
    return ` <span class="lanadm-chamou">✓ chamado às ${hora(t)}${dia}</span>`;
  }
  botaoChamar(numero, href, desde, nome = 'Chamar') {
    const ja = this.chamouEm(numero, desde);
    return `<a class="ghost-btn small" data-chamar="${esc(numero)}" href="${href}" target="_blank" rel="noopener">${ja ? `${nome} de novo` : nome}</a>`;
  }
  marcarChamado(numero) {
    const m = this.chamados();
    m[numero] = Date.now();
    // só os dos últimos 30 dias
    for (const [n, t] of Object.entries(m)) if (Date.now() - t > 30 * 86400_000) delete m[n];
    try { localStorage.setItem('lanadm-chamados', JSON.stringify(m)); } catch { /* sem espaço: fica só nesta visita */ }
    this.renderAba('agora');
    if (this.aba === 'ajustes') this.renderTestes();
  }

  // os testes grátis recentes na lateral da aba Agora (quem testou e não pagou é quem chamar)
  htmlTestesAgora() {
    const lista = this.painel?.testes || [];
    if (!lista.length) return '';
    const agora = this.agoraDe();
    return `<div class="lanadm-bloco">
      <h3>${icon('gamepad', 16)} Testes grátis recentes</h3>
      <ul class="lanadm-lista rola lanadm-testes-agora">${lista.map((t) => `<li>
        <span class="lanadm-nome"><b>${esc(t.conta)}</b>${t.instagram ? ` · IG: ${esc(t.instagram)}` : ''}<small>${t.correndo ? `testando agora · acaba ${hora(t.fim)}` : `${diaDe(t.fim) === diaDe(agora) ? 'hoje' : new Date(t.fim).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO })} às ${hora(t.fim)}`}</small></span>
        ${t.correndo ? '<span class="lanadm-pill roxo">Agora</span>' : `<button type="button" class="ghost-btn small" data-acao="novo-teste" data-conta="${esc(t.conta)}">Dar outro</button>`}
      </li>`).join('')}</ul>
    </div>`;
  }

  // O funil do /jogar e quem abriu o pagamento sem pagar (pedido de 2026-12-03: leads do anúncio chegando e poucos
  // pagando). Aparelhos distintos por etapa (lanhouse.js resumoFunil); o % é da etapa anterior.
  htmlFunil() {
    const f = this.painel?.funil;
    const rec = this.painel?.recuperar || [];
    if (!f && !rec.length && !(this.painel?.whatsapp || []).length) return '';
    const NOMES = { abriu: 'Abriu o /jogar', entrou: 'Entrou com o nome', imagem: 'A imagem chegou', teste: 'Começou o teste', 'fim-teste': 'Terminou o teste', aluguel: 'Abriu o aluguel', pagamento: 'Abriu o pagamento', pagou: 'Pagou' };
    // cada linha com uma barra no fundo do tamanho da etapa (em relação à primeira)
    const linhas = (dados) => f.etapas.map((e, i) => {
      const n = dados[e] || 0;
      const antes = i ? dados[f.etapas[i - 1]] || 0 : 0;
      const topo = dados[f.etapas[0]] || 0;
      const pct = i && antes ? ` <small>${Math.round((n / antes) * 100)}%</small>` : '';
      return `<li style="--p:${topo ? Math.round((n / topo) * 100) : 0}%"><span class="lanadm-nome">${NOMES[e] || esc(e)}</span><b>${n}${pct}</b></li>`;
    }).join('');
    const msg = (r) => encodeURIComponent(`Oi ${r.conta}! Aqui é da lan house do ${MAQ[r.maquina] || 'PS5'}. Vi que você começou a alugar e não terminou o pagamento. Deu algum problema? Posso te ajudar por aqui.`);
    // quem deixou o WhatsApp nas últimas 24 h (na entrada do /jogar ou no cartão da vez): chamar quando liberar
    const avisar = (this.painel?.whatsapp || []).filter((w) => w.criado > this.agoraDe() - 86400_000);
    const msgLivre = (w) => encodeURIComponent(`Oi ${w.conta}! O PS5 liberou: entre em ${location.origin}/jogar e jogue agora.`);
    return `${avisar.length ? `<div class="lanadm-bloco">
        <h3>${icon('users', 16)} Pediram aviso no WhatsApp (24 h) <span class="lanadm-conta-n">${avisar.length}</span></h3>
        <small class="lanadm-dica">Quem deixou o número na entrada do /jogar ou esperando a vez. Chame quando a máquina liberar.</small>
        <ul class="lanadm-lista rola">${avisar.map((w) => `<li${this.chamouEm(w.numero, w.criado) ? ' class="chamado"' : ''}><span class="lanadm-nome"><b>${esc(w.conta)}</b> · ${esc(w.numero)} · ${hora(w.criado)}${this.textoChamou(w.numero, w.criado)}</span>${this.botaoChamar(w.numero, `https://wa.me/55${esc(w.numero)}?text=${msgLivre(w)}`, w.criado)}</li>`).join('')}</ul>
      </div>` : ''}
      ${f ? `<div class="lanadm-bloco">
        <h3>${icon('users', 16)} Funil do /jogar</h3>
        <small class="lanadm-dica">Aparelhos que chegaram a cada passo (cada um conta uma vez por dia). O % é de quem passou do passo de cima.</small>
        <div class="lanadm-funil"><div><b>Hoje</b><ul class="lanadm-lista">${linhas(f.hoje)}</ul></div><div><b>7 dias</b><ul class="lanadm-lista">${linhas(f.semana)}</ul></div></div>
      </div>` : ''}
      <div class="lanadm-bloco">
        <h3>${icon('moeda', 16)} Abriram o pagamento e não pagaram</h3>
        <small class="lanadm-dica">Dos últimos 3 dias, quem nunca pagou. Com o WhatsApp que a pessoa deixou, é só chamar.</small>
        ${rec.length ? `<ul class="lanadm-lista">${rec.map((r) => `<li${r.numero && this.chamouEm(r.numero, r.quando) ? ' class="chamado"' : ''}>
          <span class="lanadm-nome"><b>${esc(r.conta)}</b> · ${MAQ[r.maquina] || ''} · ${new Date(r.quando).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: FUSO })}${r.numero ? ` · ${esc(r.numero)}${this.textoChamou(r.numero, r.quando)}` : ' · <em>sem WhatsApp</em>'}</span>
          ${r.numero ? this.botaoChamar(r.numero, `https://wa.me/55${esc(r.numero)}?text=${msg(r)}`, r.quando) : ''}
        </li>`).join('')}</ul>` : '<small class="lanadm-nada">Ninguém por enquanto.</small>'}
      </div>`;
  }

  htmlMaquina(m, e, agora) {
    const v = e[m] || {};
    const fila = e.fila?.[m] || { lista: [] };
    const agenda = this.painel?.agenda || [];
    const daVez = v.conta ? agenda.find((a) => a.maquina === m && a.conta === v.conta && a.inicio <= agora + 60_000 && a.fim > agora) : null;
    let estado, cls, quem = '', tempo = '', barra = '', acoes = '';
    if (v.conta && v.aberta) {
      estado = 'Liberado até alguém novo'; cls = 'azul'; quem = v.conta;
      tempo = `Jogando desde ${hora(v.inicio)} · acaba quando chegar alguém novo para testar`;
    } else if (v.conta && v.preparando) {
      estado = 'Preparando'; cls = 'amarelo'; quem = v.conta;
      tempo = `O horário começa às ${hora(v.inicio)} · o jogo já está abrindo`;
    } else if (v.conta) {
      estado = daVez?.liberado ? 'Liberado' : 'Alugado'; cls = 'verde'; quem = v.conta;
      tempo = `Faltam <b data-fim="${v.fim}">${falta(v.fim - agora)}</b> · até ${hora(v.fim)}`;
      barra = `<div class="lanadm-barra"><i data-ini="${v.inicio}" data-fim="${v.fim}"></i></div>`;
    } else if (v.teste) {
      estado = 'Teste grátis'; cls = 'roxo'; quem = v.teste.conta;
      tempo = `Faltam <b data-fim="${v.teste.fim}">${falta(v.teste.fim - agora)}</b> de teste`;
    } else {
      estado = 'Livre'; cls = 'cinza';
      tempo = e.testeMin ? `Quem chega tem ${e.testeMin} min de teste grátis` : 'Teste grátis desligado: só alugando';
    }
    if (v.conta) {
      const extra = !v.aberta && !v.preparando
        ? `<button type="button" class="secondary small" data-acao="mais" data-m="${m}" data-conta="${esc(v.conta)}" data-tempo="15m">${icon('mais', 14)} 15 min</button>
           <button type="button" class="secondary small" data-acao="mais" data-m="${m}" data-conta="${esc(v.conta)}" data-tempo="1">${icon('mais', 14)} 1 h</button>`
        : '';
      // o encerrar pede um segundo clique (confirm() do navegador trava a sala)
      const certeza = this.confirmar?.m === m && this.confirmar.ate > Date.now();
      acoes = `<div class="lanadm-acoes">${extra}<button type="button" class="secondary small perigo${certeza ? ' certeza' : ''}" data-acao="encerrar" data-m="${m}" data-conta="${esc(v.conta)}">${icon('stop', 14)} ${certeza ? 'Clique de novo para encerrar' : 'Encerrar'}</button></div>`;
    } else {
      acoes = `<div class="lanadm-acoes"><button type="button" class="secondary small" data-acao="liberar-aqui" data-m="${m}">${icon('mais', 14)} Liberar tempo</button></div>`;
    }
    const naSala = v.conta ? (v.ids?.length ? '<span class="lanadm-on">na sala</span>' : '<span class="lanadm-off">fora da sala</span>') : '';
    const chamada = fila.chamada;
    const filaHtml = fila.lista.length
      ? `<ol class="lanadm-fila">${fila.lista.map((f, i) => `<li>
          <span class="lanadm-pos">${i + 1}º</span>
          <span class="lanadm-nome">${esc(f.conta)}${chamada?.conta === f.conta ? ' <em>chamado</em>' : ''}${f.ids?.length ? '' : ' <small>(fora)</small>'}</span>
          <button type="button" class="icon-btn mini" data-acao="tirar-fila" data-m="${m}" data-conta="${esc(f.conta)}" data-tip="Tirar da fila" aria-label="Tirar ${esc(f.conta)} da fila">${icon('x', 14)}</button>
        </li>`).join('')}</ol>`
      : '<small class="lanadm-nada">Ninguém na fila</small>';
    const pagando = (this.painel?.pagando || []).filter((p) => p.maquina === m);
    const proxima = agenda.find((a) => a.maquina === m && a.inicio > agora && a.conta !== v.conta);
    return `<article class="lanadm-maq ${cls}">
      <header>
        <span class="lanadm-maq-nome">${icon(m === 'ps5' ? 'console' : 'pc', 18)} ${MAQ[m]}</span>
        <span class="lanadm-pill ${cls}">${estado}</span>
      </header>
      ${quem ? `<div class="lanadm-quem">${icon('user', 16)} <b>${esc(quem)}</b> ${naSala}</div>` : ''}
      <p class="lanadm-tempo">${tempo}</p>
      ${barra}
      ${acoes}
      <div class="lanadm-sub">
        <span>${icon('users', 14)} Fila</span>
        ${filaHtml}
      </div>
      ${pagando.length ? `<div class="lanadm-aviso">${icon('moeda', 14)} Pagando agora: ${pagando.map((p) => `<b>${esc(p.conta)}</b> (${hora(p.inicio)})`).join(', ')}</div>` : ''}
      ${proxima ? `<div class="lanadm-prox">${icon('relogio', 14)} Próximo: <b>${esc(proxima.conta)}</b> às ${hora(proxima.inicio)}${diaDe(proxima.inicio) !== diaDe(agora) ? ' (amanhã)' : ''}</div>` : ''}
    </article>`;
  }

  htmlLiberar() {
    if (!this.cfg().ligada) return this.htmlDesligada('Daqui você dá tempo de graça para uma conta.');
    const l = this.lib;
    const marcar = l.quando === 'marcar';
    const agora = this.agoraDe();
    // marcar: os próximos 15 dias e as 24 horas (começa na hora seguinte de hoje)
    if (marcar && !l.dia) {
      const prox = agora + 3600_000;
      l.dia = diaDe(prox);
      l.horas = new Set([Number(new Date(prox).toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: FUSO }))]);
    }
    const dias = Array.from({ length: 15 }, (_, i) => agora + i * 86400_000).map((ms, i) => {
      const d = diaDe(ms);
      const nome = i === 0 ? 'Hoje' : i === 1 ? 'Amanhã' : new Date(ms).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: FUSO });
      return `<option value="${d}"${d === l.dia ? ' selected' : ''}>${esc(nome)}</option>`;
    }).join('');
    // no "Dia e hora" o tempo sai das horas escolhidas (renderHorasMarcar): o Tempo some
    const tempos = TEMPOS;
    return `<div class="lanadm-form">
      <div class="lanadm-campo">
        <span class="lanadm-rot">Quando</span>
        <div class="lanadm-seg">
          <button type="button" data-acao="lib-quando" data-quando="entrar" aria-pressed="${!marcar}">${icon('play', 16)} Quando entrar</button>
          <button type="button" data-acao="lib-quando" data-quando="marcar" aria-pressed="${marcar}">${icon('calendario', 16)} Dia e hora</button>
        </div>
      </div>
      ${marcar ? `<div class="lanadm-campo">
        <label for="lanadm-marca-dia">Dia</label>
        <select id="lanadm-marca-dia" name="marca-dia">${dias}</select>
      </div>
      <div class="lanadm-campo">
        <span class="lanadm-rot">Horas · toque em quantas quiser</span>
        <div class="lanadm-chips horas" id="lanadm-marca-horas"></div>
      </div>` : ''}
      <div class="lanadm-campo">
        <label for="lanadm-conta">Para quem</label>
        <input id="lanadm-conta" name="conta" maxlength="20" autocomplete="off" spellcheck="false" placeholder="nome da conta" value="${esc(l.conta)}">
        <div class="lanadm-contas" id="lanadm-contas"></div>
      </div>
      <div class="lanadm-campo">
        <span class="lanadm-rot">Máquina</span>
        <div class="lanadm-seg">${ORDEM.map((m) => `<button type="button" data-acao="lib-maquina" data-m="${m}" aria-pressed="${l.maquina === m}">${icon(m === 'ps5' ? 'console' : 'pc', 16)} ${MAQ[m]}</button>`).join('')}</div>
      </div>
      <div class="lanadm-campo" id="lanadm-jogo"></div>
      <div class="lanadm-campo"${marcar ? ' hidden' : ''}>
        <span class="lanadm-rot">Tempo</span>
        <div class="lanadm-chips">${tempos.map(([v, t]) => `<button type="button" data-acao="lib-tempo" data-tempo="${v}" aria-pressed="${l.tempo === v}"${v === 'novo' ? ' class="largo"' : ''}>${t}</button>`).join('')}
          <label class="lanadm-hrs-outro${tempos.some(([v]) => v === l.tempo) ? '' : ' on'}"><input name="lib-outro" type="number" inputmode="numeric" min="1" max="999" step="1" placeholder="Outro" value="${tempos.some(([v]) => v === l.tempo) ? '' : esc(l.tempo)}" aria-label="Outra quantidade de horas">h</label></div>
      </div>
      <p class="lanadm-explica" id="lanadm-explica"></p>
      <button type="button" class="primary block" data-acao="liberar" id="lanadm-liberar">${icon('play', 16)} Liberar sem pagar</button>
    </div>
    <div class="lanadm-sub largo">
      <span>${icon('relogio', 14)} Esperando a pessoa entrar</span>
      <div id="lanadm-esperando"><small class="lanadm-nada">Carregando…</small></div>
    </div>`;
  }

  // As 24 horas do dia escolhido no "Dia e hora" (pedido do usuário, 2026-12-02: marcar sexta 13, 14, 15, 16 e 17 de
  // uma vez). Apagadas: as que já passaram e as que a agenda (as próximas 48 h) mostra com alguém nessa máquina.
  horasMarcar() {
    const l = this.lib;
    const agora = this.agoraDe();
    const horaDe = (ms) => Number(new Date(ms).toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: FUSO }));
    const hoje = l.dia === diaDe(agora);
    const horaAgora = horaDe(agora);
    const tomadas = new Map();
    for (const a of this.painel?.agenda || []) {
      if (a.maquina !== l.maquina) continue;
      for (let t = a.inicio; t < a.fim; t += 3600_000) if (diaDe(t) === l.dia) tomadas.set(horaDe(t), a.conta);
    }
    return Array.from({ length: 24 }, (_, h) => ({ h, passou: hoje && h < horaAgora, de: tomadas.get(h) }));
  }
  renderHorasMarcar() {
    const box = this.$('#lanadm-marca-horas');
    if (!box) return;
    const l = this.lib;
    const lista = this.horasMarcar();
    for (const x of lista) if (x.passou || x.de) l.horas.delete(x.h);
    box.innerHTML = lista.map((x) => {
      const dica = x.de ? ` title="Já é de ${esc(x.de)}"` : x.passou ? ' title="Já passou"' : '';
      return `<button type="button" data-acao="lib-hora" data-h="${x.h}" aria-pressed="${l.horas.has(x.h)}"${x.passou || x.de ? ' disabled' : ''}${dica}>${hh(x.h)}</button>`;
    }).join('');
  }
  // as horas escolhidas em blocos seguidos: [[13, 3], [17, 1]] = das 13 às 16 e das 17 às 18
  blocosMarcar() {
    const blocos = [];
    for (const h of [...this.lib.horas].sort((a, b) => a - b)) {
      const ult = blocos.at(-1);
      if (ult && ult[0] + ult[1] === h) ult[1]++;
      else blocos.push([h, 1]);
    }
    return blocos;
  }

  // as contas na sala agora, num clique (a escolhida fica marcada)
  // (no Liberar e no Pacote: cada um com a sua caixa e o seu formulário)
  renderContas() {
    const contas = this.painel?.naSala || [];
    for (const [id, acao] of [['#lanadm-contas', 'lib-conta'], ['#lanadm-pac-contas', 'pac-conta'], ['#lanadm-hrs-contas', 'hrs-conta']]) {
      const box = this.$(id);
      if (!box) continue;
      box.innerHTML = contas.length
        ? `<small>Na sala agora:</small>${contas.map((c) => `<button type="button" class="lanadm-conta" data-acao="${acao}" data-conta="${esc(c)}">${esc(c)}</button>`).join('')}`
        : '<small>Ninguém com conta na sala agora. A pessoa precisa ter entrado uma vez (no /jogar basta o nome).</small>';
    }
    this.marcarContas();
  }
  marcarContas() {
    for (const [id, form] of [['#lanadm-contas', this.lib], ['#lanadm-pac-contas', this.pac], ['#lanadm-hrs-contas', this.hrs]]) {
      const atual = form.conta.trim().toLowerCase();
      for (const b of this.el.querySelectorAll(`${id} .lanadm-conta`)) b.setAttribute('aria-pressed', String(b.dataset.conta === atual));
    }
  }

  renderJogo() {
    for (const [id, form, nome] of [['#lanadm-jogo', this.lib, 'jogo'], ['#lanadm-pac-jogo', this.pac, 'pac-jogo']]) {
      const box = this.$(id);
      if (!box) continue;
      box.hidden = form.maquina !== 'pc';
      if (box.hidden) continue;
      const jogos = this.jogos;
      box.innerHTML = `<label for="${id.slice(1)}-sel">Jogo que abre sozinho no PC</label>
        <select id="${id.slice(1)}-sel" name="${nome}"${jogos ? '' : ' disabled'}>
          <option value="">${jogos ? 'Nenhum: só a tela do PC' : 'Carregando os jogos do PC…'}</option>
          ${(jogos || []).map((j) => `<option value="${esc(j.id)}"${j.id === form.jogo ? ' selected' : ''}>${esc(j.nome)}</option>`).join('')}
        </select>`;
    }
  }

  // ---------------------------------------------------------------- pacote
  // o dia de começo (os próximos 15) e a hora; horas por dia e dias seguidos; o resumo com o preço vem em textoPacote
  htmlPacote() {
    if (!this.cfg().ligada) return this.htmlDesligada('Daqui você monta um pacote de horas com desconto para alguém.');
    const p = this.pac;
    const agora = this.agoraDe();
    if (!p.dia) {
      const prox = agora + 3600_000;
      p.dia = diaDe(prox);
      p.hora = Number(new Date(prox).toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: FUSO }));
    }
    const dias = Array.from({ length: 15 }, (_, i) => agora + i * 86400_000).map((ms, i) => {
      const d = diaDe(ms);
      const nome = i === 0 ? 'Hoje' : i === 1 ? 'Amanhã' : new Date(ms).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: FUSO });
      return `<option value="${d}"${d === p.dia ? ' selected' : ''}>${esc(nome)}</option>`;
    }).join('');
    const opcoes = (de, ate, sel, f) => Array.from({ length: ate - de + 1 }, (_, i) => de + i).map((n) => `<option value="${n}"${n === sel ? ' selected' : ''}>${f(n)}</option>`).join('');
    const pct = Math.round((this.painel?.pacoteDesconto ?? 0.2) * 100);
    return `<div class="lanadm-form">
      <p class="lanadm-dica">O mesmo horário por vários dias seguidos, com <b>${pct}% de desconto</b> sobre a hora da agenda. Você manda o link e a pessoa paga no cartão (dá para parcelar) ou no Pix. As horas ficam travadas na agenda enquanto o link vale (24 h).</p>
      <div class="lanadm-campo">
        <label for="lanadm-pac-conta">Para quem</label>
        <input id="lanadm-pac-conta" name="pac-conta" maxlength="20" autocomplete="off" spellcheck="false" placeholder="nome da conta" value="${esc(p.conta)}">
        <div class="lanadm-contas" id="lanadm-pac-contas"></div>
      </div>
      <div class="lanadm-campo">
        <span class="lanadm-rot">Máquina</span>
        <div class="lanadm-seg">${ORDEM.map((m) => `<button type="button" data-acao="pac-maquina" data-m="${m}" aria-pressed="${p.maquina === m}">${icon(m === 'ps5' ? 'console' : 'pc', 16)} ${MAQ[m]}</button>`).join('')}</div>
      </div>
      <div class="lanadm-campo" id="lanadm-pac-jogo"></div>
      <div class="lanadm-horas">
        <label>Começa<select name="pac-dia">${dias}</select></label>
        <label>Às<select name="pac-hora">${opcoes(0, 23, p.hora, hh)}</select></label>
      </div>
      <div class="lanadm-horas">
        <label>Horas por dia<select name="pac-horas">${opcoes(1, 12, p.horasDia, (n) => `${n} h`)}</select></label>
        <label>Dias seguidos<select name="pac-dias">${opcoes(1, 31, p.dias, (n) => `${n} dia${n > 1 ? 's' : ''}`)}</select></label>
      </div>
      <div class="lanadm-pac-resumo" id="lanadm-pac-resumo"></div>
      <button type="button" class="primary block" data-acao="pac-gerar" id="lanadm-pac-gerar">${icon('link', 16)} Gerar link de pagamento</button>
      <div id="lanadm-pac-link"></div>
    </div>
    <div class="lanadm-sub largo">
      <span>${icon('moeda', 14)} Pacotes</span>
      <div id="lanadm-pacotes"><small class="lanadm-nada">Carregando…</small></div>
    </div>`;
  }

  // as horas do pacote no formulário: { horas, inicio, ultimo (começo do último dia), fim, cheio, valor, unidade }
  contaPacote() {
    const p = this.pac;
    const horas = p.horasDia * p.dias;
    const [y, m, d] = p.dia.split('-').map(Number);
    const inicio = Date.UTC(y, m - 1, d, p.hora + 3); // Brasília é UTC−3 (sem horário de verão)
    const hora = this.painel?.precos?.hora;
    const desc = this.painel?.pacoteDesconto ?? 0.2;
    const unidade = hora ? Math.round(hora.valor * (1 - desc)) : null;
    return { horas, inicio, ultimo: inicio + (p.dias - 1) * 86400_000, fim: inicio + (p.dias - 1) * 86400_000 + p.horasDia * 3600_000, cheio: hora && { valor: hora.valor * horas, moeda: hora.moeda }, valor: hora && { valor: unidade * horas, moeda: hora.moeda }, unidade: hora && { valor: unidade, moeda: hora.moeda }, desc };
  }

  textoPacote() {
    const box = this.$('#lanadm-pac-resumo');
    if (!box || !this.pac.dia) return;
    const p = this.pac;
    const c = this.contaPacote();
    const dm = (ms) => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO });
    const conta = p.conta.trim() || 'A conta';
    const periodo = p.dias > 1 ? `todo dia, de ${dm(c.inicio)} a ${dm(c.ultimo)}` : `no dia ${dm(c.inicio)}`;
    const semStripe = this.painel && !this.painel.stripe;
    box.innerHTML = `<p class="lanadm-explica">${esc(conta)} fica com o ${MAQ[p.maquina]} das ${hh(p.hora)} às ${hh((p.hora + p.horasDia) % 24 || 24)}, ${periodo}: <b>${c.horas} hora${c.horas > 1 ? 's' : ''}</b>. Dia que já tiver hora reservada é pulado e entra um dia a mais no fim.</p>
      ${semStripe ? '<div class="lanadm-aviso">Pagamento desligado: falta a chave da Stripe (STRIPE_KEY) no servidor.</div>'
        : `<div class="lanadm-precos">
          <div><span>Preço cheio</span><b class="riscado">${dinheiro(c.cheio)}</b></div>
          <div><span>Com ${Math.round(c.desc * 100)}% de desconto</span><b class="destaque">${dinheiro(c.valor)}</b></div>
          <div><span>Sai a hora por</span><b>${dinheiro(c.unidade)}</b></div>
        </div>`}`;
    const b = this.$('#lanadm-pac-gerar');
    if (b) b.disabled = !!semStripe;
  }

  // o texto para mandar no WhatsApp com o link
  msgPacote(r) {
    const dm = (ms) => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO });
    const ultimo = r.fim - r.horasDia * 3600_000;
    // dia que já tinha hora de outra pessoa foi pulado (lanhouse.js pacote) e entrou um a mais no fim
    const sem = r.pulados?.length ? ` (menos ${r.pulados.map((d) => d.split('-').reverse().slice(0, 2).join('/')).join(', ')}, que já ${r.pulados.length > 1 ? 'estavam reservados' : 'estava reservado'})` : '';
    const periodo = r.dias > 1 ? `de ${dm(r.inicio)} a ${dm(ultimo)}${sem}` : `no dia ${dm(r.inicio)}`;
    const ate = `${diaDe(r.ate) === diaDe(this.agoraDe()) ? 'hoje' : 'amanhã'} às ${hora(r.ate)}`;
    return `Pacote ${r.maquina}${r.jogoNome ? ` (${r.jogoNome})` : ''} para ${r.conta}: ${r.horasDia} h por dia, das ${hh(r.hora)} às ${hh((r.hora + r.horasDia) % 24 || 24)}, ${periodo} (${r.horas} horas). `
      + `De ${dinheiro({ valor: r.cheio, moeda: r.moeda })} por ${dinheiro({ valor: r.valor, moeda: r.moeda })} (${Math.round(r.desconto * 100)}% de desconto)${r.parcelado ? ', dá para parcelar no cartão' : ''} ou pagar no Pix. `
      + `Se as horas acabarem antes de zerar, dá para comprar mais com o mesmo desconto. O horário fica reservado até ${ate}: pague por este link ${r.url}`;
  }

  renderPacLink() {
    const box = this.$('#lanadm-pac-link');
    if (!box) return;
    const r = this.pacFeito;
    if (!r) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="lanadm-pac-feito">
        <b>${icon('link', 16)} Link do pagamento de ${esc(r.conta)}</b>
        ${r.pulados?.length ? `<small>Pulou ${r.pulados.map((d) => d.split('-').reverse().slice(0, 2).join('/')).join(', ')} (já tinha hora reservada) e pôs ${r.pulados.length > 1 ? 'esses dias' : 'esse dia'} no fim.</small>` : ''}
        <small>${r.horas} horas por ${dinheiro({ valor: r.valor, moeda: r.moeda })}${r.parcelado ? ' · parcela no cartão' : ' · a sua conta da Stripe não deixou parcelar: só à vista no cartão'} ou Pix · vale até ${hora(r.ate)}${diaDe(r.ate) !== diaDe(this.agoraDe()) ? ' de amanhã' : ''}</small>
        <div class="lanadm-link">
          <input readonly value="${esc(r.url)}" aria-label="Link do pagamento do pacote">
          <button type="button" class="secondary small" data-acao="pac-copiar" data-link="${esc(r.url)}">${icon('copy', 14)} Copiar</button>
          <a class="secondary small whats-btn" href="https://wa.me/?text=${encodeURIComponent(this.msgPacote(r))}" target="_blank" rel="noopener">WhatsApp</a>
        </div>
      </div>`;
    hydrateIcons(box);
  }

  renderPacotes() {
    const box = this.$('#lanadm-pacotes');
    if (!box) return;
    const lista = this.painel?.pacotes || [];
    const dm = (ms) => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO });
    const certeza = (id) => this.confirmarPac?.id === id && this.confirmarPac.ate > Date.now();
    box.innerHTML = lista.length
      ? `<ul class="lanadm-lista">${lista.map((x) => `<li>
          <span class="lanadm-tag">${MAQ[x.maquina]}</span>
          <span class="lanadm-nome"><b>${esc(x.conta)}</b> · ${dm(x.inicio)} a ${dm(x.fim - 1)}${x.jogoNome ? ` · ${esc(x.jogoNome)}` : ''}
            <small>${x.status === 'pendente' ? `${x.horas} h · esperando o pagamento até ${hora(x.ate)}${diaDe(x.ate) !== diaDe(this.agoraDe()) ? ' de amanhã' : ''}` : `pago · faltam ${x.horas} h`}</small></span>
          ${x.status === 'pendente' && x.url ? `<button type="button" class="ghost-btn small" data-acao="pac-copiar" data-link="${esc(x.url)}">Copiar link</button>` : ''}
          ${x.status === 'pendente' ? `<button type="button" class="ghost-btn small${certeza(x.id) ? ' perigo' : ''}" data-acao="pac-cancelar" data-id="${esc(x.id)}">${certeza(x.id) ? 'Clique de novo' : 'Cancelar'}</button>` : ''}
        </li>`).join('')}</ul>`
      : `<small class="lanadm-nada">${this.painel ? 'Nenhum pacote esperando pagamento ou com horas por vir.' : 'Carregando…'}</small>`;
  }

  async gerarPacote() {
    const p = this.pac;
    const conta = p.conta.trim().toLowerCase();
    if (!conta) {
      this.$('#lanadm-pac-conta')?.focus();
      return this.toast('Escreva o nome da conta (ou toque em quem está na sala).', 'warn');
    }
    const b = this.$('#lanadm-pac-gerar');
    if (b) b.disabled = true;
    const r = await this.emitir('lan-pacote', { conta, maquina: p.maquina, dia: p.dia, hora: p.hora, horasDia: p.horasDia, dias: p.dias, jogo: p.maquina === 'pc' ? p.jogo : '' });
    if (b) b.disabled = false;
    if (!r?.ok) return this.toast(r?.erro || 'Não deu para gerar o link.', 'error', 7000);
    this.pacFeito = r;
    this.renderPacLink();
    this.toast(`Pacote de ${r.horas} h para ${r.conta} reservado${r.pulados?.length ? ` (pulou ${r.pulados.length} dia${r.pulados.length > 1 ? 's' : ''} já reservado${r.pulados.length > 1 ? 's' : ''})` : ''}: mande o link para a pessoa pagar.`, 'success', 7000);
    this.carregar();
  }

  textoLiberar() {
    const p = this.$('#lanadm-explica');
    if (!p) return;
    const l = this.lib;
    const conta = l.conta.trim() || 'a conta';
    const b = this.$('#lanadm-liberar');
    if (l.quando === 'marcar') {
      const blocos = this.blocosMarcar();
      const total = l.horas.size;
      const nomeDia = l.dia === diaDe(this.agoraDe()) ? 'hoje' : l.dia === diaDe(this.agoraDe() + 86400_000) ? 'amanhã' : `no dia ${l.dia.split('-').reverse().slice(0, 2).join('/')}`;
      const faixas = blocos.map(([h, n]) => `das ${hh(h)} às ${hh(h + n)}`);
      const juntas = faixas.length > 1 ? `${faixas.slice(0, -1).join(', ')} e ${faixas.at(-1)}` : faixas[0];
      p.textContent = total
        ? `${conta} fica com o ${MAQ[l.maquina]} ${nomeDia} ${juntas} (${total} h), sem pagar. O horário fica travado na agenda e a vez começa sozinha na hora marcada.`
        : 'Toque nas horas que a pessoa vai jogar (dá para escolher várias).';
      if (b) b.lastChild.textContent = l.conta.trim() ? ` Marcar ${total > 1 ? `${total} h ` : ''}para ${l.conta.trim()}` : ' Marcar horário';
      return;
    }
    p.textContent = l.tempo === 'novo'
      ? `${conta} joga no ${MAQ[l.maquina]} sem hora para acabar, até entrar alguém que ainda tem o teste grátis.`
      : `${conta} ganha ${textoTempo(l.tempo)} no ${MAQ[l.maquina]}. O tempo começa a contar quando a pessoa entrar na sala (se já estiver com a vez, soma no fim).`;
    if (b) b.lastChild.textContent = l.conta.trim() ? ` Liberar para ${l.conta.trim()}` : ' Liberar sem pagar';
  }

  renderEsperando() {
    const box = this.$('#lanadm-esperando');
    if (!box) return;
    const lista = this.painel?.esperando || [];
    box.innerHTML = lista.length
      ? `<ul class="lanadm-lista">${lista.map((x) => `<li>
          <span class="lanadm-tag">${MAQ[x.maquina]}</span>
          <span class="lanadm-nome"><b>${esc(x.conta)}</b> · ${x.ateNovo ? 'até alguém novo' : falta(x.minutos * 60_000)}${x.jogoNome ? ` · ${esc(x.jogoNome)}` : ''}</span>
          <button type="button" class="ghost-btn small" data-acao="cancelar" data-id="${esc(x.id)}">Desfazer</button>
        </li>`).join('')}</ul>`
      : '<small class="lanadm-nada">Nenhum tempo liberado esperando.</small>';
  }

  // ---------------------------------------------------------------- banco de horas
  htmlHoras() {
    const h = this.hrs;
    const desmarca = this.painel?.bancoHoras?.desmarcaH ?? 2;
    return `<div class="lanadm-form">
      <p class="lanadm-dica">A pessoa paga as horas (Pix, pacote ou na página de aluguel, em "Comprar horas") e elas ficam guardadas na conta dela. Ela entra na página de aluguel e escolhe os horários quando quiser, no PC ou no PS5, até acabar. Dá para desmarcar até ${desmarca} h antes e a hora volta para o saldo. As horas não vencem.</p>
      <div class="lanadm-campo">
        <label for="lanadm-hrs-conta">Conta</label>
        <input id="lanadm-hrs-conta" name="hrs-conta" maxlength="20" autocomplete="off" spellcheck="false" placeholder="nome da conta" value="${esc(h.conta)}">
        <div class="lanadm-contas" id="lanadm-hrs-contas"></div>
      </div>
      <div class="lanadm-campo">
        <span class="lanadm-rot">Quantas horas</span>
        <div class="lanadm-chips">${[1, 2, 3, 5, 10, 20, 30, 60].map((n) => `<button type="button" data-acao="hrs-n" data-n="${n}" aria-pressed="${h.n === n}">${n} h</button>`).join('')}
          <label class="lanadm-hrs-outro${[1, 2, 3, 5, 10, 20, 30, 60].includes(h.n) ? '' : ' on'}"><input name="hrs-outro" type="number" inputmode="numeric" min="1" max="1000" step="1" placeholder="Outro" value="${[1, 2, 3, 5, 10, 20, 30, 60].includes(h.n) ? '' : h.n}" aria-label="Outra quantidade de horas">h</label></div>
      </div>
      <p class="lanadm-explica" id="lanadm-hrs-explica"></p>
      <div class="lanadm-acoes">
        <button type="button" class="primary" data-acao="hrs-dar" data-sinal="1" id="lanadm-hrs-por">${icon('mais', 16)} Pôr no banco</button>
        <button type="button" class="secondary perigo" data-acao="hrs-dar" data-sinal="-1">Tirar</button>
      </div>
    </div>
    <div class="lanadm-sub largo">
      <span>${icon('users', 14)} Quem tem horas</span>
      <div id="lanadm-saldos"><small class="lanadm-nada">Carregando…</small></div>
    </div>
    <div class="lanadm-sub largo">
      <span>${icon('relogio', 14)} Últimos movimentos</span>
      <div id="lanadm-movs"></div>
    </div>`;
  }

  // ---------------------------------------------------------------- jogadores: quem jogou mais tempo
  // Pedido de 2026-12-03 ("Rodrigo13111 6 h total, 4:30 jogadas realmente"): por conta, o tempo com a vez (pago,
  // liberado, banco, teste) e, dentro dele, o jogado de verdade (imagem chegando e página aberta). Vem do 'lan-painel'
  // (server.js tempoLan), contado desde que o servidor começou a anotar.
  htmlJogadores() {
    const t = this.painel?.tempo;
    if (!this.painel) return '<small class="lanadm-nada">Carregando…</small>';
    if (!t?.contas?.length) return `<div class="lanadm-vazio grande"><span class="lanadm-vazio-ic">${icon('users', 30)}</span><b>Ainda ninguém jogou desde que começou a contar</b><small>A cada 30 s o servidor anota quem está com a vez de cada máquina e se a pessoa está jogando de verdade (a imagem chegando e a página aberta). Assim que alguém jogar, aparece aqui.</small></div>`;
    const per = this.perJog || 'tudo';
    const k = { tudo: ['vez', 'jogou'], semana: ['vez7', 'jogou7'], hoje: ['vezHoje', 'jogouHoje'] }[per];
    // quem jogou menos de 30 min no período não aparece (pedido de 2026-12-04): só o número, embaixo
    const MIN_JOGOU = 30 * 60;
    const todos = t.contas.filter((c) => c[k[0]] > 0);
    const lista = todos.filter((c) => c[k[1]] >= MIN_JOGOU).sort((a, b) => b[k[1]] - a[k[1]] || b[k[0]] - a[k[0]]);
    const poucos = todos.length - lista.length;
    const dur = (s) => {
      const m = Math.round(s / 60);
      if (m < 60) return `${m} min`;
      return `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}`;
    };
    const totVez = lista.reduce((a, c) => a + c[k[0]], 0), totJog = lista.reduce((a, c) => a + c[k[1]], 0);
    const maior = Math.max(1, ...lista.map((c) => c[k[0]]));
    const pct = (j, v) => (v ? Math.round((j / v) * 100) : 0);
    const desde = t.desde ? t.desde.split('-').reverse().slice(0, 2).join('/') : '';
    const quando = (ms) => (ms ? `${diaDe(ms) === diaDe(this.agoraDe()) ? 'hoje' : new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO })} ${hora(ms)}` : '—');
    const corPct = (p) => (p >= 75 ? 'verde' : p >= 45 ? 'amarelo' : 'vermelho');
    return `<div class="lanadm-jog-topo">
        <div class="lanadm-seg lanadm-jog-per">${[['tudo', 'Tudo'], ['semana', '7 dias'], ['hoje', 'Hoje']].map(([v, n]) => `<button type="button" data-acao="jog-per" data-per="${v}" aria-pressed="${per === v}">${n}</button>`).join('')}</div>
        <small class="lanadm-dica">Contando desde ${desde}. <b>Com a vez</b>: o tempo que a máquina foi da pessoa (pago, liberado, banco de horas ou teste). <b>Jogou</b>: dentro disso, com a imagem chegando e a página aberta.</small>
      </div>
      <div class="lanadm-stats">
        <div><b>${lista.length}</b><span>jogadores</span></div>
        <div><b>${dur(totVez)}</b><span>com a vez</span></div>
        <div class="verde"><b>${dur(totJog)}</b><span>jogadas de verdade</span></div>
        <div class="${corPct(pct(totJog, totVez)) === 'verde' ? 'verde' : 'amarelo'}"><b>${pct(totJog, totVez)}%</b><span>aproveitado</span></div>
      </div>
      ${lista.length ? `<ol class="lanadm-jog">${lista.map((c, i) => {
        const v = c[k[0]], j = c[k[1]], p = pct(j, v);
        return `<li>
          <span class="lanadm-jog-pos${i < 3 ? ` top${i + 1}` : ''}">${i + 1}</span>
          <div class="lanadm-jog-info">
            <div class="lanadm-jog-linha"><b>${esc(c.conta)}</b><span><b>${dur(j)}</b> jogadas de <b>${dur(v)}</b> com a vez</span><span class="lanadm-jog-pct ${corPct(p)}">${p}%</span></div>
            <div class="lanadm-jog-barra" style="--v:${(v / maior) * 100}%;--j:${(j / maior) * 100}%" title="${dur(j)} jogadas de ${dur(v)}"><i></i><b></b></div>
            <small>${per === 'tudo' ? `${c.ps5 ? `PS5 ${dur(c.ps5)}` : ''}${c.ps5 && c.pc ? ' · ' : ''}${c.pc ? `PC ${dur(c.pc)}` : ''} · ${c.dias} dia${c.dias > 1 ? 's' : ''} · ` : ''}última vez ${quando(c.ultimo)}</small>
          </div>
        </li>`;
      }).join('')}</ol>` : '<small class="lanadm-nada">Ninguém jogou 30 min ou mais nesse período.</small>'}
      ${poucos ? `<small class="lanadm-nada">${poucos} conta${poucos > 1 ? 's' : ''} com menos de 30 min jogados não aparece${poucos > 1 ? 'm' : ''}.</small>` : ''}`;
  }

  // ---------------------------------------------------------------- histórico de reservas (pedido de 2026-12-05)
  // O servidor (lan.historico) manda as reservas do período já juntadas em linhas; aqui filtra por máquina, tipo e
  // conta e desenha por dia, a mais nova em cima.
  async carregarHistorico() {
    const dias = this.hiF.dias;
    this.hiEm = Date.now();
    const r = await this.emitir('lan-historico', { dias });
    if (dias !== this.hiF.dias) return; // trocou o período no meio
    if (!r?.ok) {
      this.hiErro = r?.erro || 'Não deu para ler agora.';
      if (!this.hi && this.aba === 'historico') this.renderAba('historico');
      return;
    }
    this.hiErro = null;
    this.hi = r;
    if (this.aba !== 'historico') return;
    // escrevendo na busca: só a lista muda (o campo não perde o foco)
    if (this.$('[data-aba-corpo="historico"] [name="hi-busca"]') && document.activeElement?.name === 'hi-busca') this.renderHistoricoLista();
    else this.renderAba('historico');
  }

  acaoHistorico(a, d) {
    if (a === 'hi-dias') {
      this.hiF.dias = Number(d.v);
      this.hi = null;
      this.renderAba('historico');
      return this.carregarHistorico();
    }
    if (a === 'hi-maquina') this.hiF.maquina = d.v;
    else if (a === 'hi-tipo') this.hiF.tipo = d.v;
    else if (a === 'hi-atualizar') return this.carregarHistorico();
    else if (a === 'hi-conta') {
      this.hiF.busca = d.conta;
      const campo = this.$('[name="hi-busca"]');
      if (campo) campo.value = d.conta;
    }
    for (const b of this.el.querySelectorAll('[data-acao="hi-maquina"], [data-acao="hi-tipo"]')) {
      b.setAttribute('aria-pressed', String(b.dataset.v === (b.dataset.acao === 'hi-maquina' ? this.hiF.maquina : this.hiF.tipo)));
    }
    this.renderHistoricoLista();
  }

  filtroHistorico() {
    const { maquina, tipo, busca } = this.hiF;
    const q = busca.trim().toLowerCase();
    const grupo = { pago: ['pago', 'pacote'], banco: ['banco'], liberado: ['liberado', 'marcado', 'ateNovo'] };
    return (this.hi?.linhas || []).filter((l) => (!maquina || l.maquina === maquina)
      && (!tipo || (tipo === 'falhou' ? ['naoPagou', 'cancelado', 'devolver', 'naoJogou', 'desmarcado', 'encerradoSemJogar'].includes(l.situacao) : grupo[tipo].includes(l.tipo)))
      && (!q || l.conta.toLowerCase().includes(q)));
  }

  htmlHistorico() {
    const f = this.hiF;
    const seg = (acao, atual, ops) => `<div class="lanadm-seg lanadm-hi-seg" style="grid-template-columns: repeat(${ops.length}, auto)">${ops.map(([v, n]) => `<button type="button" data-acao="${acao}" data-v="${v}" aria-pressed="${String(v) === String(atual)}">${n}</button>`).join('')}</div>`;
    return `<div class="lanadm-hi-filtros">
        ${seg('hi-dias', f.dias, [[7, '7 dias'], [30, '30 dias'], [90, '90 dias'], [0, 'Tudo']])}
        ${seg('hi-maquina', f.maquina, [['', 'PS5 e PC'], ['ps5', 'PS5'], ['pc', 'PC']])}
        ${seg('hi-tipo', f.tipo, [['', 'Todos'], ['pago', 'Pagos'], ['banco', 'Banco de horas'], ['liberado', 'Liberados'], ['falhou', 'Não valeram']])}
        <div class="lanadm-linha lanadm-hi-busca">
          <input name="hi-busca" placeholder="Procurar conta" autocomplete="off" spellcheck="false" value="${esc(f.busca)}">
          <button type="button" class="ghost-btn" data-acao="hi-atualizar" title="Ler de novo">Atualizar</button>
        </div>
      </div>
      <div id="lanadm-hi-lista">${this.htmlHistoricoLista()}</div>`;
  }

  renderHistoricoLista() {
    const caixa = this.$('#lanadm-hi-lista');
    if (!caixa) return;
    caixa.innerHTML = this.htmlHistoricoLista();
    hydrateIcons(caixa);
  }

  htmlHistoricoLista() {
    if (!this.hi) return `<small class="lanadm-nada">${esc(this.hiErro || 'Carregando o histórico…')}</small>`;
    const brl = (c) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((c || 0) / 100);
    const dur = (ms) => {
      const m = Math.round(ms / 60_000);
      return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}`;
    };
    const TIPO = { pago: ['Pago', 'verde'], pacote: ['Pacote', 'roxo'], banco: ['Banco de horas', 'amarelo'], liberado: ['Liberado', 'azul'], marcado: ['Marcado', 'azul'], ateNovo: ['Até alguém novo', 'azul'] };
    const SIT = {
      jogou: ['Jogou', 'cinza'], agora: ['Jogando agora', 'verde'], vem: ['Vem aí', 'azul'], encerrado: ['Encerrado antes', 'amarelo'],
      esperando: ['Esperando entrar', 'azul'], naoJogou: ['Não jogou', 'vermelho'], desmarcado: ['Desmarcado', 'cinza'], encerradoSemJogar: ['Encerrado sem jogar', 'cinza'], pagando: ['Pagando', 'amarelo'], naoPagou: ['Não pagou', 'vermelho'], cancelado: ['Cancelado', 'cinza'], devolver: ['Pagou tarde: devolver', 'vermelho'],
    };
    const lista = this.filtroHistorico();
    // os números do que está filtrado: horas que valeram (pagas e liberadas), o que a Stripe cobrou, os não pagos
    // o encerrado só conta medido pelos relatórios (sem eles não se sabe até quando foi)
    const valeu = (l) => l.fim && (['jogou', 'agora'].includes(l.situacao) || (l.situacao === 'encerrado' && l.jogouMs != null));
    // o jogado de verdade (relatórios) quando o servidor mediu; senão o tempo da vez
    const ms = (l) => l.jogouMs ?? Math.max(0, Math.min(l.fim, this.agoraDe()) - l.inicio);
    const pagasMs = lista.filter((l) => valeu(l) && ['pago', 'pacote', 'banco'].includes(l.tipo)).reduce((s, l) => s + ms(l), 0);
    const livresMs = lista.filter((l) => valeu(l) && ['liberado', 'marcado'].includes(l.tipo)).reduce((s, l) => s + ms(l), 0);
    const stripe = lista.reduce((s, l) => s + (l.centavos || 0), 0);
    const falhou = lista.filter((l) => l.situacao === 'naoPagou').length;
    const stats = `<div class="lanadm-stats">
        <div class="verde"><b>${dur(pagasMs)}</b><span>jogadas pagas</span></div>
        <div><b>${dur(livresMs)}</b><span>jogadas liberadas</span></div>
        <div class="roxo"><b>${this.hi.semStripe ? '—' : brl(stripe)}</b><span>pago pela Stripe</span></div>
        <div class="${falhou ? 'amarelo' : ''}"><b>${falhou}</b><span>não pagaram</span></div>
      </div>`;
    if (!lista.length) return `${stats}<small class="lanadm-nada">Nenhuma reserva ${this.hiF.dias ? `nos últimos ${this.hiF.dias} dias` : ''}${this.hiF.busca || this.hiF.maquina || this.hiF.tipo ? ' com esse filtro' : ''}.</small>`;
    const MAX = 400;
    const agora = this.agoraDe();
    const hoje = diaDe(agora), ontem = diaDe(agora - 86400_000), amanha = diaDe(agora + 86400_000);
    let html = '';
    let diaAtual = null;
    for (const l of lista.slice(0, MAX)) {
      const d = diaDe(l.quando || l.inicio);
      if (d !== diaAtual) {
        if (diaAtual) html += '</ul>';
        diaAtual = d;
        const nome = d === hoje ? 'Hoje' : d === ontem ? 'Ontem' : d === amanha ? 'Amanhã' : new Date(l.quando || l.inicio).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', timeZone: FUSO });
        html += `<h3 class="lanadm-dia">${nome}</h3><ul class="lanadm-agenda lanadm-hi">`;
      }
      const [tn, tc] = TIPO[l.tipo] || [l.tipo, 'cinza'];
      let [sn, sc] = SIT[l.situacao] || [l.situacao, 'cinza'];
      // no marcado e no banco de horas, o expira 0 também é o desmarcar
      if (l.situacao === 'encerrado' && l.jogouMs == null && (l.tipo === 'marcado' || l.tipo === 'banco')) sn = 'Encerrado ou desmarcado';
      // medido pelos relatórios: quanto jogou de verdade (no banco de horas, quanto usou)
      if (l.jogouMs >= 60_000) sn = `${l.tipo === 'banco' ? 'Usou' : 'Jogou'} ${dur(l.jogouMs)}${l.situacao === 'encerrado' ? ' · encerrado' : l.situacao === 'agora' ? ' · agora' : ''}`;
      if (l.situacao === 'naoJogou' && l.tipo === 'banco') sn = 'Não usou';
      const dm = (ms) => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO });
      // o pacote não pago (vários dias) e o que foi tentado num dia para outro: o dia escolhido
      const para = l.dias ? `pacote de ${l.horas} h, ${dm(l.inicio)} a ${dm(l.fim)}` : diaDe(l.inicio) !== d ? `para ${dm(l.inicio)}` : '';
      const quanto = l.dias ? '' : l.fim ? dur(Math.max(0, l.fim - l.inicio)) : l.minutos ? `${dur(l.minutos * 60_000)} liberado${l.minutos >= 60 ? 's' : ''}` : 'sem fim';
      html += `<li class="${l.situacao === 'agora' ? 'agora' : ''}${['naoPagou', 'cancelado', 'desmarcado', 'encerradoSemJogar'].includes(l.situacao) ? ' apagada' : ''}">
        <span class="lanadm-hora">${hora(l.inicio)}<small>${l.fim ? hora(l.fim) : '—'}</small></span>
        <span class="lanadm-tag ${l.maquina}">${MAQ[l.maquina] || l.maquina}</span>
        <span class="lanadm-nome"><button type="button" class="lanadm-hi-conta" data-acao="hi-conta" data-conta="${esc(l.conta)}" title="Ver só ${esc(l.conta)}">${esc(l.conta)}</button><small>${[para, quanto, l.jogoNome ? esc(l.jogoNome) : ''].filter(Boolean).join(' · ')}</small></span>
        ${l.centavos ? `<b class="lanadm-hi-valor">${brl(l.centavos)}</b>` : ''}
        <span class="lanadm-pill ${tc}">${tn}</span>
        <span class="lanadm-pill ${sc}">${sn}</span>
      </li>`;
    }
    if (diaAtual) html += '</ul>';
    if (lista.length > MAX) html += `<small class="lanadm-nada">Mostrando as ${MAX} mais novas de ${lista.length}. Use o filtro ou procure a conta.</small>`;
    return stats + html;
  }

  // ---------------------------------------------------------------- caixa: quanto cada um deve pelas horas liberadas
  // Pedido de 2026-12-04: "a cada hora jogada completa por um jogador contasse um total (rodrigo 13111 tem 5 horas,
  // então 50 reais) e vai somando. Tem o pessoal que paga por fora, que eu vou liberando, e o pessoal da Stripe, que
  // dá para saber e contar apenas uma vez. Deixe um local para eu colocar quando eu já recebi." O servidor (caixaLan)
  // tira do tempo com a vez o que foi pago pela Stripe ou saiu do banco de horas; o resto, em horas inteiras, vezes o
  // preço da hora, menos o recebido por fora, é o que falta.
  async carregarCaixa(dados = {}) {
    const r = await this.emitir('lan-caixa', dados);
    this.caixaEm = Date.now();
    if (!r?.ok) {
      if (dados.acao) this.toast?.(r?.erro || 'Não deu agora.', 'error');
      return false;
    }
    this.cx = r;
    const corpo = this.$('[data-aba-corpo="caixa"]');
    if (this.aba === 'caixa' && (dados.acao || !corpo?.contains(document.activeElement))) this.renderAba('caixa');
    return true;
  }

  async acaoCaixa(a, d) {
    if (this.ocupado) return;
    const campo = (nome) => this.$(`[data-aba-corpo="caixa"] [name="${nome}"]`);
    const reais = (v) => Number(String(v || '').replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}\b)/g, '').replace(',', '.'));
    let dados = null;
    if (a === 'cx-abrir') {
      this.cxAberta = this.cxAberta === d.conta ? null : d.conta;
      return this.renderAba('caixa');
    }
    if (a === 'cx-recebi') {
      const v = reais(campo('cx-valor')?.value);
      if (!(v > 0)) return this.toast?.('Escreva quanto recebeu.', 'warn');
      dados = { acao: 'recebi', conta: d.conta, reais: v, nota: campo('cx-nota')?.value || '' };
    } else if (a === 'cx-quitar') dados = { acao: 'recebi', conta: d.conta, reais: Number(d.centavos) / 100, nota: 'quitado' };
    else if (a === 'cx-apagar') dados = { acao: 'apagar', id: d.id };
    else if (a === 'cx-fora') dados = { acao: 'fora', conta: d.conta, fora: d.fora === '1' };
    else if (a === 'cx-preco') {
      const v = reais(campo('cx-preco')?.value);
      if (!(v >= 1)) return this.toast?.('Preço da hora inválido.', 'warn');
      dados = { acao: 'preco', reais: v };
    } else if (a === 'cx-atualizar') dados = { acao: 'atualizar' };
    else if (a === 'cx-filtro') {
      this.cxFiltro = d.f;
      return this.renderAba('caixa');
    }
    if (!dados) return;
    this.ocupado = true;
    try {
      const ok = await this.carregarCaixa(dados);
      if (ok && a === 'cx-recebi') this.toast?.(`Anotado: ${d.conta}`, 'success');
      if (ok && a === 'cx-quitar') this.toast?.(`${d.conta} quitado`, 'success');
    } finally {
      this.ocupado = false;
    }
  }

  htmlCaixa() {
    const v = this.cx;
    if (!v) return '<small class="lanadm-nada">Carregando…</small>';
    const brl = (c) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((c || 0) / 100);
    const dur = (s) => {
      const m = Math.round(s / 60);
      return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${String(m % 60).padStart(2, '0')}` : ''}`;
    };
    const quando = (ms) => new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO }) + ' ' + hora(ms);
    const filtro = this.cxFiltro || 'deve';
    const lista = v.contas.filter((c) => (filtro === 'deve' ? c.falta > 0 : filtro === 'stripe' ? c.stripe || c.pagamentos : true));
    const t = v.totais;
    const linha = (c) => {
      const aberta = this.cxAberta === c.conta;
      const cor = c.naoCobra ? '' : c.falta > 0 ? 'vermelho' : c.devido || c.recebido ? 'verde' : '';
      const resumo = c.naoCobra ? 'não cobra' : c.falta > 0 ? `falta ${brl(c.falta)}` : c.falta < 0 ? `sobra ${brl(-c.falta)}` : c.devido ? 'quitado' : '—';
      return `<li class="lanadm-cx${aberta ? ' aberta' : ''}${c.naoCobra ? ' fora' : ''}">
        <button type="button" class="lanadm-cx-cab" data-acao="cx-abrir" data-conta="${esc(c.conta)}" aria-expanded="${aberta}">
          <b>${esc(c.conta)}</b>
          <span>${[
            c.naoCobra ? `${c.horas} h liberadas` : c.horas ? `${c.horas} h × ${brl(v.preco)} = <b>${brl(c.devido)}</b>` : '',
            c.recebido ? `recebido ${brl(c.recebido)}` : '',
            c.pagamentos ? `Stripe ${brl(c.stripe)}` : '',
          ].filter(Boolean).join(' · ')}</span>
          <span class="lanadm-cx-falta ${cor}">${!c.naoCobra && !c.devido && !c.recebido && c.pagamentos ? 'só Stripe' : resumo}</span>
        </button>
        ${aberta ? `<div class="lanadm-cx-corpo">
          <small class="lanadm-dica">${dur(c.vezSeg)} com a vez desde o começo da contagem; ${dur(c.livreSeg)} disso foi liberado (sem Stripe nem banco de horas), que dá <b>${c.horas} hora${c.horas === 1 ? '' : 's'} inteira${c.horas === 1 ? '' : 's'}</b>.${c.pagamentos ? ` Pela Stripe: ${c.pagamentos} pagamento${c.pagamentos > 1 ? 's' : ''}, ${brl(c.stripe)} (já entra direto, não se cobra de novo).` : ''}</small>
          ${c.naoCobra ? '' : `<div class="lanadm-linha">
            <input name="cx-valor" inputmode="decimal" placeholder="Recebi R$" autocomplete="off">
            <input name="cx-nota" placeholder="Nota (Pix, dinheiro…)" maxlength="80" autocomplete="off">
            <button type="button" class="primary" data-acao="cx-recebi" data-conta="${esc(c.conta)}">Anotar</button>
          </div>
          ${c.falta > 0 ? `<button type="button" class="ghost-btn" data-acao="cx-quitar" data-conta="${esc(c.conta)}" data-centavos="${c.falta}">Recebi tudo (${brl(c.falta)})</button>` : ''}`}
          ${c.recebidos.length ? `<ul class="lanadm-lista">${c.recebidos.map((r) => `<li><span>${brl(r.centavos)}${r.nota ? ` · ${esc(r.nota)}` : ''}</span><small>${quando(r.quando)}</small><button type="button" class="ghost-btn" data-acao="cx-apagar" data-id="${esc(r.id)}" title="Apagar este recebido">Apagar</button></li>`).join('')}</ul>` : ''}
          <button type="button" class="ghost-btn" data-acao="cx-fora" data-conta="${esc(c.conta)}" data-fora="${c.naoCobra ? '0' : '1'}">${c.naoCobra ? 'Voltar a cobrar desta conta' : 'Não cobrar desta conta (dono, teste)'}</button>
        </div>` : ''}
      </li>`;
    };
    return `<div class="lanadm-stats">
        <div class="${t.falta ? 'amarelo' : 'verde'}"><b>${brl(t.falta)}</b><span>a receber</span></div>
        <div class="verde"><b>${brl(t.recebido)}</b><span>recebido por fora</span></div>
        <div><b>${t.horas} h</b><span>liberadas cobradas</span></div>
        <div class="roxo"><b>${brl(t.stripe)}</b><span>pago pela Stripe</span></div>
      </div>
      <div class="lanadm-cx-topo">
        <div class="lanadm-seg lanadm-jog-per">${[['deve', 'Devendo'], ['todos', 'Todos'], ['stripe', 'Stripe']].map(([f, n]) => `<button type="button" data-acao="cx-filtro" data-f="${f}" aria-pressed="${filtro === f}">${n}</button>`).join('')}</div>
        <div class="lanadm-linha lanadm-cx-preco"><span>Hora</span><input name="cx-preco" inputmode="decimal" value="${(v.preco / 100).toFixed(2).replace('.', ',')}"><button type="button" class="ghost-btn" data-acao="cx-preco">Salvar</button><button type="button" class="ghost-btn" data-acao="cx-atualizar" title="Ler de novo">Atualizar</button></div>
      </div>
      <small class="lanadm-dica">Conta só a hora inteira do tempo com a vez que você liberou (2 h 50 = 2 h). O que foi pago pela Stripe ou saiu do banco de horas não entra. O teste grátis entra junto, mas some no arredondamento.${v.semValor ? ` ${v.semValor} pagamento${v.semValor > 1 ? 's' : ''} da Stripe sem o valor agora (a Stripe não respondeu).` : ''}</small>
      ${lista.length ? `<ul class="lanadm-cxs">${lista.map(linha).join('')}</ul>` : `<small class="lanadm-nada">${filtro === 'deve' ? 'Ninguém devendo agora.' : 'Nada aqui ainda.'}</small>`}`;
  }

  // ---------------------------------------------------------------- saves do combo do GTA 6 (saves-lan.js)
  // Na virada da vez do PS5 o PC da casa salva o jogo de quem sai por cima do save dele e carrega o de quem
  // chega (ou o geral). Aqui o dono marca o save geral, quem tem save (e a data) e vê o que aconteceu.
  async carregarSaves() {
    const r = await this.emitir('lan-saves');
    if (!r?.ok) return;
    this.sav = r;
    if (this.aba === 'saves' && !this.$('[data-aba-corpo="saves"]')?.contains(document.activeElement)) this.renderAba('saves');
  }

  htmlSaves() {
    const v = this.sav;
    if (!v) return '<small class="lanadm-nada">Carregando…</small>';
    const quando = (ms) => (ms ? `${diaDe(ms) === diaDe(this.agoraDe()) ? 'hoje' : new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO })} ${hora(ms)}` : '');
    const contas = v.contas.length
      ? `<ul class="lanadm-lista">${v.contas.map((c) => `<li>
          <span class="lanadm-nome"><b>${esc(c.conta)}</b><small>${c.data ? `save de <b>${esc(c.data)}</b>${c.nome ? ` · ${esc(c.nome)}` : ''}` : 'ainda sem save: no fim da 1ª vez vai num espaço vazio'}${c.em ? ` · ${quando(c.em)}` : ''}</small></span>
          <button type="button" class="ghost-btn small" data-acao="sav-editar" data-conta="${esc(c.conta)}" data-data="${esc(c.data || '')}">Editar</button>
          <button type="button" class="ghost-btn small" data-acao="sav-tirar" data-conta="${esc(c.conta)}">Tirar</button>
        </li>`).join('')}</ul>`
      : '<small class="lanadm-nada">Ninguém ainda. Ponha abaixo quem já tem save, com a data e a hora que aparecem na lista do jogo.</small>';
    const hist = v.historico.length
      ? `<ul class="lanadm-lista">${v.historico.map((h) => `<li><span class="lanadm-nome"><span><b>${esc(h.conta || 'PS5')}</b> ${esc(h.acao || '')}${h.para ? ` <b>${esc(h.para)}</b>` : ''}${h.de ? ` (antes ${esc(h.de)})` : ''}</span>${h.erro ? `<small class="lanadm-erro">${esc(h.erro)}</small>` : ''}<small>${quando(h.em)}</small></span></li>`).join('')}</ul>`
      : '<small class="lanadm-nada">Nada ainda.</small>';
    // a troca andando agora (ou esperando o PC da casa) aparece dentro do cartão de cima
    const andando = v.andando ? `<div class="lanadm-sav-vivo">
        <span class="lanadm-sav-giro">${icon('sync', 16)}</span>
        <span class="lanadm-nome"><b>Trocando agora: ${v.andando.sai ? `salvando ${esc(v.andando.sai)}` : ''}${v.andando.sai && v.andando.entra ? ' e ' : ''}${v.andando.entra ? (v.andando.novo ? `jogo novo para ${esc(v.andando.entra)}` : `carregando ${esc(v.andando.entra)}`) : ''}${!v.andando.sai && !v.andando.entra ? (v.andando.novo ? 'jogo novo' : 'carregando o geral') : ''}</b><small>${esc(v.andando.passo)}</small></span>
        <button type="button" class="secondary small perigo" data-acao="sav-parar">Parar a troca</button>
      </div>` : v.naFila ? `<div class="lanadm-sav-vivo"><span class="lanadm-sav-giro">${icon('relogio', 16)}</span><span class="lanadm-nome"><b>${v.naFila} troca${v.naFila > 1 ? 's' : ''} esperando o PC da casa</b></span></div>` : '';
    return `<div class="lanadm-bloco lanadm-sav-topo${v.ligado ? ' ligado' : ''}">
        <div class="lanadm-sav-cab">
          <span class="lanadm-sav-ic">${icon('console', 22)}</span>
          <div class="lanadm-nome"><b>Troca automática de saves</b><small>Cada cliente do combo continua de onde parou no GTA 6</small></div>
          <span class="lanadm-pill ${v.ligado ? 'verde' : 'cinza'}">${v.ligado ? 'Ligada' : 'Desligada'}</span>
          <input type="checkbox" class="switch" data-acao="sav-ligar" aria-label="Troca automática de saves"${v.ligado ? ' checked' : ''}>
        </div>
        <ol class="lanadm-sav-passos">
          <li><b>1</b><span>Acabou a vez: o PC da casa <b>salva o jogo</b> de quem sai por cima do save dele (em missão, abandona antes)</span></li>
          <li><b>2</b><span>Carrega o <b>save de quem chega</b>; cliente novo do combo (ainda sem save) começa um <b>jogo novo</b>, salvo no fim num compartimento vazio</span></li>
          <li><b>3</b><span>Sem ninguém do combo no próximo horário: carrega o <b>save geral</b></span></li>
        </ol>
        <small class="lanadm-dica">O controle fica parado uns 40 s a 1 min durante a troca. Precisa do PS5 direto no ar neste PC.</small>
        ${andando}
      </div>
      <div class="lanadm-sav-par">
        <div class="lanadm-bloco">
          <h3>${icon('relogio', 16)} Save geral</h3>
          <small class="lanadm-dica">O que entra quando ninguém tem save. Data e hora como aparecem na lista do jogo.</small>
          <div class="lanadm-linha">
            <input id="lanadm-sav-geral" name="sav-geral" maxlength="14" autocomplete="off" spellcheck="false" placeholder="29/11/26 16:09" value="${esc(v.geral || '')}" aria-label="Save geral">
            <button type="button" class="secondary small" data-acao="sav-geral">Guardar</button>
          </div>
          <button type="button" class="ghost-btn small lanadm-sav-carregar" data-acao="sav-carregar-geral"${v.geral ? '' : ' disabled'}>${icon('play', 14)} Carregar o geral agora</button>
        </div>
        <div class="lanadm-bloco">
          <h3>${icon('moeda', 16)} Combo do GTA 6</h3>
          <small class="lanadm-dica">Quem comprou o combo (ou ganhou 60 h de uma vez) entra sozinho na lista, com save novo.</small>
          <label class="lanadm-sav-opcao">
            <span>Pôr na lista sozinho</span>
            <input type="checkbox" class="switch" data-acao="sav-combo"${v.combo ? ' checked' : ''}>
          </label>
        </div>
      </div>
      <div class="lanadm-bloco">
        <h3>${icon('mais', 16)} Pôr ou editar o save de uma conta</h3>
        <small class="lanadm-dica">Deixe a data vazia para cliente novo: no fim da 1ª vez o jogo vai num espaço vazio.</small>
        <div class="lanadm-sav-novo">
          <label>Conta<input id="lanadm-sav-conta" name="sav-conta" maxlength="20" autocomplete="off" spellcheck="false" placeholder="nome da conta"></label>
          <label>Data e hora do save<input id="lanadm-sav-data" name="sav-data" maxlength="14" autocomplete="off" spellcheck="false" placeholder="30/11/26 18:43"></label>
          <button type="button" class="primary" data-acao="sav-guardar">${icon('mais', 16)} Guardar</button>
        </div>
      </div>
    <div class="lanadm-sub largo">
      <span>${icon('users', 14)} Quem tem save${v.contas.length ? ` <i class="lanadm-conta-n">${v.contas.length}</i>` : ''}</span>
      ${contas}
    </div>
    <div class="lanadm-sub largo">
      <span>${icon('relogio', 14)} Últimas trocas</span>
      ${hist}
    </div>`;
  }

  async acaoSaves(a, d) {
    if (this.ocupado) return;
    const val = (n) => this.$(`[name="${n}"]`)?.value.trim() || '';
    if (a === 'sav-editar') {
      const c = this.$('[name="sav-conta"]'), dt = this.$('[name="sav-data"]');
      if (c) c.value = d.conta;
      if (dt) { dt.value = d.data || ''; dt.focus(); }
      return;
    }
    let ev = 'lan-saves-guardar', dados = null, ok = '';
    if (a === 'sav-ligar') { dados = { ligado: !this.sav?.ligado }; ok = this.sav?.ligado ? 'Troca automática desligada.' : 'Troca automática ligada: vale da próxima virada da vez do PS5.'; }
    else if (a === 'sav-combo') dados = { combo: !this.sav?.combo };
    else if (a === 'sav-geral') { dados = { geral: val('sav-geral') }; ok = 'Save geral guardado.'; }
    else if (a === 'sav-guardar') {
      const conta = val('sav-conta').toLowerCase();
      if (!conta) return this.toast('Escreva o nome da conta.', 'warn');
      dados = { conta, data: val('sav-data') };
      ok = `Save de ${conta} guardado.`;
    } else if (a === 'sav-tirar') { dados = { conta: d.conta, remover: true }; ok = `${d.conta} saiu da lista (o save dele continua no PS5).`; }
    else if (a === 'sav-parar') { ev = 'lan-saves-parar'; dados = {}; ok = 'Troca parada: o controle volta para quem joga.'; }
    else if (a === 'sav-carregar-geral') { ev = 'lan-saves-rodar'; dados = { acao: 'carregar' }; ok = 'Pedido mandado: o PC da casa vai carregar o geral.'; }
    if (!dados) return;
    this.ocupado = true;
    let r;
    try { r = await this.emitir(ev, dados); } finally { this.ocupado = false; }
    if (!r?.ok) return this.toast(r?.erro || 'Não deu agora.', 'error', 7000);
    this.sav = r;
    this.renderAba('saves');
    if (ok) this.toast(ok, 'success', 5000);
  }

  async transferir(d) {
    const para = (this.transf?.para || '').trim().toLowerCase();
    if (!para) {
      this.$('[name="transf-para"]')?.focus();
      return this.toast('Escreva para quem vai o horário (ou toque em quem está na sala).', 'warn');
    }
    if (this.ocupado) return;
    this.ocupado = true;
    let r;
    try {
      r = await this.emitir('lan-transferir', { maquina: d.m, conta: d.conta, inicio: Number(d.inicio), fim: Number(d.fim), para });
    } finally {
      this.ocupado = false;
    }
    if (!r?.ok) return this.toast(r?.erro || 'Não deu para transferir.', 'error', 7000);
    this.transf = null;
    this.toast(`${r.horas > 1 ? `${r.horas} horas` : 'O horário'} do ${r.maquina} de ${r.de} ${r.horas > 1 ? 'passaram' : 'passou'} para ${r.para}.`, 'success', 6000);
    this.carregar();
  }

  saldoDe(conta) {
    return this.painel?.bancoHoras?.saldos?.find((s) => s.conta === conta)?.horas ?? 0;
  }

  textoHoras() {
    const p = this.$('#lanadm-hrs-explica');
    if (!p) return;
    const conta = this.hrs.conta.trim().toLowerCase();
    const n = this.hrs.n;
    if (!conta) {
      p.textContent = 'Escreva o nome da conta ou toque em quem está na sala.';
      return;
    }
    const tem = this.saldoDe(conta);
    p.textContent = `${conta} tem ${tem} h no banco. Pondo ${n} h, fica com ${tem + n} h${tem >= n ? `; tirando, fica com ${tem - n} h` : ''}.`;
  }

  renderBanco() {
    const b = this.painel?.bancoHoras;
    const box = this.$('#lanadm-saldos');
    if (box) {
      const lista = b?.saldos || [];
      box.innerHTML = lista.length
        ? `<ul class="lanadm-lista">${lista.map((x) => `<li>
            <span class="lanadm-nome"><b>${esc(x.conta)}</b><small>${x.horas} h no banco${x.comprando ? ` · comprando ${x.comprando} h agora` : ''}</small></span>
            <button type="button" class="ghost-btn small" data-acao="hrs-conta" data-conta="${esc(x.conta)}">Escolher</button>
          </li>`).join('')}</ul>`
        : `<small class="lanadm-nada">${b ? 'Ninguém tem horas no banco ainda.' : 'Carregando…'}</small>`;
    }
    const mv = this.$('#lanadm-movs');
    if (mv) {
      const nomes = { compra: 'comprou', dono: 'você pôs', 'dono-tirou': 'você tirou', usou: 'marcou na agenda', desmarcou: 'desmarcou (voltou)' };
      const quando = (ms) => `${diaDe(ms) === diaDe(this.agoraDe()) ? 'hoje' : new Date(ms).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO })} ${hora(ms)}`;
      const lista = b?.movimentos || [];
      mv.innerHTML = lista.length
        ? `<ul class="lanadm-lista">${lista.map((m) => `<li><span class="lanadm-nome"><b>${esc(m.conta)}</b> ${nomes[m.motivo] || m.motivo} <b>${m.delta > 0 ? '+' : '−'}${Math.abs(m.delta)} h</b><small>${quando(m.quando)}</small></span></li>`).join('')}</ul>`
        : '<small class="lanadm-nada">Nenhum movimento ainda.</small>';
    }
    this.textoHoras();
  }

  async darHoras(sinal) {
    const conta = this.hrs.conta.trim().toLowerCase();
    if (!conta) {
      this.$('#lanadm-hrs-conta')?.focus();
      return this.toast('Escreva o nome da conta (ou toque em quem está na sala).', 'warn');
    }
    if (this.ocupado) return;
    this.ocupado = true;
    let r;
    try {
      r = await this.emitir('lan-horas', { conta, horas: sinal * this.hrs.n });
    } finally {
      this.ocupado = false;
    }
    if (!r?.ok) return this.toast(r?.erro || 'Não deu agora.', 'error', 7000);
    this.toast(`${r.horas > 0 ? `${r.horas} h para` : `${-r.horas} h tiradas de`} ${r.conta}: agora tem ${r.saldo} h no banco.`, 'success', 6000);
    this.carregar();
  }

  htmlAgenda() {
    const sala = this.roomDe() || '';
    const link = `${location.origin}/lan?sala=${encodeURIComponent(sala)}`;
    const atalhos = `<div class="lanadm-link">
        <span>${icon('link', 16)}</span>
        <input readonly value="${esc(link)}" aria-label="Link da página de aluguel">
        <button type="button" class="secondary small" data-acao="copiar" data-link="${esc(link)}">${icon('copy', 14)} Copiar</button>
        <a class="secondary small whats-btn" href="https://wa.me/?text=${encodeURIComponent(`Alugue o PC ou o PS5 por hora: ${link}`)}" target="_blank" rel="noopener">WhatsApp</a>
      </div>
      <button type="button" class="secondary block" data-acao="abrir-aluguel">${icon('calendario', 16)} Abrir a página de aluguel</button>`;
    if (!this.cfg().ligada) return this.htmlDesligada('Daqui você vê os horários alugados.');
    if (!this.painel) return `<small class="lanadm-nada">Carregando a agenda…</small>${atalhos}`;
    const agora = this.agoraDe();
    const hoje = diaDe(agora), amanha = diaDe(agora + 86400_000);
    const lista = this.painel.agenda || [];
    let html = '';
    if (!lista.length) html = '<div class="lanadm-vazio"><b>Nenhum horário alugado nas próximas 48 h</b><small>Divulgue o link abaixo para as pessoas reservarem.</small></div>';
    let diaAtual = null;
    for (const a of lista) {
      const d = diaDe(a.inicio);
      if (d !== diaAtual) {
        if (diaAtual) html += '</ul>';
        diaAtual = d;
        const nome = d === hoje ? 'Hoje' : d === amanha ? 'Amanhã' : new Date(a.inicio).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit', timeZone: FUSO });
        html += `<h3 class="lanadm-dia">${nome}</h3><ul class="lanadm-agenda">`;
      }
      const jaEsta = a.inicio <= agora && a.fim > agora;
      const chave = `${a.maquina}|${a.conta}|${a.inicio}`;
      const tr = this.transf?.chave === chave;
      html += `<li class="${jaEsta ? 'agora' : ''}${tr ? ' transferindo' : ''}">
        <span class="lanadm-hora">${hora(a.inicio)}<small>${hora(a.fim)}</small></span>
        <span class="lanadm-tag ${a.maquina}">${MAQ[a.maquina]}</span>
        <span class="lanadm-nome"><b>${esc(a.conta)}</b>${a.jogoNome ? `<small>${esc(a.jogoNome)}</small>` : ''}</span>
        <span class="lanadm-pill ${a.liberado ? 'azul' : a.pacote ? 'roxo' : a.banco ? 'amarelo' : 'verde'}">${jaEsta ? 'Agora · ' : ''}${a.marcada ? 'Marcado' : a.liberado ? 'Liberado' : a.pacote ? 'Pacote' : a.banco ? 'Banco de horas' : 'Pago'}</span>
        ${tr ? '' : `<button type="button" class="ghost-btn small" data-acao="transf-abrir" data-chave="${esc(chave)}">Transferir</button>`}
        ${a.marcada && a.ids?.length && !tr ? `<button type="button" class="ghost-btn small" data-acao="desmarcar" data-ids="${esc(a.ids.join(','))}">Desmarcar</button>` : ''}
        ${tr ? this.htmlTransferir(a) : ''}
      </li>`;
    }
    if (diaAtual) html += '</ul>';
    const pagando = this.painel.pagando || [];
    if (pagando.length) html += `<div class="lanadm-aviso">${icon('moeda', 14)} No pagamento agora: ${pagando.map((p) => `<b>${esc(p.conta)}</b> (${MAQ[p.maquina]}, ${hora(p.inicio)})`).join(', ')}</div>`;
    return `${this.htmlLinhaTempo(48)}${html}<div class="lanadm-sub largo"><span>${icon('link', 14)} Página de aluguel</span>${atalhos}</div>`;
  }

  // o campo de "Transferir" dentro da linha da agenda: para quem (as contas na sala num toque) e confirmar
  htmlTransferir(a) {
    const naSala = (this.painel?.naSala || []).filter((c) => c !== a.conta);
    return `<div class="lanadm-transf">
      <span class="lanadm-transf-tit">Passar ${hora(a.inicio)}–${hora(a.fim)} de <b>${esc(a.conta)}</b> para:</span>
      <div class="lanadm-linha">
        <input name="transf-para" maxlength="20" autocomplete="off" spellcheck="false" placeholder="nome da conta" value="${esc(this.transf.para || '')}">
        <button type="button" class="primary small" data-acao="transf-ok" data-m="${a.maquina}" data-conta="${esc(a.conta)}" data-inicio="${a.inicio}" data-fim="${a.fim}">Transferir</button>
        <button type="button" class="ghost-btn small" data-acao="transf-fechar">Cancelar</button>
      </div>
      ${naSala.length ? `<div class="lanadm-contas"><small>Na sala agora:</small>${naSala.map((c) => `<button type="button" class="lanadm-conta" data-acao="transf-conta" data-conta="${esc(c)}" aria-pressed="${this.transf.para === c}">${esc(c)}</button>`).join('')}</div>` : ''}
    </div>`;
  }

  htmlAjustes() {
    const c = this.cfg();
    const horas = (de, ate, sel, f) => Array.from({ length: ate - de + 1 }, (_, i) => de + i).map((h) => `<option value="${h}"${h === sel ? ' selected' : ''}>${f(h)}</option>`).join('');
    const max = this.painel?.testeMax || 30;
    const p = this.painel;
    const precos = !p
      ? '<small class="lanadm-nada">Carregando…</small>'
      : !p.stripe
        ? '<div class="lanadm-aviso">Pagamento desligado: falta a chave da Stripe (STRIPE_KEY) no servidor. Os horários aparecem, mas ninguém consegue pagar.</div>'
        : `<div class="lanadm-precos">
            <div><span>Hora na agenda</span><b>${dinheiro(p.precos?.hora)}</b></div>
            <div><span>Jogar agora (a hora)</span><b>${dinheiro(p.precos?.agora)}</b></div>
          </div>
          <small class="lanadm-dica">Os preços são os dos produtos no painel da Stripe; mudou lá, o servidor pega depois de reiniciar.</small>`;
    return `<div class="lanadm-bloco">
        <h3>${icon('relogio', 16)} Horário de aluguel</h3>
        <small class="lanadm-dica">As horas que aparecem para reservar (horário de Brasília).</small>
        <div class="lanadm-horas">
          <label>Abre às<select name="abre">${horas(0, 23, c.abre, hh)}</select></label>
          <label>Fecha às<select name="fecha">${horas(1, 24, c.fecha, (h) => (h === 24 ? '00:00 (meia-noite)' : hh(h)))}</select></label>
        </div>
      </div>
      <div class="lanadm-bloco">
        <h3>${icon('gamepad', 16)} Teste grátis</h3>
        <small class="lanadm-dica">Quanto tempo cada pessoa joga de graça, uma vez só (por conta e por internet), com a máquina sem ninguém alugado.</small>
        <div class="lanadm-stepper">
          <button type="button" class="icon-btn" data-acao="teste-menos" aria-label="Menos um minuto"${c.testeMin <= 0 ? ' disabled' : ''}>${icon('menos', 20)}</button>
          <div class="lanadm-stepper-valor"><b id="lanadm-teste-val">${c.testeMin || 'Sem'}</b><small id="lanadm-teste-un">${c.testeMin ? (c.testeMin === 1 ? 'minuto' : 'minutos') : 'teste grátis'}</small></div>
          <button type="button" class="icon-btn" data-acao="teste-mais" aria-label="Mais um minuto"${c.testeMin >= max ? ' disabled' : ''}>${icon('mais', 20)}</button>
        </div>
        <div class="lanadm-chips centro">${TESTE_PRESETS.map((n) => `<button type="button" data-acao="teste-def" data-n="${n}" aria-pressed="${c.testeMin === n}">${n ? `${n} min` : 'Desligado'}</button>`).join('')}</div>
      </div>
      <div class="lanadm-bloco">
        <h3>${icon('link', 16)} Aviso do teste grátis (webhook)</h3>
        <small class="lanadm-dica">Quando o teste de alguém começa e acaba, o servidor manda um POST com JSON para este endereço (a sua ferramenta de mensagens, para mandar a promoção). Vai a conta, o nome do Instagram de quem veio pelo link com <b>&amp;ig={{nome}}</b>, a máquina, se já pagou e o link de aluguel.</small>
        <div class="lanadm-linha">
          <input name="webhook" type="url" maxlength="490" autocomplete="off" spellcheck="false" placeholder="https://…" value="${esc(this.webhookRascunho ?? p?.webhook ?? '')}">
          <button type="button" class="secondary small" data-acao="webhook-salvar">Salvar</button>
          <button type="button" class="ghost-btn small" data-acao="webhook-testar"${p?.webhook ? '' : ' disabled'}>Testar</button>
        </div>
      </div>
      <div class="lanadm-bloco">
        <h3>${icon('moeda', 16)} Preços</h3>
        ${precos}
      </div>
      <div class="lanadm-bloco">
        <h3>${icon('users', 16)} Quem já usou o teste grátis</h3>
        <small class="lanadm-dica">Dê outro teste a quem pediu (a pessoa volta a jogar de graça uma vez).</small>
        <div class="lanadm-linha">
          <input name="teste-conta" maxlength="20" autocomplete="off" spellcheck="false" placeholder="nome da conta">
          <button type="button" class="secondary small" data-acao="novo-teste-campo">Dar outro teste</button>
        </div>
        <div id="lanadm-testes"></div>
      </div>
      <div class="lanadm-bloco">
        <h3>${icon('users', 16)} WhatsApp para promoções</h3>
        <small class="lanadm-dica">Quem testou e não alugou na hora pode deixar o número para receber aviso de promoção.</small>
        <div id="lanadm-whats"></div>
      </div>`;
  }

  renderTestes() {
    const box = this.$('#lanadm-testes');
    if (!box) return;
    const lista = this.painel?.testes || [];
    const agora = this.agoraDe();
    box.innerHTML = lista.length
      ? `<ul class="lanadm-lista">${lista.map((t) => `<li>
          <span class="lanadm-nome"><b>${esc(t.conta)}</b>${t.instagram ? ` · <span title="Nome do Instagram (veio pelo link da campanha)">IG: ${esc(t.instagram)}</span>` : ''} · ${t.correndo ? '<em>testando agora</em>' : `usou ${diaDe(t.fim) === diaDe(agora) ? 'hoje' : new Date(t.fim).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO })} às ${hora(t.fim)}`}</span>
          <button type="button" class="ghost-btn small" data-acao="novo-teste" data-conta="${esc(t.conta)}">Dar outro</button>
        </li>`).join('')}</ul>`
      : `<small class="lanadm-nada">${this.painel ? 'Ninguém usou ainda.' : 'Carregando…'}</small>`;
    const whats = this.$('#lanadm-whats');
    if (!whats) return;
    const nums = this.painel?.whatsapp || [];
    whats.innerHTML = nums.length
      ? `<ul class="lanadm-lista">${nums.map((w) => `<li${this.chamouEm(w.numero, w.criado) ? ' class="chamado"' : ''}>
          <span class="lanadm-nome"><b>${esc(w.conta)}</b> · ${esc(w.numero)}${this.textoChamou(w.numero, w.criado)}</span>
          ${this.botaoChamar(w.numero, `https://wa.me/55${esc(w.numero)}`, w.criado, 'Abrir')}
        </li>`).join('')}</ul>`
      : `<small class="lanadm-nada">${this.painel ? 'Ninguém deixou ainda.' : 'Carregando…'}</small>`;
  }

  // o contador e a barra de cada vez, a cada segundo (sem desenhar a aba de novo)
  passarTempo() {
    if (!this.aberto) return;
    const agora = this.agoraDe();
    for (const b of this.el.querySelectorAll('b[data-fim]')) b.textContent = falta(Number(b.dataset.fim) - agora);
    for (const i of this.el.querySelectorAll('.lanadm-barra i')) {
      const ini = Number(i.dataset.ini), fim = Number(i.dataset.fim);
      i.style.width = `${Math.min(100, Math.max(0, ((agora - ini) / Math.max(1, fim - ini)) * 100))}%`;
    }
  }

  // ---------------------------------------------------------------- ações
  async acao(a, d) {
    if (a === 'ligar') return this.ligar(true);
    if (a.startsWith('sav-')) return this.acaoSaves(a, d);
    if (a === 'transf-abrir' || a === 'transf-fechar' || a === 'transf-conta') {
      if (a === 'transf-abrir') this.transf = { chave: d.chave, para: '' };
      else if (a === 'transf-fechar') this.transf = null;
      else this.transf.para = d.conta;
      this.renderAba('agenda');
      if (this.transf) setTimeout(() => this.$('[name="transf-para"]')?.focus(), 0);
      return;
    }
    if (a === 'transf-ok') return this.transferir(d);
    if (a.startsWith('cx-')) return this.acaoCaixa(a, d);
    if (a.startsWith('hi-')) return this.acaoHistorico(a, d);
    if (a === 'jog-per') {
      this.perJog = d.per;
      return this.renderAba('jogadores');
    }
    if (a === 'lib-maquina') {
      this.lib.maquina = d.m;
      for (const b of this.el.querySelectorAll('[data-acao="lib-maquina"]')) b.setAttribute('aria-pressed', String(b.dataset.m === d.m));
      if (d.m === 'pc') this.carregarJogos();
      this.renderJogo();
      this.renderHorasMarcar();
      return this.textoLiberar();
    }
    if (a === 'lib-tempo') {
      this.lib.tempo = d.tempo;
      for (const b of this.el.querySelectorAll('[data-acao="lib-tempo"]')) b.setAttribute('aria-pressed', String(b.dataset.tempo === d.tempo));
      const outro = this.$('[name="lib-outro"]');
      if (outro) outro.value = '';
      outro?.parentElement.classList.remove('on');
      return this.textoLiberar();
    }
    if (a === 'lib-hora') {
      const h = Number(d.h);
      if (this.lib.horas.has(h)) this.lib.horas.delete(h);
      else this.lib.horas.add(h);
      for (const b of this.el.querySelectorAll('[data-acao="lib-hora"]')) b.setAttribute('aria-pressed', String(this.lib.horas.has(Number(b.dataset.h))));
      return this.textoLiberar();
    }
    if (a === 'lib-quando') {
      this.lib.quando = d.quando;
      return this.renderAba('liberar');
    }
    if (a === 'lib-conta') {
      this.lib.conta = d.conta;
      const campo = this.$('#lanadm-conta');
      if (campo) campo.value = d.conta;
      this.marcarContas();
      return this.textoLiberar();
    }
    if (a === 'liberar-aqui') {
      this.lib.maquina = d.m;
      this.irPara('liberar');
      return setTimeout(() => this.$('#lanadm-conta')?.focus(), 30);
    }
    if (a === 'liberar') return this.liberar();
    if (a === 'pac-maquina') {
      this.pac.maquina = d.m;
      for (const b of this.el.querySelectorAll('[data-acao="pac-maquina"]')) b.setAttribute('aria-pressed', String(b.dataset.m === d.m));
      if (d.m === 'pc') this.carregarJogos();
      this.renderJogo();
      return this.textoPacote();
    }
    if (a === 'pac-conta') {
      this.pac.conta = d.conta;
      const campo = this.$('#lanadm-pac-conta');
      if (campo) campo.value = d.conta;
      this.marcarContas();
      return this.textoPacote();
    }
    if (a === 'pac-gerar') return this.gerarPacote();
    if (a === 'hrs-conta') {
      this.hrs.conta = d.conta;
      const campo = this.$('#lanadm-hrs-conta');
      if (campo) campo.value = d.conta;
      this.marcarContas();
      return this.textoHoras();
    }
    if (a === 'hrs-n') {
      this.hrs.n = Number(d.n);
      for (const b of this.el.querySelectorAll('[data-acao="hrs-n"]')) b.setAttribute('aria-pressed', String(Number(b.dataset.n) === this.hrs.n));
      const outro = this.$('[name="hrs-outro"]');
      if (outro) outro.value = '';
      outro?.parentElement.classList.remove('on');
      return this.textoHoras();
    }
    if (a === 'hrs-dar') return this.darHoras(Number(d.sinal));
    if (a === 'pac-copiar') {
      try {
        await navigator.clipboard.writeText(d.link);
        this.toast('Link do pagamento copiado.', 'success');
      } catch {
        this.toast('Não deu para copiar sozinho: selecione o link e aperte Ctrl+C.', 'warn');
      }
      return;
    }
    if (a === 'abrir-aluguel') {
      this.fechar();
      return this.abrirAluguel?.();
    }
    if (a === 'copiar') {
      try {
        await navigator.clipboard.writeText(d.link);
        this.toast('Link da página de aluguel copiado.', 'success');
      } catch {
        this.$('.lanadm-link input')?.select();
        this.toast('Não deu para copiar sozinho: o link ficou selecionado, aperte Ctrl+C.', 'warn');
      }
      return;
    }
    if (a === 'teste-menos' || a === 'teste-mais' || a === 'teste-def') {
      const max = this.painel?.testeMax || 30;
      const atual = this.cfg().testeMin;
      const n = a === 'teste-def' ? Number(d.n) : Math.min(max, Math.max(0, atual + (a === 'teste-mais' ? 1 : -1)));
      return this.mudarTeste(n);
    }
    if (this.ocupado) return;
    this.ocupado = true;
    try {
      if (a === 'mais') {
        const r = await this.pedirLiberar({ conta: d.conta, maquina: d.m, tempo: d.tempo });
        if (r?.ok) this.toast(`Mais ${textoTempo(d.tempo)} para ${r.conta} no ${r.maquina}.`, 'success');
      } else if (a === 'encerrar') {
        if (!(this.confirmar?.m === d.m && this.confirmar.ate > Date.now())) {
          this.confirmar = { m: d.m, ate: Date.now() + 4000 };
          this.renderAba('agora');
          setTimeout(() => this.renderAba('agora'), 4100);
          return;
        }
        this.confirmar = null;
        const r = await this.emitir('lan-encerrar', { maquina: d.m });
        this.toast(r.ok ? `Vez de ${r.conta} no ${r.maquina} encerrada: a máquina ficou livre.` : r.erro || 'Não deu para encerrar.', r.ok ? 'success' : 'error');
      } else if (a === 'pac-cancelar') {
        // pede um segundo clique (como o encerrar)
        if (!(this.confirmarPac?.id === d.id && this.confirmarPac.ate > Date.now())) {
          this.confirmarPac = { id: d.id, ate: Date.now() + 4000 };
          this.renderPacotes();
          setTimeout(() => this.renderPacotes(), 4100);
          return;
        }
        this.confirmarPac = null;
        const r = await this.emitir('lan-pacote-cancelar', { id: d.id });
        this.toast(r.ok ? `Pacote de ${r.conta} no ${r.maquina} cancelado: as horas ficaram livres e o link parou de valer.` : r.erro || 'Não deu agora.', r.ok ? 'success' : 'error', 7000);
        if (r.ok && this.pacFeito?.id === d.id) {
          this.pacFeito = null;
          this.renderPacLink();
        }
      } else if (a === 'desmarcar') {
        const r = await this.emitir('lan-desmarcar', { ids: String(d.ids || '').split(',') });
        this.toast(r.ok ? `Horário de ${r.conta} no ${r.maquina} desmarcado.` : r.erro || 'Não deu agora.', r.ok ? 'success' : 'error');
      } else if (a === 'tirar-fila') {
        const r = await this.emitir('lan-fila-tirar', { maquina: d.m, conta: d.conta });
        this.toast(r.ok ? `${d.conta} saiu da fila do ${MAQ[d.m]}.` : r.erro || 'Não deu agora.', r.ok ? 'success' : 'error');
      } else if (a === 'cancelar') {
        const r = await this.emitir('lan-cancelar', { id: d.id });
        this.toast(r.ok ? `Tempo liberado para ${r.conta} no ${r.maquina} desfeito.` : r.erro || 'Não deu agora.', r.ok ? 'success' : 'error');
      } else if (a === 'webhook-salvar') {
        const url = (this.$('[name="webhook"]')?.value || '').trim();
        const r = await this.emitir('lan-webhook', { url });
        if (r.ok) this.webhookRascunho = undefined;
        this.toast(r.ok ? (url ? 'Webhook salvo: o aviso vai no começo e no fim de cada teste grátis.' : 'Webhook tirado.') : r.erro || 'Não deu agora.', r.ok ? 'success' : 'error');
      } else if (a === 'webhook-testar') {
        const r = await this.emitir('lan-webhook', { testar: true });
        this.toast(r.ok ? `Exemplo enviado: o endereço respondeu ${r.status}.` : r.erro || (r.status ? `O endereço respondeu ${r.status}.` : 'Não deu agora.'), r.ok ? 'success' : 'error', 7000);
      } else if (a === 'novo-teste' || a === 'novo-teste-campo') {
        const conta = (a === 'novo-teste' ? d.conta : this.$('[name="teste-conta"]')?.value || '').trim().toLowerCase();
        if (!conta) return this.toast('Escreva o nome da conta.', 'warn');
        const r = await this.emitir('lan-novo-teste', { conta });
        this.toast(r.ok ? `${r.conta} pode testar de graça de novo.` : r.erro || 'Não deu agora.', r.ok ? 'success' : 'error');
        if (r.ok && a === 'novo-teste-campo') this.$('[name="teste-conta"]').value = '';
      }
    } finally {
      this.ocupado = false;
    }
    this.carregar();
  }

  async liberar() {
    const conta = this.lib.conta.trim().toLowerCase();
    if (!conta) {
      this.$('#lanadm-conta')?.focus();
      return this.toast('Escreva o nome da conta (ou toque em quem está na sala).', 'warn');
    }
    const b = this.$('#lanadm-liberar');
    if (this.lib.quando === 'marcar') {
      const l = this.lib;
      const blocos = this.blocosMarcar();
      if (!blocos.length) return this.toast('Toque nas horas que a pessoa vai jogar.', 'warn');
      if (b) b.disabled = true;
      // cada bloco de horas seguidas vira uma linha na agenda; um bloco que falhar não desfaz os outros
      const feitos = [], erros = [];
      for (const [h, n] of blocos) {
        const r = await this.emitir('lan-marcar', { conta, maquina: l.maquina, dia: l.dia, hora: h, horas: n, jogo: l.maquina === 'pc' ? l.jogo : '' });
        if (r?.ok) {
          feitos.push(r);
          for (let i = 0; i < n; i++) l.horas.delete(h + i);
        } else erros.push(r?.erro || `Não deu para marcar das ${hh(h)} às ${hh(h + n)}.`);
      }
      if (b) b.disabled = false;
      if (erros.length) this.toast(erros.join(' '), 'error', 9000);
      if (!feitos.length) return this.carregar();
      const r = feitos[0];
      const quando = diaDe(r.inicio) === diaDe(this.agoraDe()) ? 'hoje' : new Date(r.inicio).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO });
      const faixas = feitos.map((x) => `das ${hora(x.inicio)} às ${hora(x.fim)}`).join(', ');
      this.toast(`${r.maquina} marcado para ${r.conta} ${quando} ${faixas}${r.jogoNome ? `, com ${r.jogoNome}` : ''}.`, erros.length ? 'warn' : 'success', 7000);
      if (erros.length) return this.carregar(); // a conta e as horas que falharam ficam, para tentar de novo
      l.conta = '';
      const campo = this.$('#lanadm-conta');
      if (campo) campo.value = '';
      this.marcarContas();
      this.textoLiberar();
      return this.carregar();
    }
    if (b) b.disabled = true;
    const r = await this.pedirLiberar({ conta, maquina: this.lib.maquina, tempo: this.lib.tempo, jogo: this.lib.maquina === 'pc' ? this.lib.jogo : '' });
    if (b) b.disabled = false;
    if (!r?.ok) return;
    const comJogo = r.jogoNome ? `, com ${r.jogoNome}` : '';
    const comeco = r.comecou ? 'Já está na sala: começou agora.' : 'Começa quando a pessoa entrar.';
    this.toast(r.ateNovo
      ? `${r.maquina} liberado para ${r.conta}${comJogo} até alguém novo entrar. ${comeco}`
      : `${r.maquina} liberado para ${r.conta}: ${falta(r.minutosTotal * 60_000)}${comJogo}. ${comeco}`, 'success', 7000);
    this.lib.conta = '';
    const campo = this.$('#lanadm-conta');
    if (campo) campo.value = '';
    this.marcarContas();
    this.textoLiberar();
    this.carregar();
  }

  // o 'lan-liberar' do servidor: horas, minutos ou "até alguém novo"
  async pedirLiberar({ conta, maquina, tempo, jogo = '' }) {
    const ateNovo = tempo === 'novo';
    const minutos = /m$/.test(tempo) ? parseInt(tempo, 10) : 0;
    const r = await this.emitir('lan-liberar', { conta, maquina, horas: minutos || ateNovo ? 0 : Number(tempo), minutos, jogo, ateNovo });
    if (!r?.ok) this.toast(r?.erro || 'Não deu para liberar.', 'error');
    return r;
  }

  // − e + do teste grátis: mostra na hora e guarda depois de meio segundo parado (vários cliques, um pedido só)
  mudarTeste(n) {
    const max = this.painel?.testeMax || 30;
    const sala = this.salaDe();
    if (sala) sala.lanhouse = { ...this.cfg(), testeMin: n };
    const val = this.$('#lanadm-teste-val'), un = this.$('#lanadm-teste-un');
    if (val) val.textContent = n || 'Sem';
    if (un) un.textContent = n ? (n === 1 ? 'minuto' : 'minutos') : 'teste grátis';
    const menos = this.$('[data-acao="teste-menos"]'), mais = this.$('[data-acao="teste-mais"]');
    if (menos) menos.disabled = n <= 0;
    if (mais) mais.disabled = n >= max;
    for (const b of this.el.querySelectorAll('[data-acao="teste-def"]')) b.setAttribute('aria-pressed', String(Number(b.dataset.n) === n));
    this.renderTopo();
    clearTimeout(this.testeTimer);
    this.testeTimer = setTimeout(() => this.salvar({ testeMin: n }, n ? `Teste grátis: ${n} min para cada pessoa.` : 'Teste grátis desligado: só alugando.'), 500);
  }

  ligar(ligada) {
    this.salvar({ ligada }, ligada ? 'Lan house ligada.' : 'Lan house desligada: as telas ficaram livres para todos.');
  }

  async salvar(parcial, ok = 'Lan house atualizada.') {
    const r = await this.emitir('lan-config', { ...this.cfg(), ...parcial });
    if (!r?.ok) {
      this.toast(r?.erro || 'Não deu para salvar.', 'error');
      this.renderTopo();
      return;
    }
    const sala = this.salaDe();
    if (sala) sala.lanhouse = r.lanhouse;
    this.toast(ok, 'success');
    this.render();
    this.carregar();
  }
}

