// Lan house do dono (pedido de 2026-11-29): um botão próprio na barra de baixo, ao lado do Menu, só para o dono
// da sala, abre este modal (antes era uma seção dentro da "Empresa"). Quatro abas:
//   Agora   — PS5 e PC: de quem é a vez, quanto falta, +15 min / +1 h e encerrar; a fila (tirar alguém) e quem
//             está pagando agora
//   Liberar — tempo sem pagar para uma conta (as que estão na sala num clique), máquina, jogo do PC e tempo;
//             o liberado que ainda espera a pessoa entrar (desfazer)
//   Agenda  — as próximas 48 h e o link da página de aluguel (copiar, WhatsApp)
//   Ajustes — horário, minutos do teste grátis (− e +; 0 desliga), preços da Stripe e dar outro teste a alguém
// O estado ao vivo vem do 'lan' (o mesmo que todo mundo recebe); o resto, do 'lan-painel' (só o dono). Ligar,
// horário e teste grátis valem na hora ('lan-config'), sem o "Salvar para todos" da Empresa.
import { icon, hydrateIcons } from './icons.js';

const MAQ = { ps5: 'PS5', pc: 'PC' };
const ORDEM = ['ps5', 'pc'];
const FUSO = 'America/Sao_Paulo';
const TESTE_PRESETS = [0, 1, 2, 3, 5, 10, 15];
// o "Tempo" do Liberar: 'novo' é sem fim (até alguém novo chegar para testar), 'Nm' minutos, o resto horas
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
    this.lib = { conta: '', maquina: 'ps5', jogo: '', tempo: '1', quando: 'entrar', dia: '', hora: -1 };
    this.jogos = null; // os jogos do PC da casa (para o Liberar no PC)
    this.testeTimer = 0;
    this.ocupado = false;

    this.$('#lanadm-fechar').addEventListener('click', () => this.fechar());
    this.el.addEventListener('click', (e) => { if (e.target === this.el) this.fechar(); });
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.aberto) return;
      e.stopImmediatePropagation();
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
      }
    });
    this.$('.lanadm-corpo').addEventListener('change', (e) => {
      const n = e.target.name;
      if (n === 'jogo') this.lib.jogo = e.target.value;
      else if (n === 'marca-dia' || n === 'marca-hora') {
        this.lib[n === 'marca-dia' ? 'dia' : 'hora'] = n === 'marca-dia' ? e.target.value : Number(e.target.value);
        this.textoLiberar();
      } else if (n === 'abre' || n === 'fecha') this.salvar({ [n]: Number(e.target.value) });
    });
    this.$('.lanadm-corpo').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      if (e.target.name === 'conta') { e.preventDefault(); this.liberar(); }
      if (e.target.name === 'teste-conta') { e.preventDefault(); this.acao('novo-teste', { conta: e.target.value }); }
    });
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
    setTimeout(() => this.$(`[data-aba="${this.aba}"]`)?.focus(), 30);
  }

  fechar() {
    this.el.hidden = true;
    clearInterval(this.relogio);
    clearInterval(this.recarga);
  }

  irPara(aba) {
    this.aba = aba;
    for (const b of this.el.querySelectorAll('[data-aba]')) b.setAttribute('aria-selected', String(b.dataset.aba === aba));
    for (const s of this.el.querySelectorAll('[data-aba-corpo]')) s.hidden = s.dataset.abaCorpo !== aba;
    this.renderAba(aba);
    if (aba === 'liberar' && this.lib.maquina === 'pc') this.carregarJogos();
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
    this.renderAba('agenda');
    this.renderContas();
    this.renderEsperando();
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
    if (this.aba === 'liberar') this.renderJogo();
  }

  // ---------------------------------------------------------------- desenho
  render() {
    this.renderTopo();
    this.irPara(this.aba);
    for (const a of ['agora', 'liberar', 'agenda', 'ajustes']) if (a !== this.aba) this.renderAba(a);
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
      this.textoLiberar();
    } else if (aba === 'agenda') s.innerHTML = this.htmlAgenda();
    else if (aba === 'ajustes') {
      s.innerHTML = this.htmlAjustes();
      this.renderTestes();
    }
    hydrateIcons(s);
    if (aba === 'agora') this.passarTempo();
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
    const prox = (this.painel?.agenda || []).filter((a) => a.inicio > agora).length;
    return `<div class="lanadm-stats">
        <div><b>${ocupadas}<small>/2</small></b><span>máquinas em uso</span></div>
        <div><b>${naFila}</b><span>na fila</span></div>
        <div><b>${this.painel ? prox : '…'}</b><span>horários nas próximas 48 h</span></div>
      </div>
      <div class="lanadm-maqs">${ORDEM.map((m) => this.htmlMaquina(m, e, agora)).join('')}</div>`;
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
      l.hora = Number(new Date(prox).toLocaleString('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: FUSO }));
    }
    const dias = Array.from({ length: 15 }, (_, i) => agora + i * 86400_000).map((ms, i) => {
      const d = diaDe(ms);
      const nome = i === 0 ? 'Hoje' : i === 1 ? 'Amanhã' : new Date(ms).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: FUSO });
      return `<option value="${d}"${d === l.dia ? ' selected' : ''}>${esc(nome)}</option>`;
    }).join('');
    const horasSel = Array.from({ length: 24 }, (_, h) => `<option value="${h}"${h === l.hora ? ' selected' : ''}>${hh(h)}</option>`).join('');
    // no "Dia e hora" só valem as horas inteiras
    const tempos = marcar ? TEMPOS.filter(([v]) => /^\d+$/.test(v)) : TEMPOS;
    if (marcar && !/^\d+$/.test(l.tempo)) l.tempo = '1';
    return `<div class="lanadm-form">
      <div class="lanadm-campo">
        <span class="lanadm-rot">Quando</span>
        <div class="lanadm-seg">
          <button type="button" data-acao="lib-quando" data-quando="entrar" aria-pressed="${!marcar}">${icon('play', 16)} Quando entrar</button>
          <button type="button" data-acao="lib-quando" data-quando="marcar" aria-pressed="${marcar}">${icon('calendario', 16)} Dia e hora</button>
        </div>
      </div>
      ${marcar ? `<div class="lanadm-horas">
        <label>Dia<select name="marca-dia">${dias}</select></label>
        <label>Às<select name="marca-hora">${horasSel}</select></label>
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
      <div class="lanadm-campo">
        <span class="lanadm-rot">Tempo</span>
        <div class="lanadm-chips">${tempos.map(([v, t]) => `<button type="button" data-acao="lib-tempo" data-tempo="${v}" aria-pressed="${l.tempo === v}"${v === 'novo' ? ' class="largo"' : ''}>${t}</button>`).join('')}</div>
      </div>
      <p class="lanadm-explica" id="lanadm-explica"></p>
      <button type="button" class="primary block" data-acao="liberar" id="lanadm-liberar">${icon('play', 16)} Liberar sem pagar</button>
    </div>
    <div class="lanadm-sub largo">
      <span>${icon('relogio', 14)} Esperando a pessoa entrar</span>
      <div id="lanadm-esperando"><small class="lanadm-nada">Carregando…</small></div>
    </div>`;
  }

  // as contas na sala agora, num clique (a escolhida fica marcada)
  renderContas() {
    const box = this.$('#lanadm-contas');
    if (!box) return;
    const contas = this.painel?.naSala || [];
    box.innerHTML = contas.length
      ? `<small>Na sala agora:</small>${contas.map((c) => `<button type="button" class="lanadm-conta" data-acao="lib-conta" data-conta="${esc(c)}">${esc(c)}</button>`).join('')}`
      : '<small>Ninguém com conta na sala agora. A pessoa precisa ter entrado uma vez (no /jogar basta o nome).</small>';
    this.marcarContas();
  }
  marcarContas() {
    const atual = this.lib.conta.trim().toLowerCase();
    for (const b of this.el.querySelectorAll('.lanadm-conta')) b.setAttribute('aria-pressed', String(b.dataset.conta === atual));
  }

  renderJogo() {
    const box = this.$('#lanadm-jogo');
    if (!box) return;
    box.hidden = this.lib.maquina !== 'pc';
    if (box.hidden) return;
    const jogos = this.jogos;
    box.innerHTML = `<label for="lanadm-jogo-sel">Jogo que abre sozinho no PC</label>
      <select id="lanadm-jogo-sel" name="jogo"${jogos ? '' : ' disabled'}>
        <option value="">${jogos ? 'Nenhum: só a tela do PC' : 'Carregando os jogos do PC…'}</option>
        ${(jogos || []).map((j) => `<option value="${esc(j.id)}"${j.id === this.lib.jogo ? ' selected' : ''}>${esc(j.nome)}</option>`).join('')}
      </select>`;
  }

  textoLiberar() {
    const p = this.$('#lanadm-explica');
    if (!p) return;
    const l = this.lib;
    const conta = l.conta.trim() || 'a conta';
    const b = this.$('#lanadm-liberar');
    if (l.quando === 'marcar') {
      const n = Number(l.tempo) || 1;
      const nomeDia = l.dia === diaDe(this.agoraDe()) ? 'hoje' : l.dia === diaDe(this.agoraDe() + 86400_000) ? 'amanhã' : `no dia ${l.dia.split('-').reverse().slice(0, 2).join('/')}`;
      p.textContent = `${conta} fica com o ${MAQ[l.maquina]} ${nomeDia} das ${hh(l.hora)} às ${hh((l.hora + n) % 24 || 24)}, sem pagar. O horário fica travado na agenda e a vez começa sozinha na hora marcada.`;
      if (b) b.lastChild.textContent = l.conta.trim() ? ` Marcar para ${l.conta.trim()}` : ' Marcar horário';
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
      html += `<li class="${jaEsta ? 'agora' : ''}">
        <span class="lanadm-hora">${hora(a.inicio)}<small>${hora(a.fim)}</small></span>
        <span class="lanadm-tag ${a.maquina}">${MAQ[a.maquina]}</span>
        <span class="lanadm-nome"><b>${esc(a.conta)}</b>${a.jogoNome ? `<small>${esc(a.jogoNome)}</small>` : ''}</span>
        <span class="lanadm-pill ${a.liberado ? 'azul' : 'verde'}">${jaEsta ? 'Agora · ' : ''}${a.marcada ? 'Marcado' : a.liberado ? 'Liberado' : 'Pago'}</span>
        ${a.marcada && a.ids?.length ? `<button type="button" class="ghost-btn small" data-acao="desmarcar" data-ids="${esc(a.ids.join(','))}">Desmarcar</button>` : ''}
      </li>`;
    }
    if (diaAtual) html += '</ul>';
    const pagando = this.painel.pagando || [];
    if (pagando.length) html += `<div class="lanadm-aviso">${icon('moeda', 14)} No pagamento agora: ${pagando.map((p) => `<b>${esc(p.conta)}</b> (${MAQ[p.maquina]}, ${hora(p.inicio)})`).join(', ')}</div>`;
    return `${html}<div class="lanadm-sub largo"><span>${icon('link', 14)} Página de aluguel</span>${atalhos}</div>`;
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
          <span class="lanadm-nome"><b>${esc(t.conta)}</b> · ${t.correndo ? '<em>testando agora</em>' : `usou ${diaDe(t.fim) === diaDe(agora) ? 'hoje' : new Date(t.fim).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO })} às ${hora(t.fim)}`}</span>
          <button type="button" class="ghost-btn small" data-acao="novo-teste" data-conta="${esc(t.conta)}">Dar outro</button>
        </li>`).join('')}</ul>`
      : `<small class="lanadm-nada">${this.painel ? 'Ninguém usou ainda.' : 'Carregando…'}</small>`;
    const whats = this.$('#lanadm-whats');
    if (!whats) return;
    const nums = this.painel?.whatsapp || [];
    whats.innerHTML = nums.length
      ? `<ul class="lanadm-lista">${nums.map((w) => `<li>
          <span class="lanadm-nome"><b>${esc(w.conta)}</b> · ${esc(w.numero)}</span>
          <a class="ghost-btn small" href="https://wa.me/55${esc(w.numero)}" target="_blank" rel="noopener">Abrir</a>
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
    if (a === 'lib-maquina') {
      this.lib.maquina = d.m;
      for (const b of this.el.querySelectorAll('[data-acao="lib-maquina"]')) b.setAttribute('aria-pressed', String(b.dataset.m === d.m));
      if (d.m === 'pc') this.carregarJogos();
      this.renderJogo();
      return this.textoLiberar();
    }
    if (a === 'lib-tempo') {
      this.lib.tempo = d.tempo;
      for (const b of this.el.querySelectorAll('[data-acao="lib-tempo"]')) b.setAttribute('aria-pressed', String(b.dataset.tempo === d.tempo));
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
      } else if (a === 'desmarcar') {
        const r = await this.emitir('lan-desmarcar', { ids: String(d.ids || '').split(',') });
        this.toast(r.ok ? `Horário de ${r.conta} no ${r.maquina} desmarcado.` : r.erro || 'Não deu agora.', r.ok ? 'success' : 'error');
      } else if (a === 'tirar-fila') {
        const r = await this.emitir('lan-fila-tirar', { maquina: d.m, conta: d.conta });
        this.toast(r.ok ? `${d.conta} saiu da fila do ${MAQ[d.m]}.` : r.erro || 'Não deu agora.', r.ok ? 'success' : 'error');
      } else if (a === 'cancelar') {
        const r = await this.emitir('lan-cancelar', { id: d.id });
        this.toast(r.ok ? `Tempo liberado para ${r.conta} no ${r.maquina} desfeito.` : r.erro || 'Não deu agora.', r.ok ? 'success' : 'error');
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
      if (b) b.disabled = true;
      const r = await this.emitir('lan-marcar', { conta, maquina: l.maquina, dia: l.dia, hora: l.hora, horas: Number(l.tempo) || 1, jogo: l.maquina === 'pc' ? l.jogo : '' });
      if (b) b.disabled = false;
      if (!r?.ok) return this.toast(r?.erro || 'Não deu para marcar.', 'error');
      const quando = diaDe(r.inicio) === diaDe(this.agoraDe()) ? 'hoje' : new Date(r.inicio).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: FUSO });
      this.toast(`${r.maquina} marcado para ${r.conta} ${quando} das ${hora(r.inicio)} às ${hora(r.fim)}${r.jogoNome ? `, com ${r.jogoNome}` : ''}.`, 'success', 7000);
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

