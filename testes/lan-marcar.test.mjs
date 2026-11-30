// Horário marcado pelo dono (pedido de 2026-11-30): o dono escolhe dia, hora, máquina e conta no modal e as horas
// viram reservas de graça, travadas na agenda como uma paga; a vez começa sozinha na hora; dá para desmarcar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HORA = 3600_000;
const AGORA = Date.UTC(2026, 10, 30, 14, 51); // 11:51 em Brasília

async function montar(t) {
  const real = { now: Date.now, log: console.log, warn: console.warn };
  const rel = { agora: AGORA };
  Date.now = () => rel.agora;
  console.log = () => {};
  console.warn = () => {};
  t.after(() => { Date.now = real.now; console.log = real.log; console.warn = real.warn; });
  const salvas = [];
  const mudou = [];
  const banco = {
    lerReservas: async () => [],
    salvarReserva: async (r) => { salvas.push({ ...r }); },
    lerTestes: async () => [],
    lerConta: async (n) => (['rodrigo', 'ana'].includes(n) ? { nome: n } : null),
  };
  const lan = require('../lanhouse.js')({
    banco, hashSenha: (s) => s, confereSenha: () => true, podeTentar: () => true, bloqueado: () => false,
    configDaSala: async () => ({ lanhouse: { ligada: true, abre: 8, fecha: 24 } }),
    jogosDaSala: async () => [{ id: 'gta', nome: 'GTA V' }], aoMudar: (s) => mudou.push(s),
  });
  await lan.iniciar();
  return { lan, rel, salvas, mudou };
}

test('marca 13h e 20h de hoje para o rodrigo: a vez é dele só nessas horas', async (t) => {
  const { lan, rel, salvas } = await montar(t);
  const a = await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'Rodrigo', dia: '2026-11-30', hora: 13, horas: 1 });
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal(a.inicio, Date.UTC(2026, 10, 30, 16));
  assert.equal((await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'rodrigo', dia: '2026-11-30', hora: 20, horas: 1 })).ok, true);
  assert.equal(salvas.length, 2);
  assert.ok(salvas.every((r) => r.status === 'paga' && r.sessao === 'marcada' && r.conta === 'rodrigo'));

  assert.equal(lan.jogadorAgora('s', 'ps5'), null);
  rel.agora = Date.UTC(2026, 10, 30, 16, 5);
  assert.deepEqual(lan.jogadorAgora('s', 'ps5', rel.agora)?.conta, 'rodrigo');
  assert.equal(lan.jogadorAgora('s', 'ps5', rel.agora).fim, Date.UTC(2026, 10, 30, 17));
  assert.equal(lan.jogadorAgora('s', 'pc', rel.agora), null);
  rel.agora = Date.UTC(2026, 10, 30, 17, 5);
  assert.equal(lan.jogadorAgora('s', 'ps5', rel.agora), null);
  rel.agora = Date.UTC(2026, 10, 30, 23, 30);
  assert.equal(lan.jogadorAgora('s', 'ps5', rel.agora)?.conta, 'rodrigo');

  // na agenda do dono: "Marcado", com os ids para desmarcar
  rel.agora = AGORA;
  const p = await lan.painel('s', AGORA);
  assert.equal(p.agenda.length, 2);
  assert.ok(p.agenda.every((x) => x.marcada && x.liberado && x.ids.length === 1));
  assert.equal(p.agenda[0].inicio, Date.UTC(2026, 10, 30, 16));
});

test('horas seguidas viram uma linha; desmarcar solta todas', async (t) => {
  const { lan } = await montar(t);
  const r = await lan.marcar({ sala: 's', maquina: 'pc', conta: 'ana', dia: '2026-12-01', hora: 9, horas: 3, jogo: 'gta' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.jogoNome, 'GTA V');
  const p = await lan.painel('s', AGORA);
  assert.equal(p.agenda.length, 1);
  assert.equal(p.agenda[0].fim - p.agenda[0].inicio, 3 * HORA);
  const d = await lan.desmarcar('s', p.agenda[0].ids);
  assert.equal(d.ok, true);
  assert.equal((await lan.painel('s', AGORA)).agenda.length, 0);
  assert.equal((await lan.desmarcar('s', p.agenda[0].ids)).ok, false);
});

test('não marca por cima de outra pessoa, no passado, longe demais nem para conta que não existe', async (t) => {
  const { lan } = await montar(t);
  assert.equal((await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'ana', dia: '2026-11-30', hora: 13, horas: 1 })).ok, true);
  const choque = await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'rodrigo', dia: '2026-11-30', hora: 12, horas: 2 });
  assert.equal(choque.ok, false);
  assert.match(choque.erro, /13h .* ana/);
  // a outra máquina está livre
  assert.equal((await lan.marcar({ sala: 's', maquina: 'pc', conta: 'rodrigo', dia: '2026-11-30', hora: 13, horas: 1 })).ok, true);
  assert.equal((await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'rodrigo', dia: '2026-11-30', hora: 10, horas: 1 })).ok, false);
  assert.equal((await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'rodrigo', dia: '2026-12-30', hora: 10, horas: 1 })).ok, false);
  assert.equal((await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'zé', dia: '2026-11-30', hora: 15, horas: 1 })).ok, false);
  // a hora de agora (11h) ainda vale e começa na hora
  const ja = await lan.marcar({ sala: 's', maquina: 'ps5', conta: 'rodrigo', dia: '2026-11-30', hora: 11, horas: 1 });
  assert.equal(ja.ok, true);
  assert.equal(lan.jogadorAgora('s', 'ps5', AGORA)?.conta, 'rodrigo');
});
