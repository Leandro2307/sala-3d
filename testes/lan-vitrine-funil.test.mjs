// A entrada que vende e o funil do /jogar (pedido de 2026-12-03: leads do anúncio chegando, só 3 pagando).
// lanhouse.js: /lan/vitrine (o teste grátis, o preço, o PS5 livre ou não, quantos jogaram hoje), /lan/funil (cada
// passo uma vez por aparelho e por dia), o painel do dono (funil e quem abriu o pagamento sem pagar) e o pagamento
// embutido (ui_mode embedded com STRIPE_PUBLICA). npm test. A Stripe aqui é de mentira (fetch trocado).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HORA = 3600_000;
const AGORA = Date.UTC(2026, 11, 3, 18, 20); // 15:20 de 03/12 em Brasília (na janela do "jogar agora")

async function montar(t, { publica = '' } = {}) {
  const real = { fetch: globalThis.fetch, now: Date.now, env: { ...process.env }, log: console.log, warn: console.warn };
  const rel = { agora: AGORA };
  Date.now = () => rel.agora;
  console.log = () => {};
  console.warn = () => {};
  process.env.STRIPE_KEY = 'rk_test_mentira';
  process.env.LAN_SEGREDO = 'segredo';
  if (publica) process.env.STRIPE_PUBLICA = publica;
  else delete process.env.STRIPE_PUBLICA;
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
    if (caminho.startsWith('products/')) return resp(200, { name: 'Hora', default_price: { id: 'price_1', type: 'one_time', unit_amount: 1500, currency: 'brl' } });
    if (caminho === 'checkout/sessions') {
      const corpo = Object.fromEntries(new URLSearchParams(op.body));
      pedidos.push(corpo);
      const n = sessoes.size + 1;
      const emb = corpo.ui_mode === 'embedded';
      const s = { id: `cs_test_funil0000000${n}`, url: emb ? null : `https://checkout.stripe.com/f${n}`, client_secret: emb ? `cs_test_funil0000000${n}_secret_x` : null, ui_mode: emb ? 'embedded' : 'hosted', status: 'open', payment_status: 'unpaid', expires_at: Number(corpo.expires_at) };
      sessoes.set(s.id, s);
      return resp(200, { ...s });
    }
    const id = caminho.split('/')[2].split('?')[0];
    if (caminho.endsWith('/expire')) {
      sessoes.get(id).status = 'expired';
      return resp(200, { ...sessoes.get(id) });
    }
    return resp(200, { ...sessoes.get(id) });
  };

  const guardadas = new Map();
  const funil = new Map();
  const banco = {
    lerReservas: async () => [...guardadas.values()].map((r) => ({ ...r })),
    salvarReserva: async (r) => { guardadas.set(r.id, { ...r }); },
    lerTestes: async () => [],
    lerHoras: async () => [],
    salvarHoras: async () => {},
    salvarTeste: async () => {},
    jaPagou: async () => false,
    listarWhatsapp: async () => [{ conta: 'ana', numero: '62912345678', criado: AGORA - 60_000 }],
    lerConta: async (n) => ({ ana: { nome: n, senhaHash: 'x' }, bia: { nome: n, senhaHash: 'x' } })[n] || null,
    marcarFunil: async ({ dia, marca, etapa, conta }) => {
      const k = `${dia}|${marca}|${etapa}`;
      const v = funil.get(k);
      if (v && (v.conta || !conta)) return;
      funil.set(k, { dia, marca, etapa, conta: conta || v?.conta || null, quando: Date.now() });
    },
    lerFunil: async (desde) => [...funil.values()].filter((l) => l.dia >= desde),
  };
  const criar = require('../lanhouse.js');
  const lan = criar({
    banco, hashSenha: (s) => s, confereSenha: () => true, podeTentar: () => true, bloqueado: () => false,
    configDaSala: async () => ({ lanhouse: { ligada: true, abre: 0, fecha: 24, testeMin: 3 } }),
    jogosDaSala: async () => [],
    filaBloqueia: () => null,
  });
  await lan.iniciar();
  const express = require('express');
  const app = express();
  lan.rotas(app);
  const srv = await new Promise((ok) => { const x = app.listen(0, '127.0.0.1', () => ok(x)); });
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (rota, corpo) => real.fetch(base + rota, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) }).then((r) => r.json());
  const get = (rota) => real.fetch(base + rota).then((r) => r.json());
  const token = async (nome) => (await post('/lan/conta', { nome, senha: 'segredo1' })).token;
  return { lan, rel, sessoes, pedidos, guardadas, funil, post, get, token };
}

test('a vitrine diz o teste grátis, o preço com a promoção, o PS5 livre e depois ocupado (sem dizer quem)', async (t) => {
  const { lan, get } = await montar(t);
  let v = await get('/lan/vitrine?sala=principal');
  assert.equal(v.ok, true);
  assert.equal(v.ligada, true);
  assert.equal(v.testeMin, 3);
  assert.deepEqual(v.precoAgora, { valor: 1500, moeda: 'brl' });
  assert.deepEqual(v.precoHora, { valor: 1500, moeda: 'brl' }); // a mentira da Stripe dá o mesmo preço aos dois produtos
  assert.equal(v.promo, 990);
  assert.equal(v.jogoPs5, 'GTA 6');
  assert.deepEqual(v.maquinas.ps5, { ocupada: false });
  assert.equal(v.jogaramHoje, 0);

  await lan.liberar({ sala: 'principal', maquina: 'ps5', conta: 'ana', horas: 1 });
  await lan.comecarLiberadas('principal', 'ana');
  v = await get('/lan/vitrine?sala=principal');
  assert.equal(v.maquinas.ps5.ocupada, true);
  assert.ok(!JSON.stringify(v).includes('ana'), 'a vitrine é pública: não diz quem joga');
});

test('o funil conta cada passo uma vez por aparelho e por dia, e o dono vê hoje e 7 dias', async (t) => {
  const { lan, post, funil, rel } = await montar(t);
  const a = 'aparelho000001';
  const b = 'aparelho000002';
  for (const etapa of ['abriu', 'abriu', 'entrou', 'imagem']) assert.equal((await post('/lan/funil', { sala: 'principal', etapa, marca: a })).ok, true);
  await post('/lan/funil', { sala: 'principal', etapa: 'abriu', marca: b });
  assert.equal((await post('/lan/funil', { sala: 'principal', etapa: 'inventada', marca: a })).ok, false);
  assert.equal((await post('/lan/funil', { sala: 'principal', etapa: 'abriu', marca: 'x' })).ok, false);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(funil.size, 4);

  // no dia seguinte o mesmo aparelho conta de novo no dia, mas a semana junta os aparelhos
  rel.agora += 24 * HORA;
  await post('/lan/funil', { sala: 'principal', etapa: 'abriu', marca: a });
  await new Promise((r) => setTimeout(r, 20));
  const p = await lan.painel('principal');
  assert.equal(p.funil.hoje.abriu, 1);
  assert.equal(p.funil.hoje.entrou, 0);
  assert.equal(p.funil.semana.abriu, 2);
  assert.equal(p.funil.semana.entrou, 1);
  assert.deepEqual(p.funil.etapas.slice(0, 3), ['abriu', 'entrou', 'imagem']);
});

test('quem abriu o pagamento e não pagou aparece para o dono, com o WhatsApp que deixou', async (t) => {
  const { lan, post, token, rel } = await montar(t);
  const ta = await token('ana');
  const r = await post('/lan/reservar', { token: ta, sala: 'principal', maquina: 'ps5', agora: true, horas: 1 });
  assert.equal(r.ok, true);
  assert.ok(r.url, 'sem a chave publicável: o checkout hospedado de sempre');
  // ainda no pagamento: não entra na lista
  let p = await lan.painel('principal');
  assert.ok(p.pagando.length >= 1);
  assert.equal(p.recuperar.length, 0);
  // passou o prazo do checkout (31 min) sem pagar
  rel.agora += 40 * 60_000;
  p = await lan.painel('principal');
  assert.deepEqual(p.recuperar.map((x) => [x.conta, x.maquina, x.numero]), [['ana', 'ps5', '62912345678']]);
});

test('com STRIPE_PUBLICA e embutido, o checkout é embedded (sem url) e volta para a mesma janela', async (t) => {
  const { post, token, pedidos, sessoes } = await montar(t, { publica: 'pk_test_abcdefghijklmnop' });
  const tb = await token('bia');
  const h = await post('/lan/horarios', { sala: 'principal', maquina: 'ps5', token: tb });
  assert.equal(h.publica, 'pk_test_abcdefghijklmnop');
  const r = await post('/lan/reservar', { token: tb, sala: 'principal', maquina: 'ps5', agora: true, horas: 1, embutido: true, embed: true });
  assert.equal(r.ok, true);
  assert.equal(r.url, undefined);
  assert.match(r.clientSecret, /_secret_/);
  assert.equal(r.publica, 'pk_test_abcdefghijklmnop');
  const c = pedidos.at(-1);
  assert.equal(c.ui_mode, 'embedded');
  assert.match(c.return_url, /\/lan\?sala=principal&embed=1&pago=\{CHECKOUT_SESSION_ID\}$/);
  assert.equal(c.success_url, undefined);
  assert.equal(c.cancel_url, undefined);
  // sem pedir embutido (o /lan fora do /jogar antigo): o hospedado
  const r2 = await post('/lan/reservar', { token: tb, sala: 'principal', maquina: 'pc', inicios: [Date.UTC(2026, 11, 3, 22)] });
  assert.equal(r2.ok, true);
  assert.ok(r2.url);
  assert.equal(pedidos.at(-1).ui_mode, undefined);
  assert.equal(sessoes.size, 2);
});

test('sem STRIPE_PUBLICA, pedir embutido cai no hospedado', async (t) => {
  const { post, token, pedidos } = await montar(t);
  const tb = await token('bia');
  const r = await post('/lan/reservar', { token: tb, sala: 'principal', maquina: 'ps5', agora: true, horas: 1, embutido: true, embed: true });
  assert.equal(r.ok, true);
  assert.ok(r.url);
  assert.equal(pedidos.at(-1).ui_mode, undefined);
  assert.match(pedidos.at(-1).success_url, /\/lan\?sala=principal&pago=/);
});
