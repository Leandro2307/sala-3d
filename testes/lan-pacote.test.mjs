// Pacote com desconto (pedido de 2026-12-01: dois clientes querem alugar o PS5 para zerar o GTA 6): o dono monta o
// mesmo horário vários dias seguidos para uma conta, com 20% de desconto, e manda o link (cartão parcelado ou Pix).
// As horas ficam seguras enquanto o link vale; pago, viram horas pagas. A Stripe aqui é de mentira (fetch trocado).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HORA = 3600_000;
const DIA = 86400_000;
const MIN = 60_000;
const AGORA = Date.UTC(2026, 11, 1, 15, 0); // 12:00 de 01/12 em Brasília

async function montar(t, { semParcelar = false, fila = null, abre = 8 } = {}) {
  const real = { fetch: globalThis.fetch, now: Date.now, env: { ...process.env }, log: console.log, warn: console.warn };
  const rel = { agora: AGORA };
  Date.now = () => rel.agora;
  console.log = () => {};
  console.warn = () => {};
  process.env.STRIPE_KEY = 'rk_test_mentira';
  process.env.LAN_SEGREDO = 'segredo';
  t.after(() => {
    globalThis.fetch = real.fetch;
    Date.now = real.now;
    process.env = real.env;
    console.log = real.log;
    console.warn = real.warn;
  });

  const sessoes = new Map();
  const pedidos = [];
  const resp = (status, j) => ({ ok: status < 400, status, json: async () => j });
  globalThis.fetch = async (url, op = {}) => {
    if (!String(url).startsWith('https://api.stripe.com/')) return real.fetch(url, op);
    const caminho = String(url).split('/v1/')[1];
    if (caminho.startsWith('products/')) return resp(200, { name: 'Hora', default_price: { id: 'price_1', type: 'one_time', unit_amount: 1000, currency: 'brl' } });
    if (caminho === 'checkout/sessions') {
      const corpo = Object.fromEntries(new URLSearchParams(op.body));
      if (semParcelar && corpo['payment_method_options[card][installments][enabled]']) return resp(400, { error: { message: 'Installments are not available for this account.' } });
      pedidos.push(corpo);
      const s = { id: `cs_test_pacote0000${sessoes.size + 1}`, url: `https://checkout.stripe.com/p${sessoes.size + 1}`, status: 'open', payment_status: 'unpaid', expires_at: Number(corpo.expires_at) };
      sessoes.set(s.id, s);
      return resp(200, { ...s });
    }
    const [, , idUrl, acao] = caminho.split('/');
    const id = idUrl.split('?')[0];
    const s = sessoes.get(id);
    if (acao === 'expire') {
      if (s.status !== 'open') return resp(400, { error: { message: 'not open' } });
      s.status = 'expired';
    }
    return resp(200, { ...s });
  };

  const guardadas = new Map();
  const banco = {
    lerReservas: async () => [...guardadas.values()].map((r) => ({ ...r })),
    // só as colunas que o banco de verdade guarda
    salvarReserva: async ({ id, sala, conta, maquina, jogo, jogoNome, inicio, status, sessao, expira, criada, pacote }) => {
      guardadas.set(id, { id, sala, conta, maquina, jogo, jogoNome, inicio, status, sessao, expira, criada, pacote });
    },
    lerTestes: async () => [],
    lerConta: async (n) => (['rodrigo', 'ana'].includes(n) ? { nome: n, senhaHash: 'x' } : null),
  };
  const criar = require('../lanhouse.js');
  async function ligar() {
    const lan = criar({
      banco, hashSenha: (s) => s, confereSenha: () => true, podeTentar: () => true, bloqueado: () => false,
      configDaSala: async () => ({ lanhouse: { ligada: true, abre, fecha: 24 } }),
      jogosDaSala: async () => [{ id: 'gta', nome: 'GTA 6' }],
      filaBloqueia: () => fila,
    });
    await lan.iniciar();
    return lan;
  }
  const lan = await ligar();
  // as rotas da página de aluguel, num servidor de verdade (porta qualquer)
  const express = require('express');
  const app = express();
  lan.rotas(app);
  const srv = await new Promise((ok) => { const x = app.listen(0, '127.0.0.1', () => ok(x)); });
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (rota, corpo) => real.fetch(base + rota, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).then((r) => r.json());
  return { lan, ligar, rel, sessoes, pedidos, guardadas, post };
}

const GTA = { sala: 's', maquina: 'ps5', conta: 'Rodrigo', dia: '2026-12-01', hora: 20, horasDia: 3, dias: 20, origem: 'https://sala.exemplo' };

test('3 h por dia por 20 dias: 60 horas com 20% de desconto, parcelável, travadas para os outros', async (t) => {
  const { lan, pedidos } = await montar(t);
  const r = await lan.pacote(GTA);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.horas, 60);
  assert.equal(r.unidade, 800);
  assert.equal(r.valor, 48000);
  assert.equal(r.cheio, 60000);
  assert.equal(r.parcelado, true);
  assert.equal(r.inicio, Date.UTC(2026, 11, 1, 23));
  assert.equal(r.fim, Date.UTC(2026, 11, 21, 2)); // 20/12 das 20h às 23h
  const c = pedidos[0];
  assert.equal(c['line_items[0][price_data][unit_amount]'], '800');
  assert.equal(c['line_items[0][quantity]'], '60');
  assert.equal(c['payment_method_options[card][installments][enabled]'], 'true');
  assert.equal(c['line_items[0][price_data][product_data][name]'], 'Combo para zerar o GTA 6 (PS5): 60 horas com 20% de desconto');
  assert.equal(r.jogoNome, 'GTA 6');
  assert.ok(c.success_url.startsWith('https://sala.exemplo/lan?sala=s&pago='));
  assert.ok(Number(c.expires_at) * 1000 > AGORA + 23 * HORA);

  // outra pessoa não pega uma hora do pacote, nem fora do horário de aluguel
  const outra = await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'ana', dia: '2026-12-10', hora: 21, horas: 1 });
  assert.equal(outra.ok, false);
  assert.match(outra.erro, /rodrigo \(pagando agora\)/);
  assert.equal((await lan.marcar({ sala: 's', maquina: 'pc', conta: 'ana', dia: '2026-12-10', hora: 21, horas: 1 })).ok, true);

  // no painel: uma linha do pacote com o link, e não as 60 horas em "pagando"
  const p = await lan.painel('s', AGORA);
  assert.equal(p.pagando.length, 0);
  assert.equal(p.pacotes.length, 1);
  assert.equal(p.pacotes[0].status, 'pendente');
  assert.equal(p.pacotes[0].horas, 60);
  assert.equal(p.pacotes[0].url, r.url);
  assert.equal(p.pacoteDesconto, 0.2);
});

test('pago: as 60 horas viram pagas, a vez é dele só no horário e aparece como Pacote na agenda', async (t) => {
  const { lan, rel, sessoes, ligar } = await montar(t);
  const r = await lan.pacote(GTA);
  [...sessoes.values()][0].payment_status = 'paid';
  await lan.conferirPendentes();
  let p = await lan.painel('s', AGORA);
  assert.equal(p.pacotes[0].status, 'paga');
  assert.equal(p.pacotes[0].horas, 60);
  assert.equal(p.agenda.filter((a) => a.pacote).length, 2); // hoje e amanhã (48 h), 3 h seguidas numa linha cada
  assert.equal(p.agenda[0].fim - p.agenda[0].inicio, 3 * HORA);

  rel.agora = r.inicio + 4 * DIA + HORA + 5 * MIN; // 05/12 às 21:05
  assert.equal(lan.jogadorAgora('s', 'ps5', rel.agora)?.conta, 'rodrigo');
  assert.equal(lan.jogadorAgora('s', 'ps5', rel.agora).fim, r.inicio + 4 * DIA + 3 * HORA);
  rel.agora = r.inicio + 4 * DIA + 3 * HORA + MIN;
  assert.equal(lan.jogadorAgora('s', 'ps5', rel.agora), null);

  // o servidor reinicia: o pacote continua marcado (coluna pacote no banco)
  rel.agora = AGORA;
  const lan2 = await ligar();
  p = await lan2.painel('s', AGORA);
  assert.equal(p.pacotes.length, 1);
  assert.equal(p.pacotes[0].status, 'paga');
  assert.ok(p.agenda.every((a) => a.pacote));
});

test('dia que já tem hora de outra pessoa é pulado e entra um dia a mais no fim; não monta no passado nem para conta que não existe', async (t) => {
  const { lan } = await montar(t);
  assert.equal((await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'ana', dia: '2026-12-05', hora: 21, horas: 1 })).ok, true);
  const r = await lan.pacote(GTA);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.pulados, ['2026-12-05']);
  assert.equal(r.horas, 60);
  assert.equal(r.fim, Date.UTC(2026, 11, 22, 2)); // 21/12 das 20h às 23h: um dia a mais
  // as horas de 05/12 continuam da ana, e as do pacote não passam por cima
  assert.equal(lan.jogadorAgora('s', 'ps5', Date.UTC(2026, 11, 6, 0, 30))?.conta, 'ana');
  assert.equal(lan.jogadorAgora('s', 'ps5', Date.UTC(2026, 11, 5, 23, 30)), null); // 05/12 20h: ninguém (pulado)
  await lan.cancelarPacote('s', r.id);
  assert.equal((await lan.pacote({ ...GTA, hora: 10 })).ok, false); // 10h de hoje já passou
  assert.equal((await lan.pacote({ ...GTA, conta: 'ninguem' })).ok, false);
  assert.equal((await lan.pacote({ ...GTA, dia: '2026-12-30' })).ok, false); // começa longe demais
  // nada ficou preso pelos que falharam
  assert.equal((await lan.painel('s', AGORA)).pacotes.length, 0);
});

test('conta da Stripe que não parcela: gera o link assim mesmo, sem parcelar', async (t) => {
  const { lan, pedidos } = await montar(t, { semParcelar: true });
  const r = await lan.pacote(GTA);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.parcelado, false);
  assert.equal(pedidos.length, 1);
  assert.equal(pedidos[0]['payment_method_options[card][installments][enabled]'], undefined);
});

test('cancelar o pacote não pago fecha o link e solta as horas', async (t) => {
  const { lan, sessoes } = await montar(t);
  const r = await lan.pacote(GTA);
  const c = await lan.cancelarPacote('s', r.id);
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.equal([...sessoes.values()][0].status, 'expired');
  assert.equal((await lan.painel('s', AGORA)).pacotes.length, 0);
  assert.equal((await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'ana', dia: '2026-12-10', hora: 21, horas: 1 })).ok, true);
  assert.equal((await lan.cancelarPacote('s', r.id)).ok, false);
});

test('Pix gerado horas depois de mandar o link: segura as horas pelos 10 min do código', async (t) => {
  const { lan, rel, sessoes } = await montar(t);
  await lan.pacote(GTA);
  const s = [...sessoes.values()][0];
  rel.agora = AGORA + 5 * HORA;
  s.status = 'complete'; // o Pix foi gerado: a Stripe fecha o checkout esperando o pagamento
  await lan.conferirPendentes();
  let p = await lan.painel('s', rel.agora);
  assert.equal(p.pacotes.length, 1, 'não solta as horas na hora em que o Pix aparece');
  assert.ok(p.pacotes[0].ate > rel.agora + 9 * MIN && p.pacotes[0].ate <= rel.agora + 11 * MIN);
  rel.agora += 12 * MIN;
  await lan.conferirPendentes();
  p = await lan.painel('s', rel.agora);
  assert.equal(p.pacotes.length, 0);
});

test('a própria pessoa monta o pacote na página de aluguel: só no horário da sala, link de 31 min', async (t) => {
  const { post, pedidos } = await montar(t);
  const { token } = await post('/lan/conta', { nome: 'Rodrigo', senha: 'senha123' });
  assert.ok(token);
  const h = await post('/lan/horarios', { sala: 's', maquina: 'ps5', token });
  assert.deepEqual(h.pacote, { desconto: 0.2, maxDias: 31, maxHorasDia: 12, minHoras: 60, abre: 8, fecha: 24 });

  const pedido = { token, sala: 's', maquina: 'ps5', dia: '2026-12-02', hora: 20, horasDia: 3, dias: 20, dublagem: false };
  const r = await post('/lan/pacote', pedido);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.horas, 60);
  assert.equal(r.valor, 48000);
  const c = pedidos.at(-1);
  assert.equal(c['payment_method_options[card][installments][enabled]'], 'true');
  assert.equal(Number(c.expires_at) * 1000, AGORA + 31 * MIN);
  assert.equal(c['metadata[dublagem]'], 'não');

  // voltou sem pagar e pediu de novo: o checkout de antes fecha e o novo abre
  const de2 = await post('/lan/pacote', pedido);
  assert.equal(de2.ok, true, JSON.stringify(de2));
  assert.equal(pedidos.length, 2);

  // fora do horário de aluguel (a sala fecha à meia-noite) e sem login
  const tarde = await post('/lan/pacote', { ...pedido, hora: 22 });
  assert.equal(tarde.ok, false);
  assert.match(tarde.erro, /aluga das 8h às 24h/);
  assert.equal((await post('/lan/pacote', { ...pedido, token: 'x' })).erro, 'login');
  // menos de 60 h era a hora avulsa com desconto (1 h por R$ 8,00): recusa
  for (const [horasDia, dias] of [[1, 1], [3, 19], [12, 4]]) {
    const pouco = await post('/lan/pacote', { ...pedido, horasDia, dias });
    assert.equal(pouco.ok, false);
    assert.match(pouco.erro, /no mínimo 60 horas/);
  }
  assert.equal(pedidos.length, 2);
  // PC: precisa escolher o jogo
  assert.match((await post('/lan/pacote', { ...pedido, maquina: 'pc' })).erro, /Escolha o jogo/);
});

test('pacote do cliente que começa agora respeita a fila e não pega hora de outra pessoa', async (t) => {
  const { lan, post } = await montar(t, { fila: 'ana' });
  const { token } = await post('/lan/conta', { nome: 'rodrigo', senha: 'senha123' });
  const agora = await post('/lan/pacote', { token, sala: 's', maquina: 'ps5', dia: '2026-12-01', hora: 12, horasDia: 2, dias: 30 });
  assert.match(agora.erro, /ana é o 1º da fila/);
  assert.equal((await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'ana', dia: '2026-12-03', hora: 15, horas: 1 })).ok, true);
  // a prévia (sem login) já mostra que 03/12 sai e entra um dia a mais no fim (01/01), sem dizer de quem é a hora
  const pv = await post('/lan/pacote', { previa: true, sala: 's', maquina: 'ps5', dia: '2026-12-02', hora: 14, horasDia: 2, dias: 30 });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  assert.deepEqual(pv.pulados, ['2026-12-03']);
  assert.equal(pv.primeiro, '2026-12-02');
  assert.equal(pv.ultimo, '2027-01-01');
  assert.equal(pv.horas, 60);
  assert.equal(pv.valor, 48000);
  assert.doesNotMatch(JSON.stringify(pv), /ana/);
  assert.equal((await lan.painel('s', AGORA)).pacotes.length, 0, 'a prévia não segura nada');
  const r = await post('/lan/pacote', { token, sala: 's', maquina: 'ps5', dia: '2026-12-02', hora: 14, horasDia: 2, dias: 30 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.horas, 60);
});

test('12 h por dia a partir das 18h vão até as 6h do dia seguinte (sala aberta 24 h)', async (t) => {
  const { lan, post } = await montar(t, { abre: 0 });
  const { token } = await post('/lan/conta', { nome: 'rodrigo', senha: 'senha123' });
  const pv = await post('/lan/pacote', { previa: true, sala: 's', maquina: 'ps5', dia: '2026-12-02', hora: 18, horasDia: 12, dias: 5 });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  assert.equal(pv.horas, 60);
  assert.equal(pv.inicio, Date.UTC(2026, 11, 2, 21)); // 02/12 18h
  assert.equal(pv.fim, Date.UTC(2026, 11, 7, 9)); // 07/12 6h (o 5º dia começa 06/12 18h)
  const r = await post('/lan/pacote', { token, sala: 's', maquina: 'ps5', dia: '2026-12-02', hora: 18, horasDia: 12, dias: 5 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await lan.painel('s', AGORA)).pacotes[0].horas, 60);
  assert.equal((await lan.painel('s', AGORA)).pacotes[0].fim, Date.UTC(2026, 11, 7, 9));
  // fechando à meia-noite não dá: passa do horário
  const { post: post2 } = await montar(t);
  assert.match((await post2('/lan/pacote', { previa: true, sala: 's', maquina: 'ps5', dia: '2026-12-02', hora: 18, horasDia: 12, dias: 5 })).erro, /passa do horário/);
});
