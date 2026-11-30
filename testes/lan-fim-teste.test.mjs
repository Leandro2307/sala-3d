// Fim do teste grátis (2026-11-30): a 1ª hora do "Jogar agora" por R$ 9,90 até 10 min depois do teste, só para quem
// nunca pagou; pagar entrando só com o nome (a senha vem depois); o WhatsApp opcional de quem testou e não alugou;
// e o Pix já gerado que não é cancelado ao clicar em "Pagar" de novo. A Stripe aqui é de mentira (fetch trocado).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const express = require('express');

const MIN = 60_000;
const AGORA = Date.UTC(2026, 10, 25, 1, 32, 20); // 22:32:20 em Brasília: dentro da janela do "Jogar agora"

async function montar(t, { testes = [], pagou = new Set() } = {}) {
  const real = { fetch: globalThis.fetch, now: Date.now, env: { ...process.env }, log: console.log, warn: console.warn };
  const rel = { agora: AGORA };
  Date.now = () => rel.agora;
  console.log = () => {};
  console.warn = () => {};
  process.env.STRIPE_KEY = 'rk_test_mentira';
  process.env.LAN_SEGREDO = 'segredo';
  const sessoes = new Map();
  const pedidos = [];
  const expiradas = [];
  const resp = (status, j) => ({ ok: status < 400, status, json: async () => j });
  globalThis.fetch = async (url, op = {}) => {
    if (!String(url).startsWith('https://api.stripe.com/')) return real.fetch(url, op);
    const caminho = String(url).split('/v1/')[1];
    if (caminho.startsWith('products/prod_VhePW44U1zjLbZ')) return resp(200, { name: 'Jogar agora', default_price: { id: 'price_agora', type: 'one_time', unit_amount: 1500, currency: 'brl' } });
    if (caminho.startsWith('products/')) return resp(200, { name: 'Hora', default_price: { id: 'price_1', type: 'one_time', unit_amount: 1000, currency: 'brl' } });
    if (caminho === 'checkout/sessions') {
      const corpo = Object.fromEntries(new URLSearchParams(op.body));
      pedidos.push(corpo);
      const s = { id: `cs_test_sessao0000${sessoes.size + 1}`, url: `https://checkout.stripe.com/${sessoes.size + 1}`, status: 'open', payment_status: 'unpaid', expires_at: Number(corpo.expires_at), pix: 0 };
      sessoes.set(s.id, s);
      return resp(200, { ...s });
    }
    const [, , id, acao] = caminho.split('?')[0].split('/');
    const s = sessoes.get(id);
    if (acao === 'expire') {
      s.status = 'expired';
      expiradas.push(id);
      return resp(200, { ...s });
    }
    const pi = s.pix ? { status: 'requires_action', next_action: { pix_display_qr_code: { expires_at: s.pix } } } : null;
    return resp(200, { ...s, payment_intent: pi });
  };
  const contas = new Map();
  const whats = new Map();
  const banco = {
    lerReservas: async () => [],
    salvarReserva: async () => {},
    lerTestes: async () => testes,
    salvarTeste: async () => {},
    lerConta: async (n) => (contas.has(n) ? { nome: n, senhaHash: contas.get(n) } : null),
    criarConta: async (n, h) => { contas.set(n, h); return true; },
    trocarSenhaConta: async (n, h) => { contas.set(n, h); },
    jaPagou: async (c) => pagou.has(c),
    salvarWhatsapp: async (c, n) => { if (n) whats.set(c, n); else whats.delete(c); },
    listarWhatsapp: async () => [...whats].map(([conta, numero]) => ({ conta, numero })),
  };
  const lan = require('../lanhouse.js')({
    banco, hashSenha: (s) => s, confereSenha: (a, b) => a === b, podeTentar: () => true, bloqueado: () => false,
    configDaSala: async () => ({ lanhouse: { ligada: true, abre: 0, fecha: 24 } }), jogosDaSala: async () => [],
  });
  await lan.iniciar();
  const app = express();
  lan.rotas(app);
  const srv = await new Promise((ok) => { const x = app.listen(0, '127.0.0.1', () => ok(x)); });
  t.after(() => {
    srv.closeAllConnections?.();
    srv.close();
    globalThis.fetch = real.fetch;
    Date.now = real.now;
    console.log = real.log;
    console.warn = real.warn;
    process.env.STRIPE_KEY = real.env.STRIPE_KEY || '';
    process.env.LAN_SEGREDO = real.env.LAN_SEGREDO || '';
  });
  const post = async (c, corpo) => (await real.fetch(`http://127.0.0.1:${srv.address().port}${c}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })).json();
  return {
    rel, pedidos, sessoes, expiradas, whats, lan,
    post,
    entrar: async (nome, senha = '123456') => (await post('/lan/conta', { nome, ...(senha ? { senha } : {}) })).token,
    horarios: (token) => post('/lan/horarios', { token, sala: 'principal', maquina: 'ps5' }),
    agora: (token, horas) => post('/lan/reservar', { token, sala: 'principal', maquina: 'ps5', agora: true, horas }),
    reservar: (token, inicios) => post('/lan/reservar', { token, sala: 'principal', maquina: 'ps5', inicios }),
  };
}

const testeDe = (conta, fim) => ({ chave: `principal|c:${conta}`, conta, fim });

test('acabou de testar: a 1ª hora do jogar agora sai por R$ 9,90 e o resto no preço normal', async (t) => {
  const x = await montar(t, { testes: [testeDe('ana', AGORA - 3 * MIN)] });
  const ana = await x.entrar('ana');
  const h = await x.horarios(ana);
  assert.deepEqual(h.jogarAgora.promo, { valor: 990, ate: AGORA + 7 * MIN });
  assert.equal(h.pedirWhats, true);
  const r = await x.agora(ana, 3);
  assert.equal(r.ok, true, JSON.stringify(r));
  const p = x.pedidos[0];
  assert.equal(p['line_items[0][price_data][unit_amount]'], '990');
  assert.equal(p['line_items[0][price_data][product]'], 'prod_VhePW44U1zjLbZ');
  assert.equal(p['line_items[0][price_data][currency]'], 'brl');
  assert.equal(p['line_items[0][quantity]'], '1');
  assert.equal(p['line_items[1][price]'], 'price_agora');
  assert.equal(p['line_items[1][quantity]'], '2');
  assert.equal(p['line_items[0][price]'], undefined);
});

test('1 hora só: um item, sem a linha do preço normal', async (t) => {
  const x = await montar(t, { testes: [testeDe('ana', AGORA - MIN)] });
  const ana = await x.entrar('ana');
  assert.equal((await x.agora(ana, 1)).ok, true);
  assert.equal(x.pedidos[0]['line_items[0][price_data][unit_amount]'], '990');
  assert.equal(x.pedidos[0]['line_items[1][price]'], undefined);
});

test('sem promoção: passou dos 10 min, nunca testou, já pagou, ou é a agenda', async (t) => {
  const cenario = { testes: [testeDe('velho', AGORA - 11 * MIN), testeDe('cliente', AGORA - MIN)], pagou: new Set(['cliente']) };
  for (const nome of ['velho', 'novato', 'cliente']) {
    const x = await montar(t, cenario); // cada um numa sala nova: o checkout de um segura a máquina
    const tk = await x.entrar(nome);
    const h = await x.horarios(tk);
    assert.equal(h.jogarAgora.promo, null, nome);
    const r = await x.agora(tk, 1);
    assert.equal(r.ok, true, `${nome}: ${JSON.stringify(r)}`);
    assert.equal(x.pedidos.at(-1)['line_items[0][price]'], 'price_agora', nome);
    assert.equal(x.pedidos.at(-1)['line_items[0][price_data][unit_amount]'], undefined, nome);
  }
  // o WhatsApp só para quem testou e não pagou
  const x = await montar(t, cenario);
  assert.equal((await x.horarios(await x.entrar('velho'))).pedirWhats, true);
  assert.equal((await x.horarios(await x.entrar('novato'))).pedirWhats, false);
  assert.equal((await x.horarios(await x.entrar('cliente'))).pedirWhats, false);
  // a agenda (horas cheias) segue no preço dela, mesmo logo depois do teste
  const y = await montar(t, { testes: [testeDe('bia', AGORA - MIN)] });
  const bia = await y.entrar('bia');
  const amanha = Math.ceil(AGORA / 3600_000) * 3600_000 + 20 * 3600_000;
  assert.equal((await y.reservar(bia, [amanha])).ok, true);
  assert.equal(y.pedidos[0]['line_items[0][price]'], 'price_1');
});

test('entrou só com o nome: paga sem criar senha antes', async (t) => {
  const x = await montar(t, { testes: [testeDe('caio', AGORA - MIN)] });
  const caio = await x.entrar('caio', null);
  assert.match(caio, /:s$/);
  const r = await x.agora(caio, 1);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(x.pedidos.length, 1);
});

test('WhatsApp: guarda com DDD, tira o 55, recusa número curto e apaga com vazio', async (t) => {
  const x = await montar(t);
  const ana = await x.entrar('ana');
  assert.deepEqual(await x.post('/lan/whatsapp', { token: ana, numero: '+55 (11) 91234-5678' }), { ok: true, numero: '11912345678' });
  assert.equal(x.whats.get('ana'), '11912345678');
  assert.equal((await x.post('/lan/whatsapp', { token: ana, numero: '1234' })).ok, false);
  assert.equal((await x.post('/lan/whatsapp', { token: 'falso', numero: '11912345678' })).erro, 'login');
  assert.equal((await x.post('/lan/whatsapp', { token: ana, numero: '' })).ok, true);
  assert.equal(x.whats.has('ana'), false);
  await x.post('/lan/whatsapp', { token: ana, numero: '21 3333-4444' });
  assert.deepEqual((await x.lan.painel('principal')).whatsapp, [{ conta: 'ana', numero: '2133334444' }]);
});

test('Pix gerado: clicar de novo volta ao mesmo checkout; outras horas avisam; vencido abre outro', async (t) => {
  const x = await montar(t);
  const ana = await x.entrar('ana');
  const h1 = Math.ceil(AGORA / 3600_000) * 3600_000 + 2 * 3600_000;
  const h2 = h1 + 3600_000;
  assert.equal((await x.reservar(ana, [h1])).ok, true);
  // sem Pix: fecha o antigo e abre outro (como antes)
  assert.equal((await x.reservar(ana, [h1])).ok, true);
  assert.deepEqual(x.expiradas, ['cs_test_sessao00001']);
  // gerou o Pix (vale mais 5 min)
  x.sessoes.get('cs_test_sessao00002').pix = Math.floor(AGORA / 1000) + 300;
  const r3 = await x.reservar(ana, [h1]);
  assert.deepEqual(r3, { ok: true, url: 'https://checkout.stripe.com/2', pixAberto: true });
  const r4 = await x.reservar(ana, [h1, h2]);
  assert.equal(r4.ok, false);
  assert.match(r4.erro, /já gerou um Pix/);
  assert.deepEqual(x.expiradas, ['cs_test_sessao00001']);
  assert.equal(x.sessoes.size, 2);
  // o Pix venceu: fecha e abre outro
  x.rel.agora += 6 * MIN;
  assert.equal((await x.reservar(ana, [h1])).ok, true);
  assert.deepEqual(x.expiradas, ['cs_test_sessao00001', 'cs_test_sessao00002']);
});
