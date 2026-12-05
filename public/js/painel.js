// Painel do dono no celular (public/painel.html, pedido de 2026-12-04: "um sistema novo para fazer toda a
// configuração direto no celular, na vertical, nesse PWA"). Sem o mundo 3D: entra na sala principal oculto e já
// como dono (server.js 'join' com painel: true; a senha de dono uma vez, depois o passe que o app guarda) e mostra,
// em quatro abas embaixo, o que o dono configura na sala:
//   Lan house  — o mesmo modal da sala (lan-admin.js): Agora, Liberar, Pacote, Horas, Agenda, Jogadores, Saves, Ajustes
//   PC da casa — Empresa → "PC da casa a distância": Tela 1, Tela 2, PC direto, PS5 direto e o "Agora" do PS5
//   Empresa    — o formulário da sala da empresa: nome, logo, comunicado, mapa, ambiente, telas, placar, jogos e senhas
//   Mais       — atalhos (a sala, o /lan, o /jogar), a conexão e sair deste aparelho
// Pensado no iPhone 13 (390 × 844) em pé, instalado na tela de início.
import { LanAdmin } from './lan-admin.js';
import { AoVivo } from './painel-aovivo.js';
import { icon, hydrateIcons } from './icons.js';
import { MAPAS, MAPA_PADRAO } from './mapas-dados.js';
import { DEPARTAMENTOS, IDS_DEPARTAMENTOS, MAX_SALAS, planta, chaveDaTela, rotuloDaTela } from './escritorio.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const params = new URLSearchParams(location.search);
const SALA = String(params.get('sala') || '').trim().slice(0, 40).toLowerCase().replace(/[^a-z0-9-_]/g, '') || 'principal';
const CHAVE = 'sala3d-painel'; // { [sala]: passe de dono } — o app instalado no iPhone não vê o que o Safari guardou
const REMOTO_PC = 'sala3d-remoto-pc';
const TITULOS = { lan: 'Lan house', aovivo: 'Ao vivo', pc: 'PC da casa', empresa: 'Empresa', mais: 'Mais' };

// as mesmas listas do formulário da sala (main.js)
const MODOS = [
  { id: 'lazer', nome: 'Lazer', desc: 'Cinema, parque e todos os jogos' },
  { id: 'escritorio', nome: 'Escritório', desc: 'Uma sala por departamento, ligadas por um corredor' },
];
const JOGOS_DA_SALA = [
  ['parkour', 'Parkour', 'Circuito até o camarote'],
  ['ringue', 'Ringue', 'Luta e socos'],
  ['corrida', 'Pista de corrida', 'Virar carro e dar voltas'],
  ['futebol', 'Futebol de carro', 'Bola gigante, gols e turbo para voar'],
  ['volei', 'Vôlei', 'Na areia, com os bonecos'],
  ['basquete', 'Basquete', 'Arremesso com barra de força'],
  ['boliche', 'Boliche', '2 pistas, até 4 por pista'],
  ['surf', 'Surf', 'Rampas no céu, como no CS'],
  ['matamata', 'Mata-mata', 'Arena com armas no chão (X1)'],
  ['batalha', 'Mata-mata em times', 'Autobots × Decepticons, rodadas; quem cai assiste'],
  ['xadrez', 'Xadrez de bruxo', ''],
  ['dama', 'Dama gigante', ''],
  ['velha', 'Jogo da velha 2', 'Nove velhinhas numa velha só'],
  ['dados', 'Mesa de dados', 'Apostas com moedas'],
  ['poderes', 'Poderes', 'Voar e pulo alto'],
  ['armas', 'Arma da camiseta 22', ''],
  ['criador', 'Criador por voz', 'Segure N e fale: a frase vira arma, no mapa todo'],
  ['pingue', 'Pingue-pongue', 'Salão de jogos do parque; sozinho, contra o robô'],
  ['queimada', 'Queimada', 'Times Azul × Vermelho, com cemitério'],
  ['sinuca', 'Sinuca', 'Bola 8 no salão de jogos, até dois por mesa'],
  ['golfe', 'Minigolfe', '9 buracos com moinho, morros e água'],
  ['truco', 'Truco', 'Truco mineiro em duplas, com os gritos e robôs'],
  ['uno', 'Uno', 'Até 6 na mesa, com robôs'],
  ['vinteum', '21', 'Duelo de 21 com trunfos: conte as cartas, aposte dedos'],
  ['cacheta', 'Cacheta', '2 baralhos, 9 cartas e o curinga do vira, com robôs'],
  ['poker', 'Poker', "Texas Hold'em apostando as moedas, com robôs"],
  ['gincana', 'Gincana', '10 fases estilo Fall Guys e a final dos hexágonos'],
  ['fantasmas', 'Caça-Fantasmas', '12 monstros em 5 casas assombradas, como o Phasmophobia'],
  ['kart', 'Kart', 'Kartódromo com itens, 3 voltas'],
  ['pinta', 'Pinta-território', 'Times pintam o chão com tinta'],
  ['tapa', 'Tapa', 'Y dá um tapa em quem está na frente (não tira vida)'],
  ['tiro', 'Tiro na mesa de cartas', 'De brincadeira: derruba da cadeira, não tira vida'],
];
const TELAS_CINEMA = 4; // as telas de parede do cinema (world.js SLOT_LAYOUT)

const st = {
  tela: 'lan',
  entrou: false,
  sala: null, // a config pública da sala ('sala')
  lan: null, // o estado da lan house ('lan'), só com ela ligada
  lanDif: 0, // relógio do servidor menos o daqui
  users: new Map(), // id -> { name, cam, shares: Map(key -> a tela), streams: Map(streamId -> MediaStream) }
};
let socket = null;

// ------------------------------------------------------------------ guardar o passe de dono
function lerPasses() {
  try { return JSON.parse(localStorage.getItem(CHAVE) || '{}') || {}; } catch { return {}; }
}
const passeGuardado = () => lerPasses()[SALA] || null;
function guardarPasse(passe) {
  const p = lerPasses();
  if (passe) p[SALA] = passe;
  else delete p[SALA];
  try { localStorage.setItem(CHAVE, JSON.stringify(p)); } catch { /* modo privado: pede a senha a cada abertura */ }
}

// ------------------------------------------------------------------ avisos
function toast(text, kind = 'info', ms = 4200) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  const c = kind === 'warn' ? 'var(--warn)' : kind === 'error' ? 'var(--danger)' : null;
  el.innerHTML = `<span class="tdot"${c ? ` style="--c:${c}"` : ''}></span><span></span>`;
  el.lastChild.textContent = text;
  const fechar = () => {
    if (el.classList.contains('out')) return;
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  };
  el.addEventListener('click', fechar);
  $('#toasts').appendChild(el);
  while ($('#toasts').children.length > 3) $('#toasts').firstElementChild.remove();
  setTimeout(fechar, ms);
}

// ------------------------------------------------------------------ a lan house (o modal da sala, aqui como aba)
const lanAdmin = new LanAdmin({
  socket: () => socket,
  sala: () => st.sala,
  lan: () => st.lan,
  agora: () => Date.now() + st.lanDif,
  room: () => SALA,
  toast,
  abrirAluguel: () => window.open('/lan', '_blank'),
});
// o modal se fecha sozinho no Esc e no "abrir o aluguel": aqui ele é a aba, só sai trocando de aba
const fecharLan = lanAdmin.fechar.bind(lanAdmin);
lanAdmin.fechar = () => { if (st.tela !== 'lan') fecharLan(); };

// ------------------------------------------------------------------ Ao vivo (painel-aovivo.js)
const aoVivo = new AoVivo({ socket: () => socket, users: () => st.users, toast });

// ------------------------------------------------------------------ abas de baixo
function irPara(tela) {
  if (!TITULOS[tela]) return;
  const antes = st.tela;
  st.tela = tela;
  for (const b of $$('[data-ir]')) b.setAttribute('aria-selected', String(b.dataset.ir === tela));
  for (const s of $$('[data-tela]')) s.hidden = s.dataset.tela !== tela;
  $('#pn-titulo').textContent = TITULOS[tela];
  document.body.dataset.pnTela = tela;
  if (antes === 'lan' && tela !== 'lan') fecharLan();
  if (tela === 'lan' && st.entrou && !lanAdmin.aberto) lanAdmin.abrir();
  if (tela === 'pc') { carregarPcsRemotos(); carregarPs5Remoto(); }
  if (tela === 'empresa') preencherConfig();
  if (tela === 'aovivo') aoVivo.render();
  if (tela !== 'aovivo') aoVivo.fechar();
  $(`[data-tela="${tela}"]`)?.scrollTo?.({ top: 0 });
  try { sessionStorage.setItem('sala3d-painel-aba', tela); } catch { /* sem armazenamento */ }
}
for (const b of $$('[data-ir]')) b.addEventListener('click', () => (b.dataset.ir === st.tela ? $(`[data-tela="${st.tela}"]`)?.scrollTo?.({ top: 0, behavior: 'smooth' }) : irPara(b.dataset.ir)));

// ------------------------------------------------------------------ entrar
function mostrarLogin(erro = '') {
  st.entrou = false;
  $('#pn-app').hidden = true;
  $('#pn-login').hidden = false;
  $('#pn-login-erro').textContent = erro;
  $('#pn-login-btn').disabled = false;
  $('#pn-login-btn').textContent = 'Entrar';
  fecharLan();
}
function mostrarApp() {
  $('#pn-login').hidden = true;
  $('#pn-app').hidden = false;
}

// iPhone no Safari (fora do app instalado): a dica de pôr na tela de início
const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const instalado = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches;
$('#pn-instalar').hidden = !ios || instalado;

function conectar() {
  if (socket) return socket;
  socket = window.io({ transports: ['websocket', 'polling'], tryAllTransports: true, reconnectionDelay: 1000, reconnectionDelayMax: 8000 });
  socket.on('connect', () => {
    conexao('ok');
    // reconectou (o iPhone derruba a conexão com o app em segundo plano): entra de novo com o passe
    const passe = passeGuardado();
    if (passe) entrar({ donoPasse: passe });
  });
  socket.on('disconnect', () => { st.entrou = false; conexao('caiu'); });
  socket.io.on('reconnect_attempt', () => conexao('voltando'));
  ouvir(socket);
  return socket;
}

let entrando = false;
function entrar(credencial, { doFormulario = false } = {}) {
  if (!socket?.connected || entrando) return;
  entrando = true;
  socket.emit('join', { room: SALA, name: 'Painel do dono', color: '#6ee7c8', painel: true, proto: 2, ...credencial }, (data) => {
    entrando = false;
    if (!data?.selfId) {
      const erros = {
        vencido: 'A senha de dono mudou. Entre com a nova.',
        'sem-dono': 'Esta sala ainda não tem dono. Crie a senha de dono na sala (Empresa) primeiro.',
        dono: data?.texto || 'Senha de dono errada.',
      };
      if (data?.erro === 'vencido') guardarPasse(null);
      if (doFormulario || data?.erro === 'vencido' || data?.erro === 'sem-dono' || !st.entrou) mostrarLogin(erros[data?.erro] || 'Não deu para entrar agora. Tente de novo.');
      return;
    }
    if (data.donoPasse) guardarPasse(data.donoPasse);
    st.entrou = true;
    st.users = new Map((data.users || []).filter((u) => !u.oculto).map((u) => [u.id, usuario(u)]));
    aoVivo.conectar(data.selfId);
    aplicarSala(data.sala);
    aplicarLan(data.lan);
    mostrarApp();
    conexao('ok');
    if (st.tela === 'lan') lanAdmin.abrir();
    else lanAdmin.atualizar();
    if (st.tela === 'pc') { carregarPcsRemotos(); carregarPs5Remoto(); } else carregarPcsRemotos();
    if (doFormulario) $('#pn-login-form').reset();
  });
}

$('#pn-login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const senha = e.currentTarget.elements.senha.value;
  if (!senha) return;
  $('#pn-login-erro').textContent = '';
  $('#pn-login-btn').disabled = true;
  $('#pn-login-btn').textContent = 'Entrando…';
  e.currentTarget.elements.senha.blur();
  conectar();
  const ir = () => entrar({ donoSenha: senha }, { doFormulario: true });
  if (socket.connected) ir();
  else socket.once('connect', () => setTimeout(ir, 0)); // o 'connect' de cima não entra: ainda sem passe
  setTimeout(() => {
    if (!st.entrou && !$('#pn-login').hidden && $('#pn-login-btn').disabled) mostrarLogin('O servidor não respondeu. Confira a internet e tente de novo.');
  }, 15_000);
});

$('#pn-sair').addEventListener('click', () => {
  guardarPasse(null);
  st.entrou = false;
  socket?.disconnect();
  socket = null;
  mostrarLogin('');
  // recomeça do zero (a conexão de imagem, rtc.js, ficava presa à conexão antiga)
  setTimeout(() => location.reload(), 50);
});

// ------------------------------------------------------------------ conexão
function conexao(estado) {
  const el = $('#pn-conexao');
  el.dataset.estado = estado;
  document.body.classList.toggle('pn-off', estado !== 'ok');
  const txt = { ok: 'Conectado à sala', caiu: 'Sem conexão — tentando de novo…', voltando: 'Reconectando…' }[estado] || '';
  el.lastElementChild.textContent = txt;
  $('#pn-info-conexao').textContent = `${txt}${estado === 'ok' ? ` · sala ${SALA}` : ''}`;
}
// voltou para o app (o iPhone suspende a página em segundo plano): reconecta na hora, sem esperar a próxima tentativa
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !socket) return;
  if (!socket.connected) socket.connect();
  else if (st.entrou) {
    lanAdmin.carregar?.();
    if (st.tela === 'pc') { carregarPcsRemotos(); carregarPs5Remoto(); }
  }
});

// ------------------------------------------------------------------ o que chega da sala
const usuario = (u) => ({ name: u.name, cam: u.cam || null, shares: new Map((u.shares || []).map((sh) => [sh.key, { ...sh }])), streams: new Map() });
function ouvir(s) {
  s.on('sala', (cfg) => aplicarSala(cfg));
  s.on('lan', (e) => aplicarLan(e));
  s.on('user-joined', (u) => {
    if (u?.oculto) return;
    st.users.set(u.id, usuario(u));
    aoVivo.entrou(u.id);
    if (st.tela === 'pc') carregarPcsRemotos();
  });
  s.on('user-left', ({ id } = {}) => {
    if (!st.users.delete(id)) return;
    aoVivo.saiu(id);
    if (st.tela === 'pc') carregarPcsRemotos();
  });
  s.on('user-update', (m = {}) => {
    const { id, name, oculto } = m;
    const u = st.users.get(id);
    // o Visitante do /jogar fez o login: passa a contar (ainda sem telas)
    if (!u && oculto === false) {
      st.users.set(id, { name: name || '', cam: null, shares: new Map(), streams: new Map() });
      return aoVivo.entrou(id);
    }
    if (u && name) u.name = name;
    if (u && 'cam' in m) u.cam = m.cam || null;
  });
  s.on('share-update', (m = {}) => {
    const { id, key, gone } = m;
    const u = st.users.get(id);
    if (!u || typeof key !== 'string') return;
    if (gone) u.shares.delete(key);
    else u.shares.set(key, { ...u.shares.get(key), ...m, superficie: m.superficie ?? u.shares.get(key)?.superficie ?? null });
    aoVivo.mudou(id, key, !!gone);
    renderRemoto();
  });
  // a volta do "Mexer" (o modo jogo): a vibração e o cursor do jogo de quem compartilha
  s.on('controle-volta', (m) => aoVivo.volta(m));
  s.on('hub-mudou', () => { if (st.tela === 'pc') carregarPcsRemotos(); });
  // a resposta do PC da casa a um pedido daqui (o mesmo 'tela-resposta' da sala, com jogo: true)
  s.on('tela-resposta', ({ de, ok, texto, jogo } = {}) => {
    const quem = jogo ? `PC de ${de}` : `/tela ${de}`;
    toast(`${quem}: ${texto}`, ok ? 'success' : 'warn', 7000);
    if (jogo) remotoResposta(ok, texto, de);
  });
  s.on('lan-novo', (m) => { if (m?.nome) toast(`${m.nome} chegou para o teste grátis.`, 'info', 6000); });
}

function aplicarLan(e) {
  st.lan = e?.ligada ? e : null;
  if (typeof e?.agora === 'number') st.lanDif = e.agora - Date.now();
  lanAdmin.atualizar();
}

function aplicarSala(cfg) {
  if (!cfg) return;
  st.sala = cfg;
  lanAdmin.atualizar();
  renderResumo();
  preencherConfig();
}

// ================================================================== Empresa
const form = $('#sala-config');
let formSujo = false; // o dono está mexendo: o que chega do servidor não apaga
let logoNovo; // undefined = não mexeu; '' = tirar; data URL = novo
const jogoLigado = (j) => st.sala?.jogos?.[j] !== false;
const modoEscritorio = (cfg = st.sala) => cfg?.modulo === 'escritorio' && cfg.departamentos?.length > 0;

function sujar(sim = true) {
  formSujo = sim;
  $('#pn-salvar').classList.toggle('sujo', sim);
  $('#empresa-dot').hidden = !sim;
}

function renderResumo() {
  const cfg = st.sala;
  if (!cfg) return;
  const amb = modoEscritorio() ? `Escritório (${cfg.departamentos.map((d) => DEPARTAMENTOS[d]?.nome || d).join(', ')})` : 'Lazer';
  const desligados = JOGOS_DA_SALA.filter(([j]) => !jogoLigado(j)).length;
  $('#sala-resumo').innerHTML = `<div class="sala-chip">${icon('predio', 18)}<span>
    <b>${esc(cfg.empresa || 'Sem nome de empresa')}</b>
    <small>Mapa: ${esc((MAPAS[cfg.mapa] || MAPAS[MAPA_PADRAO]).nome)} · ${esc(amb)} · ${desligados ? `${desligados} ${desligados === 1 ? 'jogo desligado' : 'jogos desligados'}` : 'todos os jogos ligados'}${cfg.temSenha ? ' · com senha' : ''}</small>
  </span></div>`;
  $('#entrada-status').textContent = cfg.temSenha ? 'Ligada: quem chega pelo link precisa digitar a senha.' : 'Sala aberta: qualquer um com o link entra.';
  $('#entrada-salvar').textContent = cfg.temSenha ? 'Trocar' : 'Pôr senha';
  $('#entrada-tirar').hidden = !cfg.temSenha;
  $('#gestor-status').textContent = cfg.temGestor ? 'Ligada: quem entra com ela vira gestor e recebe os alertas.' : 'Sem senha: só você (o dono) recebe os alertas da equipe.';
  $('#gestor-salvar').textContent = cfg.temGestor ? 'Trocar' : 'Criar';
  $('#gestor-tirar').hidden = !cfg.temGestor;
}

function preencherConfig(forcar = false) {
  const cfg = st.sala;
  if (!cfg || (formSujo && !forcar)) return;
  const f = form.elements;
  f.empresa.value = cfg.empresa || '';
  logoNovo = undefined;
  mostrarPreviaLogo(cfg.logo || '');
  f.aviso.value = cfg.aviso || '';
  f.privacidade.checked = cfg.privacidade !== false;
  f.listada.checked = cfg.listada !== false;
  $('#sala-mapas').innerHTML = Object.entries(MAPAS).map(([id, m]) => `<label class="modulo mapa-op" style="--c:${m.cor}">
      <input type="radio" name="mapa" value="${id}"${(MAPAS[cfg.mapa] ? cfg.mapa : MAPA_PADRAO) === id ? ' checked' : ''}>
      <b>${esc(m.nome)}</b><small>${esc(m.desc)}</small>
    </label>`).join('');
  $('#sala-modulos').innerHTML = MODOS.map((a) => `<label class="modulo">
      <input type="radio" name="modulo" value="${a.id}"${(cfg.modulo || 'lazer') === a.id ? ' checked' : ''}>
      <b>${a.nome}</b><small>${a.desc}</small>
    </label>`).join('');
  $('#sala-deptos').innerHTML = IDS_DEPARTAMENTOS.map((id) => {
    const d = DEPARTAMENTOS[id];
    return `<label class="toggle-row compact depto">
      <span><b><i class="mon-cor" style="--c:${d.cor}"></i>${esc(d.nome)}</b><small>${esc(d.descricao)}</small></span>
      <input type="checkbox" class="switch" value="${id}"${cfg.departamentos?.includes(id) ? ' checked' : ''}>
    </label>`;
  }).join('');
  // o valor guardado (no escritório, a sala esconde parkour e ringue, mas o que foi escolhido fica)
  $('#sala-jogos').innerHTML = JOGOS_DA_SALA.map(([j, nome, desc]) => `<label class="toggle-row compact">
      <span><b>${nome}</b>${desc ? `<small>${desc}</small>` : ''}</span>
      <input type="checkbox" class="switch" value="${j}"${jogoLigado(j) ? ' checked' : ''}>
    </label>`).join('');
  const placar = cfg.placar || { titulo: '', itens: [] };
  f.placarTitulo.value = placar.titulo || '';
  $('#placar-linhas').innerHTML = '';
  for (const it of placar.itens || []) linhaDoPlacar(it);
  mostrarEditorDoPlacar();
  $('#paginas-linhas').innerHTML = '';
  for (const [chave, url] of Object.entries(cfg.paginas || {})) linhaDePagina(chave, url);
  sujar(false);
}

// o que aparece no formulário depende do modo e dos departamentos marcados
function mostrarEditorDoPlacar() {
  const escritorio = form.querySelector('[name="modulo"]:checked')?.value === 'escritorio';
  $('#sala-deptos').hidden = !escritorio;
  $('#deptos-hint').hidden = !escritorio;
  $('#placar-editor').hidden = !(escritorio && $('#sala-deptos input[value="comercial"]')?.checked);
  $('#campo-privacidade').hidden = !escritorio;
}
$('#sala-modulos').addEventListener('change', mostrarEditorDoPlacar);
$('#sala-deptos').addEventListener('change', (e) => {
  if (e.target.checked && $$('#sala-deptos input:checked').length > MAX_SALAS) {
    e.target.checked = false;
    toast(`O prédio tem lugar para ${MAX_SALAS} departamentos. Desmarque um para pôr este.`, 'warn', 5000);
  }
  mostrarEditorDoPlacar();
});

// ---- páginas fixas nas telas: as telas de parede do ambiente marcado no formulário (sem os monitores dos postos)
function telasParaPagina() {
  const escritorio = form.querySelector('[name="modulo"]:checked')?.value === 'escritorio';
  const deptos = $$('#sala-deptos input:checked').map((i) => i.value);
  if (escritorio && deptos.length) {
    const p = planta(deptos);
    const lista = [];
    for (let i = 0; i < p.telasParede; i++) {
      const chave = chaveDaTela(p, i);
      if (chave) lista.push({ chave, nome: rotuloDaTela(p, i) });
    }
    return lista;
  }
  return Array.from({ length: TELAS_CINEMA }, (_, i) => ({ chave: chaveDaTela(null, i), nome: `Cinema · Tela ${i + 1}` }));
}
function linhaDePagina(chave = '', url = '') {
  const lista = $('#paginas-linhas');
  if (lista.children.length >= 24) return;
  const telas = telasParaPagina();
  if (chave && !telas.some((t) => t.chave === chave)) telas.push({ chave, nome: `${chave} (fora do ambiente atual)` });
  const div = document.createElement('div');
  div.className = 'pagina-linha';
  div.innerHTML = `<select name="ptela" aria-label="Tela">${telas.map((t) => `<option value="${esc(t.chave)}">${esc(t.nome)}</option>`).join('')}</select>
    <input name="purl" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="500" placeholder="https://…">
    <button type="button" class="icon-btn" data-remover aria-label="Tirar a página">${icon('x', 14)}</button>`;
  if (chave) div.querySelector('select').value = chave;
  div.querySelector('input').value = url;
  lista.appendChild(div);
}
$('#pagina-add').addEventListener('click', () => {
  linhaDePagina();
  sujar();
  $('#paginas-linhas').lastElementChild?.querySelector('input')?.focus();
});
$('#paginas-linhas').addEventListener('click', (e) => {
  if (!e.target.closest('[data-remover]')) return;
  e.target.closest('.pagina-linha').remove();
  sujar();
});
// texto que não parece endereço vira pesquisa no Google (como na sala)
function enderecoDigitado(texto) {
  const s = String(texto || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^localhost(:\d+)?([/?#]\S*)?$/i.test(s)) return `http://${s}`;
  if (/^[\p{L}\p{N}_-]+(\.[\p{L}\p{N}_-]+)+(:\d+)?([/?#]\S*)?$/iu.test(s)) return `https://${s}`;
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}
// a sala é https: página http seria bloqueada (conteúdo misto)
const paraIframe = (url) => (url && location.protocol === 'https:' ? url.replace(/^http:/i, 'https:') : url);
function lerPaginas() {
  const saida = {};
  for (const l of $$('#paginas-linhas .pagina-linha')) {
    const url = paraIframe(enderecoDigitado(l.querySelector('[name="purl"]').value));
    if (url) saida[l.querySelector('[name="ptela"]').value] = url;
  }
  return saida;
}

// ---- placar de metas (Sala Comercial)
function linhaDoPlacar(it = { nome: '', valor: '', meta: '' }) {
  const lista = $('#placar-linhas');
  if (lista.children.length >= 12) return;
  const div = document.createElement('div');
  div.className = 'placar-linha';
  div.innerHTML = `<input name="pnome" maxlength="24" placeholder="Nome">
    <input name="pvalor" type="number" inputmode="decimal" min="0" step="any" placeholder="Vendido">
    <input name="pmeta" type="number" inputmode="decimal" min="0" step="any" placeholder="Meta">
    <button type="button" class="icon-btn" data-remover aria-label="Tirar do placar">${icon('x', 14)}</button>`;
  div.querySelector('[name="pnome"]').value = it.nome || '';
  div.querySelector('[name="pvalor"]').value = it.valor === '' ? '' : it.valor;
  div.querySelector('[name="pmeta"]').value = it.meta === '' ? '' : it.meta;
  lista.appendChild(div);
}
$('#placar-add').addEventListener('click', () => {
  linhaDoPlacar();
  sujar();
  $('#placar-linhas').lastElementChild?.querySelector('input')?.focus();
});
$('#placar-linhas').addEventListener('click', (e) => {
  if (!e.target.closest('[data-remover]')) return;
  e.target.closest('.placar-linha').remove();
  sujar();
});
const lerPlacar = () => ({
  titulo: form.elements.placarTitulo.value.trim(),
  itens: $$('#placar-linhas .placar-linha').map((l) => ({
    nome: l.querySelector('[name="pnome"]').value.trim(),
    valor: Number(l.querySelector('[name="pvalor"]').value) || 0,
    meta: Number(l.querySelector('[name="pmeta"]').value) || 0,
  })).filter((it) => it.nome),
});

// ---- logo
function mostrarPreviaLogo(src) {
  $('#logo-prev').innerHTML = src ? `<img src="${esc(src)}" alt="Logo">` : '<small>Sem logo</small>';
  $('#logo-clear').hidden = !src;
}
// reduz para caber em 512 px (e no banco): WebP mantém o fundo transparente; o Safari não faz WebP no canvas: PNG
function reduzirLogo(img) {
  for (const lado of [512, 384, 256, 192]) {
    const k = Math.min(1, lado / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.width * k));
    c.height = Math.max(1, Math.round(img.height * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let url = c.toDataURL('image/webp', 0.9);
    if (!url.startsWith('data:image/webp')) url = c.toDataURL('image/png');
    if (url.length < 150_000) return url;
  }
  return null;
}
$('#logo-pick').addEventListener('click', () => $('#logo-file').click());
$('#logo-file').addEventListener('change', (e) => {
  const arq = e.target.files?.[0];
  e.target.value = '';
  if (!arq) return;
  const url = URL.createObjectURL(arq);
  const img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    const dados = reduzirLogo(img);
    if (!dados) return toast('Essa imagem ficou grande demais. Tente um PNG mais simples.', 'error');
    logoNovo = dados;
    sujar();
    mostrarPreviaLogo(dados);
    toast('Logo pronto. Toque em “Salvar para todos” para aplicar.', 'info', 4000);
  };
  img.onerror = () => toast('Não deu para abrir essa imagem.', 'error');
  img.src = url;
});
$('#logo-clear').addEventListener('click', () => {
  logoNovo = '';
  sujar();
  mostrarPreviaLogo('');
});

// ---- salvar
// as senhas têm botão próprio: digitar nelas não segura a config que chega dos outros
form.addEventListener('input', (e) => { if (e.target.type !== 'password') sujar(); });
form.addEventListener('change', (e) => { if (e.target.type !== 'password' && e.target.type !== 'file') sujar(); });
form.addEventListener('click', (e) => {
  const b = e.target.closest('[data-todos]');
  if (!b) return;
  $$('#sala-jogos input').forEach((i) => { i.checked = b.dataset.todos === '1'; });
  sujar();
});
const emitir = (ev, dados) => new Promise((res) => {
  if (!socket?.connected || !st.entrou) return res({ ok: false, erro: 'Sem conexão com a sala agora.' });
  const t = setTimeout(() => res({ ok: false, erro: 'O servidor não respondeu. Tente de novo.' }), 15_000);
  socket.emit(ev, dados, (r) => { clearTimeout(t); res(r || { ok: false }); });
});
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = form.querySelector('.sala-salvar');
  const cfg = {
    empresa: form.elements.empresa.value.trim(),
    modulo: form.querySelector('[name="modulo"]:checked')?.value || 'lazer',
    mapa: form.querySelector('[name="mapa"]:checked')?.value || MAPA_PADRAO,
    departamentos: $$('#sala-deptos input:checked').map((i) => i.value),
    jogos: Object.fromEntries($$('#sala-jogos input').map((i) => [i.value, i.checked])),
    placar: lerPlacar(),
    paginas: lerPaginas(),
    aviso: form.elements.aviso.value.trim(),
    ...(logoNovo !== undefined ? { logo: logoNovo } : {}),
    privacidade: form.elements.privacidade.checked,
    listada: form.elements.listada.checked,
    // a lan house não vai daqui (tem o 'lan-config' dela): sem o campo, o servidor mantém
  };
  btn.disabled = true;
  btn.textContent = 'Salvando…';
  const r = await emitir('sala-config', cfg);
  btn.disabled = false;
  btn.textContent = 'Salvar para todos';
  if (!r?.ok) return toast(r?.erro || 'Não deu para salvar.', 'error');
  logoNovo = undefined;
  sujar(false);
  toast('Sala atualizada para todo mundo.', 'success');
});

// ---- senhas (valem na hora, sem o "Salvar para todos")
async function mudarSenha(ev, dados, campo, ok) {
  const r = await emitir(ev, dados);
  if (!r?.ok) return toast(r?.erro || 'Não deu para mudar a senha.', 'error');
  form.elements[campo].value = '';
  if (r.passe) guardarPasse(r.passe);
  toast(ok, 'success', 6000);
}
$('#entrada-salvar').addEventListener('click', () => {
  const senha = form.elements.entrada.value;
  if (senha.length < 4) return toast('A senha da sala precisa ter pelo menos 4 caracteres.', 'warn');
  mudarSenha('sala-entrada', { senha }, 'entrada', 'Senha da sala ligada. Mande a senha junto com o convite.');
});
$('#entrada-tirar').addEventListener('click', () => mudarSenha('sala-entrada', { senha: '' }, 'entrada', 'Senha tirada: a sala está aberta.'));
$('#gestor-salvar').addEventListener('click', () => {
  const senha = form.elements.gestorSenha.value;
  if (senha.length < 4) return toast('A senha de gestor precisa ter pelo menos 4 caracteres.', 'warn');
  mudarSenha('sala-gestor-senha', { senha }, 'gestorSenha', 'Senha de gestor pronta. Passe para os gestores.');
});
$('#gestor-tirar').addEventListener('click', () => mudarSenha('sala-gestor-senha', { senha: '' }, 'gestorSenha', 'Senha de gestor tirada.'));
$('#sala-trocar').addEventListener('click', () => {
  const nova = form.elements.nova.value;
  if (nova.length < 6) return toast('A senha de dono precisa ter pelo menos 6 caracteres.', 'warn');
  mudarSenha('sala-senha', { nova }, 'nova', 'Senha de dono trocada. Os outros aparelhos vão pedir a nova.');
});
// Enter nos campos de senha aperta o botão ao lado, não o "Salvar para todos"
for (const [campo, botao] of [['entrada', '#entrada-salvar'], ['gestorSenha', '#gestor-salvar'], ['nova', '#sala-trocar']]) {
  form.elements[campo].addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    $(botao).click();
  });
}

// ================================================================== PC da casa a distância
let remotoEsperando = null; // o pedido mandado, até a resposta do PC (ou 3 min: o PS5 tenta até 6 vezes)
const NOME_REMOTO = { tela: 'a Tela 1', tela2: 'a Tela 2', pc: 'o PC direto', ps5: 'o PS5 direto' };
async function carregarPcsRemotos() {
  if (!st.entrou) return;
  const r = await emitir('hub-pcs', null);
  const sel = $('#remoto-pc');
  if (!r?.ok) {
    sel.innerHTML = '<option value="">Sem resposta da sala</option>';
    return renderRemoto();
  }
  let lembrado = null;
  try { lembrado = localStorage.getItem(REMOTO_PC); } catch { /* sem armazenamento */ }
  const antes = sel.value || lembrado;
  const pcs = r.pcs.filter((p) => !p.eu);
  sel.innerHTML = pcs.length
    ? pcs.map((p) => `<option value="${esc(p.nick)}">${esc(p.nick)}</option>`).join('')
    : '<option value="">Nenhum PC liberado na sala agora</option>';
  if (pcs.some((p) => p.nick === antes)) sel.value = antes;
  renderRemoto();
}
// o que o PC escolhido tem no ar agora (pelas telas dele na sala)
function renderRemoto() {
  const nick = $('#remoto-pc').value;
  const dono = nick ? [...st.users.values()].find((u) => u.name === nick) : null;
  const telas = dono ? [...dono.shares.values()] : [];
  const ps5 = telas.some((sh) => sh.superficie === 'ps5' || sh.titulo === 'PS5');
  const monitores = telas.filter((sh) => sh.superficie === 'monitor').length;
  const linhaPs5 = document.querySelector('.remoto-linha:has([data-remoto="ps5"])');
  linhaPs5?.classList.toggle('no-ar', ps5);
  for (const b of $$('[data-remoto]')) if (!remotoEsperando) b.disabled = !nick;
  $('#pc-dot').hidden = !(ps5 || monitores);
  $('#remoto-noar').textContent = !nick ? 'Libere o PC da casa: nele, mande uma vez “/tela liberar” no chat, com a sala aberta.'
    : ps5 || monitores ? `No ar agora: ${[monitores && (monitores > 1 ? `${monitores} telas do PC` : 'a tela do PC'), ps5 && 'o PS5'].filter(Boolean).join(' e ')}.`
    : 'Nada deste PC no ar agora.';
}
document.querySelector('.pn-remoto').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-remoto]');
  if (!b || b.disabled) return;
  const nick = $('#remoto-pc').value;
  if (!nick) return;
  const { remoto: maquina, acao } = b.dataset;
  const r = await emitir('hub-remoto', { nick, maquina, acao });
  if (!r?.ok) {
    const erros = { dono: 'Só o dono da sala manda no PC da casa.', ninguem: `${nick} não está mais na sala (ou deixou de atender o /tela).` };
    $('#remoto-status').textContent = `✕ ${erros[r?.erro] || r?.erro || 'Não deu para mandar o pedido.'}`;
    return carregarPcsRemotos();
  }
  clearTimeout(remotoEsperando?.t);
  remotoEsperando = { t: setTimeout(() => {
    remotoEsperando = null;
    renderRemoto();
    $('#remoto-status').textContent = `O PC de ${nick} não respondeu em 3 min (a sala está aberta lá?).`;
  }, 180_000) };
  for (const x of $$('[data-remoto]')) x.disabled = true;
  $('#remoto-status').textContent = `${acao === 'parar' ? 'Tirando' : 'Ligando'} ${NOME_REMOTO[maquina]} no PC de ${nick}…${maquina === 'ps5' && acao !== 'parar' ? ' (o PS5 pode levar até 1 min para acordar)' : ''}`;
});
$('#remoto-pc').addEventListener('change', (e) => {
  try { localStorage.setItem(REMOTO_PC, e.target.value); } catch { /* sem armazenamento */ }
  remotoPs5 = null;
  renderRemoto();
  carregarPs5Remoto();
});
function remotoResposta(ok, texto, de) {
  if (!remotoEsperando) return;
  clearTimeout(remotoEsperando.t);
  remotoEsperando = null;
  renderRemoto();
  $('#remoto-status').textContent = `${ok ? '✓' : '✕'} PC de ${de}: ${texto}`;
}
setInterval(() => {
  if (st.tela !== 'pc' || document.hidden || !st.entrou) return;
  carregarPcsRemotos();
  carregarPs5Remoto();
}, 5000);

// ---- o "Agora" do PS5 direto de longe (o mesmo da Empresa na sala)
let remotoPs5 = null;
let remotoPs5Ocupado = false;
let remotoPs5Volume = false;
async function carregarPs5Remoto() {
  const nick = $('#remoto-pc').value;
  if (!st.entrou || !nick || remotoPs5Ocupado) return;
  const r = await emitir('hub-ps5', { nick });
  if (remotoPs5Ocupado || $('#remoto-pc').value !== nick) return;
  remotoPs5 = r?.ok ? r.estado || null : null;
  renderRemotoPs5();
}
function renderRemotoPs5() {
  const caixa = $('#remoto-ps5');
  const e = remotoPs5;
  if (!e?.noAr) { caixa.hidden = true; caixa.innerHTML = ''; return; }
  if (remotoPs5Volume) return; // desenhar de novo soltaria o volume do dedo
  caixa.hidden = false;
  const pil = (txt, cor) => `<span class="remoto-pil" style="--c:${cor}">${esc(txt)}</span>`;
  const des = e.conectado && !remotoPs5Ocupado ? '' : ' disabled';
  const livre = remotoPs5Ocupado ? ' disabled' : '';
  const linha = (ic, titulo, extra, texto, botoes) => `<div class="remoto-linha"><span class="sala-bloco-ic">${icon(ic, 16)}</span><span><b>${titulo}${extra}</b><small>${texto}</small></span><span class="remoto-acoes">${botoes}</span></div>`;
  const btn = (acao, rotulo, primario = false, desliga = livre) => `<button type="button" class="${primario ? 'primary' : 'secondary'} small" data-rps5="${acao}"${desliga}>${rotulo}</button>`;
  const partes = [];
  partes.push(linha('console', 'PS5', pil(e.fase || 'no ar', e.jogando ? '#4ade80' : '#60a5fa'), esc(e.resolucao || (e.naSala ? '' : 'entrando na sala…')), btn('dormir', 'Pôr em repouso', false, des)));
  if (e.volume != null) {
    partes.push(`<div class="remoto-linha"><span class="sala-bloco-ic">${icon('volume', 16)}</span><span><b>Volume do PS5</b><small>O que se ouve no PC da casa.</small>
      <span class="remoto-vol"><input type="range" id="remoto-ps5-vol" min="0" max="100" step="1" value="${Number(e.volume) || 0}" aria-label="Volume do PS5"${livre}><output>${Number(e.volume) || 0}%</output></span></span></div>`);
  }
  if (e.dublagem) {
    const d = e.dublagem;
    const p = d.estado === 'ligado' ? pil('ligada', '#4ade80') : d.estado === 'abrindo' ? pil('abrindo', '#fbbf24') : d.estado === 'erro' ? pil('erro', '#f87171') : '';
    partes.push(linha('mic', 'Dublagem', p, `${d.resumo ? `<b>${esc(d.resumo)}</b><br>` : ''}Lê as legendas do PS5 e fala em português.`,
      btn('dublagem', d.ligada ? 'Desligar' : d.estado === 'erro' ? 'Tentar de novo' : 'Ligar', !d.ligada)));
  }
  if (e.somPc?.ligado) {
    partes.push(linha('volume', 'Som do PC', pil('ligado', '#4ade80'), 'Para ligar ou parar, precisa de alguém no PC da casa.',
      btn('som-pc-abafar', e.somPc.abafar ? 'Abaixar na voz: sim' : 'Abaixar na voz: não')));
  }
  partes.push(linha('console', 'Botão PS travado', e.psTravado ? pil('ligado', '#4ade80') : '', 'O PS de quem joga não chega ao PS5. Daqui, o "Apertar PS" funciona.',
    btn('ps-apertar', 'Apertar PS', false, des) + btn('ps-travar', e.psTravado ? 'Destravar' : 'Travar', !e.psTravado)));
  partes.push(linha('console', 'Create e Options travados', e.menuTravado ? pil('ligado', '#4ade80') : '', 'Ninguém pausa nem abre o menu do jogo. Daqui, os botões funcionam.',
    btn('create-apertar', 'Create', false, des) + btn('options-apertar', 'Options', false, des) + btn('menu-travar', e.menuTravado ? 'Destravar' : 'Travar', !e.menuTravado)));
  if (e.lossless != null) {
    partes.push(linha('monitores', 'Lossless para todos', e.lossless ? pil('ligado', '#4ade80') : '', 'Dobra o PS5 de 30 para 60 e todos recebem pelo OBS.',
      btn('ls-todos', e.lossless ? 'Imagem direta' : 'Ligar', !e.lossless)));
  }
  caixa.innerHTML = `<p class="remoto-ps5-tit">PS5 direto agora</p>${partes.join('')}`;
}
const NOME_ACAO_PS5 = {
  dormir: 'Pondo o PS5 em repouso', dublagem: 'Mudando a dublagem', 'som-pc-abafar': 'Mudando o som do PC', 'ps-travar': 'Mudando o botão PS',
  'ps-apertar': 'Apertando o PS', 'menu-travar': 'Mudando o Create e o Options', 'create-apertar': 'Apertando o Create',
  'options-apertar': 'Apertando o Options', 'ls-todos': 'Mudando o Lossless para todos (pode levar até 1 min)', volume: 'Mudando o volume',
};
async function acaoPs5Remoto(acao, valor) {
  const nick = $('#remoto-pc').value;
  if (!nick || remotoPs5Ocupado) return;
  remotoPs5Ocupado = true;
  if (acao !== 'volume') renderRemotoPs5();
  $('#remoto-status').textContent = `${NOME_ACAO_PS5[acao] || 'Mandando'} no PC de ${nick}…`;
  // o servidor espera o PC até 60 s no Lossless: aqui um pouco mais
  const r = await new Promise((res) => {
    if (!socket?.connected) return res({ ok: false });
    const t = setTimeout(() => res({ ok: false, erro: 'sem-resposta' }), acao === 'ls-todos' ? 70_000 : 20_000);
    socket.emit('hub-ps5', { nick, acao, valor }, (x) => { clearTimeout(t); res(x || { ok: false }); });
  });
  remotoPs5Ocupado = false;
  if (!r?.ok) {
    const erros = { dono: 'Só quem tem a empresa (a senha de dono) manda no PC da casa.', ninguem: `${nick} não está mais na sala (ou deixou de atender o /tela).`, 'sem-resposta': `O PC de ${nick} não respondeu (a sala está aberta lá?).` };
    $('#remoto-status').textContent = `✕ ${erros[r?.erro] || 'Não deu para mandar o pedido.'}`;
  } else {
    $('#remoto-status').textContent = r.falha ? `✕ PC de ${nick}: ${r.falha}` : `✓ PC de ${nick}: feito.`;
    remotoPs5 = r.estado || remotoPs5;
  }
  renderRemotoPs5();
}
$('#remoto-ps5').addEventListener('click', (e) => {
  const b = e.target.closest('[data-rps5]');
  if (b && !b.disabled) acaoPs5Remoto(b.dataset.rps5);
});
$('#remoto-ps5').addEventListener('pointerdown', (e) => { if (e.target.id === 'remoto-ps5-vol') remotoPs5Volume = true; });
addEventListener('pointerup', () => { remotoPs5Volume = false; });
addEventListener('pointercancel', () => { remotoPs5Volume = false; });
$('#remoto-ps5').addEventListener('input', (e) => {
  if (e.target.id === 'remoto-ps5-vol') e.target.nextElementSibling.textContent = `${e.target.value}%`;
});
$('#remoto-ps5').addEventListener('change', (e) => {
  remotoPs5Volume = false;
  if (e.target.id === 'remoto-ps5-vol') acaoPs5Remoto('volume', Number(e.target.value));
});

// ================================================================== começo
// o teclado do iPhone: a tela de login fica na parte visível acima dele (e encolhe o que não é o campo)
function acompanharTeclado() {
  const vv = window.visualViewport;
  if (!vv) return;
  const raiz = document.documentElement.style;
  raiz.setProperty('--pn-vv-h', `${vv.height}px`);
  raiz.setProperty('--pn-vv-top', `${vv.offsetTop}px`);
  document.body.classList.toggle('pn-teclado', innerHeight - vv.height > 120);
}
window.visualViewport?.addEventListener('resize', acompanharTeclado);
window.visualViewport?.addEventListener('scroll', acompanharTeclado);
acompanharTeclado();
hydrateIcons();
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(() => {});
{
  let aba = 'lan';
  try { aba = sessionStorage.getItem('sala3d-painel-aba') || params.get('aba') || 'lan'; } catch { /* sem armazenamento */ }
  irPara(TITULOS[aba] ? aba : 'lan');
}
if (passeGuardado()) {
  // já entrou neste aparelho: abre direto no app e entra com o passe assim que conectar
  mostrarApp();
  conexao('voltando');
  conectar();
} else {
  mostrarLogin('');
  setTimeout(() => $('#pn-login-form').elements.senha.focus(), 200);
}
