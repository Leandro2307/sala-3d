// Banco de horas (pedido de 2026-12-03): a pessoa compra horas soltas (Stripe) ou o dono põe à mão, e ela gasta
// escolhendo horas cheias na agenda quando quiser; desmarca até 2 h antes e a hora volta. lanhouse.js BANCO: npm test
// A Stripe aqui é de mentira (fetch trocado).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HORA = 3600_000;
const AGORA = Date.UTC(2026, 11, 1, 15, 0); // 12:00 de 01/12 em Brasília
const as = (h, dia = 1) => Date.UTC(2026, 11, dia, h + 3); // h horas de Brasília

async function montar(t) {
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
      pedidos.push(corpo);
      const s = { id: `cs_test_horas00000${sessoes.size + 1}`, url: `https://checkout.stripe.com/h${sessoes.size + 1}`, status: 'open', payment_status: 'unpaid', expires_at: Number(corpo.expires_at) };
      sessoes.set(s.id, s);
      return resp(200, { ...s });
    }
    const id = caminho.split('/')[2].split('?')[0];
    return resp(200, { ...sessoes.get(id) });
  };

  const guardadas = new Map();
  const horas = new Map();
  const banco = {
    lerReservas: async () => [...guardadas.values()].map((r) => ({ ...r })),
    salvarReserva: async (r) => { guardadas.set(r.id, { ...r }); },
    lerTestes: async () => [],
    lerHoras: async () => [...horas.values()].map((m) => ({ ...m })),
    salvarHoras: async (m) => { horas.set(m.id, { id: m.id, sala: m.sala, conta: m.conta, delta: m.delta, motivo: m.motivo, status: m.status, sessao: m.sessao, criada: m.criada }); },
    lerConta: async (n) => ({ rodrigo: { nome: n, senhaHash: 'x' }, ana: { nome: n, senhaHash: 'x' }, joao: { nome: n, senhaHash: '' } })[n] || null,
  };
  const criar = require('../lanhouse.js');
  async function ligar() {
    const lan = criar({
      banco, hashSenha: (s) => s, confereSenha: () => true, podeTentar: () => true, bloqueado: () => false,
      configDaSala: async () => ({ lanhouse: { ligada: true, abre: 8, fecha: 24 } }),
      jogosDaSala: async () => [],
      filaBloqueia: () => null,
    });
    await lan.iniciar();
    return lan;
  }
  const lan = await ligar();
  const express = require('express');
  const app = express();
  lan.rotas(app);
  const srv = await new Promise((ok) => { const x = app.listen(0, '127.0.0.1', () => ok(x)); });
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (rota, corpo) => real.fetch(base + rota, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).then((r) => r.json());
  const token = async (nome, senha = 'segredo1') => (await post('/lan/conta', { nome, senha: senha ?? '' })).token;
  return { lan, ligar, rel, sessoes, pedidos, guardadas, horas, post, token };
}

test('o dono põe e tira horas; não deixa o saldo ficar negativo nem dar para conta que não existe', async (t) => {
  const { lan } = await montar(t);
  assert.equal((await lan.darHoras({ sala: 's', conta: 'Rodrigo', horas: 5 })).saldo, 5);
  assert.equal((await lan.darHoras({ sala: 's', conta: 'rodrigo', horas: -6 })).ok, false);
  assert.equal((await lan.darHoras({ sala: 's', conta: 'rodrigo', horas: -2 })).saldo, 3);
  assert.equal((await lan.darHoras({ sala: 's', conta: 'ninguem', horas: 1 })).ok, false);
  assert.equal(lan.saldoHoras('outra', 'rodrigo'), 0); // o saldo é por sala
});

test('usar 1 h hoje e 2 h seguidas daqui a 2 dias: horas pagas na agenda, saldo desce, ninguém mais pega', async (t) => {
  const { lan, post, token, rel } = await montar(t);
  await lan.darHoras({ sala: 's', conta: 'rodrigo', horas: 5 });
  const tk = await token('rodrigo');
  let r = await post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'ps5', inicios: [as(20)] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.saldo, 4);
  r = await post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'ps5', inicios: [as(15, 3), as(16, 3)] });
  assert.equal(r.saldo, 2);
  // mais do que tem: recusa sem mexer em nada
  r = await post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'ps5', inicios: [as(9, 4), as(10, 4), as(11, 4)] });
  assert.equal(r.ok, false);
  assert.match(r.erro, /2 horas no banco e escolheu 3/);
  assert.equal(lan.saldoHoras('s', 'rodrigo'), 2);
  // outra pessoa não reserva as horas marcadas com o banco
  const tkAna = await token('ana');
  r = await post('/lan/reservar', { token: tkAna, sala: 's', maquina: 'ps5', inicios: [as(20)] });
  assert.equal(r.ok, false);
  // na hora, a vez é dele
  rel.agora = as(20) + 10 * 60_000;
  assert.equal(lan.jogadorAgora('s', 'ps5')?.conta, 'rodrigo');
  assert.equal(lan.jogadorAgora('s', 'ps5')?.fim, as(21));
});

test('desmarcar até 2 h antes volta para o saldo; depois disso, não', async (t) => {
  const { lan, post, token, rel } = await montar(t);
  await lan.darHoras({ sala: 's', conta: 'rodrigo', horas: 3 });
  const tk = await token('rodrigo');
  await post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'pc', inicios: [as(18), as(19)] });
  let m = await post('/lan/minhas', { token: tk, sala: 's' });
  assert.equal(m.bancoHoras.saldo, 1);
  assert.equal(m.lista.length, 2);
  assert.ok(m.lista.every((x) => x.banco && x.desmarca && x.id));
  let r = await post('/lan/desmarcar-horas', { token: tk, id: m.lista[1].id });
  assert.equal(r.ok, true);
  assert.equal(r.saldo, 2);
  // a hora ficou livre para outra pessoa
  r = await post('/lan/reservar', { token: await token('ana'), sala: 's', maquina: 'pc', inicios: [as(19)] });
  assert.equal(r.ok, true, JSON.stringify(r));
  // desmarcar de novo não devolve outra vez
  r = await post('/lan/desmarcar-horas', { token: tk, id: m.lista[1].id });
  assert.equal(r.ok, false);
  assert.equal(lan.saldoHoras('s', 'rodrigo'), 2);
  // menos de 2 h antes: fica
  rel.agora = as(16) + 30 * 60_000;
  m = await post('/lan/minhas', { token: tk, sala: 's' });
  assert.equal(m.lista[0].desmarca, false);
  r = await post('/lan/desmarcar-horas', { token: tk, id: m.lista[0].id });
  assert.equal(r.ok, false);
  assert.match(r.erro, /até 2 horas antes/);
});

test('comprar horas pela Stripe: só entram no saldo depois de pagas; reiniciar o servidor mantém', async (t) => {
  const { lan, ligar, post, token, pedidos, sessoes } = await montar(t);
  const tk = await token('ana');
  const r = await post('/lan/comprar-horas', { token: tk, sala: 's', horas: 5 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(pedidos[0]['line_items[0][quantity]'], '5');
  assert.equal(pedidos[0]['metadata[banco_de_horas]'], '5');
  let c = await post('/lan/confirmar', { sessao: [...sessoes.keys()][0] });
  assert.equal(c.compra, true);
  assert.equal(c.status, 'pendente');
  assert.equal(lan.saldoHoras('s', 'ana'), 0);
  let m = await post('/lan/minhas', { token: tk, sala: 's' });
  assert.equal(m.bancoHoras.comprando, 5);
  // pagou
  Object.assign([...sessoes.values()][0], { status: 'complete', payment_status: 'paid' });
  c = await post('/lan/confirmar', { sessao: [...sessoes.keys()][0] });
  assert.equal(c.status, 'paga');
  assert.equal(c.saldo, 5);
  await lan.conferirPendentes(); // conferir de novo não soma outra vez
  assert.equal(lan.saldoHoras('s', 'ana'), 5);
  assert.equal(await lan.jaPagou('ana'), true); // comprou: não ganha a promoção de quem nunca pagou
  const depois = await ligar();
  assert.equal(depois.saldoHoras('s', 'ana'), 5);
  m = await post('/lan/minhas', { token: tk, sala: 's' });
  assert.equal(m.bancoHoras.comprando, 0);
});

test('combo (2026-12-03): 60 h com 20% off no banco de horas, parcelável; pago, a pessoa marca como quiser', async (t) => {
  const { lan, post, token, pedidos, sessoes } = await montar(t);
  const tk = await token('ana');
  const r = await post('/lan/comprar-horas', { token: tk, sala: 's', combo: true, horas: 3 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const c0 = pedidos.at(-1);
  assert.equal(c0['line_items[0][quantity]'], '60'); // o combo é sempre de 60 h (o "horas" de fora não vale)
  assert.equal(c0['line_items[0][price]'], undefined);
  assert.equal(c0['line_items[0][price_data][unit_amount]'], '800'); // R$ 10 com 20% off
  assert.equal(c0['payment_method_options[card][installments][enabled]'], 'true');
  assert.equal(c0['metadata[banco_de_horas]'], '60');
  assert.equal(c0['metadata[combo]'], 'sim');
  Object.assign([...sessoes.values()].at(-1), { status: 'complete', payment_status: 'paid' });
  const c = await post('/lan/confirmar', { sessao: [...sessoes.keys()].at(-1) });
  assert.equal(c.saldo, 60);
  assert.equal(lan.saldoHoras('s', 'ana'), 60);
});

test('compra que vence sem pagar não entra; o Pix pago logo depois do prazo ainda entra', async (t) => {
  const { lan, post, token, sessoes, rel } = await montar(t);
  const tk = await token('ana');
  await post('/lan/comprar-horas', { token: tk, sala: 's', horas: 2 });
  const s = [...sessoes.values()][0];
  s.status = 'expired';
  await lan.conferirPendentes();
  assert.equal(lan.saldoHoras('s', 'ana'), 0);
  rel.agora += 10 * 60_000;
  Object.assign(s, { status: 'complete', payment_status: 'paid' });
  await lan.conferirPendentes();
  assert.equal(lan.saldoHoras('s', 'ana'), 2);
});

test('conta sem senha não gasta as horas do banco (qualquer um que digitasse o nome usaria)', async (t) => {
  const { lan, post } = await montar(t);
  await lan.darHoras({ sala: 's', conta: 'joao', horas: 5 });
  const tk = (await post('/lan/conta', { nome: 'joao' })).token;
  const r = await post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'ps5', inicios: [as(20)] });
  assert.equal(r.erro, 'senha');
  assert.equal(lan.saldoHoras('s', 'joao'), 5);
});

test('dois pedidos juntos não gastam a mesma hora do saldo', async (t) => {
  const { lan, post, token } = await montar(t);
  await lan.darHoras({ sala: 's', conta: 'rodrigo', horas: 1 });
  const tk = await token('rodrigo');
  const [a, b] = await Promise.all([
    post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'ps5', inicios: [as(20)] }),
    post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'pc', inicios: [as(21)] }),
  ]);
  assert.equal([a, b].filter((x) => x.ok).length, 1);
  assert.equal(lan.saldoHoras('s', 'rodrigo'), 0);
});

test('fora do horário de aluguel ou hora que já passou: recusa', async (t) => {
  const { lan, post, token } = await montar(t);
  await lan.darHoras({ sala: 's', conta: 'rodrigo', horas: 3 });
  const tk = await token('rodrigo');
  assert.equal((await post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'ps5', inicios: [as(3, 2)] })).ok, false); // 3h: fechado
  assert.equal((await post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'ps5', inicios: [as(10)] })).ok, false); // já passou
  assert.equal(lan.saldoHoras('s', 'rodrigo'), 3);
  // o painel do dono mostra o saldo e os movimentos
  const p = await lan.painel('s');
  assert.deepEqual(p.bancoHoras.saldos, [{ conta: 'rodrigo', horas: 3, comprando: 0 }]);
  assert.equal(p.bancoHoras.movimentos[0].motivo, 'dono');
});

test('jogar agora com o banco: começa no minuto seguinte, vai até a mesma hora e minuto e gasta só as n horas', async (t) => {
  const { lan, post, token, rel, sessoes } = await montar(t);
  await lan.darHoras({ sala: 's', conta: 'rodrigo', horas: 2 });
  const tk = await token('rodrigo');
  // antes das xx:10 não dá (igual ao pago)
  rel.agora = as(14) + 5 * 60_000;
  let r = await post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'ps5', agora: true, horas: 1 });
  assert.equal(r.ok, false);
  rel.agora = as(14) + 22 * 60_000 + 30_000; // 14:22:30
  // mais do que o saldo: recusa
  r = await post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'ps5', agora: true, horas: 3 });
  assert.equal(r.ok, false);
  assert.match(r.erro, /2 horas no banco e escolheu 3/);
  r = await post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'ps5', agora: true, horas: 2 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.saldo, 0); // 3 horas da agenda seguradas (14, 15, 16h), só 2 do saldo
  assert.equal(r.agora.inicio, as(14) + 23 * 60_000);
  assert.equal(r.agora.fim, as(16) + 23 * 60_000);
  assert.equal(sessoes.size, 0); // sem Stripe
  assert.equal(lan.jogadorAgora('s', 'ps5')?.conta, 'rodrigo');
  assert.equal(lan.jogadorAgora('s', 'ps5')?.fim, as(16) + 23 * 60_000);
  // outra pessoa não pega o meio; o resto da última hora fica livre
  const tkAna = await token('ana');
  r = await post('/lan/reservar', { token: tkAna, sala: 's', maquina: 'ps5', inicios: [as(15)] });
  assert.equal(r.ok, false);
  rel.agora = as(16) + 30 * 60_000;
  assert.equal(lan.jogadorAgora('s', 'ps5'), null);
  // o jogar agora não se desmarca
  rel.agora = as(14) + 23 * 60_000;
  const m = await post('/lan/minhas', { token: tk, sala: 's' });
  assert.ok(m.lista.every((x) => x.banco && !x.desmarca));
  // com a vez já dele, outro jogar agora é recusado
  await lan.darHoras({ sala: 's', conta: 'rodrigo', horas: 1 });
  r = await post('/lan/usar-horas', { token: tk, sala: 's', maquina: 'ps5', agora: true, horas: 1 });
  assert.equal(r.ok, false);
  assert.equal(lan.saldoHoras('s', 'rodrigo'), 1);
});
